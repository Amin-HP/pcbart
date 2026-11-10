# PCB Art — notes for Claude

A browser app that turns an image into circuit-board artwork and exports it for
manufacturing. The owner's long-term plan:

1. **Art board** (done): image → traces, vias, mask, silkscreen, parts → Gerbers. Textures
   follow the image's shading (analog: darker = thicker traces, bigger/denser dots, more
   hatch). The generator also does art on both sides, but the UI shows *2 layers* as
   "coming soon" while the owner focuses on the first layer.
2. **KiCad export** (done, not yet opened in a real KiCad): `.kicad_pcb` + `.kicad_pro` +
   `.kicad_dru`, so the board can be edited and checked with KiCad's DRC.
3. **Functional art**: a schematic (e.g. LEDs + MCU) whose real nets are placed and routed
   in the artwork's visual style.

Reference look: boards where a picture is drawn with copper — a cat filled with parallel
gold traces wrapping around chips, an icon with a via-ringed halo and maze-like texture.

## Commands

```sh
npm install
npm run dev      # Vite dev server, http://localhost:5173
npm run build    # production build (Three.js is a separate lazy chunk)
npm run check    # headless DRC-style regression check (~5 s) — run after any generator change
```

Optional Gerber validation (independent parser): see the header of
`scripts/render_gerbers.py`.

## Stack and conventions

