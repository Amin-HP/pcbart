// Final clearance pass. Finds art traces that come closer than the clearance to other
// copper (traces, vias, pads) and cuts them back there. It only removes copper and never
// touches `fixed` tracks (component fan-out), so the result is clean in one pass.
//
// tracks: [{ pts, width, closed, fixed?, net?, ... }]   vias: [{ x, y, diameter, art?, ... }]
// pads:   [{ x, y, w, h }]
// Art vias (`art: true`) are dropped when no remaining track ends at them.

export function repairClearance(tracks, vias, pads, p) {
  // A trace is allowed near the via it ends at. Cutting it elsewhere can drop that end and
  // leave a piece stopping just short of the via, so passes repeat until nothing is cut.
  let out = repairPass(tracks, vias, pads, p);
  let repairs = out.repairs;
  for (let pass = 0; pass < 4 && out.repairs; pass++) {
    out = repairPass(out.tracks, out.vias, pads, p);
    repairs += out.repairs;
  }
  return { ...out, repairs };
}

function repairPass(tracks, vias, pads, p) {
  const c = p.clearance;
  const T = tracks.map(prepare);

  // Which tracks end at each via (a trace running into its own via is not a violation).
  const endKey = (x, y) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
  const ends = new Map();
  T.forEach((t, ti) => {
    if (t.closed) return;
    for (const [x, y] of [t.pts[0], t.pts[t.pts.length - 1]]) {
      const k = endKey(x, y);
      if (!ends.has(k)) ends.set(k, new Set());
      ends.get(k).add(ti);
    }
  });

  const maxR = Math.max(p.traceWidth, ...tracks.map((t) => t.width), ...vias.map((v) => v.diameter), 0) / 2;
  const segGrid = new BoxGrid(1);
  for (const t of T) for (const sg of t.segs) segGrid.add(sg, segBox(sg, 0));
  const viaGrid = new BoxGrid(1);
  vias.forEach((v, vi) => viaGrid.add({ ...v, vi }, [v.x, v.y, v.x, v.y]));
  const padGrid = new BoxGrid(2);
  for (const pd of pads) padGrid.add({ ...pd }, [pd.x - pd.w / 2, pd.y - pd.h / 2, pd.x + pd.w / 2, pd.y + pd.h / 2]);

  let repairs = 0;
  T.forEach((A, ai) => {
    if (A.fixed) return;
    for (const sa of A.segs) {
      const reach = sa.r + maxR + c;
      const box = segBox(sa, reach);

      for (const sb of segGrid.query(box)) {
        const B = T[sb.ti];
        const D = sa.r + sb.r + c;
        if (A.net && A.net === B.net) continue; // same copper, allowed to touch
        if (sb.ti === ai) {
          // Same trace: only parts far apart along it count (e.g. across a pinch).
          if (sb.i >= sa.i || arcGap(A, sa, sb) < 3 * D) continue;
        } else if (!B.fixed) {
          // Two art traces: the shorter one gives way (each pair is seen from both sides).
          const aYields = A.L < B.L || (A.L === B.L && ai > sb.ti);
          if (!aYields) continue;
        }
        const iv = subInterval(sa, (q) => pointSegDist(q, sb.a, sb.b), D);
        if (iv) {
          A.cuts.push(iv);
          repairs++;
        }
      }

      for (const v of viaGrid.query(box)) {
        if (ends.get(endKey(v.x, v.y))?.has(ai)) continue;
        const iv = subInterval(sa, (q) => Math.hypot(q[0] - v.x, q[1] - v.y), sa.r + v.diameter / 2 + c);
        if (iv) {
          A.cuts.push(iv);
          repairs++;
        }
      }

      for (const pd of padGrid.query(box)) {
        const iv = subInterval(sa, (q) => rectDist(q, pd), sa.r + c);
        if (iv) {
          A.cuts.push(iv);
          repairs++;
        }
      }
    }
  });

  const out = [];
  for (const t of T) {
    if (!t.cuts.length) {
      out.push(strip(t));
      continue;
    }
    // Cut ends of round traces need their own width plus clearance between them (traces
    // follow the shading, so widths differ).
    for (const pts of splitTrack(t, Math.max(p.gap, t.width + c), p.minPiece)) out.push({ ...strip(t), pts, closed: false });
  }

  // Art vias need a trace that still runs into them.
  const live = new Set();
  for (const t of out) if (!t.closed) for (const [x, y] of [t.pts[0], t.pts[t.pts.length - 1]]) live.add(endKey(x, y));
  const keptVias = vias.filter((v) => !v.art || live.has(endKey(v.x, v.y)));

  return { tracks: out, vias: keptVias, repairs };
}

