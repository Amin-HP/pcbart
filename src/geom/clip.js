// Thin wrapper around Clipper (integer polygon booleans and offsetting).
// App geometry is in mm as [x, y] arrays; Clipper works in integer µm.
import ClipperLib from 'clipper-lib';

export const SCALE = 1000;

const JOIN = {
  miter: ClipperLib.JoinType.jtMiter,
  round: ClipperLib.JoinType.jtRound,
  square: ClipperLib.JoinType.jtSquare,
};
const FILL = {
  evenodd: ClipperLib.PolyFillType.pftEvenOdd,
  nonzero: ClipperLib.PolyFillType.pftNonZero,
};

export const toClip = (polys) =>
  polys.map((p) => p.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) })));

export const fromClip = (paths) => paths.map((p) => p.map((pt) => [pt.X / SCALE, pt.Y / SCALE]));

export function union(paths, fill = 'nonzero') {
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const out = [];
  c.Execute(ClipperLib.ClipType.ctUnion, out, FILL[fill], FILL[fill]);
  return out;
}

function boolean(type, subject, clip) {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const out = [];
  c.Execute(type, out, FILL.nonzero, FILL.nonzero);
  return out;
}

export const difference = (subject, clip) => boolean(ClipperLib.ClipType.ctDifference, subject, clip);
export const intersection = (subject, clip) => boolean(ClipperLib.ClipType.ctIntersection, subject, clip);

// Clips open polylines (mm) to a region (Clipper paths); returns the inside parts (mm).
export function clipLines(lines, region) {
  if (!lines.length || !region.length) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(toClip(lines), ClipperLib.PolyType.ptSubject, false);
  c.AddPaths(region, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctIntersection, tree, FILL.nonzero, FILL.nonzero);
  return fromClip(ClipperLib.Clipper.OpenPathsFromPolyTree(tree));
}

