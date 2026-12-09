// Gives every piece of copper on a finished board a net name. Copper that touches shares
// a net (a trace and the via it ends at, a pad with its escape stub and via, the branches
// of a maze, the lines of a copper grid); everything else gets a net of its own. KiCad's
// DRC checks clearance between different nets, so this is what lets it tell the art's
// intentional contacts from shorts.
import { islands, pointInPolys } from '../geom/clip.js';

// Mutates board: sets `net` on every track, via and pad, splits zones into islands (one
// outline plus its holes, each its own net) and lists the names in `board.nets`.
export function assignNets(board) {
  const { tracks, vias, pads } = board;
  const zones = (board.zones ?? []).flatMap((z) =>
    islands(z.polys).map(({ outer, holes }) => ({ ...z, polys: [outer, ...holes] })),
  );
  // Node ids: tracks, then vias, then pads, then zones.
  const V0 = tracks.length, P0 = V0 + vias.length, Z0 = P0 + pads.length;
  const parent = Array.from({ length: Z0 + zones.length }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const join = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };

  const key = (x, y) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;
  const viaAt = new Map(vias.map((v, vi) => [key(v.x, v.y), vi]));
  const inPad = (pd, x, y) => Math.abs(x - pd.x) <= pd.w / 2 + 1e-6 && Math.abs(y - pd.y) <= pd.h / 2 + 1e-6;
  const sideOf = (o) => (o.layer ?? 'F.Cu')[0];

  // A track that ends at a via or inside a pad is connected to it; so is a via in a pad
  // (thermal vias under an exposed pad). Vias are on both layers.
  tracks.forEach((t, ti) => {
    if (t.closed) return;
    for (const [x, y] of [t.pts[0], t.pts[t.pts.length - 1]]) {
      const vi = viaAt.get(key(x, y));
      if (vi !== undefined) join(ti, V0 + vi);
      pads.forEach((pd, pi) => {
        if (sideOf(pd) === sideOf(t) && inPad(pd, x, y)) join(ti, P0 + pi);
      });
    }
  });
  vias.forEach((v, vi) => pads.forEach((pd, pi) => inPad(pd, v.x, v.y) && join(V0 + vi, P0 + pi)));
  // A via inside a copper area is part of it (the via holes of a pour-vias tone).
  zones.forEach((z, zi) => {
    const q = z.polys[0];
    const [x0, x1] = [Math.min(...q.map((p) => p[0])), Math.max(...q.map((p) => p[0]))];
    const [y0, y1] = [Math.min(...q.map((p) => p[1])), Math.max(...q.map((p) => p[1]))];
    vias.forEach((v, vi) => v.x >= x0 && v.x <= x1 && v.y >= y0 && v.y <= y1 && pointInPolys(v.x, v.y, z.polys) && join(V0 + vi, Z0 + zi));
  });

  // Tracks the generator gave a shared net (grid lines, maze branches) connect where one
  // ends on the other: grid lines end on their border trace, maze branches at junctions.
  const segs = new SegGrid(1);
  tracks.forEach((t, ti) => {
    if (!t.net) return;
    const n = t.pts.length;
    for (let i = 0; i < (t.closed ? n : n - 1); i++) segs.add({ ti, a: t.pts[i], b: t.pts[(i + 1) % n], r: t.width / 2 });
  });
  tracks.forEach((t, ti) => {
    if (!t.net || t.closed) return;
    for (const q of [t.pts[0], t.pts[t.pts.length - 1]]) {
      for (const s of segs.near(q[0], q[1])) {
        const u = tracks[s.ti];
        if (s.ti !== ti && u.net === t.net && sideOf(u) === sideOf(t) && pointSegDist(q, s.a, s.b) <= s.r + 1e-6) join(ti, s.ti);
      }
    }
  });

  // Name each group after what is in it.
  const groups = new Map();
  for (let i = 0; i < parent.length; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  }
  const baseCount = new Map();
  const baseOf = (members) => tracks[members.find((i) => i < V0 && tracks[i].net)]?.net;
  for (const members of groups.values()) {
    const base = baseOf(members);
    if (base) baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }
  const counters = new Map();
  const next = (prefix) => {
    const n = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, n);
    return n;
  };
  const names = [];
  const netOf = new Array(parent.length);
  for (const members of groups.values()) {
    const pad = members.find((i) => i >= P0 && i < Z0);
    const base = baseOf(members);
    let name;
    if (pad !== undefined) name = `Net-(${pads[pad - P0].ref}-Pad${pads[pad - P0].num})`;
    else if (base) name = baseCount.get(base) > 1 ? `${base}_${next(base)}` : base;
    else if (members[0] >= Z0) name = `POUR_${next('POUR')}`;
    else if (members[0] < V0) name = `ART_${next('ART')}`;
    else name = `VIA_${next('VIA')}`;
    names.push(name);
    for (const i of members) netOf[i] = name;
  }

  tracks.forEach((t, i) => (t.net = netOf[i]));
  vias.forEach((v, i) => (v.net = netOf[V0 + i]));
  pads.forEach((pd, i) => (pd.net = netOf[P0 + i]));
  zones.forEach((z, i) => (z.net = netOf[Z0 + i]));
  board.zones = zones;
  board.nets = names;
  return board;
}

function pointSegDist(q, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}

// Segments bucketed by bounding box; `near` returns those whose box (plus radius) holds the point.
class SegGrid {
  constructor(cell) {
    this.cell = cell;
    this.cells = new Map();
  }
  add(s) {
    const c = this.cell;
    for (let i = Math.floor((Math.min(s.a[0], s.b[0]) - s.r) / c); i <= Math.floor((Math.max(s.a[0], s.b[0]) + s.r) / c); i++) {
      for (let j = Math.floor((Math.min(s.a[1], s.b[1]) - s.r) / c); j <= Math.floor((Math.max(s.a[1], s.b[1]) + s.r) / c); j++) {
        const k = i * 1e6 + j;
        if (!this.cells.has(k)) this.cells.set(k, []);
        this.cells.get(k).push(s);
      }
    }
  }
  near(x, y) {
    return this.cells.get(Math.floor(x / this.cell) * 1e6 + Math.floor(y / this.cell)) ?? [];
  }
}
