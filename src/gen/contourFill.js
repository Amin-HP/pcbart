// "Contour-parallel" fill: the silhouette is filled with traces that follow its
// outline (like the cat reference), then broken into segments that end in vias.
import { offset, intersection, fromClip } from '../geom/clip.js';
import { bbox, cumulativeClosed, pointAtClosed, sliceClosed } from '../geom/polyline.js';

// Concentric trace centrelines, one trace pitch apart. Mitred offsets keep every
// edge of an octilinear shape at its original angle. Two rules keep most traces apart
// (the clearance repair pass catches the rest):
//  - each ring is offset from the previous one (not from the shape): a mitred shrink
//    never comes closer than the offset distance, so neighbouring rings are ≥ pitch apart;
//  - necks narrower than a pitch are opened away, otherwise the two sides of one ring
//    would run closer than a pitch (or touch) across the neck.
export function contourRings(shape, p) {
  const pitch = p.traceWidth + p.clearance;
  const rings = [];
  let region = openNecks(offset(shape, -p.traceWidth / 2, 'miter', 4), pitch);
  for (let k = 0; region.length && (p.maxRings <= 0 || k < p.maxRings) && k < 5000; k++) {
    for (const pts of fromClip(region)) rings.push({ pts, level: k });
    region = openNecks(offset(region, -pitch, 'miter', 4), pitch);
  }
  return rings;
}

// Morphological opening, clipped to the input so it can only remove area.
function openNecks(region, width) {
  if (!region.length) return region;
  const h = width / 2 - 0.001;
  return intersection(region, offset(offset(region, -h, 'miter', 4), h, 'miter', 4));
}

// Breaks rings into open tracks. Each via sits on a ring: the trace runs into it
// from one side and stops short on the other; neighbouring traces are cut back
// so they keep clearance from the via pad. `viaOk(x, y)` says whether a via pad
// centred there stays inside the area this fill may use (clear of parts and of
// neighbouring tone regions).
//
// `anchors` are vias that already exist (placed by the other side of the board). They
// are obstacles like this fill's own vias, and a ring that passes within a pad radius of
// one runs into it: the trace stops at the ring point nearest the via and a short stub,
// under the pad, reaches the via centre. That connects the two sides. `linked` lists the
// anchors a trace ends at.
export function cutRings(rings, p, rng, viaOk = () => true, anchors = []) {
  const keepOut = p.viaDiameter / 2 + p.clearance + p.traceWidth / 2; // via centre → trace centreline
  const viaPitch = p.viaDiameter + p.clearance; // via centre → via centre
  // A break must leave at least clearance between the two round trace ends.
  const gap = Math.max(p.gap, p.traceWidth + p.clearance);
  const minStep = 2 * keepOut + gap;
  const grid = new PointGrid(Math.max(viaPitch, keepOut));
  const vias = [];

  const rs = [];
  for (const ring of rings) {
    const cum = cumulativeClosed(ring.pts);
    const L = cum[cum.length - 1];
    if (L >= p.minPiece) rs.push({ pts: ring.pts, cum, L, bbox: bbox(ring.pts), events: [] });
  }

  // 0. Anchors go in first, so this fill's own vias keep their pitch from them.
  for (const a of anchors) {
    const hit = nearestOnRing(rs, a.x, a.y, p.viaDiameter / 2);
    const via = { x: a.x, y: a.y, ring: hit ? hit.ri : -1, s: hit?.s, attached: false, anchor: a };
    grid.add(via);
    if (hit) rs[hit.ri].events.push({ type: 'via', s: hit.s, via });
  }

  // 1. Choose where each ring is broken and where it ends in a via.
  rs.forEach((r, ri) => {
    const mean = p.segmentLength;
    const step = () => Math.max(minStep, mean * (1 + p.segmentJitter * (2 * rng() - 1)));
    for (let s = rng() * mean; s < r.L; s += step()) {
      if (rng() < p.viaRatio) {
        const [x, y] = pointAtClosed(r.pts, r.cum, s);
        if (viaOk(x, y) && !grid.hasNear(x, y, viaPitch)) {
          const via = { x, y, ring: ri, s, attached: false };
          vias.push(via);
          grid.add(via);
          r.events.push({ type: 'via', s, via });
          continue;
        }
      }
      // Breaks sit on a straight run so the gap is the same measured in a straight line.
      const sb = fitOnSegment(r, s, gap / 2);
      if (sb !== null) r.events.push({ type: 'break', s: sb });
    }
  });

  // 2. Cut each ring by its own events plus the keep-out disc of every nearby via.
  const tracks = [];
  rs.forEach((r, ri) => {
    const cuts = [];
    for (const e of r.events) {
      if (e.type === 'break') addInterval(cuts, e.s - gap / 2, e.s + gap / 2, r.L);
      else addInterval(cuts, e.s, e.s + keepOut + gap, r.L);
    }
    const [x0, y0, x1, y1] = r.bbox;
    for (const v of grid.query(x0 - keepOut, y0 - keepOut, x1 + keepOut, y1 + keepOut)) {
      for (const iv of discIntervals(r.pts, r.cum, v.x, v.y, keepOut)) {
        if (v.ring === ri && covers(iv, v.s, r.L)) {
          // The via's own ring: keep the approach, cut everything after the via
          // until the ring has left the keep-out disc.
          addInterval(cuts, v.s >= iv[0] ? v.s : v.s + r.L, iv[1], r.L);
          continue;
        }
        addInterval(cuts, iv[0], iv[1], r.L);
      }
    }

    const viaStarts = r.events.filter((e) => e.type === 'via').map((e) => e.via);
    const merged = widenCuts(r, mergeIntervals(cuts), gap, keepOut, viaStarts);
    if (!merged.length) {
      tracks.push({ pts: r.pts, closed: true });
      return;
    }
    for (let k = 0; k < merged.length; k++) {
      const a = merged[k][1];
      const b = k + 1 < merged.length ? merged[k + 1][0] : merged[0][0] + r.L;
      if (b - a < p.minPiece) continue;
      const pts = sliceClosed(r.pts, r.cum, a, b);
      const end = b >= r.L ? b - r.L : b;
      for (const e of r.events) {
        if (e.type !== 'via' || Math.abs(end - e.s) >= 1e-6) continue;
        e.via.attached = true;
        // An anchor sits off the ring: the stub to its centre.
        const last = pts[pts.length - 1];
        if (e.via.anchor && Math.hypot(last[0] - e.via.x, last[1] - e.via.y) > 1e-6) pts.push([e.via.x, e.via.y]);
      }
      tracks.push({ pts, closed: false });
    }
  });

  // A via whose approaching trace got cut away (or was too short) is dropped; an anchor
  // stays (it belongs to the other side) but isn't linked.
  return {
    ringCount: rs.length,
    tracks: tracks.map((t) => ({ layer: 'F.Cu', width: p.traceWidth, ...t })),
    vias: vias
      .filter((v) => v.attached)
      .map((v) => ({ x: v.x, y: v.y, diameter: p.viaDiameter, drill: p.viaDrill })),
    linked: grid.all().filter((v) => v.anchor && v.attached).map((v) => v.anchor),
  };
}