// The parts of open polylines (mm) inside polygons (mm, even-odd), exactly: points it keeps are
// the original ones, cuts land where segments cross an edge. Clipper's open-path clipping
// (clipLines) rounds to µm and can join the pieces of a line in the wrong order, which drew
// slanted jumps across a tone. Each stretch between crossings is in or out by its midpoint.
export function clipPolylines(lines, polys) {
  const edges = polys.flatMap((poly) => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]));
  if (!edges.length) return [];
  // Edges in horizontal bands: a ray at y and a segment only meet edges in their bands.
  let y0 = Infinity, y1 = -Infinity;
  for (const [a, b] of edges) {
    y0 = Math.min(y0, a[1], b[1]);
    y1 = Math.max(y1, a[1], b[1]);
  }
  const N = 256, band = Math.max((y1 - y0) / N, 1e-6);
  const bandOf = (y) => Math.max(0, Math.min(N, Math.floor((y - y0) / band)));
  const bands = Array.from({ length: N + 1 }, () => []);
  for (const e of edges) for (let k = bandOf(Math.min(e[0][1], e[1][1])); k <= bandOf(Math.max(e[0][1], e[1][1])); k++) bands[k].push(e);
  const inside = (x, y) => {
    if (y < y0 || y > y1) return false;
    let c = false;
    for (const [[xi, yi], [xj, yj]] of bands[bandOf(y)]) if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    return c;
  };
  const crossings = (a, b) => {
    const near = new Set();
    for (let k = bandOf(Math.min(a[1], b[1])); k <= bandOf(Math.max(a[1], b[1])); k++) for (const e of bands[k]) near.add(e);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ts = [];
    for (const [p, q] of near) {
      const ex = q[0] - p[0], ey = q[1] - p[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-15) continue; // parallel: the midpoint tests decide
      const t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / den;
      const u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / den;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
    }
    return ts.sort((s, t) => s - t);
  };
  const lerp = (a, b, t) => (t === 0 ? a : t === 1 ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  const out = [];
  for (const pts of lines) {
    let cur = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      const ts = [0, ...crossings(a, b), 1];
      for (let k = 0; k + 1 < ts.length; k++) {
        if (ts[k + 1] - ts[k] < 1e-12) continue;
        const m = lerp(a, b, (ts[k] + ts[k + 1]) / 2);
        if (inside(m[0], m[1])) {
          cur ??= [lerp(a, b, ts[k])];
          cur.push(lerp(a, b, ts[k + 1]));
        } else if (cur) {
          out.push(cur);
          cur = null;
        }
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

// Even-odd point-in-region test against polygons in mm (outer boundaries and holes).
export function pointInPolys(x, y, polys) {
  let inside = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

// delta in mm; negative shrinks.
export function offset(paths, delta, join = 'miter', miterLimit = 2, arcTolerance = 0.02) {
  const co = new ClipperLib.ClipperOffset(miterLimit, arcTolerance * SCALE);
  co.AddPaths(paths, JOIN[join], ClipperLib.EndType.etClosedPolygon);
  const out = [];
  co.Execute(out, delta * SCALE);
  return out;
}

// Lines (`{ pts, closed }`, mm) grown by `delta` all round, ends rounded: the area a round tool
// of radius `delta` sweeps following them. Clipper paths.
export function offsetLines(lines, delta, arcTolerance = 0.005) {
  const co = new ClipperLib.ClipperOffset(2, arcTolerance * SCALE);
  for (const l of lines) co.AddPath(toClip([l.pts])[0], ClipperLib.JoinType.jtRound, l.closed ? ClipperLib.EndType.etClosedLine : ClipperLib.EndType.etOpenRound);
  const out = [];
  co.Execute(out, delta * SCALE);
  return out;
}

// Signed area in mm²; outer boundaries are positive, holes negative.
export const area = (path) => ClipperLib.Clipper.Area(path) / (SCALE * SCALE);

// Groups polygons in mm (outer boundaries and holes, any nesting) into islands: one outer
// boundary each, with the holes directly inside it. Islands inside holes come out as
// islands of their own.
export function islands(polys) {
  if (!polys.length) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(toClip(polys), ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctUnion, tree, FILL.evenodd, FILL.evenodd);
  const out = [];
  const walk = (node) => {
    for (const outer of node.Childs()) {
      out.push({ outer: fromClip([outer.Contour()])[0], holes: fromClip(outer.Childs().map((h) => h.Contour())) });
      for (const hole of outer.Childs()) walk(hole);
    }
  };
  walk(tree);
  return out;
}

// The same area as hole-free polygons, for formats whose filled polygons can't have holes.
// Each island is cut into vertical strips at the middle of every hole, which opens every
// hole up to a strip edge.
export function splitHoles(polys, depth = 0) {
  const out = [];
  for (const { outer, holes } of islands(polys)) {
    if (!holes.length || depth > 4) {
      out.push(outer);
      continue;
    }
    const xs = outer.map((q) => q[0]), ys = outer.map((q) => q[1]);
    const x0 = Math.min(...xs) - 1, x1 = Math.max(...xs) + 1, y0 = Math.min(...ys) - 1, y1 = Math.max(...ys) + 1;
    const cuts = [...new Set(holes.map((h) => {
      const hx = h.map((q) => q[0]);
      return Math.round(((Math.min(...hx) + Math.max(...hx)) / 2) * SCALE) / SCALE;
    }))].sort((a, b) => a - b);
    const edges = [x0, ...cuts, x1];
    const island = toClip([outer, ...holes]);
    for (let k = 0; k + 1 < edges.length; k++) {
      const strip = toClip([[[edges[k], y0], [edges[k + 1], y0], [edges[k + 1], y1], [edges[k], y1]]]);
      out.push(...splitHoles(fromClip(intersection(island, strip)), depth + 1));
    }
  }
  return out;
}

// Pieces of one region become separate copper (separate nets). Where a neck was pinched
// off (by a keep-out, or by shrinking) two pieces can end up closer than `gap`. Going
// from the biggest piece down, each piece is trimmed back to `gap` from the bigger ones
// near it, and what is left thinner than `gap` is dropped. Repeats until nothing needs
// trimming. Clipper paths in and out.
export function separatePieces(paths, gap) {
  const areaOf = (ps) => ps.reduce((s, path) => s + area(path), 0);
  const boxOf = (ps) => {
    const xs = ps.flat().map((q) => q.X), ys = ps.flat().map((q) => q.Y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => v / SCALE);
  };
  for (let pass = 0; pass < 4; pass++) {
    const pieces = islands(fromClip(paths))
      .map(({ outer, holes }) => toClip([outer, ...holes]))
      .sort((a, b) => area(b[0]) - area(a[0]));
    let trimmed = false;
    const kept = [];
    for (const piece of pieces) {
      const box = boxOf([piece[0]]);
      const near = kept.filter((k) => k.box[0] < box[2] + gap && box[0] < k.box[2] + gap && k.box[1] < box[3] + gap && box[1] < k.box[3] + gap);
      let cur = piece;
      if (near.length) {
        // Round offsets are chords of the arc, and with Clipper's coarse default steps (about 8
        // per circle at this radius) a chord cut 0.03 mm inside it at a sharp corner: free-angle
        // pours came out 0.23 mm apart at a 0.25 mm clearance. A fine arc plus a little more.
        const cut = difference(piece, offset(near.flatMap((k) => k.paths), gap + 0.005, 'round', 2, 0.001));
        if (Math.abs(areaOf(cut) - areaOf(piece)) > 1e-6) {
          trimmed = true;
          const h = gap / 2 - 0.001;
          cur = intersection(cut, offset(offset(cut, -h, 'miter', 4), h, 'round'));
        }
      }
      if (cur.length && areaOf(cur) > gap * gap) kept.push({ paths: cur, box: boxOf(cur) });
    }
    paths = kept.flatMap((k) => k.paths);
    if (!trimmed) break;
  }
  return paths;
}
