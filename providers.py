"""LLM providers. The app only calls `get_provider().generate_json(prompt, schema)`.

To add Mistral / Ollama later: subclass LLMProvider, implement generate_json,
register it in PROVIDERS, and set LLM_PROVIDER=<name>. Nothing else changes.
"""
import json
import time
import os
import urllib.error
import urllib.request


class LLMError(Exception):
    """kind: 'quota' (429), 'network', 'invalid', 'config', 'http'"""

    def __init__(self, kind, msg):
        super().__init__(f"{kind}: {msg}")
        self.kind = kind


class LLMProvider:
    name = "base"
    model = ""

    def available(self) -> bool:
        return False

    def generate_json(self, prompt: str, schema: dict, images=None) -> dict:
        raise NotImplementedError


class GeminiProvider(LLMProvider):
    name = "gemini"
    URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    def __init__(self):
        self.key = os.environ.get("GEMINI_API_KEY", "")
        # First model is preferred; the next ones are tried only if a model id is rejected (404).
        models = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash,gemini-2.5-flash-lite")
        self.models = [m.strip() for m in models.split(",") if m.strip()]
        # automatic fallbacks (Google retires model ids; a 404 just moves on to the next)
        for fb in ("gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.0-flash"):
            if fb not in self.models:
                self.models.append(fb)
        self.model = self.models[0]

    def available(self):
        return bool(self.key)

    def _call(self, model, prompt, schema, images=None, timeout=30):
        cfg = {"temperature": 0.5, "responseMimeType": "application/json"}
        if schema is not None:
            cfg["responseSchema"] = schema
        parts = [{"inline_data": {"mime_type": m, "data": b64}} for m, b64 in (images or [])]
        parts.append({"text": prompt})
        body = {"contents": [{"role": "user", "parts": parts}], "generationConfig": cfg}
        req = urllib.request.Request(
            self.URL.format(model=model), data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "x-goog-api-key": self.key},
        )
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())

    def generate_json(self, prompt, schema, images=None):
        """images: optional list of (mime_type, base64_data) for vision input."""
        if not self.key:
            raise LLMError("config", "GEMINI_API_KEY not set")
        use_schema, last, t0 = schema, None, time.time()
        for model in list(self.models):
            left = 70 - (time.time() - t0)  # whole request stays under the browser's 80 s limit
            if left < 8:
                break
            for _ in range(2):  # at most one retry, and only for a rejected schema
                try:
                    data = self._call(model, prompt, use_schema, images, timeout=min(30, left))
                    self.model = model
                    text = data["candidates"][0]["content"]["parts"][0]["text"]
                    return json.loads(text)
                except urllib.error.HTTPError as e:
                    msg = e.read().decode(errors="replace")[:300]
                    if e.code == 429:
                        raise LLMError("quota", "Gemini rate limit / daily quota reached") from e
                    if e.code in (404, 500, 503):
                        last = LLMError("http", f"HTTP {e.code} from {model}: {msg}")
                        break  # model unavailable or overloaded -> try next model
                    if e.code == 400 and use_schema is not None and "schema" in msg.lower():
                        use_schema = None  # structured-output schema rejected -> prompt-only JSON
                        continue
                    raise LLMError("http", f"HTTP {e.code}: {msg}") from e
                except (TimeoutError, ConnectionError) as e:  # slow / overloaded model -> try the next one
                    last = LLMError("timeout", f"{model} did not answer in time")
                    break
                except urllib.error.URLError as e:
                    if "timed out" in str(e).lower():
                        last = LLMError("timeout", f"{model} did not answer in time")
                        break
                    raise LLMError("network", str(e)) from e
                except (KeyError, IndexError, json.JSONDecodeError) as e:
                    raise LLMError("invalid", f"unparseable response: {e}") from e
        raise last if last else LLMError("config", f"none of the models {self.models} are available")


# class MistralProvider(LLMProvider): ...   # POST https://api.mistral.ai/v1/chat/completions, response_format=json_object
# class OllamaProvider(LLMProvider): ...    # POST http://localhost:11434/api/generate, format=<schema>

PROVIDERS = {"gemini": GeminiProvider}


def get_provider() -> LLMProvider:
    return PROVIDERS.get(os.environ.get("LLM_PROVIDER", "gemini"), GeminiProvider)()
