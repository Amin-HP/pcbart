// A finished board turned into its mirror image, for the flipped copies on a sheet: the left
// half of a niche drawn exactly like the right half. Copper, mask and silkscreen art are
// mirrored point for point. Parts can't be: a mirrored chip would have its pins in the wrong
// order, so each is placed again at its mirrored spot with its normal footprint, turned the
// mirrored way. Every footprint's pads are symmetric, so they land exactly where the mirror puts
// them and the mirrored copper still meets them. Text stays readable.
import { instantiate } from './components.js';
import { assignNets } from '../board/nets.js';
import { strokeText } from '../board/strokeFont.js';

export function mirrorBoard(board) {
  const W = board.width;
  const at = ([x, y]) => [W - x, y];
  // Closed outlines keep their winding (outer and hole loops alike) by also reversing order.
  const loop = (pts) => pts.map(at).reverse();
  const line = (pts) => pts.map(at);
  const point = (o) => ({ ...o, x: W - o.x });
  const box = ([x0, y0, x1, y1]) => [W - x1, y0, W - x0, y1];

  const partSilk = new Set(board.components.map((c) => c.ref));
  const components = board.components.map((c) => ({ ...c, x: W - c.x, rotation: (360 - c.rotation) % 360, hole: box(c.hole) }));
  // Pads and part silkscreen come from the footprints at the new spot and turn.
  const parts = components.map((c) => instantiate(c.footprint, c.ref, c.x, c.y, c.rotation, { ...board.rules, fanout: 'none', escape: 0 }));

  const textWidth = (s) => Math.max(0, ...strokeText(s.text, 0, 0, s.size, 'start').flat().map((q) => q[0]));
  const silk = board.silk
    .filter((s) => !(s.ref && partSilk.has(s.ref) && s.kind !== 'text'))
    .map((s) => {
      if (s.kind === 'line') return { ...s, pts: line(s.pts) };
      if (s.kind === 'text' && s.anchor !== 'middle') return { ...s, x: W - s.x - textWidth(s) };
      return point(s);
    });

  const out = {
    ...board,
    offset: { x: board.offset.x, y: board.offset.y },
    outline: board.outline.map(loop),
    shapes: { top: board.shapes.top.map(loop), bottom: board.shapes.bottom.map(loop) },
    tracks: board.tracks.map((t) => ({ ...t, pts: t.closed ? loop(t.pts) : line(t.pts) })),
    zones: board.zones.map((z) => ({ ...z, polys: z.polys.map(loop) })),
    vias: board.vias.map(point),
    pads: parts.flatMap((p) => p.pads.map((pd) => ({ ...pd, layer: 'F.Cu' }))),
    components,
    maskOpenings: board.maskOpenings.map((o) => {
      if (o.kind === 'track') return { ...o, pts: o.closed ? loop(o.pts) : line(o.pts) };
      if (o.kind === 'poly') return { ...o, polys: o.polys.map(loop) };
      return point(o);
    }),
    silk: [...silk, ...parts.flatMap((p) => p.silk.map((s) => ({ ...s, ref: p.ref })))],
    sources: {
      top: board.sources.top && { ...board.sources.top, x: W - board.sources.top.x - board.sources.top.width },
      bottom: board.sources.bottom && { ...board.sources.bottom, x: W - board.sources.bottom.x - board.sources.bottom.width },
    },
  };
  // Net names follow the pads' numbers, which moved: work them out again. Track nets stay as
  // input, since they mark copper that touches on purpose (grid lines, maze branches).
  assignNets(out);
  return out;
}
