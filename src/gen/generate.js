// The generator pipeline:
//   image(s) → tone regions (darkest first) → octilinear shapes → per-tone texture → board.
// Each tone's texture decides which layers it uses (copper with or without mask,
// silkscreen, bare board). A two-layer board has its own image and tones per side.
// Output is a renderer-independent board model in mm (see src/board/model.md).
import { toGray, blur } from '../image/raster.js';
import { traceContours } from '../image/contours.js';
import { colorLabels } from '../image/color.js';
import { toClip, fromClip, union, difference, intersection, offset, area, pointInPolys, separatePieces, clipPolylines } from '../geom/clip.js';
import { snapPolygon, simplifyPolygon, fitInside } from '../geom/octilinear.js';
import { bbox, polylineLength } from '../geom/polyline.js';
import { contourRings, cutRings, anchorsNearRings } from './contourFill.js';
import { placeComponents } from './components.js';
import { repairClearance } from './repair.js';
import { hatch, copperGrid, halftoneDots, silkContours, viaRings, viaField, maze, crosshatch, stipple, isoLines, viaDensity } from './textures.js';
import { shadeOf, quantizeWidth, splitByWidth } from './shading.js';
import { CopperIndex } from './copperIndex.js';
import { assignNets } from '../board/nets.js';
import { mulberry32 } from '../util/rng.js';
import { EDGE_CLEARANCE, MIN_COPPER, RING_STYLES, pourViaPitch } from '../params.js';

// Tones parts may sit in (their traces flow or branch around the parts).
export const PART_STYLES = ['traces', 'traces-masked', 'maze'];

// The tones in use, darkest first: [{ index, threshold, low, style, color }].
// By brightness, a pixel belongs to the first tone whose threshold it is darker than. By
// colour, it belongs to the tone of the nearest colour; `low` and `threshold` are then the
// grey band of the tone's own pixels (set in sideRegions), which its shading spans.
export function tonesOf(p) {
  const out = [];
  let low = 0;
  for (let i = 1; i <= p.tones; i++) {
    const threshold = Math.max(low, p[`t${i}`]);
    out.push({ index: i, threshold, low, style: p[`style${i}`], color: p[`c${i}`] });
    low = threshold;
  }
  return out;
}

