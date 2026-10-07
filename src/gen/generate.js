// The generator pipeline:
//   image → tone regions (darkest first) → octilinear shapes → per-tone texture → board.
// Each tone's texture decides which layers it uses (copper with or without mask,
// silkscreen, bare board). Output is a renderer-independent board model in mm
// (see src/board/model.md).
import { toGray, blur } from '../image/raster.js';
import { traceContours } from '../image/contours.js';
import { toClip, fromClip, union, difference, offset, area, pointInPolys } from '../geom/clip.js';
import { snapPolygon, simplifyPolygon } from '../geom/octilinear.js';
import { bbox, polylineLength } from '../geom/polyline.js';
import { contourRings, cutRings } from './contourFill.js';
import { placeComponents } from './components.js';
import { repairClearance } from './repair.js';
import { hatch, copperGrid, halftoneDots, silkContours, viaRings, viaField, maze } from './textures.js';
import { mulberry32 } from '../util/rng.js';

// Tones parts may sit in (their traces flow or branch around the parts).
export const PART_STYLES = ['traces', 'traces-masked', 'maze'];

// The tones in use, darkest first: [{ index, threshold, low, style }].
// A pixel belongs to the first tone whose threshold it is darker than.
export function tonesOf(p) {
  const out = [];
  let low = 0;
  for (let i = 1; i <= p.tones; i++) {
    const threshold = Math.max(low, p[`t${i}`]);
    out.push({ index: i, threshold, low, style: p[`style${i}`] });
    low = threshold;
  }
  return out;
}

