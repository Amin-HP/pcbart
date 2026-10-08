// Fill textures for tone regions that aren't contour traces: hatching (copper grid or
// silkscreen), crosshatch, halftone dots, stipple, contour lines (outline rings and
// brightness levels), via rings, via fields, via density and mazes. Regions come in as
// Clipper paths; output is in mm. `shade(x, y)` (0 light … 1 dark inside the tone, see
// shading.js) drives the textures that follow the image's shading.
import { fromClip, offset, clipLines, pointInPolys, separatePieces } from '../geom/clip.js';
import { bbox, cumulativeClosed, pointAtClosed, simplifyClosedIndices } from '../geom/polyline.js';
import { traceContours } from '../image/contours.js';
import { contourRings } from './contourFill.js';
import { splitByWidth } from './shading.js';

// Parallel lines `pitch` apart at `angle` degrees, clipped to the region. Lines sit on a
// global grid (not per region) so hatching lines up across separate islands.
export function hatch(region, pitch, angle) {
  const polys = fromClip(region);
  if (!polys.length) return [];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of polys) {
    const [a, b, c, d] = bbox(poly);
    x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
  }
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad), dy = Math.sin(rad); // along the lines
  const nx = -dy, ny = dx; // across the lines
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const across = corners.map(([x, y]) => x * nx + y * ny);
  const along = corners.map(([x, y]) => x * dx + y * dy);
  const a0 = Math.min(...along) - 1, a1 = Math.max(...along) + 1;
  const lines = [];
  for (let k = Math.ceil(Math.min(...across) / pitch); k * pitch <= Math.max(...across); k++) {
    const o = k * pitch;
    lines.push([[nx * o + dx * a0, ny * o + dy * a0], [nx * o + dx * a1, ny * o + dy * a1]]);
  }
  return clipLines(lines, region);
}

// Copper crosshatch with a border trace, like a hatched copper zone. Each piece of the
// region is its own piece of copper, so pieces keep the clearance between their traces.
export function copperGrid(region, p) {
  const inner = separatePieces(offset(region, -p.gridWidth / 2, 'miter', 4), p.clearance + p.gridWidth);
  const lines = [...hatch(inner, p.gridPitch, 45), ...hatch(inner, p.gridPitch, 135)];
  const border = fromClip(inner);
  return [
    ...lines.map((pts) => ({ pts, closed: false })),
    ...border.map((pts) => ({ pts, closed: true })),
  ];
}

// Silkscreen halftone: a staggered dot grid where darker pixels get bigger dots.
// `shade(x, y)` returns 0 (lightest in this tone) … 1 (darkest).
export function halftoneDots(region, p, shade) {
  const inner = fromClip(offset(region, -p.dotPitch * 0.45, 'miter', 4));
  if (!inner.length) return [];
  const [x0, y0, x1, y1] = inner.map(bbox).reduce((a, b) => [
    Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
  ]);
  const rowStep = p.dotPitch * Math.sqrt(3) / 2;
  const rMin = 0.1, rMax = p.dotPitch * 0.45;
  const dots = [];
  for (let row = Math.floor(y0 / rowStep); row * rowStep <= y1; row++) {
    const y = row * rowStep;
    const shift = row % 2 ? p.dotPitch / 2 : 0;
    for (let x = Math.floor(x0 / p.dotPitch) * p.dotPitch + shift; x <= x1; x += p.dotPitch) {
      if (!pointInPolys(x, y, inner)) continue;
      const r = rMin + (rMax - rMin) * Math.sqrt(Math.max(0, Math.min(1, shade(x, y))));
      dots.push({ x, y, r });
    }
  }
  return dots;
}

// Silkscreen lines that follow the outline, like the copper rings but in white ink.
export function silkContours(region, p) {
  const inner = offset(region, -0.05, 'miter', 4);
  const rings = contourRings(inner, { traceWidth: p.silkWidth, clearance: p.silkPitch - p.silkWidth, maxRings: 0 });
  return rings.filter((r) => r.pts.length >= 3).map((r) => ({ pts: r.pts, closed: true }));
}

