// Headless regression check: generates one- and two-layer boards from synthetic images
// across board sizes, tone textures and outline modes, and verifies (a small DRC):
//  - copper on different nets keeps the clearance on each layer,
//  - every piece of copper has a net, and each net is one connected piece,
//  - everything stays inside the board outline, copper at least EDGE_CLEARANCE from it,
//  - a PNG's transparency outline keeps the image's sharp corners,
//  - the KiCad export parses and matches the board model,
//  - a batch ZIP comes back with every original file untouched and a model per image,
//  - sheets hold the right counts, keep pieces attached and check like any other board.
// Exits with code 1 if any board has a violation.
//
//   npm run check
import { generate } from '../src/gen/generate.js';
import { DEFAULTS, SIDE_KEYS, EDGE_CLEARANCE, SAME_NET_HOLE_GAP } from '../src/params.js';
import { kicadFiles } from '../src/export/kicad.js';
import { zip } from '../src/export/zip.js';
import { unzip } from '../src/export/unzip.js';
import { readBatch, outputFiles, parseCsv } from '../src/batch.js';
import { planSheets, buildSheet, placedOutline } from '../src/gen/sheet.js';
import { cutFiles } from '../src/export/cutfile.js';
import { fabricationFiles } from '../src/export/gerber.js';
import { mirrorBoard } from '../src/gen/mirror.js';
import { strokeText } from '../src/board/strokeFont.js';
import ClipperLib from 'clipper-lib';
import { islands, pointInPolys, toClip, fromClip, difference, offset as offsetPaths } from '../src/geom/clip.js';
import { colorSamples, pickColors, colorLabels, hexToRgb, rgbToLab } from '../src/image/color.js';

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
// `logo` is the cat on a PNG-style transparent background: an opaque card with square
// corners, a round hole and a slanted notch (see OPACITY).
const IMAGES = {
  badge: (x, y) => {
    const d = Math.hypot(x - 256, y - 192);
    if (d < 55 || (d > 125 && d < 175)) return 0.08;
    if (d < 175) return 0.5;
    return 0.97;
  },
  cat: (x, y) => (cat(x, y) ? 0.08 : 0.94),
  // A lit sphere and a soft glow: smooth gradients for the textures that follow shading.
  ramp: (x, y) => {
    const d = Math.hypot(x - 230, y - 190) / 150;
    if (d < 1) return 0.05 + 0.55 * Math.hypot(x - 180, y - 140) / 260;
    const g = Math.hypot(x - 230, y - 190) / 230;
    return g < 1 ? 0.6 + 0.37 * g : 0.97;
  },
  tones: (x, y) => {
    if (Math.hypot(x - 265, y - 200) < 38 || Math.hypot(x - 130, y - 140) < 28) return 0.08;
    if (cat(x, y)) return 0.5;
    if (Math.hypot(x - 256, y - 140) < 120) return 0.78;
    return 0.97;
  },
};

IMAGES.logo = IMAGES.cat;
// Colours of about the same brightness, which only colour mode can tell apart: a navy cat,
// a gold halo and teal ears and tail on white (RGB 0…255 instead of grey 0…1).
const PALETTE = { navy: [27, 38, 89], gold: [200, 150, 60], teal: [60, 150, 140] };
IMAGES.palette = (x, y) => {
  if (triangle(x, y, [98, 118], [94, 62], [128, 100]) || triangle(x, y, [140, 96], [170, 60], [172, 122]) || capsule(x, y, 380, 190, 440, 150, 10) || capsule(x, y, 440, 150, 425, 60, 10)) return PALETTE.teal;
  if (cat(x, y)) return PALETTE.navy;
  if (Math.hypot(x - 256, y - 170) < 150) return PALETTE.gold;
  return [250, 250, 250];
};
const CARD = [60, 40, 452, 344]; // the logo's opaque card, in pixel edges
const OPACITY = {
  logo: (x, y) =>
    x > CARD[0] && x < CARD[2] && y > CARD[1] && y < CARD[3] &&
    Math.hypot(x - 380, y - 110) > 35 && !triangle(x, y, [200, 345], [256, 280], [312, 345]),
};

// Pixels as the browser's rasterize() gives them: flattened onto white, plus `alpha`
// (anti-aliased, 4 × 4 samples per pixel) when the image has an opacity function.
function source(level, opaque) {
  const data = new Uint8ClampedArray(W * H * 4);
  const alpha = opaque ? new Uint8ClampedArray(W * H) : null;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let a = 1;
      if (opaque) {
        let n = 0;
        for (let s = 0; s < 16; s++) n += opaque(x + ((s % 4) + 0.5) / 4, y + (Math.floor(s / 4) + 0.5) / 4) ? 1 : 0;
        a = n / 16;
        alpha[y * W + x] = Math.round(a * 255);
      }
      const lv = level(x + 0.5, y + 0.5);
      const rgb = Array.isArray(lv) ? lv.map((c) => c / 255) : [lv, lv, lv];
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) data[i + c] = Math.round((a * rgb[c] + (1 - a)) * 255);
      data[i + 3] = 255;
    }
  }
  return { imageData: { data, width: W, height: H }, alpha, width: W, height: H };
}

// ---- cases ---------------------------------------------------------------------