// The anchors (points with x, y) that some ring passes within `reach` of, as a ring
// point between its corners (so the stub to the anchor leaves the ring square-on).
export function anchorsNearRings(rings, anchors, reach) {
  const rs = rings.map((ring) => ({ pts: ring.pts, cum: cumulativeClosed(ring.pts), bbox: bbox(ring.pts) }));
  return anchors.filter((a) => nearestOnRing(rs, a.x, a.y, reach));
}

// Nearest point within `reach` of (x, y) on any ring, strictly inside one segment:
// { ri, s } (ring index, arc length) or null.
function nearestOnRing(rs, x, y, reach) {
  let best = null, bestD = reach;
  rs.forEach((r, ri) => {
    const [x0, y0, x1, y1] = r.bbox;
    if (x < x0 - reach || x > x1 + reach || y < y0 - reach || y > y1 + reach) return;
    const n = r.pts.length;
    for (let i = 0; i < n; i++) {
      const a = r.pts[i], b = r.pts[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
      if (l < 1e-9) continue;
      const t = ((x - a[0]) * dx + (y - a[1]) * dy) / (l * l);
      if (t <= 0 || t >= 1) continue;
      const d = Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / l;
      if (d <= bestD) {
        bestD = d;
        best = { ri, s: r.cum[i] + t * l };
      }
    }
  });
  return best;
}

// Arc-length intervals where a closed ring passes within radius R of (cx, cy).
function discIntervals(pts, cum, cx, cy, R) {
  const n = pts.length, L = cum[n];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    if (Math.min(a[0], b[0]) > cx + R || Math.max(a[0], b[0]) < cx - R) continue;
    if (Math.min(a[1], b[1]) > cy + R || Math.max(a[1], b[1]) < cy - R) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const fx = a[0] - cx, fy = a[1] - cy;
    const A = dx * dx + dy * dy;
    if (A === 0) continue;
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - R * R;
    const disc = B * B - 4 * A * C;
    if (disc <= 0) continue;
    const sq = Math.sqrt(disc);
    let t1 = (-B - sq) / (2 * A), t2 = (-B + sq) / (2 * A);
    if (t2 < 0 || t1 > 1) continue;
    t1 = Math.max(0, t1);
    t2 = Math.min(1, t2);
    const len = cum[i + 1] - cum[i];
    const s1 = cum[i] + t1 * len, s2 = cum[i] + t2 * len;
    const last = out[out.length - 1];
    if (last && s1 <= last[1] + 1e-9) last[1] = Math.max(last[1], s2);
    else out.push([s1, s2]);
  }
  // Join an interval that straddles the ring's seam.
  if (out.length > 1 && out[0][0] <= 1e-9 && out[out.length - 1][1] >= L - 1e-9) {
    const first = out.shift();
    out[out.length - 1][1] = L + first[1];
  }
  return out;
}