// Drops the working fields added by prepare(); keeps the caller's own flags.
const strip = ({ segs: _s, L: _l, cuts: _c, ...track }) => track;

function prepare(t, ti) {
  const n = t.pts.length;
  const segs = [];
  let s = 0;
  for (let i = 0; i < (t.closed ? n : n - 1); i++) {
    const a = t.pts[i], b = t.pts[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push({ ti, i, a, b, s0: s, len, r: t.width / 2 });
    s += len;
  }
  return { ...t, segs, L: s, cuts: [] };
}

// Arc length between two segments of the same trace (shortest way round if closed).
function arcGap(t, sa, sb) {
  const lo = Math.min(sa.s0, sb.s0), hi = Math.max(sa.s0 + sa.len, sb.s0 + sb.len);
  const inner = Math.max(0, Math.max(sa.s0, sb.s0) - Math.min(sa.s0 + sa.len, sb.s0 + sb.len));
  return t.closed ? Math.min(inner, Math.max(0, t.L - (hi - lo))) : inner;
}

// The arc-length interval of segment sg where dist(point) < D, or null. dist must be
// convex along the segment (true for distance to a point, segment or box).
function subInterval(sg, dist, D) {
  const at = (t) => [sg.a[0] + (sg.b[0] - sg.a[0]) * t, sg.a[1] + (sg.b[1] - sg.a[1]) * t];
  const f = (t) => dist(at(t));
  let lo = 0, hi = 1;
  for (let k = 0; k < 40; k++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (f(m1) < f(m2)) hi = m2;
    else lo = m1;
  }
  const tm = (lo + hi) / 2;
  if (f(tm) >= D - 1e-9) return null;
  const edge = (inside, outside) => {
    for (let k = 0; k < 40; k++) {
      const mid = (inside + outside) / 2;
      if (f(mid) < D) inside = mid;
      else outside = mid;
    }
    return outside;
  };
  const t0 = f(0) < D ? 0 : edge(tm, 0);
  const t1 = f(1) < D ? 1 : edge(tm, 1);
  return [sg.s0 + t0 * sg.len, sg.s0 + t1 * sg.len];
}

// Cuts a track at its cut intervals, widening each cut until the ends on either side
// are `gap` apart in a straight line, and drops pieces shorter than minPiece.
function splitTrack(t, gap, minPiece) {
  const L = t.L;
  const norm = (iv) => {
    if (!t.closed) return [[Math.max(0, iv[0]), Math.min(L, iv[1])]];
    if (iv[1] - iv[0] >= L) return [[0, L]];
    const shift = Math.floor(iv[0] / L) * L;
    const a = iv[0] - shift, b = iv[1] - shift;
    return b <= L ? [[a, b]] : [[a, L], [0, b - L]];
  };
  let cuts = merge(t.cuts.flatMap(norm));

  const reach = 3 * gap;
  const widened = [];
  for (let [a, b] of cuts) {
    for (let k = 0; k < 400 && b - a < L; k++) {
      const pa = pointAt(t, a), pb = pointAt(t, b);
      const before = slice(t, a - reach, a), after = slice(t, b, b + reach);
      const hasBefore = t.closed || a > 0, hasAfter = t.closed || b < L;
      const d = Math.min(hasBefore && hasAfter ? polyDist(pb, before) : Infinity, hasBefore && hasAfter ? polyDist(pa, after) : Infinity);
      if (d >= gap - 1e-9) break;
      a -= 0.05;
      b += 0.05;
      if (!t.closed) {
        a = Math.max(0, a);
        b = Math.min(L, b);
      }
    }
    widened.push(...norm([a, b]));
  }
  cuts = merge(widened);

  const pieces = [];
  const kept = [];
  if (t.closed) {
    for (let k = 0; k < cuts.length; k++) {
      kept.push([cuts[k][1], k + 1 < cuts.length ? cuts[k + 1][0] : cuts[0][0] + L]);
    }
  } else {
    let s = 0;
    for (const [a, b] of cuts) {
      kept.push([s, a]);
      s = b;
    }
    kept.push([s, L]);
  }
  for (const [a, b] of kept) if (b - a >= minPiece) pieces.push(slice(t, a, b));
  return pieces;
}

function merge(list) {
  list.sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [a, b] of list) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

function pointAt(t, s) {
  s = t.closed ? ((s % t.L) + t.L) % t.L : Math.max(0, Math.min(t.L, s));
  let lo = 0, hi = t.segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t.segs[mid].s0 <= s) lo = mid;
    else hi = mid - 1;
  }
  const sg = t.segs[lo];
  const u = sg.len ? Math.min(1, (s - sg.s0) / sg.len) : 0;
  return [sg.a[0] + (sg.b[0] - sg.a[0]) * u, sg.a[1] + (sg.b[1] - sg.a[1]) * u];
}