const threeTones = (style1, style2, style3) => ({ tones: 3, t1: 0.3, t2: 0.65, t3: 0.88, style1, style2, style3 });
const twoTones = (style1, style2) => ({ tones: 2, t1: 0.3, t2: 0.65, style1, style2 });
const MANY_PARTS = [
  { footprint: 'QFN-32', count: 2 }, { footprint: 'TQFP-32', count: 1 }, { footprint: 'QFN-16', count: 2 },
  { footprint: 'SOIC-8', count: 2 }, { footprint: 'SOT-23', count: 2 }, { footprint: 'XTAL-3225', count: 1 },
  { footprint: 'R0603', count: 12 }, { footprint: 'C0603', count: 10 }, { footprint: 'R0805', count: 4 }, { footprint: 'C0805', count: 4 },
];
// `bottom` makes a two-layer board: its own image and side settings.
const CASES = [
  { image: 'cat', params: {} },
  { image: 'cat', params: { partList: MANY_PARTS, seed: 3 } },
  { image: 'cat', params: { parts: false } },
  { image: 'tones', params: threeTones('traces', 'traces-masked', 'silk-hatch') },
  { image: 'tones', params: threeTones('pour', 'traces', 'silk-dots') },
  { image: 'tones', params: threeTones('traces', 'grid', 'silk-contour') },
  { image: 'tones', params: threeTones('pour-masked', 'traces', 'bare') },
  { image: 'tones', params: threeTones('maze', 'via-rings', 'via-field') },
  { image: 'tones', params: threeTones('traces', 'maze', 'via-rings') },
  { image: 'tones', params: threeTones('grid', 'pour', 'maze') },
  // Via holes through an exposed pour: the vias are the pour's own copper (one net).
  { image: 'tones', params: threeTones('pour-vias', 'traces', 'silk-dots') },
  { image: 'ramp', params: { tones: 3, t1: 0.35, t2: 0.62, t3: 0.9, style1: 'traces', style2: 'pour-vias', style3: 'silk-hatch', pourViaSpacing: 0 } },
  { image: 'tones', params: { ...threeTones('pour-via-field', 'maze', 'pour-vias'), pourViaSpacing: 0 } },
  { image: 'tones', params: { ...threeTones('traces', 'pour-via-field', 'via-field'), pourViaSpacing: 1 } },
  { image: 'ramp', params: { tones: 3, t1: 0.35, t2: 0.62, t3: 0.9, style1: 'traces', style2: 'via-density', style3: 'silk-hatch', wMin1: 0.15, wMax1: 0.6, wMin3: 0.15, wMax3: 0.5 } },
  { image: 'ramp', params: { tones: 3, t1: 0.35, t2: 0.62, t3: 0.9, style1: 'maze', style2: 'silk-crosshatch', style3: 'silk-stipple', wMin1: 0.2, wMax1: 0.5 } },
  { image: 'ramp', params: { tones: 3, t1: 0.35, t2: 0.62, t3: 0.9, style1: 'traces-masked', style2: 'silk-iso', style3: 'silk-dots' } },
  { image: 'logo', params: { outline: 'alpha' } },
  // All ten tones: every texture family at once, thresholds evenly up the ramp.
  { image: 'ramp', params: { tones: 10, ...Object.fromEntries(['traces', 'silk-hatch', 'traces-masked', 'via-density', 'maze', 'silk-dots', 'grid', 'silk-stipple', 'pour-masked', 'silk-iso'].flatMap((style, k) => [[`style${k + 1}`, style], [`t${k + 1}`, Math.round(9 * (k + 1)) / 100]])) } },
  { image: 'palette', params: { toneMode: 'color', tones: 3, c1: '#1b2659', c2: '#3c968c', c3: '#c8963c', style1: 'traces', style2: 'maze', style3: 'pour-masked' } },
  { image: 'palette', params: { toneMode: 'color', tones: 2, c1: '#1b2659', c2: '#c8963c', colorTolerance: 25, style1: 'traces-masked', style2: 'grid' } },
  // A tone at the image's own angles (snap off) beside snapped ones: a border along the PNG's edge.
  { image: 'logo', params: { outline: 'alpha', tones: 2, t1: 0.3, t2: 0.97, style1: 'pour', snap1: false, style2: 'traces' } },
  // Free-angle shapes holding 0°/45°/90° tracks (snapTracks on by default), cut at the shape.
  { image: 'tones', params: { ...threeTones('traces', 'traces-masked', 'silk-contour'), snap1: false, snap2: false, snap3: false }, straight: true },
  { image: 'palette', params: { toneMode: 'color', tones: 3, c1: '#1b2659', c2: '#3c968c', c3: '#c8963c', style1: 'traces-masked', style2: 'pour', style3: 'traces', snap1: false, snap2: false, snap3: false }, straight: true },
  { image: 'tones', params: { ...threeTones('traces', 'maze', 'pour'), snap1: false, snap2: false, snap3: false, snapTracks1: false }, straight: false },
  { image: 'logo', params: { outline: 'alpha', inset: 1.5, tones: 2, t1: 0.3, t2: 0.97, style1: 'traces', style2: 'pour-masked' } },
  { image: 'logo', params: { outline: 'alpha', tones: 2, t1: 0.3, t2: 0.97, style1: 'traces', style2: 'traces-masked', snap1: false, snap2: false }, straight: true },
  // Snapped tones beside a free one give way to it and keep straight tracks along its edges.
  { image: 'tones', params: { ...threeTones('traces-masked', 'traces', 'traces'), snap2: false }, straight: true },
  { image: 'palette', params: { toneMode: 'color', tones: 3, c1: '#1b2659', c2: '#3c968c', c3: '#c8963c', style1: 'traces', style2: 'traces-masked', style3: 'traces', snap3: false }, straight: true },
  { image: 'cat', params: { layers: 2 }, bottom: { image: 'badge', params: twoTones('traces', 'traces-masked') } },
  { image: 'tones', params: { layers: 2, outline: 'contour', ...threeTones('traces', 'maze', 'via-rings') }, bottom: { image: 'badge', params: twoTones('via-field', 'traces') } },
  { image: 'cat', params: { layers: 2, outline: 'contour-bottom' }, bottom: { image: 'badge', params: twoTones('maze', 'pour') } },
  { image: 'tones', params: { layers: 2, outline: 'contour-union', ...threeTones('pour', 'traces', 'via-field') }, bottom: { image: 'badge', params: twoTones('traces', 'grid') } },
  { image: 'tones', params: { layers: 2, outline: 'contour-union', ...threeTones('pour-vias', 'traces', 'maze') }, bottom: { image: 'badge', params: twoTones('pour-vias', 'traces') } },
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
// vias (they exist on both layers), zone edges. Pads are boxes.
function copperItems(board, side) {
  const onLayer = (o) => (o.layer ?? 'F.Cu')[0] === side;
  const items = [];
  board.tracks.forEach((t, ti) => {
    if (!onLayer(t)) return;
    const n = t.pts.length;
    for (let i = 0; i < (t.closed ? n : n - 1); i++) {
      items.push({ a: t.pts[i], b: t.pts[(i + 1) % n], r: t.width / 2, id: `t${ti}`, net: t.net, kind: 'track' });
    }
  });
  board.vias.forEach((v, vi) => items.push({ a: [v.x, v.y], b: [v.x, v.y], r: v.diameter / 2, id: `v${vi}`, net: v.net, kind: 'via' }));
  // Fiducials (sheets): copper of their own, so they keep the clearance and the edge clearance too.
  if (side === 'F') (board.fiducials ?? []).forEach((fd, k) => items.push({ a: [fd.x, fd.y], b: [fd.x, fd.y], r: fd.diameter / 2, id: `f${k}`, net: `FID${k + 1}`, kind: 'fiducial' }));
  board.zones.forEach((z, zi) => {
    if (!onLayer(z)) return;
    z.polys.forEach((poly) => poly.forEach((a, i) => items.push({ a, b: poly[(i + 1) % poly.length], r: 0, id: `z${zi}`, net: z.net, kind: 'zone' })));
  });
  const pads = board.pads.map((pd, pi) => ({ ...pd, id: `p${pi}` })).filter(onLayer);
  return { items, pads };
}

// Vias whose centre is inside a zone on this side, as [via index, zone index]: inside the copper,
// not near its edge, so the capsule tests above never see them.
function viasInZones(board, side) {
  const out = [];
  board.zones.forEach((z, zi) => {
    if ((z.layer ?? 'F.Cu')[0] !== side) return;
    board.vias.forEach((v, vi) => pointInPolys(v.x, v.y, z.polys) && out.push([vi, zi]));
  });
  return out;
}

// Calls visit(A, B, gap) for every pair of items whose copper comes within `reach`.
function nearPairs(items, reach, visit) {
  const cell = 2;
  const grid = new Map();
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
  items.forEach((A, k) => {
    const seen = new Set();
    for (const key of cellsOf(box(A), reach)) {
      for (const m of grid.get(key) ?? []) {
        if (m <= k || seen.has(m)) continue;
        seen.add(m);
        const B = items[m];
        if (A.id !== B.id) visit(A, B, segSeg(A.a, A.b, B.a, B.b) - A.r - B.r);
      }
    }
  });
}

const padDist = (pd, it) => {
  let d = Infinity;
  for (let s = 0; s <= 20; s++) {
    const t = s / 20, x = it.a[0] + (it.b[0] - it.a[0]) * t, y = it.a[1] + (it.b[1] - it.a[1]) * t;
    d = Math.min(d, Math.hypot(Math.max(Math.abs(x - pd.x) - pd.w / 2, 0), Math.max(Math.abs(y - pd.y) - pd.h / 2, 0)));
  }
  return d - it.r;
};

const eps = 2e-3; // integer rounding in Clipper (1 µm) on both sides

// Copper on different nets keeps the clearance (same net may touch). Pads are checked
// against everything outside their own footprint (fine-pitch parts are tighter than the
// art clearance by design, as on real boards).
function checkClearance(board, clearance, side) {
  const { items, pads } = copperItems(board, side);
  const violations = [];
  nearPairs(items, clearance + 1.5, (A, B, gap) => {
    if (A.net === B.net) return;
    if (gap < clearance - eps) violations.push(`${side} ${A.kind}/${B.kind} gap ${gap.toFixed(3)} at ${A.a.map((v) => v.toFixed(2))}`);
  });
  // A via in a copper area is that copper: it must be its net.
  for (const [vi, zi] of viasInZones(board, side)) {
    if (board.vias[vi].net !== board.zones[zi].net) violations.push(`${side} via inside a zone of another net at ${board.vias[vi].x.toFixed(2)},${board.vias[vi].y.toFixed(2)}`);
  }
  // Unplated holes (mouse bites): no copper within the clearance of their edge.
  for (const h of board.holes ?? []) {
    for (const it of items) {
      const d = pointSeg([h.x, h.y], it.a, it.b) - h.drill / 2 - it.r;
      if (d < clearance - eps) violations.push(`${side} hole/${it.kind} gap ${d.toFixed(3)} at ${h.x.toFixed(2)},${h.y.toFixed(2)}`);
    }
    for (const pd of pads) {
      if (padDist(pd, { a: [h.x, h.y], b: [h.x, h.y], r: h.drill / 2 }) < clearance - eps) violations.push(`hole/pad ${pd.ref}.${pd.num} too close`);
    }
  }
  for (const pd of pads) {
    const hole = board.components.find((c) => c.ref === pd.ref).hole;
    const inOwn = (q) => q[0] >= hole[0] && q[0] <= hole[2] && q[1] >= hole[1] && q[1] <= hole[3];
    for (const it of items) {
      if (it.net === pd.net || (inOwn(it.a) && inOwn(it.b))) continue;
      const d = padDist(pd, it);
      if (d < clearance - eps) violations.push(`pad ${pd.ref}.${pd.num}/${it.kind} gap ${d.toFixed(3)}`);
    }
  }
  return violations;
}

// Drilled holes keep the fab's hole-to-hole distance (JLCPCB): 0.5 mm of board between vias of
// different nets, SAME_NET_HOLE_GAP between vias of one net (the holes in a pour-vias area).
function checkHoles(board) {
  const bad = [];
  const cell = 2;
  const grid = new Map();
  board.vias.forEach((v, i) => {
    const k = Math.floor(v.x / cell) * 1e6 + Math.floor(v.y / cell);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  board.vias.forEach((a, i) => {
    const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of grid.get((cx + dx) * 1e6 + cy + dy) ?? []) {
        if (j <= i) continue;
        const b = board.vias[j];
        const gap = Math.hypot(a.x - b.x, a.y - b.y) - (a.drill + b.drill) / 2;
        const need = a.net === b.net ? SAME_NET_HOLE_GAP : 0.5;
        if (gap < need - eps) bad.push(`holes ${gap.toFixed(3)} mm apart at ${a.x.toFixed(2)},${a.y.toFixed(2)} (${a.net === b.net ? 'same net' : 'different nets'})`);
      }
    }
  });
  return bad;
}

// Every track, via, pad and zone has a net, and the copper of each net is one connected
// piece (what KiCad reports as unconnected items otherwise). Vias join the two layers.
function checkNets(board) {
  const bad = [];
  const all = [...board.tracks, ...board.vias, ...board.pads, ...board.zones];
  if (all.some((o) => !o.net)) bad.push(`${all.filter((o) => !o.net).length} copper items without a net`);
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    while (parent.get(x) !== x) x = parent.get(x);
    return x;
  };
  const join = (a, b) => parent.set(find(a), find(b));
  const netOf = new Map();
  for (const side of board.layers === 2 ? ['F', 'B'] : ['F', 'B']) {
    const { items, pads } = copperItems(board, side);
    for (const it of items) netOf.set(it.id, it.net);
    for (const pd of pads) netOf.set(pd.id, pd.net);
    nearPairs(items, 0.01, (A, B, gap) => A.net === B.net && gap <= eps && join(A.id, B.id));
    for (const pd of pads) for (const it of items) if (it.net === pd.net && padDist(pd, it) <= eps) join(it.id, pd.id);
    for (const [vi, zi] of viasInZones(board, side)) if (board.vias[vi].net === board.zones[zi].net) join(`v${vi}`, `z${zi}`);
  }
  const pieces = new Map();
  for (const [id, net] of netOf) {
    if (!pieces.has(net)) pieces.set(net, new Set());
    pieces.get(net).add(find(id));
  }
  for (const [net, roots] of pieces) if (roots.size > 1) bad.push(`net ${net} is ${roots.size} separate pieces`);
  if (new Set(board.nets).size !== board.nets.length) bad.push('duplicate net names');
  return bad;
}

