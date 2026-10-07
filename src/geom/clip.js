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
        const cut = difference(piece, offset(near.flatMap((k) => k.paths), gap, 'round'));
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
