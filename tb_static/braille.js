// Exact Grade-1 (uncontracted) English Braille. No AI involved.
const BRAILLE = (() => {
  const L = { a: "1", b: "12", c: "14", d: "145", e: "15", f: "124", g: "1245", h: "125", i: "24", j: "245",
    k: "13", l: "123", m: "134", n: "1345", o: "135", p: "1234", q: "12345", r: "1235", s: "234", t: "2345",
    u: "136", v: "1236", w: "2456", x: "1346", y: "13456", z: "1356" };
  const DIGIT = { 1: "a", 2: "b", 3: "c", 4: "d", 5: "e", 6: "f", 7: "g", 8: "h", 9: "i", 0: "j" };
  const NUM = "3456";
  // Returns an array of cells; each cell is a string of dot numbers ("" = space).
  function cells(text) {
    const out = []; let inNum = false;
    for (const ch of String(text).toLowerCase()) {
      if (ch >= "0" && ch <= "9") { if (!inNum) { out.push(NUM); inNum = true; } out.push(L[DIGIT[ch]]); continue; }
      inNum = false;
      if (L[ch]) out.push(L[ch]); else if (ch === " ") out.push("");
    }
    return out;
  }
  const unicode = (text) => cells(text).map((c) => String.fromCharCode(0x2800 + [...c].reduce((m, d) => m | (1 << (d - 1)), 0))).join("");
  // Physical layout (page units, 1 unit ~ 3 mm): dot pitch 0.83 (2.5 mm), cell pitch 2.0 (6 mm).
  const DOT = 0.83, CELL = 2.05;
  const POS = { 1: [0, 0], 2: [0, 1], 3: [0, 2], 4: [1, 0], 5: [1, 1], 6: [1, 2] };
  function dots(text, x, y) {
    const pts = [];
    cells(text).forEach((c, i) => { for (const d of c) { const [cx, cy] = POS[d]; pts.push([x + i * CELL + cx * DOT, y + cy * DOT]); } });
    return pts;
  }
  const width = (text) => cells(text).length * CELL;
  return { cells, unicode, dots, width, CELL };
})();