// Hatch layers that build up with darkness, like pen shading: lines at `angle` from the
// lightest level, then at +90°, then at +45° in the darkest parts. Returns silk lines.
export function crosshatch(region, p, shade) {
  const inner = offset(region, -p.silkWidth / 2, 'miter', 4);
  const layers = [[p.hatchAngle, 0.12], [p.hatchAngle + 90, 0.45], [p.hatchAngle + 45, 0.75]];
  const out = [];
  for (const [angle, from] of layers) {
    for (const line of hatch(inner, p.silkPitch, angle)) {
      for (const piece of splitByWidth(line, false, (x, y) => (shade(x, y) >= from ? p.silkWidth : 0), { minRun: p.silkPitch })) out.push(piece);
    }
  }
  return out;
}

// Stipple: same-size dots scattered at random, more of them where it is darker. Dots
// come from a jittered grid half the dot pitch apart, each kept with a chance equal to
// the shade, and never overlapping.
export function stipple(region, p, shade, rng) {
  const r = Math.max(0.1, p.dotPitch * 0.18);
  const inner = fromClip(offset(region, -r, 'miter', 4));
  if (!inner.length) return [];
  const [x0, y0, x1, y1] = boundsOf(inner);
  const pitch = p.dotPitch * 0.5;
  const placed = new NearGrid(2 * r + 0.08);
  const dots = [];
  for (let j = Math.floor(y0 / pitch); j * pitch <= y1; j++) {
    for (let i = Math.floor(x0 / pitch); i * pitch <= x1; i++) {
      const x = (i + rng()) * pitch, y = (j + rng()) * pitch;
      if (rng() >= shade(x, y) || !pointInPolys(x, y, inner)) continue;
      if (placed.tryAdd(x, y)) dots.push({ x, y, r });
    }
  }
  return dots;
}

// Contour lines of the image itself: `levels` brightness levels between the tone's
// light and dark ends, traced like a topographic map and clipped to the region. Lines
// crowd together where the shading changes quickly. `img` = { gray, width, height, box }.
export function isoLines(img, region, lo, hi, levels) {
  const { gray, width: W, height: H, box } = img;
  const k = (box[2] - box[0]) / W;
  const lines = [];
  for (let n = 1; n <= levels; n++) {
    const level = hi - ((hi - lo) * n) / (levels + 1);
    for (const loop of traceContours(gray, W, H, level, false)) {
      if (loop.length < 3) continue;
      // Marching squares gives a point per pixel edge; thin to ~1/4 pixel accuracy.
      const kept = simplifyClosedIndices(loop, 0.25).map((i) => loop[i]);
      if (kept.length < 3) continue;
      const pts = kept.map(([x, y]) => [box[0] + x * k, box[1] + y * k]);
      lines.push([...pts, pts[0]]);
    }
  }
  return clipLines(lines, region);
}

// Vias whose density follows the shading: a square grid one via pitch apart (so vias keep
// clearance), with Floyd–Steinberg error diffusion deciding which grid points get a via.
// Dark areas fill up, light areas get a sparse, even scatter.
export function viaDensity(copper, p, shade, viaOk = () => true) {
  const pitch = (p.viaDiameter + p.clearance) * p.viaSpacing;
  const inner = fromClip(offset(copper, -p.viaDiameter / 2, 'miter', 4));
  if (!inner.length) return [];
  const [x0, y0, x1, y1] = boundsOf(inner);
  const i0 = Math.floor(x0 / pitch), i1 = Math.ceil(x1 / pitch);
  const cols = i1 - i0 + 1;
  let err = new Float64Array(cols + 2), next = new Float64Array(cols + 2);
  const out = [];
  for (let j = Math.floor(y0 / pitch), row = 0; j * pitch <= y1; j++, row++) {
    const ltr = row % 2 === 0; // serpentine scan avoids drifting patterns
    for (let c = 0; c < cols; c++) {
      const col = ltr ? c : cols - 1 - c;
      const x = (i0 + col) * pitch, y = j * pitch;
      const inside = pointInPolys(x, y, inner);
      const v = (inside ? shade(x, y) : 0) + err[col + 1];
      const on = inside && v >= 0.5;
      const e = inside ? v - (on ? 1 : 0) : 0;
      const dir = ltr ? 1 : -1;
      err[col + 1 + dir] += (e * 7) / 16;
      next[col + 1 - dir] += (e * 3) / 16;
      next[col + 1] += (e * 5) / 16;
      next[col + 1 + dir] += e / 16;
      if (on && viaOk(x, y)) out.push({ x, y });
    }
    [err, next] = [next, err];
    next.fill(0);
  }
  return out;
}

