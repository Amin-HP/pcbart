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
