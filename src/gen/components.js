// Component placement and pin escape (fan-out).
// Each placed part reserves a rectangular "hole" (its copper plus clearance). Holes are
// cut out of the shape before the contour rings are built, so traces flow around parts.
import { FOOTPRINTS, CHIP_MIX, PASSIVE_MIX } from '../board/footprints.js';
import { bbox } from '../geom/polyline.js';
import { mulberry32 } from '../util/rng.js';

const ROTATIONS = [0, 90, 180, 270];

// Rotation by a multiple of 90° (Y down, so +90 turns clockwise on screen).
function rot([x, y], deg) {
  switch (deg) {
    case 90: return [-y, x];
    case 180: return [-x, -y];
    case 270: return [y, -x];
    default: return [x, y];
  }
}

// Escape stubs (and vias) in footprint-local coordinates.
// Vias go in one row when the pin pitch allows, in two staggered rows when only every
// other pin fits, and are left out for fine-pitch parts (stubs only).
function fanout(fp, p) {
  const tracks = [], vias = [];
  if (p.fanout === 'none') return { tracks, vias };
  const viaR = p.viaDiameter / 2;
  const keepOut = viaR + p.clearance + p.traceWidth / 2;
  const viaPitch = p.viaDiameter + p.clearance;
  const width = Math.max(0.1, Math.min(p.traceWidth, fp.pitch - p.clearance));

  let withVias = p.fanout === 'vias';
  let stagger = 0;
  if (withVias && fp.pitch < viaPitch) {
    if (fp.pitch >= keepOut && 2 * fp.pitch >= viaPitch) stagger = Math.sqrt(viaPitch ** 2 - fp.pitch ** 2) + 0.01;
    else withVias = false;
  }
  const escape = withVias ? Math.max(p.escape, viaR + p.clearance) : p.escape;

  for (const pad of fp.pads) {
    if (!pad.dir) continue;
    const odd = pad.idx % 2 === 1;
    let L = (pad.dir[0] ? pad.w : pad.h) / 2 + escape;
    if (odd) L += withVias ? stagger : 0.3 + escape * 0.6;
    const end = [pad.x + pad.dir[0] * L, pad.y + pad.dir[1] * L];
    tracks.push({ width, pts: [[pad.x, pad.y], end] });
    if (withVias) vias.push(end);
  }

  // Thermal vias under an exposed pad.
  const ep = fp.pads.find((pd) => pd.exposed);
  if (ep && p.fanout === 'vias') {
    const n = Math.max(1, Math.floor((ep.w - p.viaDiameter) / Math.max(viaPitch, 1)) + 1);
    const step = n > 1 ? (ep.w - p.viaDiameter) / (n - 1) : 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) vias.push([(i - (n - 1) / 2) * step, (j - (n - 1) / 2) * step]);
    }
  }
  return { tracks, vias };
}

// Bounding box of everything a footprint puts on copper, plus clearance (local coords).
function localHole(fp, fan, p) {
  let x0 = -fp.body.w / 2, y0 = -fp.body.h / 2, x1 = fp.body.w / 2, y1 = fp.body.h / 2;
  const grow = (x, y, r) => {
    x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r);
    x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r);
  };
  for (const pd of fp.pads) {
    grow(pd.x - pd.w / 2, pd.y - pd.h / 2, 0);
    grow(pd.x + pd.w / 2, pd.y + pd.h / 2, 0);
  }
  for (const t of fan.tracks) for (const [x, y] of t.pts) grow(x, y, t.width / 2);
  for (const [x, y] of fan.vias) grow(x, y, p.viaDiameter / 2);
  return [x0 - p.clearance, y0 - p.clearance, x1 + p.clearance, y1 + p.clearance];
}

function rotateBox([x0, y0, x1, y1], deg) {
  const a = rot([x0, y0], deg), b = rot([x1, y1], deg);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

// A placed part in absolute coordinates.
export function instantiate(name, ref, x, y, rotation, p) {
  const fp = FOOTPRINTS[name];
  const fan = fanout(fp, p);
  const T = (pt) => {
    const [rx, ry] = rot(pt, rotation);
    return [x + rx, y + ry];
  };
  const swap = rotation % 180 !== 0;
  const [h0, h1, h2, h3] = rotateBox(localHole(fp, fan, p), rotation);

  const silk = fp.silk.map((s) => {
    if (s.kind === 'line') return { kind: 'line', layer: 'F.SilkS', width: 0.15, pts: s.pts.map(T) };
    const [cx, cy] = T([s.x, s.y]);
    return { kind: 'dot', layer: 'F.SilkS', x: cx, y: cy, r: s.r };
  });

  return {
    ref,
    footprint: name,
    kind: fp.kind,
    x,
    y,
    rotation,
    body: { ...fp.body },
    hole: [x + h0, y + h1, x + h2, y + h3],
    pads: fp.pads.map((pd) => {
      const [px, py] = T([pd.x, pd.y]);
      return {
        ref,
        num: pd.num,
        x: px,
        y: py,
        w: swap ? pd.h : pd.w,
        h: swap ? pd.w : pd.h,
        rx: 0.25 * Math.min(pd.w, pd.h),
        dir: pd.dir ? rot(pd.dir, rotation) : null,
      };
    }),
    tracks: fan.tracks.map((t) => ({ layer: 'F.Cu', width: t.width, closed: false, pts: t.pts.map(T) })),
    vias: fan.vias.map((v) => {
      const [vx, vy] = T(v);
      return { x: vx, y: vy, diameter: p.viaDiameter, drill: p.viaDrill };
    }),
    silk,
  };
}

function pick(mix, rng) {
  const total = mix.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [name, w] of mix) if ((r -= w) < 0) return name;
  return mix[mix.length - 1][0];
}