// ---- KiCad export ------------------------------------------------------------------

function parseSexpr(text) {
  const stack = [[]];
  const re = /\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))/gy;
  let m;
  while (re.lastIndex < text.length && (m = re.exec(text))) {
    if (m[1]) stack.push([]);
    else if (m[2]) {
      const list = stack.pop();
      if (!stack.length) throw new Error('unbalanced )');
      stack[stack.length - 1].push(list);
    } else if (m[3] !== undefined) stack[stack.length - 1].push({ s: m[3].replace(/\\(.)/g, '$1') });
    else if (m[4] !== undefined) stack[stack.length - 1].push(m[4]);
    if (!text.slice(re.lastIndex).trim()) break;
  }
  if (stack.length !== 1) throw new Error('unbalanced (');
  return stack[0];
}

const child = (node, tag) => node.find((c) => Array.isArray(c) && c[0] === tag);
const children = (node, tag) => node.filter((c) => Array.isArray(c) && c[0] === tag);

// The KiCad files parse, nets are declared once and every copper item refers to one,
// the counts match the model, and footprint pads land on the model's pads when placed
// the way KiCad does (angle counter-clockwise on screen, Y down).
function checkKicad(board) {
  const bad = [];
  const files = kicadFiles(board, 'check');
  let root;
  try {
    [root] = parseSexpr(files['check.kicad_pcb']);
    parseSexpr(files['check.kicad_dru']);
    JSON.parse(files['check.kicad_pro']);
  } catch (err) {
    return [`KiCad files don't parse: ${err.message}`];
  }
  if (root[0] !== 'kicad_pcb') bad.push('not a kicad_pcb');
  const nets = new Map(children(root, 'net').map((n) => [+n[1], n[2].s]));
  if (nets.size !== board.nets.length + 1) bad.push(`${nets.size - 1} nets declared, model has ${board.nets.length}`);
  const netOk = (node) => {
    const n = child(node, 'net');
    return n && +n[1] > 0 && nets.has(+n[1]);
  };
  const segs = children(root, 'segment'), vias = children(root, 'via'), zones = children(root, 'zone'), fps = children(root, 'footprint');
  const expectSegs = board.tracks.reduce((s, t) => {
    let k = 0;
    for (let i = 0; i < (t.closed ? t.pts.length : t.pts.length - 1); i++) {
      const a = t.pts[i], b = t.pts[(i + 1) % t.pts.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) k++;
    }
    return s + k;
  }, 0);
  if (segs.length !== expectSegs) bad.push(`${segs.length} segments, expected ${expectSegs}`);
  if (vias.length !== board.vias.length) bad.push(`${vias.length} vias, expected ${board.vias.length}`);
  if (zones.length !== board.zones.length) bad.push(`${zones.length} zones, expected ${board.zones.length}`);
  const biteGroups = new Set((board.holes ?? []).map((h) => h.group)).size;
  const fids = (board.fiducials ?? []).length;
  if (fps.length !== board.components.length + biteGroups + fids) bad.push(`${fps.length} footprints, expected ${board.components.length} + ${biteGroups} hole sets + ${fids} fiducials`);
  const fidPads = fps.filter((fp) => child(fp, 'property')?.[2]?.s === 'Fiducial' || fp[1].s === 'PCB_Art:Fiducial').flatMap((fp) => children(fp, 'pad'));
  if (fidPads.length !== fids || fidPads.some((pad) => !child(pad, 'solder_mask_margin'))) bad.push(`${fidPads.length} fiducial pads with their mask margin, expected ${fids}`);
  const npth = fps.flatMap((fp) => children(fp, 'pad').filter((pad) => pad[2] === 'np_thru_hole')).length;
  if (npth !== (board.holes ?? []).length) bad.push(`${npth} unplated holes, expected ${(board.holes ?? []).length}`);
  const noNet = [...segs, ...vias, ...zones].filter((n) => !netOk(n)).length;
  if (noNet) bad.push(`${noNet} copper items with a missing or unknown net`);

  const ORIGIN = 10;
  const modelPads = new Map(board.pads.map((pd) => [`${pd.ref}/${pd.num}`, pd]));
  for (const fp of fps) {
    const at = child(fp, 'at');
    const [fx, fy, A] = [+at[1] - ORIGIN, +at[2] - ORIGIN, +(at[3] ?? 0)];
    const ref = children(fp, 'property').find((p) => p[1].s === 'Reference')[2].s;
    if (fp[1].s === 'PCB_Art:Fiducial') continue; // no net, no model pad: checked above
    const rad = (A * Math.PI) / 180;
    for (const pad of children(fp, 'pad')) {
      if (pad[2] === 'np_thru_hole') continue;
      if (!netOk(pad)) bad.push(`${ref} pad ${pad[1].s} has no net`);
      const pat = child(pad, 'at');
      const [lx, ly] = [+pat[1], +pat[2]];
      const x = fx + lx * Math.cos(rad) + ly * Math.sin(rad);
      const y = fy - lx * Math.sin(rad) + ly * Math.cos(rad);
      const pd = modelPads.get(`${ref}/${pad[1].s}`);
      if (!pd || Math.hypot(x - pd.x, y - pd.y) > 1e-4) bad.push(`${ref} pad ${pad[1].s} lands at ${x.toFixed(3)},${y.toFixed(3)}, model has ${pd?.x.toFixed(3)},${pd?.y.toFixed(3)}`);
      else if (nets.get(+child(pad, 'net')[1]) !== pd.net) bad.push(`${ref} pad ${pad[1].s} net differs from the model`);
    }
  }
  return bad;
}