// `sources` = { top, bottom? } rasterised images (the bottom one already mirrored, since
// it is seen from below); `sideParams` = { top, bottom } image/tone/texture settings per
// side; `p` holds the shared board settings (p.layers is 1 or 2). `placement` maps a
// reference (e.g. "U1") to a user-chosen { footprint, x, y, rotation } in shape
// coordinates (board coordinates minus board.offset).
export function generate(sources, p, sideParams, placement = {}) {
  const t0 = performance.now();
  const pitch = p.traceWidth + p.clearance;

  // 1. Tone regions per side. The top image sits at the origin; the bottom image is
  //    centred on it.
  const top = sideRegions(sources.top, { ...p, ...sideParams.top }, null);
  const twoSided = p.layers === 2 && !!sources.bottom;
  const bottom = twoSided ? sideRegions(sources.bottom, { ...p, ...sideParams.bottom }, centreOf(top.box)) : null;

  // 2. The outline follows the top shape, the bottom shape, their union, the top image's
  //    opaque area, or is a rectangle. Art outside a followed shape would hang off the
  //    board, so every side's tones are clipped to it. The opaque area is the outline
  //    itself (no margin), so art keeps `inset` from it and copper at least the edge
  //    clearance.
  const followed = followedShape(p.outline, top, bottom);
  if (followed) {
    const within = (d) => (d > 0 ? offset(followed, -d, 'miter', 4) : followed);
    const alpha = p.outline === 'alpha';
    const copperArea = alpha ? within(Math.max(p.inset, EDGE_CLEARANCE)) : followed;
    const otherArea = alpha ? within(p.inset) : followed;
    for (const side of [top, bottom]) {
      if (!side) continue;
      for (const tone of side.active) tone.region = intersection(tone.region, isCopperStyle(tone.style) ? copperArea : otherArea);
      side.active = side.active.filter((t) => t.region.length);
      side.clippedTo = { copper: copperArea, other: otherArea };
    }
  }

  // 3. Parts (top side only) sit in the top's trace and maze tones (or anywhere in its
  //    art); their keep-out boxes are cut out of every top tone.
  const partTones = top.active.filter((t) => PART_STYLES.includes(t.style));
  const partArea = partTones.length ? union(partTones.flatMap((t) => t.region)) : top.shape;
  const placementRng = mulberry32((p.seed * 2654435761) ^ 0x5bd1e995);
  const { components, unplaced, overlaps } = p.parts
    ? placeComponents(fromClip(partArea), p, placementRng, placement)
    : { components: [], unplaced: 0, overlaps: 0 };
  const holes = components.length ? closeGaps(toClip(components.map((c) => boxPolygon(c.hole))), pitch) : [];

  // 4. Top side: textures, part fan-out, clearance repair.
  const rng = mulberry32(p.seed);
  const topArt = textureSide(top, { ...p, ...sideParams.top }, { side: 'F', holes, rng });
  const exposedArea = fromClip(union(top.active.filter((t) => ['traces', 'maze'].includes(t.style)).flatMap((t) => t.region)));
  for (const c of components) {
    const exposed = pointInPolys(c.x, c.y, exposedArea);
    for (const t of c.tracks) topArt.tracks.push({ ...t, fixed: true, exposed });
    for (const v of c.vias) topArt.vias.push({ ...v, exposed, side: 'F', part: true });
  }
  const topRepaired = repairClearance(topArt.tracks, topArt.vias, components.flatMap((c) => c.pads), p);

  // 5. Bottom side. Vias go through the board: bottom copper flows around every top via,
  //    and a bottom via may only go where the top has no copper within clearance. With
  //    `linkVias`, bottom traces may instead run into the vias that end top art traces
  //    (not part pin escapes, not via rings/fields), connecting the two sides.
  let tracks = topRepaired.tracks;
  let vias = topRepaired.vias;
  const zones = [...topArt.zones], windows = [...topArt.windows], silk = [...topArt.silk];
  let ringCount = topArt.ringCount, repairs = topRepaired.repairs, linkedVias = 0;
  if (bottom) {
    const topCopper = new CopperIndex();
    for (const t of tracks) topCopper.addTrack(t);
    for (const v of vias) topCopper.addCircle(v.x, v.y, v.diameter / 2);
    for (const c of components) for (const pd of c.pads) topCopper.addBox(pd);
    for (const z of topArt.zones) topCopper.addZone(z.polys);
    const topEnds = new Set(tracks.flatMap((t) => (t.closed ? [] : [endKey(t.pts[0]), endKey(t.pts[t.pts.length - 1])])));
    const anchors = p.linkVias ? vias.filter((v) => !v.part && topEnds.has(endKey([v.x, v.y]))) : [];
    const others = vias.filter((v) => !anchors.includes(v));
    const bottomArt = textureSide(bottom, { ...p, ...sideParams.bottom }, {
      side: 'B',
      keepouts: viaDiscs(others, p.clearance),
      anchors,
      rng,
      viaOk: (x, y) => topCopper.fits(x, y, p.viaDiameter / 2, p.clearance),
    });
    // Top vias are obstacles for bottom traces (they're not art here, so never dropped).
    const bottomRepaired = repairClearance(bottomArt.tracks, [...vias.map(({ art: _a, ...v }) => v), ...bottomArt.vias], [], p);
    tracks = [...tracks, ...bottomRepaired.tracks];
    vias = bottomRepaired.vias;
    // A top via that an exposed bottom trace runs into gets a mask opening underneath too.
    const bottomEnds = new Map();
    for (const t of bottomRepaired.tracks) {
      if (t.closed) continue;
      for (const q of [t.pts[0], t.pts[t.pts.length - 1]]) bottomEnds.set(endKey(q), bottomEnds.get(endKey(q)) || !!t.exposed);
    }
    vias = vias.map((v) => {
      if (v.side !== 'F' || !bottomEnds.has(endKey([v.x, v.y]))) return v;
      linkedVias++;
      return { ...v, exposedB: bottomEnds.get(endKey([v.x, v.y])) };
    });
    zones.push(...bottomArt.zones);
    windows.push(...bottomArt.windows);
    silk.push(...bottomArt.silk);
    ringCount += bottomArt.ringCount;
    repairs += bottomRepaired.repairs;
  }

  // 6. Outline, then move everything so the board's top-left corner is the origin
  //    (KiCad likes positive coordinates).
  const shapes = [top.shape, bottom?.shape].filter((s) => s?.length);
  const artPolys = shapes.length ? fromClip(union(shapes.flat())) : [];
  const artBox = artPolys.length ? bboxAll(artPolys) : top.box;
  const outline = makeOutline(followed, artBox, p);

  const [bx0, by0, bx1, by1] = bboxAll(outline);
  const dx = -bx0, dy = -by0;
  const move = (pts) => pts.map(([x, y]) => [x + dx, y + dy]);
  const movePt = (o) => ({ ...o, x: o.x + dx, y: o.y + dy });
  const moveBox = ([x0, y0, x1, y1]) => [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
  const sourceBox = (side) => side && { x: side.box[0] + dx, y: side.box[1] + dy, width: side.box[2] - side.box[0], height: side.box[3] - side.box[1] };

  const movedTracks = applyShading(tracks).map((t) => ({ ...t, pts: move(t.pts) }));
  const movedVias = vias.map(movePt);
  const board = {
    units: 'mm',
    layers: bottom ? 2 : 1,
    width: bx1 - bx0,
    height: by1 - by0,
    offset: { x: dx, y: dy },
    outline: outline.map(move),
    shapes: { top: fromClip(top.shape).map(move), bottom: bottom ? fromClip(bottom.shape).map(move) : [] },
    tracks: movedTracks.map(({ layer, width, closed, pts, net }) => ({ layer, width, closed, pts, ...(net && { net }) })),
    vias: movedVias.map(({ x, y, diameter, drill }) => ({ x, y, diameter, drill })),
    zones: zones.map((z) => ({ layer: z.layer, polys: z.polys.map(move) })),
    pads: components.flatMap((c) => c.pads.map((pd) => ({ ...movePt(pd), layer: 'F.Cu' }))),
    components: components.map((c) => ({
      ref: c.ref,
      footprint: c.footprint,
      kind: c.kind,
      side: 'top',
      x: c.x + dx,
      y: c.y + dy,
      rotation: c.rotation,
      body: c.body,
      hole: moveBox(c.hole),
    })),
    maskOpenings: [],
    silk: [],
    sources: { top: sourceBox(top), bottom: sourceBox(bottom) },
    rules: {
      clearance: p.clearance,
      traceWidth: p.traceWidth,
      viaDiameter: p.viaDiameter,
      viaDrill: p.viaDrill,
      maskExpansion: p.maskExpansion,
    },
  };

  board.maskOpenings = maskOpenings(board, movedTracks, movedVias, zones, windows, move, p);
  const moveSilk = (s) => (s.kind === 'line' ? { ...s, pts: move(s.pts) } : movePt(s));
  board.silk = [
    ...silk.map(moveSilk),
    ...labelSilk(board, p),
    ...components.flatMap((c) => c.silk.map((s) => ({ ...moveSilk(s), ref: c.ref }))),
    ...refLabels(board, p),
  ];
  assignNets(board);
  board.stats = {
    rings: ringCount,
    tracks: board.tracks.length,
    vias: board.vias.length,
    components: board.components.length,
    unplaced,
    overlaps,
    repairs,
    linkedVias,
    copperLength: board.tracks.reduce((s, t) => s + polylineLength(t.pts, t.closed), 0),
  };

  const sideInfo = (side) => side && { gray: side.gray, labels: side.labels, tones: side.tones, width: side.width, height: side.height, darkest: side.darkest };
  return { board, sides: { top: sideInfo(top), bottom: sideInfo(bottom) }, ms: performance.now() - t0 };
}

// Tone regions for one side's image, in board millimetres. With `centre`, the image is
// placed so its centre lands there (how the bottom image lines up with the top).
function sideRegions(src, q, centre) {
  const { imageData, width: W, height: H } = src;
  const byColor = q.toneMode === 'color';
  let gray = toGray(imageData);
  if (q.blur > 0) gray = blur(gray, W, H, q.blur);
  if (q.invert && !byColor) gray = gray.map((v) => 1 - v);

  const mmPerPx = q.artWidth / W;
  const ox = centre ? centre[0] - (W * mmPerPx) / 2 : 0;
  const oy = centre ? centre[1] - (H * mmPerPx) / 2 : 0;
  const sample = (x, y) => {
    const px = Math.min(W - 1, Math.max(0, Math.floor((x - ox) / mmPerPx)));
    const py = Math.min(H - 1, Math.max(0, Math.floor((y - oy) / mmPerPx)));
    return gray[py * W + px];
  };

  const tones = tonesOf(q);
  const toMm = (loop) => loop.map(([x, y]) => [ox + x * mmPerPx, oy + y * mmPerPx]);
  let labels = null;
  if (byColor) {
    // Each colour's pixels become a shape of their own; earlier (darker) tones win where
    // shapes meet after smoothing, so tones never overlap.
    labels = colorLabels(imageData, src.alpha, tones.map((t) => t.color), q.colorTolerance);
    const darker = darkerShapes(tones, q);
    tones.forEach((tone, k) => {
      let field = Float32Array.from(labels, (l) => (l === k ? 0 : 1));
      if (q.blur > 0) field = blur(field, W, H, q.blur);
      const loops = traceContours(field, W, H, 0.5, false).map(toMm);
      darker.add(tone, loops);
      const own = gray.filter((_, i) => labels[i] === k);
      tone.low = own.length ? percentile(own, 0.02) : 0;
      tone.threshold = Math.min(1, Math.max(tone.low + 0.03, (own.length ? percentile(own, 0.98) : 1) + 0.01));
    });
  } else {
    // Each threshold gives a cumulative "darker than" shape; a tone is the band between
    // its threshold and all darker ones. Smoothing and snapping each shape on its own can
    // leave a darker shape poking out of a lighter one, so subtracting just the previous
    // shape let close thresholds (many tones) overlap a darker tone and short its copper.
    const darker = darkerShapes(tones, q);
    for (const tone of tones) darker.add(tone, traceContours(gray, W, H, tone.threshold, false).map(toMm));
  }
  yieldToFree(tones, q);
  const active = tones.filter((t) => t.style !== 'none' && t.region.length);
  return {
    gray,
    labels,
    tones,
    active,
    sample,
    darkest: percentile(gray, 0.01),
    width: W,
    height: H,
    box: [ox, oy, ox + W * mmPerPx, oy + H * mmPerPx],
    get opaqueShape() {
      return opaqueShape(src, mmPerPx, ox, oy, q);
    },
    get shape() {
      return this.active.length ? union(this.active.flatMap((t) => t.region)) : [];
    },
  };
}

// Tone regions, darkest first: each tone's shape minus everything darker. A free-angle tone
// is cut by the darker tones' free shapes, even where they are snapped: a snapped shape bends
// outwards, and darker wins, so a snapped black border took a thin red wedge beside it whole.
// The snapped tone gives way afterwards (yieldToFree). Free shapes of snapped tones are only
// made when the side mixes both, so boards of one kind come out as before.
function darkerShapes(tones, q) {
  const mixed = tones.some((t) => snapOf(q, t)) && tones.some((t) => !snapOf(q, t));
  let taken = [], loose = [];
  const plus = (a, b) => (a.length ? union([...a, ...b]) : b);
  return {
    add(tone, loops) {
      const snap = snapOf(q, tone);
      const shape = buildShape(loops, q, snap);
      const cut = snap || !mixed ? taken : loose;
      tone.region = dropSlivers(cut.length ? difference(shape, cut) : shape, 0.5);
      taken = plus(taken, shape);
      if (mixed) loose = plus(loose, snap ? buildShape(loops, q, false) : shape);
    },
  };
}

// Snapped tones lose what lighter free tones took back from their bends (darkerShapes). Beside
// a free tone, darker or lighter, a snapped tone has that tone's slanted edges, so on a side
// with both kinds every snapped tone is marked `freeEdges` (tracks made as for straight tracks
// in a free shape; its 0°/45°/90° edges stay as they are).
function yieldToFree(tones, q) {
  if (!tones.some((t) => snapOf(q, t)) || !tones.some((t) => !snapOf(q, t))) return;
  tones.forEach((tone, k) => {
    if (!snapOf(q, tone)) return;
    tone.freeEdges = true;
    const free = tones.slice(k + 1).filter((t) => !snapOf(q, t) && t.region.length).flatMap((t) => t.region);
    if (tone.region.length && free.length) tone.region = dropSlivers(difference(tone.region, free), 0.5);
  });
}

const centreOf = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];

