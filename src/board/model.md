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
  tracks:  [{ layer: 'F.Cu' | 'B.Cu', width, closed, pts: [[x, y], ...], net? }],  // same net = same copper
  zones:   [{ layer, polys }],         // solid copper areas
  vias:    [{ x, y, diameter, drill }], // plated through: a land on both copper layers
  pads:    [{ layer: 'F.Cu', ref, num, x, y, w, h, rx, dir }],  // SMD pads; dir = escape direction
  components: [{ ref, footprint, kind, side: 'top', x, y, rotation, body: { w, h, height }, hole }],
  maskOpenings: [                      // layer 'F.Mask' or 'B.Mask'
    { kind: 'track',  layer: 'F.Mask', width, closed, pts },
    { kind: 'circle', layer: 'F.Mask', x, y, diameter },
    { kind: 'rect',   layer: 'F.Mask', x, y, w, h, rx },
    { kind: 'poly',   layer: 'F.Mask', polys },   // copper-area and bare-board windows
  ],
  silk: [                              // layer 'F.SilkS' or 'B.SilkS'
    { kind: 'text', layer: 'F.SilkS', text, x, y, size, anchor? },
    { kind: 'line', layer: 'F.SilkS', width, pts },
    { kind: 'dot',  layer: 'F.SilkS', x, y, r },
  ],
  sources: { top: { x, y, width, height }, bottom: {...} | null }, // where each image sits
  stats:   { rings, tracks, vias, components, unplaced, overlaps, repairs, copperLength },
}
```

Everything is in top-view coordinates, including the bottom side (KiCad does the same):
the bottom image is mirrored before generation so it reads correctly when the board is
turned over, and the 2D bottom view mirrors it back.

Tracks have round ends, like KiCad tracks. Solder mask is described by its openings:
anything not listed there is covered by mask. Component `rotation` is 0/90/180/270
(clockwise on screen, since Y points down); `body` is unrotated, `hole` is the part's
copper keep-out box (copper extent plus clearance) in board coordinates. Footprints
live in `src/board/footprints.js`.

All copper keeps at least `clearance` from unconnected copper, except pads inside one
footprint (fine-pitch parts such as 0.5 mm QFNs are tighter by design, as on real boards).