// Copper and silkscreen must stay on the board: every track point, via and zone vertex
// inside the outline.
// Every track segment at 0°, 45° or 90°. Segments under 0.2 mm are skipped: mitred offsets in
// whole µm leave a few short ones a degree or two off on any board. So is anything within
// 10 mm of a shaped outline: the outline isn't snapped and rings keep its angles there, as on
// a snapped board (rings round the logo's cut-out reach 6 mm out at 120 mm on both).
function checkStraight(board) {
  const angle = (dx, dy) => ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 180;
  const edges = board.outline.flatMap((poly) => poly.map((a, i) => [a, poly[(i + 1) % poly.length]]));
  const distance = ([x, y], [a, b]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
  };
  const shaped = board.outline.length > 1 || board.outline[0].length > 4;
  const alongOutline = (p, q) => shaped && edges.some((e) => distance([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], e) < 10);
  for (const t of board.tracks) {
    for (let i = 1; i < t.pts.length; i++) {
      const dx = t.pts[i][0] - t.pts[i - 1][0], dy = t.pts[i][1] - t.pts[i - 1][1];
      if (Math.hypot(dx, dy) < 0.2) continue;
      const deg = angle(dx, dy) % 45;
      if (Math.min(deg, 45 - deg) > 1 && !alongOutline(t.pts[i - 1], t.pts[i])) return [`track at ${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1)}° near ${t.pts[i].map((v) => v.toFixed(2))}`];
    }
  }
  return [];
}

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

// Copper keeps EDGE_CLEARANCE from every outline edge (cut-outs included).
function checkEdge(board) {
  const edges = board.outline.flatMap((poly) => poly.map((a, i) => ({ a, b: poly[(i + 1) % poly.length], r: 0 })));
  const reach = EDGE_CLEARANCE + 1;
  const near = (it) => edges.filter((e) =>
    Math.max(e.a[0], e.b[0]) > Math.min(it.a[0], it.b[0]) - reach && Math.min(e.a[0], e.b[0]) < Math.max(it.a[0], it.b[0]) + reach &&
    Math.max(e.a[1], e.b[1]) > Math.min(it.a[1], it.b[1]) - reach && Math.min(e.a[1], e.b[1]) < Math.max(it.a[1], it.b[1]) + reach);
  const bad = [];
  for (const side of board.layers === 2 ? ['F', 'B'] : ['F']) {
    const { items, pads } = copperItems(board, side);
    for (const it of items) {
      for (const e of near(it)) {
        const d = segSeg(it.a, it.b, e.a, e.b) - it.r;
        if (d < EDGE_CLEARANCE - eps) bad.push(`${side} ${it.kind} ${d.toFixed(3)} mm from the edge at ${it.a.map((v) => v.toFixed(2))}`);
      }
    }
    for (const pd of pads) {
      for (const e of edges) {
        const d = padDist(pd, e);
        if (d < EDGE_CLEARANCE - eps) bad.push(`pad ${pd.ref}.${pd.num} ${d.toFixed(3)} mm from the edge`);
      }
    }
  }
  return bad;
}

// A transparency outline keeps the opaque card's square corners: an outline vertex sits on
// each (within Clipper's rounding).
function checkCorners(board, mmPerPx) {
  const [x0, y0, x1, y1] = CARD.map((v) => v * mmPerPx);
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => [x + board.offset.x, y + board.offset.y]);
  const verts = board.outline.flat();
  return corners
    .filter(([x, y]) => !verts.some((q) => Math.hypot(q[0] - x, q[1] - y) < 0.005))
    .map(([x, y]) => `outline corner ${x.toFixed(2)},${y.toFixed(2)} is not sharp`);
}

// ---- batch ZIP -----------------------------------------------------------------

async function checkBatch() {
  const bad = [];
  const expect = (ok, what) => ok || bad.push(what);
  const bytes = (...v) => Uint8Array.from(v);
  const csv = '﻿"id","file","piece","width cm"\r\n"B-1","B-1__x6+6flip.png","Wall, ""left""","16.4"\r\n"A-2","A-2__x6.png","Floor","2.5"\r\n"C","gone.png","","1"\r\n';
  const input = {
    'A-2__x6.png': bytes(1, 2, 3),
    'B-1__x6+6flip.png': bytes(4, 5),
    'extra.png': bytes(6),
    'dimensions.csv': '"size","cm"\n"whole","30"\n', // a table that lists no files comes first
    'parts.csv': csv,
    'README.txt': 'read me',
    '.DS_Store': bytes(0),
    '__MACOSX/._A-2__x6.png': bytes(0),
    'A-2__x6.glb': bytes(9), // from an earlier run
  };
  const batch = await readBatch(zip(input).buffer);
  expect(batch.panels.map((p) => p.file).join() === 'B-1__x6+6flip.png,A-2__x6.png,extra.png', `panel order ${batch.panels.map((p) => p.file)}`);
  const [b1, a2, extra] = batch.panels;
  expect(b1.id === 'B-1' && b1.piece === 'Wall, "left"' && b1.widthMm === 164, `CSV row ${JSON.stringify([b1.id, b1.piece, b1.widthMm])}`);
  expect(b1.asIs === 6 && b1.flipped === 6 && a2.asIs === 6 && a2.flipped === 0 && extra.asIs === 1 && extra.flipped === 0, 'copies from the name');
  expect(extra.id === 'extra' && extra.widthMm === null, 'an image the CSV does not list');
  expect(batch.missing.join() === 'gone.png', `missing ${batch.missing}`);
  expect(!batch.entries.some((e) => /DS_Store|__MACOSX/.test(e.name)), 'junk files kept');

  const models = new Map([[b1.path, bytes(7)], [a2.path, bytes(8)]]);
  const out = await unzip(zip(outputFiles(batch.entries, models)).buffer);
  const got = Object.fromEntries(out.map((e) => [e.name, e.bytes]));
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);
  const enc = new TextEncoder();
  for (const name of ['A-2__x6.png', 'B-1__x6+6flip.png', 'extra.png', 'dimensions.csv', 'parts.csv', 'README.txt']) {
    const want = typeof input[name] === 'string' ? enc.encode(input[name]) : input[name];
    expect(same(got[name], want), `${name} changed in the result`);
  }
  expect(same(got['B-1__x6+6flip.glb'], bytes(7)), 'model named after its image');
  expect(same(got['A-2__x6.glb'], bytes(8)), 'an old model is replaced');
  expect(out.length === 8, `${out.length} files in the result`);
  expect(parseCsv('a,"b\nc"\n\n1,2').length === 2, 'CSV with a line break in a cell');
  await readBatch(zip({ 'a.txt': 'no images' }).buffer).then(() => bad.push('a ZIP without images was accepted'), () => {});
  return bad;
}