const isCopperStyle = (style) => !style.startsWith('silk-') && style !== 'bare';

// The image's opaque area (alpha ≥ 50 %) in mm, Clipper paths, holes included. It is the
// board outline as drawn: traced at full resolution with no smoothing or 45° snapping, on
// pixel edges (so it lines up with the source image), sharp corners restored. Specks and
// holes under `minArea` are dropped (too small to mill). Without transparency it is the
// image's rectangle.
function opaqueShape(src, mmPerPx, ox, oy, q) {
  const { alpha, width: W, height: H } = src;
  const rect = toClip([[[ox, oy], [ox + W * mmPerPx, oy], [ox + W * mmPerPx, oy + H * mmPerPx], [ox, oy + H * mmPerPx]]]);
  if (!alpha) return rect;
  // A transparent 1 px frame, so shapes touching the image border close on its edge.
  const pw = W + 2;
  const field = new Float32Array(pw * (H + 2)).fill(1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) field[(y + 1) * pw + x + 1] = 1 - alpha[y * W + x] / 255;
  const loops = traceContours(field, pw, H + 2, 0.5, false).map((loop) => loop.map(([x, y]) => [ox + (x - 1) * mmPerPx, oy + (y - 1) * mmPerPx]));
  const traced = union(toClip(loops), 'evenodd').filter((path) => Math.abs(area(path)) >= q.minArea);
  const out = [];
  for (const poly of fromClip(traced)) {
    // Merge collinear points first, so straight runs are single long edges and the cut
    // corners stand out; only then smooth away pixel steps.
    const runs = simplifyPolygon(poly, 0.05 * mmPerPx);
    const s = runs && simplifyPolygon(sharpenCorners(runs, mmPerPx), 0.25 * mmPerPx);
    if (s) out.push(s);
  }
  const shape = union(toClip(out), 'evenodd');
  return shape.length ? shape : rect;
}