// Rows of vias following the outline (like the edge of a halo). The copper region is
// filled with via-sized rings one via pitch apart, and vias are spread along each ring.
// `viaOk(x, y)` can veto a spot (e.g. copper on the other side of the board).
export function viaRings(copper, p, viaOk = () => true) {
  const pitch = p.viaDiameter + p.clearance;
  const rings = contourRings(copper, { traceWidth: p.viaDiameter, clearance: p.clearance, maxRings: 0 });
  const placed = new NearGrid(pitch);
  const out = [];
  for (const { pts } of rings) {
    const cum = cumulativeClosed(pts);
    const L = cum[cum.length - 1];
    const n = Math.max(1, Math.floor(L / (pitch * p.viaSpacing)));
    for (let k = 0; k < n; k++) {
      const [x, y] = pointAtClosed(pts, cum, (k * L) / n);
      if (viaOk(x, y) && placed.tryAdd(x, y)) out.push({ x, y });
    }
  }
  return out;
}

// A staggered grid of vias filling the region.
export function viaField(copper, p, viaOk = () => true) {
  const pitch = (p.viaDiameter + p.clearance) * p.viaSpacing;
  const inner = fromClip(offset(copper, -p.viaDiameter / 2, 'miter', 4));
  if (!inner.length) return [];
  const [x0, y0, x1, y1] = boundsOf(inner);
  const rowStep = (pitch * Math.sqrt(3)) / 2;
  const out = [];
  for (let row = Math.floor(y0 / rowStep); row * rowStep <= y1; row++) {
    const y = row * rowStep;
    const shift = row % 2 ? pitch / 2 : 0;
    for (let x = Math.floor(x0 / pitch) * pitch + shift; x <= x1; x += pitch) {
      if (pointInPolys(x, y, inner) && viaOk(x, y)) out.push({ x, y });
    }
  }
  return out;
}

