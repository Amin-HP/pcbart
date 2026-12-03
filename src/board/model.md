# Board model

`generate()` returns a plain object that every renderer and exporter reads.
All coordinates are in millimetres, origin at the board's top-left, Y pointing down
(the same convention as KiCad).

```js
{
  units: 'mm',
  layers: 1 | 2,                       // 1 = art on top only, 2 = art on both sides
  width, height,                       // board bounding box
  offset: { x, y },                    // shape coordinates + offset = board coordinates
  outline: [[ [x, y], ... ], ...],     // Edge.Cuts polygons
  shapes:  { top: [[ [x, y], ... ]], bottom: [...] }, // octilinear silhouettes per side
  nets:    ['ART_1', 'Net-(U1-Pad3)', ...],  // every net name, see "Nets" below
  tracks:  [{ layer: 'F.Cu' | 'B.Cu', width, closed, pts: [[x, y], ...], net }],
  zones:   [{ layer, polys: [outer, ...holes], net }],  // solid copper, one island each
  vias:    [{ x, y, diameter, drill, net }], // plated through: a land on both copper layers
  holes:   [{ x, y, drill, group }],   // unplated (sheets only: mouse bites, one group per tab)
  pads:    [{ layer: 'F.Cu', ref, num, x, y, w, h, rx, dir, net }],  // SMD pads; dir = escape direction
  components: [{ ref, footprint, kind, side: 'top', x, y, rotation, body: { w, h, height }, hole }],
  maskOpenings: [                      // layer 'F.Mask' or 'B.Mask'
    { kind: 'track',  layer: 'F.Mask', width, closed, pts },
    { kind: 'circle', layer: 'F.Mask', x, y, diameter },
    { kind: 'rect',   layer: 'F.Mask', x, y, w, h, rx },
    { kind: 'poly',   layer: 'F.Mask', polys },   // copper-area and bare-board windows
  ],
  silk: [                              // layer 'F.SilkS' or 'B.SilkS'
    { kind: 'text', layer: 'F.SilkS', text, x, y, size, anchor? },
    { kind: 'line', layer: 'F.SilkS', width, pts, closed? },
    { kind: 'dot',  layer: 'F.SilkS', x, y, r },
  ],                                   // `ref` marks a part's own silkscreen and its label
  rules:   { clearance, traceWidth, viaDiameter, viaDrill, maskExpansion },  // design rules
  sources: { top: { x, y, width, height }, bottom: {...} | null }, // where each image sits
  stats:   { rings, tracks, vias, components, unplaced, overlaps, repairs, linkedVias, copperLength },
}
```

Everything is in top-view coordinates, including the bottom side (KiCad does the same):
the bottom image is mirrored before generation so it reads correctly when the board is
turned over, and the 2D bottom view mirrors it back.

On two-layer boards a top via may be *linked*: a top trace and a bottom trace both end at
it, so it connects the two sides (`stats.linkedVias` counts them).

Tracks have round ends, like KiCad tracks. Solder mask is described by its openings:
anything not listed there is covered by mask. Component `rotation` is 0/90/180/270
(clockwise on screen, since Y points down); `body` is unrotated, `hole` is the part's
copper keep-out box (copper extent plus clearance) in board coordinates. Footprints
live in `src/board/footprints.js`.

All copper keeps at least `clearance` from unconnected copper, except pads inside one
footprint (fine-pitch parts such as 0.5 mm QFNs are tighter by design, as on real boards).

## Nets

Every track, via, pad and zone has a `net` (set last, by `src/board/nets.js`). Copper that
touches shares a net: a trace and the via it ends at, a pad with its escape stub and vias,
the branches of one maze, the lines of one copper grid island. Everything else has a net of
its own, so different nets mean "must keep clearance", exactly as in KiCad. Names:
`Net-(U1-Pad3)` for anything connected to a pad, `ART_GRID_F2`, `ART_MAZE_B1_4`… for grids
and mazes (with `_n` when a tone has several pieces), `ART_n` for art traces, `POUR_n` for
zones and `VIA_n` for lone vias.