// Marching squares cuts every sharp corner with a short diagonal (about 0.7 px). Where a
// short edge sits between two long ones that meet at an angle, both of its ends move to
// where the long edges' lines cross, which restores the corner. Curves are made of short
// edges only, so they stay as they are.
function sharpenCorners(pts, px) {
  const n = pts.length;
  const len = (i) => Math.hypot(pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1]);
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n], d = pts[(i + 2) % n];
    if (len(i) < 1.6 * px && len((i + n - 1) % n) > 3 * px && len((i + 1) % n) > 3 * px) {
      const u = [b[0] - a[0], b[1] - a[1]], v = [d[0] - c[0], d[1] - c[1]];
      const cr = u[0] * v[1] - u[1] * v[0];
      if (Math.abs(cr) > 0.34 * Math.hypot(...u) * Math.hypot(...v)) {
        // a + t·u meets c + s·v
        const t = ((c[0] - a[0]) * v[1] - (c[1] - a[1]) * v[0]) / cr;
        const x = [a[0] + t * u[0], a[1] + t * u[1]];
        if (Math.hypot(x[0] - (b[0] + c[0]) / 2, x[1] - (b[1] + c[1]) / 2) < 1.6 * px) {
          out.push(x);
          i++; // c is replaced too
          if (i === n) out.shift(); // the corner wrapped onto the first point
          continue;
        }
      }
    }
    out.push(b);
  }
  return out;
}