// ---- sheets --------------------------------------------------------------------

// Pieces stay apart, on the sheet, attached; the counts come out right; and the sheet is
// a board like any other (clearance, nets, edge, KiCad).
function checkSheets(images) {
  const bad = [];
  const pieces = [
    ['logo', { outline: 'alpha', artWidth: 60 }, 3],
    ['badge', { outline: 'contour', artWidth: 50 }, 7],
    ['cat', { parts: false, artWidth: 40 }, 1],
  ];
  const boardOf = (source, params) => {
    const p = { ...DEFAULTS, ...params };
    return generate({ top: source }, pick(p, false), { top: pick(p, true), bottom: pick(DEFAULTS, true) }).board;
  };
  const items = pieces.map(([image, params, need], n) => ({ key: String(n), board: boardOf(images[image], params), need }));
  // The logo's flipped version, made from the mirrored image as the app does: its twin.
  const twin = { key: 'logo flipped', board: boardOf(mirrored(images.logo), pieces[0][1]), need: 3 };
  items[0].twin = twin;
  items.push(twin);
  const thin = { key: 'thin', need: 5, board: { ...items[0].board, width: 40, height: 1 } }; // left out, not squeezed in
  // The frame is wider at the sides than at the top and bottom.
  const options = { width: 200, height: 150, gap: 1.6, web: 2, rimX: 6, rimY: 4, prints: 2, trim: true, pairs: true, biteOffset: 0.5 };
  const space = 2 * options.gap + options.web; // milled gap, frame web, milled gap
  const plan = planSheets([...items, thin], options);
  if (plan.thin.length !== 1) bad.push(`${plan.thin.length} thin pieces reported`);
  if (plan.unfit.length) bad.push(`${plan.unfit.length} did not fit`);
  for (const item of items) {
    const on = plan.sheets.flatMap((s) => s.placements).filter((p) => p.item === item).length;
    if (on !== Math.ceil(item.need / options.prints)) bad.push(`${on} copies of a piece needing ${item.need}`);
  }
  // Twins lie side by side as mirror images: same row, turned the other way, a frame web apart.
  const all = plan.sheets.flatMap((s, n) => s.placements.map((p) => ({ ...p, sheet: n })));
  const width = (p) => (p.rot % 180 ? p.item.board.height : p.item.board.width);
  const beside = all.filter((a) => a.item === items[0]).filter((a) => all.some((b) => b.item === twin && b.sheet === a.sheet && b.rot === (360 - a.rot) % 360 && Math.abs(b.y - a.y) < 1e-6 && (Math.abs(b.x - (a.x + width(a) + space)) < 1e-6 || Math.abs(a.x - (b.x + width(b) + space)) < 1e-6)));
  if (beside.length !== Math.ceil(3 / options.prints)) bad.push(`${beside.length} logo pieces beside their mirror twin`);
  for (const [s, { placements, width, height }] of plan.sheets.entries()) {
    const board = buildSheet(placements, { width, height, gap: options.gap, rimX: options.rimX, rimY: options.rimY, mouseBites: true, biteOffset: options.biteOffset, fiducials: s === 0 }, `sheet ${s + 1}`);
    // Fiducials (asked for on the first sheet): three, on the frame.
    const fids = board.fiducials;
    if (fids.length !== (s === 0 ? 3 : 0)) bad.push(`sheet ${s + 1}: ${fids.length} fiducials`);
    for (const fd of fids) if (!pointInPolys(fd.x, fd.y, board.outline)) bad.push(`sheet ${s + 1}: fiducial off the frame at ${fd.x},${fd.y}`);
    if (fids.length && board.maskOpenings.filter((o) => o.kind === 'circle' && o.diameter === fids[0].opening).length < fids.length) bad.push(`sheet ${s + 1}: fiducials without mask openings`);
    // Mouse bites sit off the pieces: no hole comes nearer a piece than biteOffset, less the
    // 0.15 mm a side may bow under a tab.
    const shapes = placements.map(placedOutline);
    for (const h of board.holes) {
      const near = Math.min(...shapes.flat().flatMap((poly) => poly.map((q, i) => pointSeg([h.x, h.y], q, poly[(i + 1) % poly.length]))));
      if (near - h.drill / 2 < options.biteOffset - 0.16) { bad.push(`sheet ${s + 1}: mouse bite ${h.group} ${(near - h.drill / 2).toFixed(2)} mm from a piece`); break; }
    }
    // Every piece hangs from the frame by at least two mouse-bite tabs, five holes each.
    placements.forEach((_, n) => {
      const sets = new Set(board.holes.filter((h) => h.group.startsWith(`MB${n + 1}_`)).map((h) => h.group));
      if (sets.size < 2) bad.push(`sheet ${s + 1} piece ${n + 1} has ${sets.size} mouse-bite tabs`);
    });
    if (board.holes.length !== new Set(board.holes.map((h) => h.group)).size * 5) bad.push(`sheet ${s + 1}: mouse-bite sets without 5 holes`);
    if (width > options.width || height > options.height) bad.push(`sheet ${s + 1} is ${width} × ${height}`);
    if (board.loose.length) bad.push(`sheet ${s + 1}: ${board.loose.length} pieces loose`);
    // Every piece in a window of its own: the frame web between two pieces was milled away
    // once (a 2 mm web taken for a sliver).
    if (board.stats.windows !== placements.length) bad.push(`sheet ${s + 1}: ${board.stats.windows} frame windows for ${placements.length} pieces`);
    // Geometry, not the tab bookkeeping: everything has to be one piece of board.
    if (islands(board.outline).length !== 1) bad.push(`sheet ${s + 1} falls apart into ${islands(board.outline).length} pieces`);
    bad.push(...checkClearance(board, DEFAULTS.clearance, 'F'), ...checkNets(board), ...checkOutline(board), ...checkEdge(board), ...checkKicad(board));
    const [x0, y0] = [Math.min(...board.outline.flat().map((q) => q[0])), Math.min(...board.outline.flat().map((q) => q[1]))];
    if (Math.abs(x0) > 1e-6 || Math.abs(y0) > 1e-6) bad.push(`sheet ${s + 1} doesn't start at the corner`);
    const outlines = placements.map((p, n) => {
      const c = p.rot % 180 ? [p.item.board.height, p.item.board.width] : [p.item.board.width, p.item.board.height];
      return { n, box: [p.x, p.y, p.x + c[0], p.y + c[1]] };
    });
    for (const a of outlines) {
      const [ex, ey] = [options.rimX + options.gap, options.rimY + options.gap];
      if (a.box[0] < ex - 1e-6 || a.box[1] < ey - 1e-6 || a.box[2] > width - ex + 1e-6 || a.box[3] > height - ey + 1e-6) bad.push(`sheet ${s + 1} piece ${a.n} is in the frame`);
    }
    // Trimmed to the pieces plus frame and gap on each axis.
    {
      const far = (axis) => Math.max(...outlines.map((o) => o.box[axis + 2]));
      if (width !== Math.ceil(far(0) + options.rimX + options.gap) || height !== Math.ceil(far(1) + options.rimY + options.gap)) bad.push(`sheet ${s + 1} is ${width} × ${height}, not trimmed to its frame`);
    }
  }
  // Half the sides: fewer tabs, still at least one per piece, and the sheet still one piece.
  {
    const [{ placements, width, height }] = plan.sheets;
    const tabSets = (board, n) => new Set(board.holes.filter((h) => h.group.startsWith(`MB${n + 1}_`)).map((h) => h.group)).size;
    const build = (tabs) => buildSheet(placements, { width, height, gap: options.gap, rimX: options.rimX, rimY: options.rimY, mouseBites: true, biteOffset: options.biteOffset, tabs }, 'half');
    const all = build('sides'), half = build('half');
    if (half.holes.length >= all.holes.length) bad.push(`half the sides: ${half.holes.length / 5} tabs, one per side: ${all.holes.length / 5}`);
    placements.forEach((_, n) => {
      if (tabSets(half, n) < 1 || tabSets(half, n) > tabSets(all, n)) bad.push(`half the sides: piece ${n + 1} has ${tabSets(half, n)} tabs (${tabSets(all, n)} with one per side)`);
    });
    if (islands(half.outline).length !== 1 || half.loose.length) bad.push('half the sides: the sheet falls apart');
    bad.push(...[...checkClearance(half, DEFAULTS.clearance, 'F'), ...checkNets(half), ...checkEdge(half)].map((m) => `half the sides: ${m}`));
  }
  bad.push(...checkUncut(items, options));
  bad.push(...checkTabbedUncut(items, options));
  return { bad, sheets: plan.sheets.length, pieces: plan.pieces };
}