const isPassive = (name) => ['resistor', 'capacitor'].includes(FOOTPRINTS[name].kind);

// The parts on the board: `p.partList` = [{ footprint, count }], expanded in list order
// with chips before passives (big parts get room first).
function partPlan(p) {
  const plan = (p.partList ?? []).flatMap(({ footprint, count }) => (FOOTPRINTS[footprint] ? Array(Math.max(0, count | 0)).fill(footprint) : []));
  return [...plan.filter((n) => !isPassive(n)), ...plan.filter(isPassive)];
}

// Boards made before the part list picked `icCount` chips and `passiveCount` passives at
// random. This returns the list those picks made (same rng, same order), so an old
// project converts to the board it had.
export function legacyPartList(p) {
  const rng = mulberry32((p.seed * 2654435761) ^ 0x5bd1e995); // the placement rng
  const names = [];
  for (let i = 0; i < (p.icCount ?? 3); i++) names.push(pick(CHIP_MIX, rng));
  for (let i = 0; i < (p.passiveCount ?? 12); i++) names.push(pick(PASSIVE_MIX, rng));
  const list = [];
  for (const footprint of names) {
    const last = list[list.length - 1];
    if (last?.footprint === footprint) last.count++;
    else list.push({ footprint, count: 1 });
  }
  return list;
}

// Places parts at random spots where they (plus `partRings` rings of room) fit inside
// the shape without touching each other. `placement` holds positions the user dragged,
// keyed by reference, which override the automatic spot. Automatic placement runs the
// same way either way, so moving one part never makes the others jump.
export function placeComponents(shapePolys, p, rng, placement = {}) {
  const plan = partPlan(p);
  // One draw per part, as the old random mix made: boards from before the part list keep
  // their layout (see legacyPartList).
  for (let i = 0; i < plan.length; i++) rng();

  const pitch = p.traceWidth + p.clearance;
  const room = p.partRings * pitch;
  const segs = shapeSegments(shapePolys);
  const bb = shapePolys.length ? boundsOf(shapePolys) : null;
  const counters = {};
  const auto = [];
  const placed = [];
  let unplaced = 0;

  for (const name of plan) {
    const fp = FOOTPRINTS[name];
    counters[fp.prefix] = (counters[fp.prefix] ?? 0) + 1;
    const ref = fp.prefix + counters[fp.prefix];

    let comp = null;
    if (bb) {
      const hole0 = localHole(fp, fanout(fp, p), p);
      for (let attempt = 0; attempt < 300 && !comp; attempt++) {
        const rotation = ROTATIONS[Math.floor(rng() * 4)];
        const [hx0, hy0, hx1, hy1] = rotateBox(hole0, rotation);
        const x = bb[0] + rng() * (bb[2] - bb[0]);
        const y = bb[1] + rng() * (bb[3] - bb[1]);
        const hole = [x + hx0, y + hy0, x + hx1, y + hy1];
        if (auto.some((c) => boxesOverlap(expand(c.hole, room), hole))) continue;
        if (!boxInside(expand(hole, room), shapePolys, segs)) continue;
        comp = instantiate(name, ref, x, y, rotation, p);
      }
    }
    if (comp) auto.push(comp);

    const fixed = placement[ref];
    if (fixed && fixed.footprint === name) placed.push(instantiate(name, ref, fixed.x, fixed.y, fixed.rotation, p));
    else if (comp) placed.push(comp);
    else unplaced++;
  }

  let overlaps = 0;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) if (boxesOverlap(placed[i].hole, placed[j].hole)) overlaps++;
  }
  return { components: placed, unplaced, overlaps };
}

const expand = ([x0, y0, x1, y1], d) => [x0 - d, y0 - d, x1 + d, y1 + d];
const boxesOverlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

function boundsOf(polys) {
  const boxes = polys.map(bbox);
  return [
    Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3])),
  ];
}

function shapeSegments(polys) {
  const segs = [];
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) segs.push([poly[i], poly[(i + 1) % poly.length]]);
  }
  return segs;
}

function pointInShape(x, y, polys) {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// Inside = centre inside and no shape edge enters the box.
function boxInside(box, polys, segs) {
  const [x0, y0, x1, y1] = box;
  if (!pointInShape((x0 + x1) / 2, (y0 + y1) / 2, polys)) return false;
  for (const [a, b] of segs) {
    if (Math.max(a[0], b[0]) < x0 || Math.min(a[0], b[0]) > x1) continue;
    if (Math.max(a[1], b[1]) < y0 || Math.min(a[1], b[1]) > y1) continue;
    if (segmentHitsBox(a, b, box)) return false;
  }
  return true;
}

// Liang–Barsky clip test.
function segmentHitsBox(a, b, [x0, y0, x1, y1]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let t0 = 0, t1 = 1;
  const edges = [[-dx, a[0] - x0], [dx, x1 - a[0]], [-dy, a[1] - y0], [dy, y1 - a[1]]];
  for (const [pp, q] of edges) {
    if (pp === 0) {
      if (q < 0) return false;
    } else {
      const t = q / pp;
      if (pp < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}