// The grey level that a fraction q of the pixels are darker than (0…1).
function percentile(gray, q) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, Math.round(gray[i] * 255)))]++;
  let need = q * gray.length;
  for (let v = 0; v < 256; v++) if ((need -= hist[v]) <= 0) return v / 255;
  return 1;
}

// A tone's line widths, light end → dark end; equal widths mean no shading. Projects
// from before shading have neither and use `fallback` (the old single width).
function toneWidths(q, i, fallback) {
  const a = q[`wMin${i}`] ?? fallback, b = q[`wMax${i}`] ?? fallback;
  return [Math.min(a, b), Math.max(a, b)];
}

// Thins tracks that carry a `widthAt` (thin where the image is light, thick where it is
// dark). Runs last, after clearance repair: repair checked them at their full width, and
// thinning only widens every gap. Pieces of one track share a net, so they may touch end
// to end.
function applyShading(list) {
  const out = [];
  let k = 0;
  for (const { widthAt, ...t } of list) {
    if (!widthAt) {
      out.push(t);
      continue;
    }
    const pieces = splitByWidth(t.pts, t.closed, widthAt);
    const net = t.net ?? (pieces.length > 1 ? `ART_${t.layer[0]}S${++k}` : undefined);
    for (const piece of pieces) out.push({ ...t, ...piece, ...(net && { net }) });
  }
  return out;
}

function followedShape(outline, top, bottom) {
  if (outline === 'rect') return null;
  if (outline === 'alpha') return top.opaqueShape;
  let shape = top.shape;
  if (outline === 'contour-bottom' && bottom) shape = bottom.shape;
  if (outline === 'contour-union' && bottom) shape = union([...top.shape, ...bottom.shape]);
  return shape.length ? shape : null;
}