// An uncut sheet: one rectangle, pieces `spacing` apart, pin holes and fiducials on the rim, and
// a cut file holding every piece's outline.
function checkUncut(items, base) {
  // Sides wider than top and bottom (fiducials move down the sides beside the pin holes) and the
  // other way round (they move along the top and bottom).
  return [checkUncutWith(items, { ...base, rimX: 7, rimY: 4 }, true), checkUncutWith(items, { ...base, rimX: 4.5, rimY: 7 }, false)].flat();
}

function checkUncutWith(items, base, allVariants) {
  const bad = [];
  const spacing = 3;
  const options = { ...base, gap: spacing / 2, web: 0 };
  const plan = planSheets(items, options);
  for (const item of items) {
    const on = plan.sheets.flatMap((s) => s.placements).filter((p) => p.item === item).length;
    if (on !== Math.ceil(item.need / options.prints)) bad.push(`uncut: ${on} copies of a piece needing ${item.need}`);
  }
  // Default marks; four corners with LPKF-style 1.5 mm pin holes and bigger fiducials; and marks
  // too big for the frame, which are left out and reported.
  const variants = [
    { name: '', marks: {}, pins: 3, fids: 3, drill: 3 },
    { name: ' (4 corners)', marks: { corners: 4, inset: 3, pinDrill: 1.5, fidDiameter: 1.2, fidOpening: 2.6, fidStep: 4 }, pins: 4, fids: 4, drill: 1.5 },
    { name: ' (marks too big)', marks: { pinDrill: 6, fidDiameter: 3, inset: 1 }, pins: 0, fids: 0, problems: 2 },
  ];
  for (const [s, { placements, width, height }] of plan.sheets.entries()) for (const v of s || !allVariants ? variants.slice(0, 1) : variants) {
    const tag = `uncut sheet ${s + 1}${v.name} (frame ${options.rimX} / ${options.rimY})`;
    const board = buildSheet(placements, { width, height, rimX: options.rimX, rimY: options.rimY, cutting: 'self', mouseBites: false, bit: 2, pins: true, fiducials: true, marks: v.marks }, tag);
    const [rect] = board.outline;
    if (board.outline.length !== 1 || rect.length !== 4 || rect.some(([x, y]) => (x !== 0 && x !== width) || (y !== 0 && y !== height))) bad.push(`${tag}: outline isn't the plain sheet`);
    if (board.holes.length !== v.pins || board.holes.some((h) => h.drill !== v.drill || !h.group.startsWith('PIN'))) bad.push(`${tag}: ${board.holes.length} holes, expected ${v.pins} pin holes`);
    if (board.fiducials.length !== v.fids) bad.push(`${tag}: ${board.fiducials.length} fiducials`);
    if (board.markProblems.length !== (v.problems ?? 0)) bad.push(`${tag}: ${board.markProblems.length} mark problems reported`);
    // Marks keep to the rim (the side rails or the top and bottom ones), inside the sheet's edge.
    for (const mk of [...board.holes, ...board.fiducials]) {
      const r = (mk.drill ?? mk.diameter) / 2;
      const dx = Math.min(mk.x, width - mk.x), dy = Math.min(mk.y, height - mk.y);
      if (Math.min(dx, dy) - r < 0.3 - 1e-6 || (dx + r > options.rimX + 1e-6 && dy + r > options.rimY + 1e-6)) bad.push(`${tag}: mark at ${mk.x.toFixed(2)},${mk.y.toFixed(2)} leaves the rim`);
    }
    // Beside a pin hole, a fiducial moves along the wider rail.
    if (board.fiducials.length && board.holes.length) {
      const [f, h] = [board.fiducials[0], board.holes[0]];
      if ((options.rimY >= options.rimX) !== (Math.abs(f.y - h.y) < 1e-9)) bad.push(`${tag}: fiducials beside the pins on the narrow rail`);
    }
    // The sheet name doesn't sit on any mark.
    const label = board.silk.find((t) => t.text === tag);
    if (label) {
      for (const mk of [...board.holes, ...board.fiducials]) {
        const r = (mk.opening ?? mk.drill ?? mk.diameter) / 2;
        const xs = strokeText(label.text, label.x, label.y, label.size, label.anchor).flat().map((q) => q[0]);
        if (mk.y - r < label.y + 0.2 && mk.y + r > label.y - label.size - 0.2 && mk.x + r > Math.min(...xs) - 0.2 && mk.x - r < Math.max(...xs) + 0.2) bad.push(`${tag}: the sheet name sits on the mark at ${mk.x.toFixed(2)},${mk.y.toFixed(2)}`);
      }
    }
    const shapes = placements.map(placedOutline);
    if (board.cuts.length !== shapes.flat().length) bad.push(`${tag}: ${board.cuts.length} cut lines for ${shapes.flat().length} outlines`);
    // Pieces keep `spacing` from each other (the router's bit) and rim + spacing / 2 from the edge.
    const boxes = shapes.map((polys) => {
      const q = polys.flat();
      return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))];
    });
    boxes.forEach((b, n) => {
      const [ex, ey] = [options.rimX + spacing / 2, options.rimY + spacing / 2];
      if (b[0] < ex - 1e-6 || b[1] < ey - 1e-6 || b[2] > width - ex + 1e-6 || b[3] > height - ey + 1e-6) bad.push(`${tag}: piece ${n + 1} is in the rim`);
    });
    let closest = Infinity;
    for (let a = 0; a < shapes.length; a++) {
      for (let b = a + 1; b < shapes.length; b++) {
        const [A, B] = [boxes[a], boxes[b]];
        if (A[0] > B[2] + spacing || B[0] > A[2] + spacing || A[1] > B[3] + spacing || B[1] > A[3] + spacing) continue;
        const segsOf = (polys) => polys.flatMap((poly) => poly.map((q, i) => [q, poly[(i + 1) % poly.length]]));
        const sb = segsOf(shapes[b]);
        for (const poly of shapes[a]) for (const q of poly) for (const [u, v] of sb) closest = Math.min(closest, pointSeg(q, u, v));
      }
    }
    if (closest < spacing - 0.05) bad.push(`${tag}: pieces only ${closest.toFixed(2)} mm apart`);
    bad.push(...[...checkClearance(board, DEFAULTS.clearance, 'F'), ...checkNets(board), ...checkOutline(board), ...checkEdge(board), ...checkKicad(board)].map((m) => `${tag}: ${m}`));
    // The cut file: a polyline per cut line plus the sheet, a circle per pin hole and fiducial.
    const files = cutFiles(board, 'check');
    const dxf = files['check-cut.dxf'].split('\r\n');
    const count = (what) => dxf.filter((l, i) => l === what && dxf[i - 1] === '0').length;
    if (board.cutLines.length !== board.cuts.length || board.cutLines.some((l) => !l.closed)) bad.push(`${tag}: cut lines aren't the closed outlines`);
    // The bit's route goes round every piece and its sweep stays off the next piece.
    if (board.route.length !== board.cuts.length || board.route.some((l) => !l.closed) || !board.milled.length) bad.push(`${tag}: ${board.route.length} closed routes for ${board.cuts.length} outlines`);
    const others = (n) => shapes.flatMap((polys, k) => (k === n ? [] : polys)).flatMap((poly) => poly.map((q, i) => [q, poly[(i + 1) % poly.length]]));
    let reach = Infinity;
    shapes.forEach((polys, n) => {
      const segs = others(n);
      const own = loopsAround(polys);
      for (const l of board.route) if (own(l.pts[0])) for (const q of l.pts) for (const [u, w] of segs) reach = Math.min(reach, pointSeg(q, u, w));
    });
    if (reach < 1 - 0.01) bad.push(`${tag}: the bit's centre comes ${reach.toFixed(3)} mm from another piece`);
    if (count('POLYLINE') !== board.cuts.length + board.route.length + 1 || count('CIRCLE') !== v.pins + v.fids || dxf.at(-2) !== 'EOF') bad.push(`${tag}: cut DXF has ${count('POLYLINE')} polylines, ${count('CIRCLE')} circles`);
    if ((files['check-cut.svg'].match(/<path /g) ?? []).length !== board.cuts.length + board.route.length + 2) bad.push(`${tag}: cut SVG paths don't match`);
    // The Gerber route: one closed draw per cut line (start move + a draw per vertex and back),
    // mm, ending properly; the marks layer flashes each fiducial; the pins' Excellon has 3 holes.
    const gm1 = files['check-cut.gm1'];
    const moves = (gm1.match(/D02\*/g) ?? []).length, draws = (gm1.match(/D01\*/g) ?? []).length;
    if (!gm1.includes('%MOMM*%') || !gm1.includes('Profile,NP') || !gm1.trimEnd().endsWith('M02*') || moves !== board.cuts.length || draws !== board.cuts.reduce((n, p) => n + p.length, 0)) bad.push(`${tag}: cut Gerber has ${moves} outlines, ${draws} draws`);
    if ((files['check-cut-marks.gbr'].match(/D03\*/g) ?? []).length !== board.fiducials.length) bad.push(`${tag}: marks Gerber doesn't flash every fiducial`);
    if (((files['check-cut-pins.drl'] ?? '').match(/^X[\d.]+Y[\d.]+$/gm) ?? []).length !== v.pins) bad.push(`${tag}: pin drill file doesn't hold ${v.pins} holes`);
    // Same coordinates as the fab's Gerbers: a fiducial's flash sits where F_Cu flashes it.
    const fab = fabricationFiles(board, 'check')['check-F_Cu.gtl'];
    for (const fd of board.fiducials) {
      const xy = `X${Math.round(fd.x * 1e6)}Y${Math.round((board.height - fd.y) * 1e6)}D03*`;
      if (!fab.includes(xy) || !files['check-cut-marks.gbr'].includes(xy)) bad.push(`${tag}: fiducial at ${fd.x},${fd.y} not in both the fab and the cut Gerbers`);
    }
  }
  return bad;
}