// A maze of traces on a square grid: a random spanning forest (depth-first, with a bias
// to keep going straight), thinned by dropping some links, with vias at dead ends.
// The grid cell is wide enough that neighbouring branches keep clearance, and a via at
// a dead end keeps clearance from the branches beside it. Each connected piece is one net.
export function maze(copper, p, rng, netPrefix, viaOk = () => true) {
  const w = p.traceWidth;
  const r = p.viaDiameter / 2;
  const cell = Math.max(w + p.clearance, r + p.clearance + w / 2);
  const inner = fromClip(offset(copper, -w / 2, 'miter', 4));
  if (!inner.length) return { tracks: [], vias: [] };
  const viaArea = fromClip(offset(copper, -r, 'miter', 4));

  const [x0, y0, x1, y1] = boundsOf(inner);
  const nodes = new Map();
  const key = (i, j) => i * 100000 + j;
  for (let i = Math.ceil(x0 / cell); i * cell <= x1; i++) {
    for (let j = Math.ceil(y0 / cell); j * cell <= y1; j++) {
      if (pointInPolys(i * cell, j * cell, inner)) nodes.set(key(i, j), { i, j, x: i * cell, y: j * cell, links: [] });
    }
  }
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  // The whole link must be inside, not just its ends: a link can cut across a notch (a
  // keep-out disc around a via on the other side) between two nodes outside it. Points
  // every tenth of a cell leave at most ~1 µm unseen against a via-sized notch.
  const linkOk = new Map();
  const step = (n, d) => {
    const m = nodes.get(key(n.i + DIRS[d][0], n.j + DIRS[d][1]));
    return m && linkInside(n, m) ? m : null;
  };
  const linkInside = (a, b) => {
    const k = key(a.i, a.j) < key(b.i, b.j) ? `${key(a.i, a.j)}-${key(b.i, b.j)}` : `${key(b.i, b.j)}-${key(a.i, a.j)}`;
    if (!linkOk.has(k)) {
      let ok = true;
      for (let t = 1; t < 10 && ok; t++) ok = pointInPolys(a.x + ((b.x - a.x) * t) / 10, a.y + ((b.y - a.y) * t) / 10, inner);
      linkOk.set(k, ok);
    }
    return linkOk.get(k);
  };

  // Spanning forest by randomised depth-first search.
  const visited = new Set();
  const order = [...nodes.values()];
  for (let k = order.length - 1; k > 0; k--) {
    const m = Math.floor(rng() * (k + 1));
    [order[k], order[m]] = [order[m], order[k]];
  }
  const links = [];
  for (const start of order) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack = [[start, -1]];
    while (stack.length) {
      const [n, prevDir] = stack[stack.length - 1];
      const options = [];
      for (let d = 0; d < 4; d++) {
        const m = step(n, d);
        if (m && !visited.has(m)) options.push([m, d]);
      }
      if (!options.length) {
        stack.pop();
        continue;
      }
      const straight = options.find(([, d]) => d === prevDir);
      const [m, d] = straight && rng() < p.mazeStraight ? straight : options[Math.floor(rng() * options.length)];
      visited.add(m);
      if (rng() >= p.mazeBreaks) links.push([n, m]);
      stack.push([m, d]);
    }
  }
  for (const [a, b] of links) {
    a.links.push(b);
    b.links.push(a);
  }

  // Connected pieces → nets.
  const comp = new Map();
  let nets = 0;
  for (const n of nodes.values()) {
    if (comp.has(n) || !n.links.length) continue;
    const id = nets++;
    const queue = [n];
    comp.set(n, id);
    while (queue.length) {
      for (const m of queue.pop().links) {
        if (!comp.has(m)) {
          comp.set(m, id);
          queue.push(m);
        }
      }
    }
  }

  // Trace polylines: chains between nodes that aren't simple pass-throughs.
  const used = new Set();
  const linkId = (a, b) => (key(a.i, a.j) < key(b.i, b.j) ? `${key(a.i, a.j)}-${key(b.i, b.j)}` : `${key(b.i, b.j)}-${key(a.i, a.j)}`);
  const tracks = [];
  for (const n of nodes.values()) {
    if (n.links.length === 0 || n.links.length === 2) continue;
    for (const first of n.links) {
      if (used.has(linkId(n, first))) continue;
      const pts = [[n.x, n.y]];
      let prev = n, cur = first;
      used.add(linkId(prev, cur));
      while (true) {
        pts.push([cur.x, cur.y]);
        if (cur.links.length !== 2) break;
        const next = cur.links[0] === prev ? cur.links[1] : cur.links[0];
        used.add(linkId(cur, next));
        prev = cur;
        cur = next;
      }
      tracks.push({ pts: simplifyCollinear(pts), closed: false, net: `${netPrefix}_${comp.get(n)}` });
    }
  }

  // Vias at dead ends.
  const placed = new NearGrid(p.viaDiameter + p.clearance);
  const vias = [];
  for (const n of nodes.values()) {
    if (n.links.length !== 1 || rng() >= p.viaRatio) continue;
    if (pointInPolys(n.x, n.y, viaArea) && viaOk(n.x, n.y) && placed.tryAdd(n.x, n.y)) vias.push({ x: n.x, y: n.y });
  }
  return { tracks, vias };
}

function simplifyCollinear(pts) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length - 1; k++) {
    const [a, b, c] = [out[out.length - 1], pts[k], pts[k + 1]];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) !== 0) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function boundsOf(polys) {
  return polys.map(bbox).reduce((a, b) => [
    Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]),
  ]);
}

// Accepts points that are at least `spacing` from every accepted point.
class NearGrid {
  constructor(spacing) {
    this.s = spacing;
    this.cells = new Map();
  }
  tryAdd(x, y) {
    const ci = Math.floor(x / this.s), cj = Math.floor(y / this.s);
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const [qx, qy] of this.cells.get(i * 1e6 + j) ?? []) {
          if ((qx - x) ** 2 + (qy - y) ** 2 < this.s * this.s - 1e-9) return false;
        }
      }
    }
    const k = ci * 1e6 + cj;
    if (!this.cells.has(k)) this.cells.set(k, []);
    this.cells.get(k).push([x, y]);
    return true;
  }
}