// Textures every tone of one side. `side` is 'F' or 'B' (layer prefix). Copper tones are
// shrunk by half the clearance on every side, so copper in neighbouring tones always
// keeps the full clearance; `holes` (part keep-outs) and `keepouts` (discs around the
// other side's vias) are cut out first, and `viaOk` can veto via spots.
function textureSide(sideData, q, { side, holes = [], keepouts = [], anchors = [], rng, viaOk = () => true }) {
  const tracks = [], vias = [], zones = [], windows = [], silk = [];
  const cu = `${side}.Cu`, silkLayer = `${side}.SilkS`;
  const newVia = (v, exposed, extra = {}) => ({ ...v, diameter: q.viaDiameter, drill: q.viaDrill, exposed, side, ...extra });
  const allKeepouts = [...keepouts, ...viaDiscs(anchors, q.clearance)];
  let ringCount = 0;
  for (const tone of sideData.active) {
    const region = holes.length ? difference(tone.region, holes) : tone.region;
    // Free-angle shapes lose a few µm of the gap to rounding (every offset of a slanted edge
    // rounds to whole µm, and rings take several): a track came 0.247 mm from a pour at 0.25.
    // (A snapped tone beside a free one has its slanted edges.)
    const shrunk = offset(region, -q.clearance / 2 - (snapOf(q, tone) && !tone.freeEdges ? 0 : 0.005), 'miter', 4);
    let copper = allKeepouts.length ? difference(shrunk, allKeepouts) : shrunk;
    // Traces and mazes: rings/cells are spaced for the widest trace, then each trace is
    // thinned where the image is lighter.
    const [wMin, wMax] = toneWidths(q, tone.index, q.traceWidth);
    // Where tracks are ringed: for straight tracks in a free-angle shape, an octilinear fit
    // inside the region (fitInside, runs leave it by at most a ring pitch), else the region. The
    // snapped region may poke 25 µm out of the free one (insideOctilinear) and shrinks 25 µm
    // more, so its rings stay inside the free copper; the cut below is a safeguard.
    const straight = straightTracks(q, tone)
      ? insideOctilinear(region, sideData.clippedTo?.[isCopperStyle(tone.style) ? 'copper' : 'other'], wMax + q.clearance)
      : null;
    const ringShrunk = straight ? offset(straight, -q.clearance / 2 - 0.03, 'miter', 4) : shrunk;
    let ringCopper = straight ? (allKeepouts.length ? difference(ringShrunk, allKeepouts) : ringShrunk) : copper;
    const shade = shadeOf(sideData, tone);
    const tq = { ...q, traceWidth: wMax };
    // Tracks get their shading as `widthAt`, applied after repair (applyShading).
    const shading = wMin < wMax ? { widthAt: (x, y) => quantizeWidth(shade(x, y), wMin, wMax) } : {};
    switch (tone.style) {
      case 'traces':
      case 'traces-masked': {
        const exposed = tone.style === 'traces';
        // Anchors (vias from the other side that traces may run into) keep their copper
        // when a ring passes over them; the rest are cut out, so rings flow around them.
        let near = [];
        if (anchors.length) {
          const open = keepouts.length ? difference(ringShrunk, keepouts) : ringShrunk;
          near = anchorsNearRings(contourRings(open, tq), anchors, q.viaDiameter / 2);
          const far = anchors.filter((a) => !near.includes(a));
          const out = [...keepouts, ...viaDiscs(far, q.clearance)];
          copper = out.length ? difference(shrunk, out) : shrunk;
          ringCopper = straight ? (out.length ? difference(ringShrunk, out) : ringShrunk) : copper;
        }
        const viaArea = fromClip(offset(straight ? intersection(copper, ringCopper) : copper, -q.viaDiameter / 2, 'miter', 4));
        const art = cutRings(contourRings(ringCopper, tq), tq, rng, (x, y) => pointInPolys(x, y, viaArea) && viaOk(x, y), near);
        ringCount += art.ringCount;
        // Straight tracks stop where the free shape ends (a trace's edge stays inside it).
        const cutTracks = straight ? cutToShape(art.tracks, offset(copper, -wMax / 2, 'miter', 4), wMax) : art.tracks;
        for (const t of cutTracks) tracks.push({ ...t, layer: cu, exposed, ...shading });
        for (const v of art.vias) vias.push({ ...v, art: true, exposed, side });
        break;
      }
      case 'pour':
      case 'pour-vias':
      case 'pour-via-field':
      case 'pour-masked': {
        // Copper narrower than a fab can etch goes (an opening, clipped to the area so it only
        // removes): a free-angle border pour left 0.05 mm hairlines up to 90 mm long along a
        // panel edge, which flake off or etch away on a real board. Round, because mitred joins
        // on a finely traced slanted edge kept a hairline alive as a chain of points; corners
        // round by 0.05 mm, which a pour can spare.
        const h = MIN_COPPER / 2;
        copper = intersection(copper, offset(offset(copper, -h, 'round', 2, 0.005), h, 'round', 2, 0.005));
        copper = separatePieces(copper, q.clearance);
        if (copper.length) zones.push({ layer: cu, polys: fromClip(copper), exposed: tone.style !== 'pour-masked' });
        // Via holes through the gold: denser where the image is darker (as Via density) or an even
        // field. Each via sits wholly inside the pour, so it is part of its copper (nets.js joins
        // them) and may sit as close as the fab drills holes of one net (pourViaPitch).
        if (tone.style === 'pour-vias') for (const v of viaDensity(copper, q, shade, viaOk, pourViaPitch(q))) vias.push(newVia(v, true));
        if (tone.style === 'pour-via-field') for (const v of viaField(copper, q, viaOk, pourViaPitch(q))) vias.push(newVia(v, true));
        break;
      }
      case 'grid': {
        // Grid lines cross each other, so they share a net (one piece of copper).
        const net = `ART_GRID_${side}${tone.index}`;
        for (const t of copperGrid(copper, q)) tracks.push({ ...t, layer: cu, width: q.gridWidth, net, fixed: true, exposed: true });
        break;
      }
      case 'maze': {
        const m = maze(copper, tq, rng, `ART_MAZE_${side}${tone.index}`, viaOk);
        for (const t of m.tracks) tracks.push({ ...t, layer: cu, width: wMax, fixed: true, exposed: true, ...shading });
        for (const v of m.vias) vias.push(newVia(v, true));
        break;
      }
      case 'via-rings':
      case 'via-field':
        for (const v of tone.style === 'via-rings' ? viaRings(copper, q, viaOk) : viaField(copper, q, viaOk)) vias.push(newVia(v, true));
        break;
      case 'via-density':
        for (const v of viaDensity(copper, q, shade, viaOk)) vias.push(newVia(v, true));
        break;
      case 'silk-hatch': {
        // Lines thicken where it is darker; never so thick that neighbours merge.
        const [hMin, hMax0] = toneWidths(q, tone.index, q.silkWidth);
        const hMax = Math.max(hMin, Math.min(hMax0, q.silkPitch - 0.1));
        const widthAt = (x, y) => quantizeWidth(shade(x, y), hMin, hMax);
        for (const line of hatch(offset(region, -hMax / 2, 'miter', 4), q.silkPitch, q.hatchAngle)) {
          for (const piece of hMin < hMax ? splitByWidth(line, false, widthAt) : [{ pts: line, width: hMin }]) {
            silk.push({ kind: 'line', layer: silkLayer, width: piece.width, pts: piece.pts, closed: false });
          }
        }
        break;
      }
      case 'silk-crosshatch':
        for (const piece of crosshatch(region, q, shade)) silk.push({ kind: 'line', layer: silkLayer, width: piece.width, pts: piece.pts, closed: false });
        break;
      case 'silk-stipple':
        for (const d of stipple(region, q, shade, rng)) silk.push({ kind: 'dot', layer: silkLayer, ...d });
        break;
      case 'silk-iso': {
        const dark = Math.max(tone.low, Math.min(sideData.darkest, tone.threshold - 0.02));
        for (const pts of isoLines(sideData, offset(region, -q.silkWidth / 2, 'miter', 4), dark, tone.threshold, q.isoLevels ?? 8)) {
          silk.push({ kind: 'line', layer: silkLayer, width: q.silkWidth, pts, closed: false });
        }
        break;
      }
      case 'silk-contour': {
        const inner = offset(region, -q.silkWidth / 2, 'miter', 4);
        let lines = silkContours(straight ? offset(straight, -q.silkWidth / 2, 'miter', 4) : inner, q);
        if (straight) lines = cutToShape(lines, offset(inner, -q.silkWidth / 2, 'miter', 4), q.silkWidth);
        for (const r of lines) silk.push({ kind: 'line', layer: silkLayer, width: q.silkWidth, ...r });
        break;
      }
      case 'silk-dots':
        for (const d of halftoneDots(region, q, shade)) silk.push({ kind: 'dot', layer: silkLayer, ...d });
        break;
      case 'bare':
        if (copper.length) windows.push({ layer: `${side}.Mask`, polys: fromClip(copper) });
        break;
    }
  }
  return { tracks, vias, zones, windows, silk, ringCount };
}