// Sub-polyline between arc lengths a < b (wrapping on closed tracks, clamped on open ones).
function slice(t, a, b) {
  if (!t.closed) {
    a = Math.max(0, a);
    b = Math.min(t.L, b);
  } else if (a < 0) {
    a += t.L;
    b += t.L;
  }
  const out = [pointAt(t, a)];
  const laps = t.closed ? 3 : 1;
  for (let lap = 0; lap < laps; lap++) {
    for (const sg of t.segs) {
      const s = sg.s0 + lap * t.L;
      if (s > a && s < b) out.push(sg.a);
    }
  }
  out.push(pointAt(t, b));
  return out;
}

function polyDist(q, pts) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) best = Math.min(best, pointSegDist(q, pts[i], pts[i + 1]));
  return best;
}

function pointSegDist(q, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  let t = l ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}

const rectDist = (q, r) =>
  Math.hypot(Math.max(Math.abs(q[0] - r.x) - r.w / 2, 0), Math.max(Math.abs(q[1] - r.y) - r.h / 2, 0));

const segBox = (sg, d) => [
  Math.min(sg.a[0], sg.b[0]) - d, Math.min(sg.a[1], sg.b[1]) - d,
  Math.max(sg.a[0], sg.b[0]) + d, Math.max(sg.a[1], sg.b[1]) + d,
];

// Uniform grid of items indexed by bounding box.
class BoxGrid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
  }
  *keys([x0, y0, x1, y1]) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++) {
      for (let j = Math.floor(y0 / c); j <= Math.floor(y1 / c); j++) yield i * 1e6 + j;
    }
  }
  add(item, box) {
    item._box = box;
    for (const k of this.keys(box)) {
      if (!this.cells.has(k)) this.cells.set(k, []);
      this.cells.get(k).push(item);
    }
  }
  query(box) {
    const seen = new Set();
    for (const k of this.keys(box)) {
      for (const it of this.cells.get(k) ?? []) {
        const b = it._box;
        if (b[0] <= box[2] && box[0] <= b[2] && b[1] <= box[3] && box[1] <= b[3]) seen.add(it);
      }
    }
    return seen;
  }
}