// `placement` maps a reference (e.g. "U1") to a user-chosen { footprint, x, y, rotation }
// in shape coordinates (board coordinates minus board.offset).
export function generate(src, p, placement = {}) {
  const t0 = performance.now();
  const { imageData, width: W, height: H } = src;

  let gray = toGray(imageData);
  if (p.blur > 0) gray = blur(gray, W, H, p.blur);
  if (p.invert) gray = gray.map((v) => 1 - v);

  const mmPerPx = p.artWidth / W;
  const pitch = p.traceWidth + p.clearance;
  const sample = (x, y) => {
    const px = Math.min(W - 1, Math.max(0, Math.floor(x / mmPerPx)));
    const py = Math.min(H - 1, Math.max(0, Math.floor(y / mmPerPx)));
    return gray[py * W + px];
  };

  // 1. Tone regions. Each threshold gives a cumulative "darker than" shape; a tone is
  //    the ring between its threshold and the previous one.
  const tones = tonesOf(p);
  let previous = [];
  for (const tone of tones) {
    const loops = traceContours(gray, W, H, tone.threshold, false).map((loop) =>
      loop.map(([x, y]) => [x * mmPerPx, y * mmPerPx]),
    );
    const cumulative = buildShape(loops, p);
    tone.region = dropSlivers(previous.length ? difference(cumulative, previous) : cumulative, 0.5);
    previous = cumulative;
  }
  const active = tones.filter((t) => t.style !== 'none' && t.region.length);
  const shape = active.length ? union(active.flatMap((t) => t.region)) : [];
  const shapePolys = fromClip(shape);

  // 2. Parts sit in the trace and maze tones (or anywhere in the art if there are none);
  //    their keep-out boxes are cut out of every tone.
  const partTones = active.filter((t) => PART_STYLES.includes(t.style));
  const partArea = partTones.length ? union(partTones.flatMap((t) => t.region)) : shape;
  const placementRng = mulberry32((p.seed * 2654435761) ^ 0x5bd1e995);
  const { components, unplaced, overlaps } = p.parts
    ? placeComponents(fromClip(partArea), p, placementRng, placement)
    : { components: [], unplaced: 0, overlaps: 0 };
  const holes = components.length ? closeGaps(toClip(components.map((c) => boxPolygon(c.hole))), pitch) : [];

  // 3. Texture each tone. Copper tones are shrunk by half the clearance on every side,
  //    so copper in neighbouring tones always keeps the full clearance.
  const tracks = [], vias = [], zones = [], windows = [], silk = [];
  const rng = mulberry32(p.seed);
  let ringCount = 0;
  for (const tone of active) {
    const region = holes.length ? difference(tone.region, holes) : tone.region;
    const copper = offset(region, -p.clearance / 2, 'miter', 4);
    switch (tone.style) {
      case 'traces':
      case 'traces-masked': {
        const exposed = tone.style === 'traces';
        const viaArea = fromClip(offset(copper, -p.viaDiameter / 2, 'miter', 4));
        const art = cutRings(contourRings(copper, p), p, rng, (x, y) => pointInPolys(x, y, viaArea));
        ringCount += art.ringCount;
        for (const t of art.tracks) tracks.push({ ...t, exposed });
        for (const v of art.vias) vias.push({ ...v, art: true, exposed });
        break;
      }
      case 'pour':
      case 'pour-masked':
        if (copper.length) zones.push({ layer: 'F.Cu', polys: fromClip(copper), exposed: tone.style === 'pour' });
        break;
      case 'grid': {
        // Grid lines cross each other, so they share a net (one piece of copper).
        const net = `ART_GRID_${tone.index}`;
        for (const t of copperGrid(copper, p)) tracks.push({ ...t, layer: 'F.Cu', width: p.gridWidth, net, fixed: true, exposed: true });
        break;
      }
      case 'maze': {
        const m = maze(copper, p, rng, `ART_MAZE_${tone.index}`);
        for (const t of m.tracks) tracks.push({ ...t, layer: 'F.Cu', width: p.traceWidth, fixed: true, exposed: true });
        for (const v of m.vias) vias.push({ ...v, diameter: p.viaDiameter, drill: p.viaDrill, exposed: true });
        break;
      }
      case 'via-rings':
      case 'via-field':
        for (const v of tone.style === 'via-rings' ? viaRings(copper, p) : viaField(copper, p)) {
          vias.push({ ...v, diameter: p.viaDiameter, drill: p.viaDrill, exposed: true });
        }
        break;
      case 'silk-hatch':
        for (const pts of hatch(offset(region, -p.silkWidth, 'miter', 4), p.silkPitch, p.hatchAngle)) {
          silk.push({ kind: 'line', layer: 'F.SilkS', width: p.silkWidth, pts, closed: false });
        }
        break;
      case 'silk-contour':
        for (const r of silkContours(offset(region, -p.silkWidth / 2, 'miter', 4), p)) {
          silk.push({ kind: 'line', layer: 'F.SilkS', width: p.silkWidth, ...r });
        }
        break;
      case 'silk-dots': {
        const span = Math.max(0.01, tone.threshold - tone.low);
        const shade = (x, y) => (tone.threshold - sample(x, y)) / span;
        for (const d of halftoneDots(region, p, shade)) silk.push({ kind: 'dot', layer: 'F.SilkS', ...d });
        break;
      }
      case 'bare':
        if (copper.length) windows.push(fromClip(copper));
        break;
    }
  }

  // Fan-out copper is exposed when its part sits in a tone with the mask open.
  const exposedArea = fromClip(union(active.filter((t) => ['traces', 'maze'].includes(t.style)).flatMap((t) => t.region)));
  for (const c of components) {
    const exposed = pointInPolys(c.x, c.y, exposedArea);
    for (const t of c.tracks) tracks.push({ ...t, fixed: true, exposed });
    for (const v of c.vias) vias.push({ ...v, exposed });
  }

  const repaired = repairClearance(tracks, vias, components.flatMap((c) => c.pads), p);

  const artBox = shapePolys.length ? bboxAll(shapePolys) : [0, 0, W * mmPerPx, H * mmPerPx];
  const outline = makeOutline(shape, artBox, p);

  // Put the board's top-left corner at the origin (KiCad likes positive coordinates).
  const [bx0, by0, bx1, by1] = bboxAll(outline);
  const dx = -bx0, dy = -by0;
  const move = (pts) => pts.map(([x, y]) => [x + dx, y + dy]);
  const movePt = (o) => ({ ...o, x: o.x + dx, y: o.y + dy });
  const moveBox = ([x0, y0, x1, y1]) => [x0 + dx, y0 + dy, x1 + dx, y1 + dy];

  const flaggedTracks = repaired.tracks.map((t) => ({ ...t, pts: move(t.pts) }));
  const flaggedVias = repaired.vias.map(movePt);
  const board = {
    units: 'mm',
    width: bx1 - bx0,
    height: by1 - by0,
    offset: { x: dx, y: dy },
    outline: outline.map(move),
    shape: shapePolys.map(move),
    tracks: flaggedTracks.map(({ layer, width, closed, pts, net }) => ({ layer, width, closed, pts, ...(net && { net }) })),
    vias: flaggedVias.map(({ x, y, diameter, drill }) => ({ x, y, diameter, drill })),
    zones: zones.map((z) => ({ layer: z.layer, polys: z.polys.map(move) })),
    pads: components.flatMap((c) => c.pads.map(movePt)),
    components: components.map((c) => ({
      ref: c.ref,
      footprint: c.footprint,
      kind: c.kind,
      x: c.x + dx,
      y: c.y + dy,
      rotation: c.rotation,
      body: c.body,
      hole: moveBox(c.hole),
    })),
    maskOpenings: [],
    silk: [],
    source: { x: dx, y: dy, width: W * mmPerPx, height: H * mmPerPx },
  };

  board.maskOpenings = maskOpenings(board, flaggedTracks, flaggedVias, zones, windows, move, p);
  const moveSilk = (s) => (s.kind === 'line' ? { ...s, pts: move(s.pts) } : movePt(s));
  board.silk = [
    ...silk.map(moveSilk),
    ...labelSilk(board, p),
    ...components.flatMap((c) => c.silk.map(moveSilk)),
    ...refLabels(board, p),
  ];
  board.stats = {
    rings: ringCount,
    tracks: board.tracks.length,
    vias: board.vias.length,
    components: board.components.length,
    unplaced,
    overlaps,
    repairs: repaired.repairs,
    copperLength: board.tracks.reduce((s, t) => s + polylineLength(t.pts, t.closed), 0),
  };

  return { board, gray, tones, ms: performance.now() - t0 };
}