// A cut that only grazes a ring, or that spans a corner, can leave a trace end closer
// in a straight line to the trace on the other side of the cut than along the ring.
// Widen such cuts until each end is `gap` from the other side. A cut that starts at a
// via keeps its start (the trace runs into the via) and only grows forward, until the
// far side is `keepOut` from the via centre (`viaStarts` are the ring's vias, { s, x, y }).
function widenCuts(r, cuts, gap, keepOut, viaStarts) {
  const step = 0.05;
  const reach = 2 * keepOut + gap;
  const widened = [];
  for (const [a0, b0] of cuts) {
    let a = a0, b = b0;
    const atVia = viaStarts.find((v) => Math.abs(v.s - a0) < 1e-6);
    const need = atVia ? keepOut : gap;
    for (let i = 0; i < 400 && b - a < r.L - reach; i++) {
      const an = mod(a, r.L), bn = mod(b, r.L);
      const pa = pointAtClosed(r.pts, r.cum, an);
      const pb = pointAtClosed(r.pts, r.cum, bn);
      const before = sliceClosed(r.pts, r.cum, an - reach + r.L, an + r.L);
      const after = sliceClosed(r.pts, r.cum, bn, bn + reach);
      const d = atVia
        ? polylineDistance([atVia.x, atVia.y], after)
        : Math.min(polylineDistance(pb, before), polylineDistance(pa, after));
      if (d >= need - 1e-9) break;
      if (!atVia) a -= step;
      b += step;
    }
    addInterval(widened, a, b, r.L);
  }
  return mergeIntervals(widened);
}

const mod = (s, L) => ((s % L) + L) % L;

function polylineDistance(q, pts) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = dx * dx + dy * dy;
    let t = l ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l : 0;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]));
  }
  return best;
}

// Moves arc position s so [s - half, s + half] lies on one straight segment of the
// ring; null when the segment there is too short.
function fitOnSegment(r, s, half) {
  const { cum } = r;
  let lo = 0, hi = cum.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = cum[lo] + half, b = cum[lo + 1] - half;
  if (a > b) return null;
  return Math.min(Math.max(s, a), b);
}

// Adds [a, b] to a list of intervals on [0, L), splitting at the seam.
function addInterval(list, a, b, L) {
  if (b - a >= L) {
    list.push([0, L]);
    return;
  }
  const shift = Math.floor(a / L) * L;
  a -= shift;
  b -= shift;
  if (b <= L) list.push([a, b]);
  else list.push([a, L], [0, b - L]);
}

function mergeIntervals(list) {
  list.sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [a, b] of list) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const covers = (iv, s, L) => (s >= iv[0] && s <= iv[1]) || (s + L >= iv[0] && s + L <= iv[1]);

class PointGrid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
  }
  key(i, j) {
    return i * 1e6 + j;
  }
  add(pt) {
    const k = this.key(Math.floor(pt.x / this.cell), Math.floor(pt.y / this.cell));
    if (!this.cells.has(k)) this.cells.set(k, []);
    this.cells.get(k).push(pt);
  }
  query(x0, y0, x1, y1) {
    const out = [];
    const i0 = Math.floor(x0 / this.cell), i1 = Math.floor(x1 / this.cell);
    const j0 = Math.floor(y0 / this.cell), j1 = Math.floor(y1 / this.cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const list = this.cells.get(this.key(i, j));
        if (list) for (const q of list) if (q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1) out.push(q);
      }
    }
    return out;
  }
  hasNear(x, y, r) {
    return this.query(x - r, y - r, x + r, y + r).some((q) => (q.x - x) ** 2 + (q.y - y) ** 2 < r * r);
  }
  all() {
    return [...this.cells.values()].flat();
  }
}
