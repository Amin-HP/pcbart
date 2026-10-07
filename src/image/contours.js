// Marching squares: turns a grayscale field into closed outline loops around the
// "inside" region (darker than the threshold, or lighter when inverted).
// Crossing points are interpolated, so outlines are sub-pixel smooth.

// Corners: 0 tl, 1 tr, 2 br, 3 bl.  Edges: 0 top, 1 right, 2 bottom, 3 left.
const CORNER_POS = [[0, 0], [1, 0], [1, 1], [0, 1]];
const EDGE_CORNERS = [[0, 1], [1, 2], [3, 2], [0, 3]];

// Edge pairs crossed by the outline for each case (bits: tl 8, tr 4, br 2, bl 1).
const CASES = {
  1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]], 6: [[0, 2]], 7: [[3, 0]],
  8: [[3, 0]], 9: [[0, 2]], 11: [[0, 1]], 12: [[3, 1]], 13: [[2, 1]], 14: [[3, 2]],
};
// Saddles depend on whether the cell centre is inside.
const SADDLE = {
  5: { in: [[3, 0], [2, 1]], out: [[0, 1], [3, 2]] },
  10: { in: [[0, 1], [3, 2]], out: [[3, 0], [2, 1]] },
};

function refCorner(e1, e2) {
  const [a, b] = EDGE_CORNERS[e1];
  const [c, d] = EDGE_CORNERS[e2];
  if (a === c || a === d) return a;
  if (b === c || b === d) return b;
  return 0;
}

export function traceContours(gray, w, h, threshold, invert) {
  // Padded field: positive = inside, border = outside so every loop closes.
  const pw = w + 2;
  const g = new Float32Array(pw * (h + 2)).fill(-1);
  const sign = invert ? 1 : -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) g[(y + 1) * pw + x + 1] = sign * (gray[y * w + x] - threshold);
  }

  const kw = w + 3;
  const hKey = (x, y) => ((y + 1) * kw + (x + 1)) * 2;
  const vKey = (x, y) => ((y + 1) * kw + (x + 1)) * 2 + 1;

  const next = new Map();
  const points = new Map();
  const gv = [0, 0, 0, 0];

  for (let cy = -1; cy < h; cy++) {
    for (let cx = -1; cx < w; cx++) {
      const base = (cy + 1) * pw + (cx + 1);
      gv[0] = g[base]; gv[1] = g[base + 1]; gv[2] = g[base + pw + 1]; gv[3] = g[base + pw];
      const c = (gv[0] > 0 ? 8 : 0) | (gv[1] > 0 ? 4 : 0) | (gv[2] > 0 ? 2 : 0) | (gv[3] > 0 ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const segs = CASES[c] ?? (gv[0] + gv[1] + gv[2] + gv[3] > 0 ? SADDLE[c].in : SADDLE[c].out);
      const keys = [hKey(cx, cy), vKey(cx + 1, cy), hKey(cx, cy + 1), vKey(cx, cy)];

      for (const [e1, e2] of segs) {
        let p1 = edgePoint(e1, gv, cx, cy);
        let p2 = edgePoint(e2, gv, cx, cy);
        let k1 = keys[e1], k2 = keys[e2];
        // Orient every segment so the inside is on the same side.
        const rc = refCorner(e1, e2);
        const qx = cx + CORNER_POS[rc][0] + 0.5, qy = cy + CORNER_POS[rc][1] + 0.5;
        const cross = (p2[0] - p1[0]) * (qy - p1[1]) - (p2[1] - p1[1]) * (qx - p1[0]);
        if ((cross > 0) !== (gv[rc] > 0)) { [p1, p2] = [p2, p1]; [k1, k2] = [k2, k1]; }
        if (next.has(k1)) continue;
        next.set(k1, k2);
        points.set(k1, p1);
        points.set(k2, p2);
      }
    }
  }

  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let k = start;
    while (k !== undefined && !seen.has(k)) {
      seen.add(k);
      loop.push(points.get(k));
      k = next.get(k);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

function edgePoint(e, gv, cx, cy) {
  const [ca, cb] = EDGE_CORNERS[e];
  const t = gv[ca] / (gv[ca] - gv[cb]);
  const a = CORNER_POS[ca], b = CORNER_POS[cb];
  return [cx + a[0] + (b[0] - a[0]) * t + 0.5, cy + a[1] + (b[1] - a[1]) * t + 0.5];
}