export function buildShape(loops, p) {
  if (!loops.length) return [];
  let paths = union(toClip(loops), 'evenodd');
  if (p.smooth > 0) {
    // Morphological open then close: drops specks/hairlines, fills pinholes/nicks.
    paths = offset(offset(paths, -p.smooth, 'round'), p.smooth, 'round');
    paths = offset(offset(paths, p.smooth, 'round'), -p.smooth, 'round');
  }
  paths = paths.filter((path) => Math.abs(area(path)) >= p.minArea);

  const simplify = p.octilinear ? snapPolygon : simplifyPolygon;
  const out = [];
  for (const poly of fromClip(paths)) {
    const s = simplify(poly, p.simplify);
    if (s) out.push(s);
  }
  // Snapping can pinch cracks narrower than the clearance; traces either side
  // of one would be too close, so fill them in.
  return closeGaps(union(toClip(out), 'nonzero'), p.clearance);
}

// Morphological closing with mitred joins (keeps edges octilinear): fills any gap
// narrower than `width`.
export function closeGaps(paths, width) {
  if (!paths.length) return paths;
  return offset(offset(paths, width / 2, 'miter', 4), -width / 2, 'miter', 4);
}

// Morphological opening: removes parts of a region thinner than `width` (the thin
// bands that anti-aliased edges leave between tones).
function dropSlivers(paths, width) {
  if (!paths.length) return paths;
  return offset(offset(paths, -width / 2, 'miter', 4), width / 2, 'miter', 4);
}

function makeOutline(shape, [x0, y0, x1, y1], p) {
  if (p.outline === 'contour' && shape.length) {
    return fromClip(offset(shape, p.margin, 'round').filter((path) => area(path) > 0));
  }
  return [roundedRect(x0 - p.margin, y0 - p.margin, x1 + p.margin, y1 + p.margin, p.cornerRadius)];
}

function roundedRect(x0, y0, x1, y1, r) {
  r = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  if (r === 0) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const pts = [];
  const corners = [
    [x1 - r, y0 + r, -Math.PI / 2],
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, Math.PI / 2],
    [x0 + r, y0 + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 8; i++) {
      const a = a0 + (i / 8) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

function maskOpenings(board, tracks, vias, zones, windows, move, p) {
  const out = [];
  const grow = 2 * p.maskExpansion;
  for (const t of tracks) {
    if (t.exposed) out.push({ kind: 'track', layer: 'F.Mask', pts: t.pts, closed: t.closed, width: t.width + grow });
  }
  for (const v of vias) {
    if (v.exposed && !p.tentVias) out.push({ kind: 'circle', layer: 'F.Mask', x: v.x, y: v.y, diameter: v.diameter + grow });
  }
  // Copper areas and bare-board windows are openings shaped like their region.
  for (const z of zones) {
    if (z.exposed) out.push({ kind: 'poly', layer: 'F.Mask', polys: fromClip(offset(toClip(z.polys.map(move)), p.maskExpansion, 'miter', 4)) });
  }
  for (const w of windows) out.push({ kind: 'poly', layer: 'F.Mask', polys: w.map(move) });
  // Pads are always exposed so they can be soldered.
  for (const pd of board.pads) {
    out.push({ kind: 'rect', layer: 'F.Mask', x: pd.x, y: pd.y, w: pd.w + grow, h: pd.h + grow, rx: pd.rx + p.maskExpansion });
  }
  return out;
}

function refLabels(board, p) {
  if (!p.showRefs) return [];
  return board.components.map((c) => ({
    kind: 'text',
    layer: 'F.SilkS',
    text: c.ref,
    x: (c.hole[0] + c.hole[2]) / 2,
    y: c.hole[1] - 0.25,
    size: 0.8,
    anchor: 'middle',
  }));
}

const boxPolygon = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function labelSilk(board, p) {
  if (!p.label || p.outline !== 'rect' || p.margin < 2) return [];
  const size = Math.min(1.6, p.margin * 0.4);
  return [{
    kind: 'text',
    layer: 'F.SilkS',
    text: p.label,
    x: Math.max(p.cornerRadius * 0.5, p.margin * 0.5),
    y: board.height - (p.margin - size) / 2,
    size,
  }];
}

function bboxAll(polys) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys) {
    const [a, b, c, d] = bbox(poly);
    x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
  }
  return [x0, y0, x1, y1];
}