// Whether a route loop (its first point) belongs to this piece: within 1.01 mm of its outline.
function loopsAround(polys) {
  const segs = polys.flatMap((poly) => poly.map((q, i) => [q, poly[(i + 1) % poly.length]]));
  return (q) => segs.some(([u, w]) => pointSeg(q, u, w) < 1.01);
}

// An uncut sheet with mouse bites: the milled layout with the router bit as the gap, bites drilled
// by the fab, cut lines that stop at the tabs. With the bit's channels cut out the sheet must stay
// one piece (every piece held), the bit's centre never comes nearer a piece than its radius, and
// the cut file holds the route, tabs and bites.
function checkTabbedUncut(items, base) {
  const bad = [];
  const bit = 2;
  const options = { ...base, gap: bit, web: 2 };
  const plan = planSheets(items, options);
  const [{ placements, width, height }] = plan.sheets;
  const tag = 'uncut sheet with tabs';
  // Tab and hole sizes are settings: 6 mm tabs with seven 0.5 mm holes 0.3 mm apart.
  const bites = { width: 6, count: 7, drill: 0.5, web: 0.3 };
  const board = buildSheet(placements, { width, height, gap: bit, bit, rimX: options.rimX, rimY: options.rimY, cutting: 'self', mouseBites: true, biteOffset: 0.5, tabs: 'half', bites, pins: true, fiducials: true }, tag);
  if (!board.milled?.length) bad.push(`${tag}: no milled area`);
  const tooMany = buildSheet(placements, { width, height, gap: bit, bit, rimX: options.rimX, rimY: options.rimY, cutting: 'self', mouseBites: true, bites: { ...bites, count: 12 } }, tag);
  if (tooMany.markProblems.length !== 1 || tooMany.holes.length !== new Set(tooMany.holes.map((h) => h.group)).size * 7) bad.push(`${tag}: 12 holes on a 6 mm tab weren't cut to 7 and reported`);
  const [rect] = board.outline;
  if (board.outline.length !== 1 || rect.length !== 4) bad.push(`${tag}: outline isn't the plain sheet`);
  const biteHoles = board.holes.filter((h) => h.group.startsWith('MB'));
  if (!biteHoles.length || biteHoles.length !== new Set(biteHoles.map((h) => h.group)).size * 7 || biteHoles.some((h) => h.drill !== 0.5)) bad.push(`${tag}: ${biteHoles.length} mouse bites`);
  // Holes of one tab 0.8 mm apart (0.5 hole + 0.3 board).
  const firstTab = biteHoles.filter((h) => h.group === biteHoles[0].group);
  if (Math.abs(Math.hypot(firstTab[1].x - firstTab[0].x, firstTab[1].y - firstTab[0].y) - 0.8) > 1e-6) bad.push(`${tag}: bite holes not 0.8 mm apart`);
  if (board.holes.filter((h) => h.group.startsWith('PIN')).length !== 3) bad.push(`${tag}: pin holes missing`);
  if (board.loose.length) bad.push(`${tag}: ${board.loose.length} pieces loose`);
  if (!board.cutLines.some((l) => !l.closed) || !board.route.some((l) => !l.closed)) bad.push(`${tag}: no cut line stops at a tab`);
  // Cut the bit's channels (route lines grown by its radius) out of the sheet: still one piece.
  const co = new ClipperLib.ClipperOffset(2, 5);
  for (const l of board.route) {
    co.AddPath(toClip([l.pts])[0], ClipperLib.JoinType.jtRound, l.closed ? ClipperLib.EndType.etClosedLine : ClipperLib.EndType.etOpenRound);
  }
  const channels = new ClipperLib.Paths();
  co.Execute(channels, (bit / 2) * 1000);
  // Offcuts boxed in by neighbours' channels come free (the fab would mill them away); every
  // piece must stay on the one piece of sheet that holds them all.
  const left = islands(fromClip(difference(toClip(board.outline), channels)));
  const shapes = placements.map(placedOutline);
  const inner = shapes.map((polys) => fromClip(ClipperLib.Clipper.SimplifyPolygons(toClip(polys), ClipperLib.PolyFillType.pftNonZero)));
  const holder = left.map((i) => [i.outer, ...i.holes]);
  const heldBy = (polys) => {
    // A point well inside the piece: a vertex of the piece shrunk by 0.5 mm.
    const shrunk = fromClip(offsetPaths(toClip(polys), -0.5));
    const q = shrunk[0]?.[0];
    return q ? holder.findIndex((h) => pointInPolys(q[0], q[1], h)) : -1;
  };
  const owners = new Set(inner.map(heldBy));
  if (owners.size !== 1 || owners.has(-1)) bad.push(`${tag}: once routed, pieces are on ${owners.size} separate bits of sheet`);
  // The bit's centre stays its radius off every piece (round joins: 5 µm arc tolerance).
  const segs = shapes.flat().flatMap((poly) => poly.map((q, i) => [q, poly[(i + 1) % poly.length]]));
  let closest = Infinity;
  for (const l of board.route) for (const q of l.pts) for (const [u, v] of segs) closest = Math.min(closest, pointSeg(q, u, v));
  if (closest < bit / 2 - 0.01) bad.push(`${tag}: the bit's centre comes ${closest.toFixed(3)} mm from a piece`);
  bad.push(...[...checkClearance(board, DEFAULTS.clearance, 'F'), ...checkNets(board), ...checkOutline(board), ...checkEdge(board), ...checkKicad(board)].map((m) => `${tag}: ${m}`));
  const files = cutFiles(board, 'check');
  const dxf = files['check-cut.dxf'].split('\r\n');
  const onLayer = (kind, layer) => dxf.filter((l, i) => l === kind && dxf[i - 1] === '0' && dxf[i + 2] === layer).length;
  if (onLayer('POLYLINE', 'ROUTE') !== board.route.length || onLayer('POLYLINE', 'TABS') !== board.tabs.length || onLayer('CIRCLE', 'BITES') !== biteHoles.length) bad.push(`${tag}: cut DXF route/tabs/bites don't match`);
  if (onLayer('POLYLINE', 'CUT_OUTSIDE') + onLayer('POLYLINE', 'CUT_INSIDE') !== board.cutLines.length) bad.push(`${tag}: cut DXF cut lines don't match`);
  const routeGbr = files['check-cut-route.gbr'] ?? '';
  if (!routeGbr.includes(`C,${bit.toFixed(6)}*%`)) bad.push(`${tag}: route Gerber isn't drawn with the bit`);
  const gm1 = files['check-cut.gm1'];
  const draws = (gm1.match(/D01\*/g) ?? []).length;
  if (draws !== board.cutLines.reduce((n, l) => n + l.pts.length - (l.closed ? 0 : 1), 0)) bad.push(`${tag}: cut Gerber has ${draws} draws`);
  return bad;
}

