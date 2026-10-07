// Headless regression check: generates one- and two-layer boards from synthetic images
// across board sizes, tone textures and outline modes, and verifies that unconnected
// copper keeps the clearance on each layer (a small DRC) and that everything stays inside
// the board outline. Exits with code 1 if any board has a violation.
//
//   npm run check
import { generate } from '../src/gen/generate.js';
import { DEFAULTS, SIDE_KEYS } from '../src/params.js';

// ---- synthetic images ------------------------------------------------------

const W = 512, H = 384;
const capsule = (x, y, ax, ay, bx, by, r) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) <= r;
};
const triangle = (x, y, a, b, c) => {
  const s = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const d1 = s([x, y], a, b), d2 = s([x, y], b, c), d3 = s([x, y], c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
const cat = (x, y) =>
  ((x - 265) / 120) ** 2 + ((y - 200) / 50) ** 2 <= 1 ||
  Math.hypot(x - 130, y - 140) <= 46 ||
  triangle(x, y, [98, 118], [94, 62], [128, 100]) ||
  triangle(x, y, [140, 96], [170, 60], [172, 122]) ||
  capsule(x, y, 175, 215, 172, 335, 12) || capsule(x, y, 212, 225, 216, 338, 12) ||
  capsule(x, y, 320, 225, 316, 335, 12) || capsule(x, y, 356, 212, 364, 332, 12) ||
  capsule(x, y, 380, 190, 440, 150, 10) || capsule(x, y, 440, 150, 425, 60, 10);

// Black cat on white, a three-level version (dark core, mid body, light halo), and a
// round badge for the bottom side of two-layer boards (a different shape on purpose).
const IMAGES = {
  badge: (x, y) => {
    const d = Math.hypot(x - 256, y - 192);
    if (d < 55 || (d > 125 && d < 175)) return 0.08;
    if (d < 175) return 0.5;
    return 0.97;
  },
  cat: (x, y) => (cat(x, y) ? 0.08 : 0.94),
  tones: (x, y) => {
    if (Math.hypot(x - 265, y - 200) < 38 || Math.hypot(x - 130, y - 140) < 28) return 0.08;
    if (cat(x, y)) return 0.5;
    if (Math.hypot(x - 256, y - 140) < 120) return 0.78;
    return 0.97;
  },
};

function source(level) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = Math.round(level(x + 0.5, y + 0.5) * 255);
      const i = (y * W + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  return { imageData: { data, width: W, height: H }, width: W, height: H };
}

// ---- cases ---------------------------------------------------------------------

const threeTones = (style1, style2, style3) => ({ tones: 3, t1: 0.3, t2: 0.65, t3: 0.88, style1, style2, style3 });
const twoTones = (style1, style2) => ({ tones: 2, t1: 0.3, t2: 0.65, style1, style2 });
// `bottom` makes a two-layer board: its own image and side settings.
const CASES = [
  { image: 'cat', params: {} },
  { image: 'cat', params: { icCount: 8, passiveCount: 30, seed: 3 } },
  { image: 'cat', params: { parts: false } },
  { image: 'tones', params: threeTones('traces', 'traces-masked', 'silk-hatch') },
  { image: 'tones', params: threeTones('pour', 'traces', 'silk-dots') },
  { image: 'tones', params: threeTones('traces', 'grid', 'silk-contour') },
  { image: 'tones', params: threeTones('pour-masked', 'traces', 'bare') },
  { image: 'tones', params: threeTones('maze', 'via-rings', 'via-field') },
  { image: 'tones', params: threeTones('traces', 'maze', 'via-rings') },
  { image: 'tones', params: threeTones('grid', 'pour', 'maze') },
  { image: 'cat', params: { layers: 2 }, bottom: { image: 'badge', params: twoTones('traces', 'traces-masked') } },
  { image: 'tones', params: { layers: 2, outline: 'contour', ...threeTones('traces', 'maze', 'via-rings') }, bottom: { image: 'badge', params: twoTones('via-field', 'traces') } },
  { image: 'cat', params: { layers: 2, outline: 'contour-bottom' }, bottom: { image: 'badge', params: twoTones('maze', 'pour') } },
  { image: 'tones', params: { layers: 2, outline: 'contour-union', ...threeTones('pour', 'traces', 'via-field') }, bottom: { image: 'badge', params: twoTones('traces', 'grid') } },
];
const SIZES = [70, 120];

// ---- clearance check -----------------------------------------------------------

function pointSeg(q, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}

function segSeg(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  // Proper crossing only; near-collinear pairs fall through to endpoint distances.
  if (cross(a, b, c) * cross(a, b, d) < -1e-9 && cross(c, d, a) * cross(c, d, b) < -1e-9) return 0;
  return Math.min(pointSeg(a, c, d), pointSeg(b, c, d), pointSeg(c, a, b), pointSeg(d, a, b));
}

// Copper items on one layer ('F' or 'B') as capsules (segment + radius): track segments,
// vias (they exist on both layers), zone edges. Pads are boxes. Returns the violations.
function checkClearance(board, clearance, side) {
  const onLayer = (o) => (o.layer ?? 'F.Cu')[0] === side;
  const layerTracks = board.tracks.filter(onLayer);
  const layerPads = board.pads.filter(onLayer);
  const eps = 2e-3; // integer rounding in Clipper (1 µm) on both sides
  const items = [];
  layerTracks.forEach((t, ti) => {
    const n = t.pts.length;
    for (let i = 0; i < (t.closed ? n : n - 1); i++) {
      items.push({ a: t.pts[i], b: t.pts[(i + 1) % n], r: t.width / 2, id: `t${ti}`, net: t.net, kind: 'track' });
    }
  });
  board.vias.forEach((v, vi) => items.push({ a: [v.x, v.y], b: [v.x, v.y], r: v.diameter / 2, id: `v${vi}`, kind: 'via' }));
  (board.zones ?? []).filter(onLayer).forEach((z, zi) =>
    z.polys.forEach((poly) => poly.forEach((a, i) => items.push({ a, b: poly[(i + 1) % poly.length], r: 0, id: `z${zi}`, kind: 'zone' }))),
  );

  // A track is connected to a via it ends at, or a pad its end lies in.
  const connected = new Set();
  layerTracks.forEach((t, ti) => {
    if (t.closed) return;
    for (const e of [t.pts[0], t.pts[t.pts.length - 1]]) {
      board.vias.forEach((v, vi) => {
        if (Math.hypot(e[0] - v.x, e[1] - v.y) < 1e-6) connected.add(`t${ti}|v${vi}`);
      });
      layerPads.forEach((pd, pi) => {
        if (Math.abs(e[0] - pd.x) <= pd.w / 2 && Math.abs(e[1] - pd.y) <= pd.h / 2) connected.add(`t${ti}|p${pi}`);
      });
    }
  });
  const isConnected = (x, y) => connected.has(`${x}|${y}`) || connected.has(`${y}|${x}`);

  // Spatial grid so only nearby pairs are measured.
  const cell = 2;
  const grid = new Map();
  const reach = clearance + 1.5;
  const box = (it) => [Math.min(it.a[0], it.b[0]) - it.r, Math.min(it.a[1], it.b[1]) - it.r, Math.max(it.a[0], it.b[0]) + it.r, Math.max(it.a[1], it.b[1]) + it.r];
  const cellsOf = ([x0, y0, x1, y1], pad) => {
    const keys = [];
    for (let i = Math.floor((x0 - pad) / cell); i <= Math.floor((x1 + pad) / cell); i++) {
      for (let j = Math.floor((y0 - pad) / cell); j <= Math.floor((y1 + pad) / cell); j++) keys.push(i * 1e6 + j);
    }
    return keys;
  };
  items.forEach((it, k) => {
    for (const key of cellsOf(box(it), 0)) {
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(k);
    }
  });

  const violations = [];
  items.forEach((A, k) => {
    const seen = new Set();
    for (const key of cellsOf(box(A), reach)) {
      for (const m of grid.get(key) ?? []) {
        if (m <= k || seen.has(m)) continue;
        seen.add(m);
        const B = items[m];
        if (A.id === B.id || isConnected(A.id, B.id) || (A.net && A.net === B.net)) continue;
        const gap = segSeg(A.a, A.b, B.a, B.b) - A.r - B.r;
        if (gap < clearance - eps) violations.push(`${side} ${A.kind}/${B.kind} gap ${gap.toFixed(3)} at ${A.a.map((v) => v.toFixed(2))}`);
      }
    }
  });

  // Pads against everything outside their own footprint (fine-pitch parts are tighter
  // than the art clearance by design, as on real boards).
  layerPads.forEach((pd, pi) => {
    const hole = board.components.find((c) => c.ref === pd.ref).hole;
    const inOwn = (q) => q[0] >= hole[0] && q[0] <= hole[2] && q[1] >= hole[1] && q[1] <= hole[3];
    for (const it of items) {
      if (isConnected(it.id, `p${pi}`) || (inOwn(it.a) && inOwn(it.b))) continue;
      let d = Infinity;
      for (let s = 0; s <= 20; s++) {
        const t = s / 20, x = it.a[0] + (it.b[0] - it.a[0]) * t, y = it.a[1] + (it.b[1] - it.a[1]) * t;
        d = Math.min(d, Math.hypot(Math.max(Math.abs(x - pd.x) - pd.w / 2, 0), Math.max(Math.abs(y - pd.y) - pd.h / 2, 0)));
      }
      if (d - it.r < clearance - eps) violations.push(`pad ${pd.ref}.${pd.num}/${it.kind} gap ${(d - it.r).toFixed(3)}`);
    }
  });
  return violations;
}

// Copper and silkscreen must stay on the board: every track point, via and zone vertex
// inside the outline.
function checkOutline(board) {
  const inside = (x, y) => {
    let c = false;
    for (const poly of board.outline) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
    }
    return c;
  };
  const bad = [];
  for (const t of board.tracks) for (const [x, y] of t.pts) if (!inside(x, y)) bad.push(`${t.layer} track off board at ${x.toFixed(2)},${y.toFixed(2)}`);
  for (const v of board.vias) if (!inside(v.x, v.y)) bad.push(`via off board at ${v.x.toFixed(2)},${v.y.toFixed(2)}`);
  for (const z of board.zones) for (const poly of z.polys) for (const [x, y] of poly) if (!inside(x, y)) bad.push(`${z.layer} zone off board`);
  for (const s of board.silk) {
    const pts = s.kind === 'line' ? s.pts : s.kind === 'dot' ? [[s.x, s.y]] : [];
    for (const [x, y] of pts) if (!inside(x, y)) bad.push(`${s.layer} silk off board at ${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return bad;
}

// ---- run -------------------------------------------------------------------------

let failed = 0;
const images = Object.fromEntries(Object.entries(IMAGES).map(([k, f]) => [k, source(f)]));
const pick = (o, keep) => Object.fromEntries(Object.entries(o).filter(([k]) => SIDE_KEYS.includes(k) === keep));
for (const size of SIZES) {
  for (const c of CASES) {
    const p = { ...DEFAULTS, ...c.params, artWidth: size };
    const sides = {
      top: pick(p, true),
      bottom: { ...pick(DEFAULTS, true), ...(c.bottom?.params ?? {}), artWidth: size * 0.9 },
    };
    const { board, ms } = generate({ top: images[c.image], bottom: c.bottom && images[c.bottom.image] }, pick(p, false), sides);
    const bad = [
      ...checkClearance(board, p.clearance, 'F'),
      ...(board.layers === 2 ? checkClearance(board, p.clearance, 'B') : []),
      ...checkOutline(board),
    ];
    const styleOf = (q) => (q.tones >= 3 ? [q.style1, q.style2, q.style3] : q.tones === 2 ? [q.style1, q.style2] : [q.style1]).join('+');
    const styles = c.bottom ? `top ${styleOf(p)} / bottom ${styleOf(sides.bottom)}` : p.tones >= 3 ? styleOf(p) : `${c.image} defaults`;
    const extra = Object.keys(c.params).filter((k) => !/^(tones|t\d|style\d|layers)$/.test(k)).map((k) => `${k}=${c.params[k]}`).join(' ');
    console.log(
      `${bad.length ? 'FAIL' : 'ok  '} ${String(size).padStart(3)} mm  ${board.layers}L ${(styles + ' ' + extra).padEnd(62)} ` +
        `${String(board.tracks.length).padStart(4)} tracks ${String(board.vias.length).padStart(5)} vias ${String(board.components.length).padStart(3)} parts  ${ms.toFixed(0)} ms` +
        (bad.length ? `\n      ${bad.length} violations, e.g. ${bad.slice(0, 3).join('; ')}` : ''),
    );
    if (bad.length) failed++;
  }
}
console.log(failed ? `\n${failed} board(s) with violations` : '\nAll boards keep clearance and stay inside their outline.');
process.exit(failed ? 1 : 0);
