// A small single-stroke font for silkscreen text. Gerber has no fonts, so text is
// plotted as lines; the 2D view uses the same strokes so the preview matches the print.
// Glyphs live on a 4 × 6 grid (x right, y down, 0 = cap line, 6 = baseline). Each glyph
// is a list of strokes, each stroke a flat list of x, y pairs.
const GLYPHS = {
  A: [[0, 6, 0, 2, 2, 0, 4, 2, 4, 6], [0, 4, 4, 4]],
  B: [[0, 6, 0, 0, 3, 0, 4, 1, 4, 2, 3, 3, 0, 3], [3, 3, 4, 4, 4, 5, 3, 6, 0, 6]],
  C: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5]],
  D: [[0, 0, 0, 6, 3, 6, 4, 5, 4, 1, 3, 0, 0, 0]],
  E: [[4, 0, 0, 0, 0, 6, 4, 6], [0, 3, 3, 3]],
  F: [[4, 0, 0, 0, 0, 6], [0, 3, 3, 3]],
  G: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 3, 2, 3]],
  H: [[0, 0, 0, 6], [4, 0, 4, 6], [0, 3, 4, 3]],
  I: [[1, 0, 3, 0], [2, 0, 2, 6], [1, 6, 3, 6]],
  J: [[4, 0, 4, 5, 3, 6, 1, 6, 0, 5]],
  K: [[0, 0, 0, 6], [4, 0, 0, 4], [1, 3, 4, 6]],
  L: [[0, 0, 0, 6, 4, 6]],
  M: [[0, 6, 0, 0, 2, 3, 4, 0, 4, 6]],
  N: [[0, 6, 0, 0, 4, 6, 4, 0]],
  O: [[1, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0]],
  P: [[0, 6, 0, 0, 3, 0, 4, 1, 4, 2, 3, 3, 0, 3]],
  Q: [[1, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0], [2, 4, 4, 6]],
  R: [[0, 6, 0, 0, 3, 0, 4, 1, 4, 2, 3, 3, 0, 3], [2, 3, 4, 6]],
  S: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 2, 1, 3, 3, 3, 4, 4, 4, 5, 3, 6, 1, 6, 0, 5]],
  T: [[0, 0, 4, 0], [2, 0, 2, 6]],
  U: [[0, 0, 0, 5, 1, 6, 3, 6, 4, 5, 4, 0]],
  V: [[0, 0, 2, 6, 4, 0]],
  W: [[0, 0, 1, 6, 2, 3, 3, 6, 4, 0]],
  X: [[0, 0, 4, 6], [4, 0, 0, 6]],
  Y: [[0, 0, 2, 3, 4, 0], [2, 3, 2, 6]],
  Z: [[0, 0, 4, 0, 0, 6, 4, 6]],
  0: [[1, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0], [4, 1, 0, 5]],
  1: [[1, 1, 2, 0, 2, 6], [1, 6, 3, 6]],
  2: [[0, 1, 1, 0, 3, 0, 4, 1, 4, 2, 0, 6, 4, 6]],
  3: [[0, 1, 1, 0, 3, 0, 4, 1, 4, 2, 3, 3, 1, 3], [3, 3, 4, 4, 4, 5, 3, 6, 1, 6, 0, 5]],
  4: [[3, 6, 3, 0, 0, 4, 4, 4]],
  5: [[4, 0, 0, 0, 0, 3, 3, 3, 4, 4, 4, 5, 3, 6, 1, 6, 0, 5]],
  6: [[3, 0, 1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 3, 3, 0, 3]],
  7: [[0, 0, 4, 0, 1, 6]],
  8: [[1, 0, 3, 0, 4, 1, 4, 2, 3, 3, 1, 3, 0, 2, 0, 1, 1, 0], [1, 3, 0, 4, 0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 3, 3]],
  9: [[4, 3, 1, 3, 0, 2, 0, 1, 1, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6]],
  '-': [[1, 3, 3, 3]],
  '+': [[2, 1, 2, 5], [0, 3, 4, 3]],
  '.': [[2, 6, 2, 6]],
  ',': [[2, 5, 1.5, 7]],
  ':': [[2, 1.5, 2, 1.5], [2, 4.5, 2, 4.5]],
  '/': [[0, 6, 4, 0]],
  '_': [[0, 6, 4, 6]],
  '·': [[2, 3, 2, 3]],
  '#': [[1, 0, 1, 6], [3, 0, 3, 6], [0, 2, 4, 2], [0, 4, 4, 4]],
  '(': [[3, 0, 2, 1, 2, 5, 3, 6]],
  ')': [[1, 0, 2, 1, 2, 5, 1, 6]],
};

const ADVANCE = 5.2; // glyph width 4 plus spacing, in grid units

// Stroke width that suits a cap height (never below the 0.15 mm silkscreen minimum).
export const strokeWidthFor = (size) => Math.max(0.15, size * 0.13);

// Polylines (mm) for `text` with cap height `size`, baseline at y. Anchor: start | middle.
export function strokeText(text, x, y, size, anchor = 'start') {
  const k = size / 6;
  const chars = [...text.toUpperCase()];
  const width = (chars.length * ADVANCE - (ADVANCE - 4)) * k;
  let cx = anchor === 'middle' ? x - width / 2 : x;
  const lines = [];
  for (const ch of chars) {
    for (const stroke of GLYPHS[ch] ?? []) {
      const pts = [];
      for (let i = 0; i < stroke.length; i += 2) pts.push([cx + stroke[i] * k, y - (6 - stroke[i + 1]) * k]);
      lines.push(pts);
    }
    cx += ADVANCE * k;
  }
  return lines;
}