// ---- colour mode -----------------------------------------------------------------

// Auto colours find the palette's three colours (not the white background), and matching sends
// gold and teal, nearly the same grey, to different tones.
function checkColors(images) {
  const bad = [];
  const src = images.palette;
  const picked = pickColors(colorSamples([src]), 3);
  const want = [PALETTE.navy, PALETTE.teal, PALETTE.gold];
  const dE = (a, b) => Math.hypot(...rgbToLab(...a).map((v, i) => v - rgbToLab(...b)[i]));
  picked.forEach((hex, i) => {
    const d = dE(hexToRgb(hex), want[i]);
    if (d > 6) bad.push(`auto colour ${i + 1} is ${hex}, ${d.toFixed(1)} from the palette`);
  });
  const labels = colorLabels(src.imageData, null, picked, 40);
  const at = (x, y) => labels[y * W + x];
  if (at(256, 40) !== 2 || at(161, 93) !== 1 || at(265, 200) !== 0 || at(5, 5) !== -1) bad.push(`labels ${[at(256, 40), at(161, 93), at(265, 200), at(5, 5)]}`);
  return bad;
}

// A mirrored board is a board like any other (clearance, nets, edge, KiCad), and really the
// mirror image: every track point, via and pad of the original lands at width − x.
function checkMirror(images) {
  const bad = [];
  const cases = [['cat', {}], ['tones', threeTones('grid', 'maze', 'silk-hatch')], ['logo', { outline: 'alpha', partList: MANY_PARTS }]];
  for (const [image, params] of cases) {
    const p = { ...DEFAULTS, ...params, artWidth: 90 };
    const { board } = generate({ top: images[image] }, pick(p, false), { top: pick(p, true), bottom: pick(DEFAULTS, true) });
    const m = mirrorBoard(board);
    const issues = [...checkClearance(m, p.clearance, 'F'), ...checkNets(m), ...checkOutline(m), ...checkEdge(m), ...checkKicad(m)];
    const W = board.width;
    const key = ([x, y]) => `${(W - x).toFixed(3)},${y.toFixed(3)}`;
    const has = new Set(m.tracks.flatMap((t) => t.pts.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`)));
    if (board.tracks.some((t) => t.pts.some((q) => !has.has(key(q))))) issues.push('a track point is not mirrored');
    const padsAt = new Set(m.pads.map((pd) => `${pd.x.toFixed(3)},${pd.y.toFixed(3)},${pd.w.toFixed(3)},${pd.h.toFixed(3)}`));
    if (board.pads.some((pd) => !padsAt.has(`${(W - pd.x).toFixed(3)},${pd.y.toFixed(3)},${pd.w.toFixed(3)},${pd.h.toFixed(3)}`))) issues.push('a pad is not where the mirror puts it');
    if (issues.length) bad.push(`${image}: ${issues.length} problems, e.g. ${issues.slice(0, 2).join('; ')}`);
  }
  return bad;
}

// A source turned over left to right, as rasterize(…, { flipX }) gives it.
function mirrored({ imageData: { data, width: w, height: h }, alpha }) {
  const d = new Uint8ClampedArray(data.length), a = alpha && new Uint8ClampedArray(alpha.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const from = y * w + (w - 1 - x), to = y * w + x;
      d.set(data.subarray(from * 4, from * 4 + 4), to * 4);
      if (a) a[to] = alpha[from];
    }
  }
  return { imageData: { data: d, width: w, height: h }, alpha: a, width: w, height: h };
}

// ---- run -------------------------------------------------------------------------

let failed = 0;
const images = Object.fromEntries(Object.entries(IMAGES).map(([k, f]) => [k, source(f, OPACITY[k])]));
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
      ...checkHoles(board),
      ...checkNets(board),
      ...checkOutline(board),
      ...checkEdge(board),
      ...(p.outline === 'alpha' ? checkCorners(board, size / W) : []),
      ...checkKicad(board),
      ...(c.straight ? checkStraight(board) : []),
    ];
    const widths = new Set(board.tracks.filter((t) => !board.pads.some((pd) => pd.net === t.net)).map((t) => t.width)).size;
    const styleOf = (q) => Array.from({ length: q.tones }, (_, i) => q[`style${i + 1}`]).join('+');
    const styles = c.bottom ? `top ${styleOf(p)} / bottom ${styleOf(sides.bottom)}` : p.tones >= 3 ? styleOf(p) : `${c.image} defaults`;
    const extra = Object.keys(c.params)
      .filter((k) => !/^(tones|t\d+|style\d+|layers)$/.test(k))
      .map((k) => (k === 'partList' ? `parts=${c.params[k].reduce((n, r) => n + r.count, 0)}` : `${k}=${c.params[k]}`))
      .join(' ');
    console.log(
      `${bad.length ? 'FAIL' : 'ok  '} ${String(size).padStart(3)} mm  ${board.layers}L ${(styles + ' ' + extra).padEnd(62)} ` +
        `${String(board.tracks.length).padStart(4)} tracks ${String(board.vias.length).padStart(5)} vias ${String(board.components.length).padStart(3)} parts  ${ms.toFixed(0)} ms` +
        `  ${widths} width${widths === 1 ? '' : 's'}` +
        (board.layers === 2 ? `  ${board.stats.linkedVias} linked` : '') +
        (bad.length ? `\n      ${bad.length} violations, e.g. ${bad.slice(0, 3).join('; ')}` : ''),
    );
    if (bad.length) failed++;
  }
}
const batchBad = await checkBatch();
console.log(`${batchBad.length ? 'FAIL' : 'ok  '} batch ZIP round trip${batchBad.length ? `: ${batchBad.join('; ')}` : ''}`);
if (batchBad.length) failed++;
const colorBad = checkColors(images);
console.log(`${colorBad.length ? 'FAIL' : 'ok  '} colour mode: auto colours and matching${colorBad.length ? `: ${colorBad.join('; ')}` : ''}`);
if (colorBad.length) failed++;
const mirrorBad = checkMirror(images);
console.log(`${mirrorBad.length ? 'FAIL' : 'ok  '} mirrored boards${mirrorBad.length ? `: ${mirrorBad.join('; ')}` : ''}`);
if (mirrorBad.length) failed++;
const sheetResult = checkSheets(images);
console.log(`${sheetResult.bad.length ? 'FAIL' : 'ok  '} sheets: ${sheetResult.pieces} pieces on ${sheetResult.sheets}${sheetResult.bad.length ? `\n      ${sheetResult.bad.length} violations, e.g. ${sheetResult.bad.slice(0, 4).join('; ')}` : ''}`);
if (sheetResult.bad.length) failed++;
console.log(failed ? `\n${failed} board(s) with violations` : '\nAll boards keep clearance, have connected nets, stay inside their outline and export to KiCad; batch ZIPs keep their files.');
process.exit(failed ? 1 : 0);