- Plain JavaScript ES modules, Vite, no framework, no TypeScript (owner's choice).
- Dependencies: `clipper-lib` (polygon booleans/offsets), `three` (3D view only). Keep it
  that way; `clipper2-js` was rejected because it drags in Angular.
- All geometry in **millimetres, Y pointing down** (same as KiCad). Clipper works in integer
  µm (`SCALE = 1000` in `src/geom/clip.js`); convert with `toClip` / `fromClip`.
- Trace geometry is **octilinear** (0°/45°/90°). Mitred offsets keep edges octilinear, so
  offsets use `'miter'` with miter limit 4 unless smoothing is intended.
- Comment density: a short header per module and a "why" comment on non-obvious steps.
  Match the existing style; don't narrate obvious code.
- Every random choice goes through a seeded `mulberry32`, so a seed reproduces a board.

## Architecture

```
image ─► src/image      grayscale, blur, tone thresholds (k-means), marching squares
      ─► src/gen        generate.js orchestrates, per side (top, then bottom):
                         tone regions (darkest first) → octilinear shapes (geom/octilinear)
                         → outline choice + clipping → parts (top only, components.js)
                         → per-tone texture (textureSide) → clearance repair
                         → shading of line widths (applyShading, shading.js)
      ─► board model    plain object in mm, see src/board/model.md; nets.js names every
                         piece of copper's net last
      ─► src/render     svg2d.js (2D, realistic + KiCad-style layers), parts.js (part
                         drawings), viewer2d.js (pan/zoom/drag), viewer3d.js (Three.js)
      ─► src/export     gerber.js (RS-274X X2 + Excellon), kicad.js (KiCad 8 project),
                         glb.js (3D model), zip.js, download.js
```

The generator never draws; renderers and exporters only read the board model. New output
formats (KiCad) should be new modules in `src/export/` reading the same model.

Key files:

| File | Role |
|---|---|
| `src/params.js` | every parameter, its UI control, which step it lives on, defaults, fab warnings; `SIDE_KEYS` = settings each board side has its own copy of |
| `src/gen/generate.js` | pipeline; `tonesOf`, the per-tone `switch (tone.style)`, mask openings |
| `src/gen/contourFill.js` | contour rings (`contourRings`) and cutting them into traces + vias (`cutRings`) |
| `src/gen/textures.js` | hatch, crosshatch, copper grid, halftone, stipple, contour lines (outline rings and brightness levels), via rings/field/density, maze |
| `src/gen/shading.js` | `shadeOf` (0 light … 1 dark inside a tone), `quantizeWidth`, `splitByWidth` (a line → pieces of different widths) |
| `src/gen/components.js` | placement from the part list, pin escape (fan-out), keep-out boxes, `legacyPartList` |
| `src/gen/repair.js` | final clearance repair pass |
| `src/gen/copperIndex.js` | spatial index of one side's copper, used to place the other side's vias |
| `src/board/nets.js` | gives every track, via, pad and zone a net (touching copper shares one); splits zones into islands |
| `src/export/kicad.js` | `.kicad_pcb` (footprints, tracks, vias, zones, mask openings, silk, outline), `.kicad_pro` (net class, rules, DRC severities), `.kicad_dru` (fine-pitch rules) |
| `src/export/glb.js` | 3D model export: `boardModel` from viewer3d.js (faces exactly on the slab, which drops its caps: files have no polygon offset), turned to glTF's Y-up metres, centred, written by `GLTFExporter`; parts follow the *Components* chip |
| `src/batch.js` | batch ZIP: reads images + CSV (`readBatch`), result files (`outputFiles`); the UI half is the batch section at the end of `main.js` |
| `src/gen/sheet.js` | sheets: `planSheets` (nesting on a grid), `buildSheet` (a board model with frame, milled gaps and tabs) |
| `src/export/unzip.js` | ZIP reader (stored + deflated, via `DecompressionStream`) |
| `src/board/footprints.js` | footprint library (IPC-ish land patterns) |
| `src/board/strokeFont.js` | single-stroke font; silkscreen text everywhere (Gerber has no fonts) |
| `src/main.js` | UI wiring: steps, 1/2 layers and side panels, project save/open, exports, 2D/3D tabs, board side switch |

### UI look and layout

- Colours are CSS variables at the top of `src/style.css`: dark neutral greys with no hue
  and a near-white accent (the owner's choice, after graphite + orange felt too much like
  Claude's own style and navy + cyan wasn't neutral enough). Keep the UI colourless; the
  board itself and warnings are the only colour. Don't hard-code
  UI colours elsewhere; the 3D scene background and the tone map's `BACKGROUND` in main.js
  mirror the stage colour. Board colours (mask, copper, tone-map swatches) are separate and stay
  true to the real board.
- The header and board toolbar must stay one row down to 1024 px wide: Export is a menu
  (`.menu` with `.menu-toggle` + `.menu-panel`, closed by outside click/Escape), the layer
  chips fold into a "Show" menu and Undo/Redo drop their labels below 1280 px
  (`@media (max-width: 1279px)` at the end of style.css).
- The 2D viewer re-fits on resize while the view is fitted; after a pan or zoom it keeps
  the view's centre instead.

### When the board regenerates, and undo

Generation runs on the main thread and can take seconds on big images, so setting changes
(sliders, checkboxes, selects, layer count, *Auto thresholds*) don't regenerate. The board
is out of date when `settingsKey()` (every setting except mask colour/finish, the moved
parts and the loaded images' ids) differs from `generatedKey`. Then the image page's main
button turns from *Continue to board →* into **Update**, the board page's **Update** lights
up, and the status says so. Both buttons are `.stage-action`: pinned to the same corner of
the stage (bottom right, same size), so the button stays put when the step changes. Update or Ctrl/⌘+Enter calls `regenerate()`,
which paints "Updating…" first and runs on the next frame. Resolution and mirror changes
mark the side `stale`; it is re-rasterised on Update. Loading an image/sample/project,
dragging or rotating a part and *Reset moved parts* regenerate at once.

Undo/redo (header buttons, Ctrl/⌘+Z, Ctrl/⌘+Shift+Z or Ctrl+Y) restores snapshots of all
settings, images and moved parts. Every change calls `recordChange()`; changes less than
0.6 s apart (one slider drag) are one step. Undo doesn't regenerate: undoing back to the
shown board's settings simply clears the pending state. Opening a project clears the
history. Text and number fields keep the browser's own typing undo.

### One or two layers

`state.layers` is 1 or 2. Each side (`sides.top`, `sides.bottom` in main.js) has its own image
and its own copy of the image/tone/texture settings (`SIDE_KEYS`); everything else is shared.
`generate({ top, bottom }, boardParams, { top, bottom }, placement)`.

- The bottom image is **mirrored when rasterised** (`rasterize(..., { flipX })`), so all
  geometry stays in top-view coordinates (like KiCad) and the art reads correctly from below.
  Each side's `mirror` setting ("Mirror image") flips its image once more, also at
  rasterising (`rasterizeSide` in main.js), so the tone map, board and source overlay follow.
  The bottom image is centred on the top image.
- The outline is `rect`, `contour` (top shape), `contour-bottom`, `contour-union` (grown by
  `margin`, round joins) or `alpha` (the top image's opaque area *as the outline itself*:
  `opaqueShape` in generate.js, no margin, no snapping, sharp corners restored by
  `sharpenCorners`, cut-outs kept). With `alpha` the art keeps `inset` from the edge and copper
  tones at least `EDGE_CLEARANCE`. Every side's art is clipped to a followed shape so nothing
  hangs off the board.
- `rasterize` returns `alpha` (null for opaque images) from a second, unflattened drawing;
  the flattened grey stays exactly as before so old projects keep their boards.
- Components are top-only for now. Which parts go on the board is the user's part list
  (`partList: [{ footprint, count }]`, edited by the `partlist` control in controls.js);
  placement spots are still random (seeded) and parts can be dragged.
- Renderers draw one side at a time (`renderSVG(..., { side, mirror })`); Gerber writes
  F_/B_ copper, mask and silkscreen; 3D paints both faces.

### Batch

The Batch step takes a ZIP of images, usually with a CSV. The real-world case is the owner's
Muqarnas app (`../Muqarnas`): *Batch download PNGs* gives one transparent PNG per panel,
`parts.csv` (`id, file, piece, print as is, print flipped, width cm, height cm, dpi, source, crc32`)
and `README.txt`; its *Batch upload* (`src/batch.js` there) reads our result back. What that app
needs, so don't change these casually:

- **Every input file stays byte-identical under its own name** (only `__MACOSX` and dot files are
  dropped). Muqarnas compares each PNG's checksum with `parts.csv`, and a match means "unchanged,
  leave it". So the PNGs and the CSV go back as they came, and `README.txt` too.
- **Models are named after their image**: `VS-T1-S1-R__x6+6flip.png` → `VS-T1-S1-R__x6+6flip.glb`.
  It matches panels by the ID at the start of the name, and the extension makes it a model.
- **It stretches a model's footprint to the PNG's frame** and takes the thinnest axis as depth.
  Our GLB (flat, Y up, top of the picture towards -Z) is its `y` frame, so art lands the right
  way up. `width cm` sets the board's real size, so traces are the same width on every panel;
  *Panel size* scales them all.

How it works: all panels use the settings on screen (`currentSettings`), including the
thresholds, so one colour gets one texture everywhere. *Auto thresholds* split the pixels of all
panels together (`batch.grays`). Only the size and moved parts belong to a panel. Opening a batch
sets the outline to `alpha` if any image has transparency, and clears undo. `panelBoard` makes a
board the way `run()` does, and caches it by settings, so previews and the export share work. The
grid redraws on entering the step, one panel at a time (`token` cancels an older run). `batchSized`
is a side param that isn't a setting: it hides *Image width* while the CSV decides the size.

### Sheets

The Batch step's *Sheets* view lays pieces out on real boards for a fab (`gen/sheet.js`).

- **Counts:** per panel, as-is and flipped, from the CSV's `print as is` / `print flipped`, else
  from the name (`__x6+6flip`), else 1; editable on the card. A sheet is printed `prints` times
  (fabs have a minimum, usually 5), so a piece needed `n` times goes on `ceil(n / prints)` times.
- **Flipped pieces are their own board**, generated from the mirrored image, not a mirror of the
  finished art: a board can't be turned over, and mirroring would mirror the parts' footprints. So
  they aren't exact mirrors of the as-is piece, and moved parts don't carry over.
- **Nesting** is first-fit on a grid of cells (0.5 mm or sheet/400), by real shape in four rotations,
  biggest first. A cell is taken if it touches the piece grown by `gap / 2`, which guarantees the
  gap; cut-outs in a piece aren't used for other pieces. *Trim* cuts each sheet down to its pieces.
- **Sheet board:** pieces plus a frame (the sheet minus `gap` around all pieces; slivers and pockets
  go) plus tabs. Each piece takes its shortest tab spots, then groups with no way to the frame are
  bridged, using a narrow tab if needed. `npm run check` tests with geometry that a sheet is one
  piece. Tabs are solid, with no mouse bites. Tabs must be wound positive: a clockwise one
  cut a hole where it overlapped a piece, which put copper too close to the edge.
- `placeBoard` prefixes nets (`P3_…`) and references (`P3.U1`), so a sheet is a normal board for
  renderers, Gerber, KiCad and the checker. Pieces under `MIN_PIECE` (2 mm) are left out and reported.
- **Fab cost (checked Nov 2026, not yet tried with an upload):** JLCPCB counts every piece that can
  be separated (milled, V-cut or drilled apart) as a *different design* and charges per design; an
  older JLCPCB article said $15.2 per design. A JLCPCB page also says customer panels may have at
  most 10 designs. With the Muqarnas counts (4 + 4, 5 prints) every piece on a sheet is its own
  design, so a 65-piece sheet is 65 designs. JLCPCB's free route for prototypes is one rectangular
  outline with no tabs or slots (counted as one design, cut apart by hand). That "uncut sheet"
  option was offered to the owner but isn't built.

### Tone layers

The image is split into up to 4 tones (darkest first). With *Auto thresholds* (default)
the thresholds are k-means splits of the histogram, recomputed when the image, tones,
invert, mirror or resolution change; moving a threshold turns auto off for that side.
Inside a tone, textures follow the shading (`shadeOf`: the tone's band stretched to the
image's darkest grey). Line textures (`WIDTH_STYLES`: traces, traces-masked, maze,
silk-hatch) have a width for light and for dark areas (`wMin{i}`/`wMax{i}`); equal widths
mean no shading, which is how projects from before shading open (and keep their boards).
In the sidebar each tone is a card (`type: 'card'` in params.js) with a swatch in its
texture's `STYLE_COLORS`; the Textures section only shows settings a used texture needs. Each tone's **texture** decides which
layers it uses: `traces`, `traces-masked`, `pour`, `pour-masked`, `grid`, `maze`,
`via-rings`, `via-field`, `silk-hatch`, `silk-contour`, `silk-dots`, `bare`, `none`.

To add a texture: add it to `STYLES` in `params.js`, a case in `generate.js`, a colour in
`TONE_COLORS` in `main.js`, a generator in `textures.js` if needed, and a case in
`scripts/check.mjs`.

## Invariants — don't break these

Unconnected copper must always keep `clearance` on each layer, and nothing may leave the
board outline. This took several rounds to get right; each rule exists because a simpler
version produced shorts:

- Copper in each tone is shrunk by `clearance / 2`, so neighbouring tones keep the full gap.
- Contour rings are offset **from the previous ring**, not from the shape (mitred offsets
  of a shape can overshoot into the next ring).
- Every ring level is `openNecks`-ed: necks thinner than a pitch would put a ring's two
  sides closer than a pitch.
- Breaks sit on straight runs; cuts are widened until trace ends are `gap` apart in a
  straight line (`widenCuts`); a via's far side starts outside its keep-out circle.
- Art vias must sit fully inside their tone's copper area (`viaOk`).
- `repair.js` runs last and cuts back any art trace still too close to other copper. It only
  removes copper and never touches `fixed` tracks (component fan-out, grid, maze).
- Every piece of copper has a `net` (`board/nets.js`, run last in `generate`): copper that
  touches shares one, everything else gets its own. Same net may touch, different nets must
  keep `clearance` — the KiCad rule. The generator marks copper meant to touch (grid lines,
  maze branches) with a shared `net`; nets.js then splits it into the pieces that really
  connect. `npm run check` verifies that each net is one connected piece.
- One tone's copper can split into pieces (a neck pinched off by a part keep-out, by the
  other side's vias, or by a shrink). Pieces are different nets, so pours and grids go
  through `separatePieces` (`geom/clip.js`), which trims smaller pieces back to the
  clearance from bigger ones. Thermal vias under a QFN pad used to leave a pour diamond
  0.11 mm from the rest.
- Pads inside one footprint may be closer than `clearance` (0.5 mm QFN), as on real boards.
- Copper keeps `EDGE_CLEARANCE` (0.3 mm, `params.js`, also KiCad's `min_copper_edge_clearance`)
  from the outline, cut-outs included; `npm run check` verifies it on every board. Margins
  give it for free; the `alpha` outline (no margin) clips copper tones to the shape shrunk by
  `max(inset, EDGE_CLEARANCE)`.
- Maze links are tested at ten points along their length, not just the midpoint: a link
  could cut across the keep-out notch of a via on the other side (maze tracks are `fixed`,
  so repair never trims them).
- **Vias go through the board.** The top is generated first (incl. repair); then bottom copper
  regions get discs of `via radius + clearance` cut out around every top via, and a bottom via
  is only placed where `CopperIndex.fits` says the top has no copper within clearance. Every
  via-producing texture takes a `viaOk` veto for this. Bottom repair treats top vias as
  obstacles (with their `art` flag stripped so they are never dropped).
- **Linked vias** (`linkVias`, on by default): top vias that a top art trace or maze branch
  ends at (not part pin escapes — marked `part` — and not via rings/fields) are `anchors`
  for the bottom's trace tones. Their discs are only cut out where no bottom ring passes
  within a pad radius (`anchorsNearRings`, a first ring pass without them); `cutRings` then
  ends the nearest ring at the via with a stub under the pad, and cuts every other ring
  around it as for its own vias. A linked via joins a top and a bottom trace into one net;
  if its bottom trace is exposed it gets a B.Mask opening too (`exposedB`).
- **Shading runs after repair.** Trace and maze tracks are generated and repaired at the
  tone's maximum width (rings spaced for it), carrying a `widthAt`; `applyShading` then
  splits them into pieces of quantised width (0.05 mm steps). Thinning only widens gaps,
  so clearance holds. Pieces of one track share a net (they touch end to end). Splitting
  before repair broke this: repair skips same-net pairs, so a track's own pieces passing
  each other across a pinch went unchecked.
- `repairClearance` repeats its pass until nothing is cut: a trace may run near the via it
  ends at, and cutting it elsewhere can drop that end and leave a piece just short of the
  via (this happened with linked vias).

Run `npm run check` after touching anything in `src/gen` or `src/geom`.

## Verifying UI changes

There are no UI tests. What has worked:

- `npm run build && npx vite preview --port 4174`, then headless Chrome screenshots:
  `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=out.png --window-size=1440,1000 http://localhost:4174/`
- For interaction (drag, clicks, file inputs, downloads) drive Chrome through the DevTools
  protocol (`--remote-debugging-port`, `Input.dispatchMouseEvent`,
  `DOM.setFileInputFiles`, `Browser.setDownloadBehavior`). Node 22+ has a global `WebSocket`.
- WebGL in headless Chrome needs `--use-angle=swiftshader --enable-unsafe-swiftshader`.

## Gotchas learned the hard way

- The shell on the owner's Mac is **zsh**: `set -- $var` does not split words. Use bash
  scripts or arrays for test matrices (a broken loop once silently re-ran one case).
- **Test UI changes in `npm run dev` too, not only the build.** A top-level line in `main.js` that
  uses a `const` declared further down throws in dev and stops the whole app from starting, while
  the bundled build reorders it and works, so a preview test passes. Use hoisted `function`s for
  anything top-level code refers to.
- `traceContours` puts boundaries on pixel edges (pixel i spans i…i+1), not pixel centres.
- Outlines can have holes (a PNG's cut-outs): consumers treat `board.outline` as even-odd
  loops; the 3D slab groups them with `islands`.
- CSS selectors: `[data-tab=3d]` is invalid (unquoted value starting with a digit); quote it.
- `.row { display: grid }` beats the `hidden` attribute; there is a global
  `[hidden] { display: none !important }`.
- 3D: the textured top face sits 2 µm above the slab; it needs `polygonOffset` or it
  z-fights into streaks. Only parts cast shadows (slab self-shadow = acne).
- Copper under mask looks almost like bare laminate unless rendered with a light tint
  (`COVERED_TINT`); real boards show it as a lighter shade of the mask.
- Project reproducibility: the board is generated from exactly the PNG a project stores
  (decoded the same way). Generating from a canvas while saving a PNG gave different boards.

## KiCad export

`kicadFiles(board, name)` → `{ name.kicad_pcb, name.kicad_pro, name.kicad_dru }` (file
format 20240108 = KiCad 8). Choices that matter:

- The board sits 10 mm from the page corner; that point is also the aux (plot) origin.
- KiCad footprint angles turn counter-clockwise on screen, the model's clockwise:
  `angle = (360 - rotation) % 360`. Pads are written in footprint-local coordinates from
  `FOOTPRINTS`; `npm run check` places them back the way KiCad does and compares.
- Zones are written unfilled (KiCad fills on DRC, or press B), with islands kept.
- Mask openings become graphics on F.Mask/B.Mask; holed polygons are cut into hole-free
  pieces (`splitHoles`). Pads open their own mask (`pad_to_mask_clearance`).
- Text uses KiCad's font (editable), so it looks slightly different from the Gerber's
  stroke font. Reference labels are the footprints' Reference fields.
- `.kicad_pro` ignores `track_dangling`, `via_dangling` (art ends in the open on purpose),
  `isolated_copper` (art zones have no pads) and footprint-library warnings.
- `.kicad_dru` has one rule per part whose pads/stubs are closer than the clearance,
  allowing exactly the gap it has inside its courtyard.

## Project files

`*.pcbart.json` version 2: `{ app: 'pcb-art', version: 2, name, params, sides: { top, bottom },
placement, view }` where each side is `{ name, params, image }` (or null) and `image` is a PNG
data URL (≤ 2048 px). Version 1 files (one `image`, side settings inside `params`) still open.
Projects from before the part list have `icCount`/`passiveCount` instead of `partList`;
opening converts them with `legacyPartList`, which replays the old random picks, and
`placeComponents` still draws one rng value per part, so those boards keep their layout. Opening ignores unknown params and fills missing
ones from `DEFAULTS`, so old projects keep opening as parameters are added.

## Working with the owner

- Explain the plan before large changes; they like knowing *why* (e.g. which layers a
  texture uses, what a fab needs). They asked early on not to start coding before
  discussing the approach.
- They review results visually: show renders/screenshots of boards, not just numbers.
- Plain JS, Vite, web UI (2D + 3D) were their choices.

## Roadmap

- [x] Image → contour traces + vias, 2D viewer, SVG export
- [x] Components (auto-placed, draggable, pin escape), clearance repair
- [x] Tone layers with per-tone textures, 3D view, components on/off
- [x] Maze / via-ring / via-field textures, two-step UI, save/open project, Gerber export
- [x] Two layers: an image per side, through-via rules, outline from top/bottom/union shape
- [x] KiCad export (tracks with nets, vias, footprints, zones, mask openings, silk, outline,
      net class + DRC severities in `.kicad_pro`, fine-pitch rules in `.kicad_dru`)
- [x] Follow-transparency outline, 3D model export (GLB), batch ZIP → 3D ZIP
- [x] Sheets: per-panel counts, prints per sheet, true-shape nesting, frame + tabs, Gerber/KiCad per sheet
- [ ] Mouse bites on tabs; an "uncut sheet" option (one rectangle, cut lines in silk) for JLCPCB's per-design fee
- [ ] Open a KiCad export in real KiCad 8/9 and run its DRC (`kicad-cli pcb drc`); KiCad
      isn't installed on the owner's Mac yet
- [ ] Upload a real Gerber ZIP to JLCPCB/PCBWay and check their viewer; order a test board
- [ ] Better routes/traces and shapes (the owner's next focus)
- [ ] Components on the bottom side
- [ ] Flow-following bus texture (traces following image gradients, like robe folds)
- [ ] Functional circuits: schematic/netlist → place parts at art positions → route real
      nets with an image-cost A* router in the art's style