const endKey = ([x, y]) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`;

// Keep-out discs (Clipper paths) of via radius + clearance around each via.
const viaDiscs = (vs, clearance) => (vs.length ? toClip(vs.map((v) => disc(v.x, v.y, v.diameter / 2 + clearance))) : []);

// A 16-gon around (x, y) whose edges stay outside radius r (circumscribed).
function disc(x, y, r) {
  const R = r / Math.cos(Math.PI / 16);
  return Array.from({ length: 16 }, (_, i) => [x + R * Math.cos((i * Math.PI) / 8), y + R * Math.sin((i * Math.PI) / 8)]);
}

// Whether a tone's shape is snapped to 0°/45°/90° (each tone has its own setting).
const snapOf = (q, tone) => q[`snap${tone.index}`] !== false;

// Whether a tone keeps 0°/45°/90° tracks inside a free-angle shape (its own setting too). Only
// textures made of rings have tracks that would follow the shape's angles.
// A snapped tone beside a free one (`freeEdges`, yieldToFree) has that tone's slanted edges, so
// its tracks are made the same way.
const straightTracks = (q, tone) =>
  RING_STYLES.includes(tone.style) && (snapOf(q, tone) ? !!tone.freeEdges : q[`snapTracks${tone.index}`] !== false);

// The region (Clipper paths) with every edge at 0°/45°/90°, lying inside it: a PCB-style fit
// of long runs and 45° turns (fitInside). Edges on the board outline (`clippedTo`, the area
// the tone was clipped to) stay as they are, as on a snapped shape: the region is merged with
// everything outside that area before fitting and clipped back after. Snapping them too turned
// a long slanted outline into a fine staircase, or one deep bend that emptied a thin border band.
function insideOctilinear(region, clippedTo, maxDev) {
  let shape = region;
  if (clippedTo?.length) {
    const xs = fromClip(clippedTo).flat(), pad = 10;
    const [x0, y0, x1, y1] = [Math.min(...xs.map((q) => q[0])) - pad, Math.min(...xs.map((q) => q[1])) - pad, Math.max(...xs.map((q) => q[0])) + pad, Math.max(...xs.map((q) => q[1])) + pad];
    // Grown 10 µm so it overlaps the region's edges on the outline instead of just touching them.
    const outside = offset(difference(toClip([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]]), clippedTo), 0.01, 'miter', 4);
    shape = union([...region, ...outside]);
  }
  const polys = fromClip(shape);
  const out = [];
  for (const poly of polys) {
    // Which side of this loop the region is on (outer boundaries and holes run opposite ways):
    // test a point just left of its longest edge.
    let best = 0, mid = null, nx = 0, ny = 0;
    poly.forEach((p, i) => {
      const q = poly[(i + 1) % poly.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len > best) [best, mid, nx, ny] = [len, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], (q[1] - p[1]) / len, -(q[0] - p[0]) / len];
    });
    if (!mid) continue;
    const e = Math.min(0.001, best / 4);
    const s = fitInside(poly, pointInPolys(mid[0] - nx * e, mid[1] - ny * e, polys), maxDev);
    if (s) out.push(s);
  }
  // Where a run crosses a narrow part or pokes out at a corner, the intersection keeps the
  // result inside, give or take 25 µm (rings shrink that much more, textureSide): an exact cut
  // left slivers of slanted edge that the rings carried inwards. What it still cuts is bent
  // straight again.
  if (!out.length) return [];
  return straightenInside(intersection(union(toClip(out), 'nonzero'), offset(region, 0.025, 'round', 2, 0.002)));
}

// Clipper paths with every edge that isn't exactly 0°/45°/90° in whole µm replaced by a
// straight and a 45° run bent into the area (Clipper's loops have their area on the left).
// The cut above leaves short slanted pieces where a fitted run poked out at a corner, and the
// rings carried them inwards.
function straightenInside(paths) {
  const out = paths.map((path) => {
    const res = [];
    path.forEach((A, i) => {
      const B = path[(i + 1) % path.length];
      res.push(A);
      const dx = B.X - A.X, dy = B.Y - A.Y, ax = Math.abs(dx), ay = Math.abs(dy);
      if (!dx || !dy || ax === ay) return;
      const diag = Math.min(ax, ay), straight = Math.max(ax, ay) - diag, sx = Math.sign(dx), sy = Math.sign(dy);
      const S = ax > ay ? { X: A.X + sx * straight, Y: A.Y } : { X: A.X, Y: A.Y + sy * straight };
      const D = { X: A.X + sx * diag, Y: A.Y + sy * diag };
      // Left of A→B (the area's side) has a positive cross product.
      res.push(dx * (S.Y - A.Y) - dy * (S.X - A.X) > 0 ? S : D);
    });
    return res;
  });
  return union(out, 'nonzero');
}

// Lines ({ pts, closed }) cut to the parts inside `area` (Clipper paths); pieces shorter than
// `min` go. Tracks keep their other fields.
function cutToShape(lines, area, min) {
  const polys = fromClip(area);
  return lines.flatMap((t) => clipPolylines([t.closed ? [...t.pts, t.pts[0]] : t.pts], polys)
    .filter((pts) => pts.length > 1 && polylineLength(pts) >= min)
    .map((pts) => ({ ...t, pts, closed: false })));
}

export function buildShape(loops, p, snap = true) {
  if (!loops.length) return [];
  let paths = union(toClip(loops), 'evenodd');
  if (p.smooth > 0) {
    // Morphological open then close: drops specks/hairlines, fills pinholes/nicks.
    paths = offset(offset(paths, -p.smooth, 'round'), p.smooth, 'round');
    paths = offset(offset(paths, p.smooth, 'round'), -p.smooth, 'round');
  }
  paths = paths.filter((path) => Math.abs(area(path)) >= p.minArea);

  const simplify = snap ? snapPolygon : simplifyPolygon;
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

// `followed` is the shape a shape-following outline grows from, or null for a rectangle.
function makeOutline(followed, [x0, y0, x1, y1], p) {
  if (p.outline === 'alpha') return fromClip(followed);
  if (followed?.length) {
    return fromClip(offset(followed, p.margin, 'round').filter((path) => area(path) > 0));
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

// Openings on the side each item was made for; a via is only opened on its own side
// (it stays tented on the other).
function maskOpenings(board, tracks, vias, zones, windows, move, p) {
  const out = [];
  const grow = 2 * p.maskExpansion;
  const maskOf = (layer) => `${layer[0]}.Mask`;
  for (const t of tracks) {
    if (t.exposed) out.push({ kind: 'track', layer: maskOf(t.layer), pts: t.pts, closed: t.closed, width: t.width + grow });
  }
  for (const v of vias) {
    if (p.tentVias) continue;
    if (v.exposed) out.push({ kind: 'circle', layer: `${v.side ?? 'F'}.Mask`, x: v.x, y: v.y, diameter: v.diameter + grow });
    if (v.exposedB) out.push({ kind: 'circle', layer: 'B.Mask', x: v.x, y: v.y, diameter: v.diameter + grow });
  }
  // Copper areas and bare-board windows are openings shaped like their region.
  for (const z of zones) {
    if (z.exposed) out.push({ kind: 'poly', layer: maskOf(z.layer), polys: fromClip(offset(toClip(z.polys.map(move)), p.maskExpansion, 'miter', 4)) });
  }
  for (const w of windows) out.push({ kind: 'poly', layer: w.layer, polys: w.polys.map(move) });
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
    ref: c.ref,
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
