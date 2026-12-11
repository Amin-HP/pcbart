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
npm run docs:images  # with the dev server running: regenerate the README pictures in docs/images
```

Optional Gerber validation (independent parser): see the header of
`scripts/render_gerbers.py`.

## Public repository

The repo is public under the MIT license (`LICENSE`). `.github/workflows/ci.yml` runs `npm run
check` and the build on every push and pull request; `pages.yml` deploys `dist/` to GitHub Pages
(https://amin-hp.github.io/pcbart/) on every push to main, so `vite.config.js` uses `base: './'`
(relative asset paths work at a root or in `/pcbart/`; don't add absolute `/…` URLs to the app).
User-facing docs are `README.md` (with pictures in `docs/images/`, made by
`scripts/docs-images.mjs`) and `docs/batch-and-sheets.md`; keep them in step with UI changes,
like this file. `CONTRIBUTING.md` is the short version of the conventions below.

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
| `src/image/color.js` | colour mode: CIELAB, `colorLabels` (pixel → tone), `colorSamples` + `pickColors` (auto colours) |
| `src/gen/mirror.js` | `mirrorBoard`: a finished board as its mirror image (flipped sheet pieces) |
| `src/export/unzip.js` | ZIP reader (stored + deflated, via `DecompressionStream`) |
| `src/board/footprints.js` | footprint library (IPC-ish land patterns) |
| `src/board/strokeFont.js` | single-stroke font; silkscreen text everywhere (Gerber has no fonts) |
| `src/main.js` | UI wiring: steps, 1/2 layers and side panels, project save/open, exports, 2D/3D tabs, board side switch |
| `src/export/cutfile.js` | an uncut sheet's cut lines (broken at tabs), the bit's centre path, tabs, bites and marks as Gerber, DXF (R12) and SVG, for the owner's own router / PCB mill |
| `scripts/docs-images.mjs` | README pictures from the real app: headless Chrome over CDP against the dev server; boards made in the page from `/src` modules (`BOARDS_PAGE`) |
| `src/session.js` | the session in IndexedDB (survives reloads), base64 helpers for the batch ZIP in project files |

### UI look and layout

- Colours are CSS variables at the top of `src/style.css`: dark neutral greys with no hue
  and a near-white accent (the owner's choice, after graphite + orange and navy + cyan
  weren't neutral enough). Keep the UI colourless; the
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

The Batch step takes a ZIP of images, usually with a CSV. The real-world case is a companion
panel-design app (the "panel app" below): its *Batch download PNGs* gives one transparent PNG per panel,
`parts.csv` (`id, file, piece, print as is, print flipped, width cm, height cm, dpi, source, crc32`)
and `README.txt`; its *Batch upload* reads our result back. What that app
needs, so don't change these casually:

- **Every input file stays byte-identical under its own name** (only `__MACOSX` and dot files are
  dropped). The panel app compares each PNG's checksum with `parts.csv`, and a match means "unchanged,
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
- **Flipped pieces** (*Flipped pieces* setting, `flipMode`): *Mirrored copy* (default) is the as-is
  board mirrored by `mirrorBoard` (`gen/mirror.js`): copper, mask and silk art point for point; parts
  can't be mirrored (pins would come out in the wrong order), so each is placed again at its
  mirrored spot and turn `360 − rot` with its normal footprint. All footprints' pads are symmetric,
  so the pads land where the mirror puts them; `npm run check` verifies that and runs the full checks
  on mirrored boards. Nets are named again (`assignNets`) with the old track nets kept as input,
  since they mark copper that touches on purpose. *Generated again* makes the flipped piece from the
  mirrored image instead: valid, but its art isn't the as-is piece's, and moved parts don't carry over.
- **Nesting** is first-fit on a grid of cells (0.5 mm or sheet/400), by real shape in four rotations,
  biggest first. A cell is taken if it touches the piece grown by `(2 gap + web) / 2`, which
  guarantees a frame web between two milled gaps around every piece (the owner wanted each piece
  in its own window, never hanging from another); cut-outs in a piece aren't used for other pieces.
  Of each layout's first fit, the one that grows the sheet's used box least wins (then the lowest
  bottom edge). *Trim* cuts each sheet down to its pieces. **Space is the spacing, not the
  algorithm:** on real panels from the panel app (Dec 2026) the pieces cover ~40 % of a 200 mm sheet, but
  grown by half of 7 mm (2 + 3 + 2) they take 93 % of the usable area. 45°/15° turns and shuffled
  orders gained nothing, the box score a few percent. Defaults are now 1.6 mm gap + 2 mm web (the
  owner's pick): 41 + 8 pieces instead of 31 + 18.
- **Mirror twins** (*Keep flipped pieces beside their twin*, on by default): a panel's as-is and
  flipped pieces are nested as one unit, side by side (`layouts`): the twin turned `360 − rot` is
  the exact mirror image of the piece, so pairs read as an open book and mirrored halves often join
  into one shape. Without this the owner couldn't find the flipped pieces at all: they land
  anywhere, turned their own way, and their art differs. A pair too wide for any sheet falls back
  to single pieces. *Show piece IDs* writes each piece's ID (⇆ = flipped) over the sheet preview
  only, never on the board.
- **Sheet board:** pieces plus a frame (the sheet minus `gap` around all pieces; slivers under
  `MIN_FRAME` (1.2 mm, below the thinnest web) and pockets go: at 2 mm it ate the 2 mm webs between
  twins; `npm run check` counts one frame window per piece, `stats.windows`) plus tabs. **One tab per side**, or
  (*Tabs: Half the sides*, `tabs: 'half'`, the app's default since Dec 2026, the owner's request: 4 sides → 2,
  3 → 1) half the sides rounded down, at least one: the longest side's tab, then each time the side
  furthest from those chosen (`sideTabs`; `buildSheet`'s own default stays 'sides'): sides are runs between
  corners (turns > 30° on the outline simplified to 0.2 mm), a side ≥ 7 mm gets a 5 mm tab in its
  middle (one per 55 mm on long sides), slid along it when blocked, to the frame only. Fewer than
  two: spread-out perimeter spots; a piece the frame can't reach is bridged to a neighbour, narrow
  if needed. Numbers follow JLCPCB's mouse-bite guide (Dec 2026): tabs ≥ 5 mm, 5–8 holes of 0.6 mm,
  0.3–0.4 mm between, a set every 50–60 mm, holes ⅓ into the board or on the gap's centreline. Tabs must be wound positive:
  a clockwise one cut a hole where it overlapped a piece, which put copper too close to the edge.
  `npm run check` tests with geometry that a sheet is one piece.
- **Mouse bites** (`mouseBites`, on): 5 × 0.6 mm unplated holes per tab at 0.95 mm pitch (settings
  since Dec 2026: *Tab width*, *Holes per tab*, *Hole size*, *Board between holes*; `tabSizes` in
  sheet.js, defaults `BITE`; holes that don't fit across the tab are dropped and reported), `biteOffset`
  (*Bites away from piece*, 0.5 mm = the middle of a 1.6 mm gap) between the piece's edge and the holes,
  capped 0.15 mm short of the frame (`biteGap`). They used to reach ⅓ into the piece for a flush
  break; the owner found that chipped the pieces and files the nub flat instead. They are
  `board.holes` (`{ x, y, drill, group }`): `-NPTH.drl` in Gerber, a `PCB_Art:MouseBite` footprint of
  `np_thru_hole` pads per tab in KiCad (KiCad has no free NPTH), holes in the SVG and 3D. Copper keeps
  `clearance` from them (`clearBites`, only needed when `biteOffset + EDGE_CLEARANCE < clearance`): a keep-out rectangle per tab, tracks cut **exactly**
  (Cyrus–Beck, `cutPolyline`; Clipper's open-path clipping rounded and *reordered* points of tracks it
  didn't even cut, which broke nets), vias dropped, pours notched, track mask openings remade. Then
  `settle`: nets named again (a cut trace is two nets), `repairClearance` cuts back pieces now too
  close (a trace that ran near itself), repeated until stable. Tab spots keep 1 mm from parts.
- `placeBoard` prefixes nets (`P3_…`) and references (`P3.U1`), so a sheet is a normal board for
  renderers, Gerber, KiCad and the checker. Pieces under `MIN_PIECE` (2 mm) are left out and reported.
- **What to upload:** the sheets bundle (`…-sheets.zip`) holds a ZIP per sheet plus KiCad, SVG and
  CSV, so a fab finds no Gerbers in it ("couldn't load", Nov 2026). Each sheet card has a *Gerber ZIP*
  button that downloads just that sheet's Gerbers, and the bundle carries a README saying so.
- **Fab cost (checked Nov 2026, not yet tried with an upload):** JLCPCB counts every piece that can
  be separated (milled, V-cut or drilled apart) as a *different design* and charges per design; an
  older JLCPCB article said $15.2 per design. A JLCPCB page also says customer panels may have at
  most 10 designs. With typical panel counts (4 + 4, 5 prints) every piece on a sheet is its own
  design, so a 65-piece sheet is 65 designs. JLCPCB's free route for prototypes is one rectangular
  outline with no tabs or slots (counted as one design, cut apart by hand): the *Cut it yourself*
  mode below.
- **Cut it yourself** (`cutting: 'self'`, Dec 2026, the owner's request: print without milled
  gaps, cut elsewhere): `buildSheet` returns the plain rectangle as outline, and `board.cuts` = the
  placed pieces' outlines, `board.cutLines` = what the router cuts (`{ pts, closed, inside }`).
  Without mouse bites: no frame or tabs, nesting uses `gap = spacing / 2, web = 0` (`nestOptions` in
  main.js), pieces are `spacing` apart (default 3 mm, at least the router bit), cut lines are closed.
  Every uncut sheet has `route` (the bit's centre: outline grown by `bit / 2`) and `milled` (what the
  bit sweeps away, `offsetLines`); the preview draws `milled` as cut through (*Show the router's cut*,
  preview only) and the cut SVG fills it. Without bites the spacing is at least the bit (`nestOptions`).
  **With mouse bites** (on by default): the milled layout with *Router bit* (`bit`, 2 mm) as `gap`,
  tabs and bites found exactly as for the fab (the frame is only used to place them), bites in
  `board.holes`. The cut lines stop at the tabs (`brokenLoops`), each break the tab grown by the bit's
  radius so its round end leaves a full 5 mm tab; `board.route` is the bit's centre (outline grown
  by `bit / 2`, round) with the same breaks, `board.tabs` the tab rectangles. The cut file adds
  `-cut-route.gbr` (drawn with the bit's width) and DXF layers ROUTE, TABS, BITES: open lines have no
  outside, so a CAM program needs the centre path. Offcuts boxed in by neighbours' channels come
  free (the fab mills those pockets away); `npm run check` routes the sheet (channels = route grown
  by the bit's radius) and checks every piece is still held by one piece of sheet.
  The cut lines **never go to the fab**: not in the Gerbers (they would make the sheet look like many
  designs), only in `export/cutfile.js`: `-cut.gm1` (Gerber X2 Profile of the pieces' outlines, not the
  sheet edge, for PCB milling software on desktop and lab PCB mills), `-cut-marks.gbr`
  (fiducial flashes, pin-hole rings, sheet edge: a reference layer, never copper or the mill isolates
  it), `-cut-pins.drl`, `-cut.dxf` (R12 POLYLINEs on CUT_INSIDE / CUT_OUTSIDE / SHEET, CIRCLEs on PINS /
  FIDUCIALS, mm, Y up), `-cut.svg` and `-cut-README.txt` (mark coordinates). All share the fab
  Gerbers' origin (bottom-left, Y up); `npm run check` compares a fiducial's flash in both, and
  pygerber parses them. Fiducial camera recognition: LPKF CircuitPro's standard version looks for
  1.5 mm *drilled* fiducial holes; copper-pad ("free-form") recognition is a Premium feature. on the KiCad layer `Eco1.User` (named
  "Cut lines") and dashed in the preview. *Pin holes* (on): NPTH (`board.holes`, group `PIN…`, KiCad
  `PCB_Art:PinHole`) in the rim corners. The DXF was read by ezdxf
  with no errors. The README in the bundle says: router or waterjet, not a laser (FR4 fumes).
- *Sheet name on the frame* (`sheetName`, on): the label in the top-left corner; off leaves the frame blank.
- **Fiducials** (*Fiducials*, off by default; `board.fiducials: [{ x, y, diameter, opening }]`):
  three rim corners by default (not the top-left, which holds the label; next to the pin holes when
  there are some), so a camera can tell the sheet's orientation.
- **Corner marks are settings** (`cornerMarks` in sheet.js, defaults `MARKS`): *Marks in* 3 or 4
  corners (with 4 the sheet name starts after the top-left marks, `labelX`), *Marks from the edge*
  (centres, 2.5 mm), *Pin hole size* (3 mm; 1.5 mm in 4 corners is what LPKF's camera takes as
  drilled fiducials), *Fiducial size* / *mask opening* (1 / 2 mm), *Fiducial beside pin hole* (5 mm,
  grown so the opening keeps 0.3 mm from the hole). The frame round the sheet is two settings
  (Dec 2026): *Frame left and right* (`rimX`) and *Frame top and bottom* (`rimY`); projects with
  the old single `rim` open with both at its value. A corner mark may sit in either rail; a fiducial
  beside a pin hole moves along the wider one (top/bottom when `rimY ≥ rimX`, else down the sides),
  and `npm run check` tries both and checks the sheet name sits on no mark (measured with the stroke
  font). A mark that doesn't fit the rim (pin holes keep
  0.5 mm of board each side, fiducial copper `EDGE_CLEARANCE`) is left out and reported
  (`board.markProblems`, the status line). Copper flash on F.Cu plus a 2 mm `circle`
  mask opening in `maskOpenings`; in KiCad a `PCB_Art:Fiducial` footprint (smd circle pad, no net,
  `solder_mask_margin`). `npm run check` counts them as copper of their own net (clearance and edge
  clearance) and checks the uncut sheet (`checkUncut`).

### Tone layers

The image is split into up to 10 tones (`MAX_TONES` in params.js, darkest first; tones 1–4
keep their old defaults, 5–10 get generated ones in `toneDefaults`). With *Auto thresholds* (default)
the thresholds are k-means splits of the histogram, recomputed when the image, tones,
invert, mirror or resolution change; moving a threshold turns auto off for that side.
Inside a tone, textures follow the shading (`shadeOf`: the tone's band stretched to the
image's darkest grey). Line textures (`WIDTH_STYLES`: traces, traces-masked, maze,
silk-hatch) have a width for light and for dark areas (`wMin{i}`/`wMax{i}`); equal widths
mean no shading, which is how projects from before shading open (and keep their boards).
In the sidebar each tone is a card (`type: 'card'` in params.js) with a swatch in its
texture's `STYLE_COLORS`; the Textures section only shows settings a used texture needs. Each tone's **texture** decides which
layers it uses: `traces`, `traces-masked`, `pour`, `pour-vias`, `pour-via-field`, `pour-masked`, `grid`, `maze`,
`via-rings`, `via-field`, `silk-hatch`, `silk-contour`, `silk-dots`, `bare`, `none`.

**Angles per tone.** *Shape: 0°/45°/90° only* (`snap{i}`, on) snaps the tone's shape (`buildShape`
→ `snapPolygon`); off, it keeps the image's own angles (`simplifyPolygon`), e.g. a copper border
along a slanted PNG edge. *Tracks: 0°/45°/90° only* (`snapTracks{i}`, on; shown only with the shape
free and a ring texture, `RING_STYLES` = traces, traces-masked, silk-contour) keeps the tracks
octilinear inside a free shape: `insideOctilinear` (generate.js) fits an octilinear polygon *inside*
the tone's free region (`fitInside` in geom/octilinear.js), rings and breaks are made in that exactly
as on a snapped tone, and `cutToShape` cuts them at the free copper (`clipPolylines`) only as a
safeguard. `fitInside` routes like a PCB designer: along the loop (resampled, direction over a
±0.3 mm window) it lays runs in the nearest of the 8 directions, each on its innermost point; a run
ends when the loop turns more than 30° from it (a 45° turn: curves become octagon-like, corners
chamfered) or would leave the loop by more than `tol` = one ring pitch (a 45° jog to a parallel run).
Edges on the board outline (`side.clippedTo`) are left alone, as on a snapped tone: the region is
merged with everything outside the board before fitting. The fit is clipped to the free region
grown 25 µm (rings shrink 30 µm extra), and `straightenInside` bends whatever the clip left slanted
(a run poking out at a corner) inwards; slanted bits, even 0.7 mm ones, are carried inwards by every
ring. Earlier tries, all judged by the owner against the snapped board: a snapped twin grown to
cover the free shape gave parallel stubs ("just parallel lines"); an outward-snapped twin poked out
of the free shape, so its outer rings were cut to fragments; one inward bend per edge emptied a thin
wedge along a long shallow edge; steps on every edge made curves a fine sawtooth ("not like PCB
track aesthetic"). A thin curved band can't be both octagonal and inside its curve, so for the
octagon look the owner should keep *Shape 0/45/90* on; free shapes are for edges that must follow
the image (borders along a slanted outline, thin wedges).

**Mixed snapped and free tones** (`darkerShapes`, `yieldToFree` in generate.js): a free tone is cut
by the darker tones' *free* shapes, and snapped darker tones give way to it afterwards. Before,
darker won everywhere, and a snapped black border's outward bend took a thin red wedge beside it
whole (the owner's report, Dec 2026). On a side with both kinds every snapped tone gets
`freeEdges`: it has its free neighbours' slanted edges, so its rings use `insideOctilinear` too.
Sides with only one kind build exactly as before. Projects from before `snapTracks` open with it
equal to `snap` (tracks followed the shape); before per-tone snapping, one `octilinear` setting
covered all.

**By colour** (`toneMode: 'color'`) is the other way to make tones: each tone has a colour
(`c1`…`c10`) and takes the pixels nearest to it in CIELAB (`image/color.js`, `colorLabels`), so
colours of equal brightness (gold and teal) stay apart. Pixels further than `colorTolerance` (ΔE)
from every colour, or transparent, get no art. Each tone's pixels are traced as their own shape;
darker tones win where shapes meet after smoothing. Shading inside a colour tone runs over the grey
band of its own pixels (`low`/`threshold` set in `sideRegions`, 2nd–98th percentile), so
`shadeOf`, isolines and the tone map work unchanged. *Auto colours* (like auto thresholds; picking
or editing a colour turns it off) is k-means in CIELAB (`pickColors`), deterministic, reporting each
cluster's commonest real colour; for opaque images one extra cluster is found and the one nearest
the border colour is dropped as background. In a batch it uses all panels (`batch.colors`). *Pick*
on a tone arms `startPicking`; the next click on the original samples 3 × 3 pixels of the raster
the board is made from, which accounts for the image being scaled to fit and mirrored. Old projects
open in brightness mode with the same boards.

To add a texture: add it to `STYLE_GROUPS` and `STYLE_COLORS` in `params.js`, a case in
`generate.js`, a generator in `textures.js` if needed, and a case in `scripts/check.mjs`.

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
  connect. A via inside a zone is part of it (`POUR_VIA_STYLES`: via holes through an exposed pour,
  by density or an even field, wholly inside the pour); the checker tests vias inside zones too,
  which edge-only tests missed. Those holes are one net, so they may be closer than other vias:
  `pourViaPitch` (params.js) goes from drill + `SAME_NET_HOLE_GAP` (0.254 mm, JLCPCB same-net
  via-to-via) at *Via spacing in copper* 0 to pad + clearance at 1. `checkHoles` checks every via
  pair: 0.5 mm of board between holes of different nets, 0.254 mm within one. `npm run check` verifies that each net is one connected piece.
- A brightness tone is its threshold shape minus the union of *all* darker shapes, not just
  the previous one: each shape is smoothed and snapped on its own, so they don't always nest,
  and with close thresholds (10 tones) a light tone overlapped a dark one and shorted copper.
- One tone's copper can split into pieces (a neck pinched off by a part keep-out, by the
  other side's vias, or by a shrink). Pieces are different nets, so pours and grids go
  through `separatePieces` (`geom/clip.js`), which trims smaller pieces back to the
  clearance from bigger ones. Thermal vias under a QFN pad used to leave a pour diamond
  0.11 mm from the rest.
- Pads inside one footprint may be closer than `clearance` (0.5 mm QFN), as on real boards.
- **Free-angle shapes** (*Shape* switch off) shrink by `clearance / 2` **+ 5 µm**: every offset of a
  slanted edge rounds to whole µm and rings take several, so a track came 0.247 mm from a pour at
  0.25. Snapped tones keep the exact shrink (their boards don't change).
- Round offsets that set a clearance need a fine arc: Clipper's default steps (about 8 per circle at
  0.27 mm) let a chord cut 0.03 mm inside the arc at a sharp corner. `separatePieces` grows by
  `gap + 0.005` with a 1 µm arc tolerance; it left free-angle pour pieces 0.23 mm apart before.
- Cut tracks with `clipPolylines` (exact, any polygon), not `clipLines`: Clipper's open-path clipping
  joins the pieces of a ring in the wrong order and drew slanted jumps across a tone.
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
- `scripts/docs-images.mjs` is a working example of all of the above (fresh profile, storage
  cleared per shot, sample picking, file input, 3D); after a visible UI change, rerun it so the
  README pictures stay current.

## Gotchas learned the hard way

- The default macOS shell is **zsh**: `set -- $var` does not split words. Use bash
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

## Fab limits (JLCPCB, checked Dec 2026)

From JLCPCB's capabilities page, 1–2 layer, 1 oz: tracks 0.10/0.10 mm minimum under mask, but
**0.25/0.25 mm for traces the mask leaves bare, ENIG only** (risk of shorts with HASL): that is
every gold art trace (`traces`, `maze`, `grid`). Via 0.15/0.25 mm minimum (0.3/0.6 mm, our default,
is the cheap standard), via hole to via hole 0.5 mm between nets and 0.254 mm within one (`checkHoles`), via hole to track 0.2 mm, mask bridge 0.10 mm (blue/green/red…, 0.13 black/
white), mask opening to neighbouring trace 0.09 mm, silk line 0.15 mm, text height 1.0 mm, copper to
routed edge 0.2 mm (we keep 0.3), NPTH ≥ 0.5 mm (mouse bites 0.6), hatched grid 0.25 mm.
Pours drop copper thinner than `MIN_COPPER` (0.10 mm, params.js) with a round opening (a free border pour
left 0.05 mm hairlines up to 90 mm long along a panel edge; a mitred opening missed them on finely traced
slanted edges). `fabWarnings` (params.js) warns on these; the default light-area width (`wMin`) and `gridWidth`
are 0.25 so a new board passes. `clearance` is one value for the whole board, so with any exposed
texture it must stay ≥ 0.25. At the batch panels' typical real size (~28 mm) that leaves one or two
gold tracks across a 1 mm red band, and the dense 0.1 mm look can't be made in exposed gold.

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

`*.pcbart.json` version 3: `{ app: 'pcb-art', version: 3, name, params, sides: { top, bottom },
placement, view: { mode, layers, step }, batch }` where each side is `{ name, params, image }` (or
null) and `image` is a PNG data URL (≤ 2048 px). `batch` (null without one) is `{ file, zip, scale,
current, panels: { path: { asIs, flipped, placement } }, sheets, view }`: the batch ZIP **as it
came** (base64), so a reopened batch still exports its input files byte for byte, plus what the
user changed. `projectData()` in main.js builds it and `restoreProject()` reads it, for files and
for the session. Version 2 (no batch) and version 1 files (one `image`, side settings inside
`params`) still open; opening a project without a batch closes the open one (`closeBatch`).

**Session** (`src/session.js`): the same object, ZIP as raw bytes, is kept in IndexedDB a second
after every change (`scheduleSave`, called by `recordChange`, `setStep`, counts, sheet settings)
and when the page is hidden. On start `startSession()` restores it, else loads the default sample
(*Colour orbs*). Work used to be lost when the tab reloaded after a while (Dec 2026): the
dev server reloads on every source change, and Chrome discards idle tabs. Nothing is stored while
`restoring` is true, so a half-restored session never overwrites the good one.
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
- [x] Frame window around every piece, one mouse-bite tab per side (JLCPCB numbers), NPTH drill file
- [x] Tones by colour: picked or auto colours per tone (CIELAB), pick from the image
- [x] Per-tone angles: shape 0/45/90 or free, straight tracks in a free shape (PCB-style fit), free tones keep their pixels
- [x] JLCPCB fab limits in the warnings, 0.25 mm default widths, pours without sub-0.10 mm copper
- [x] Project files and the browser session keep the whole batch; Colour orbs is the default sample
- [x] Sheets: fiducials, and an uncut sheet (one design at the fab) with a DXF/SVG cut file and pin holes
- [x] Copper + via density / via field textures (holes down to the fab's same-net spacing), hole-to-hole check
- [x] Sheets: tabs on half the sides, tab and mouse-bite sizes, separate side / top-bottom frame
- [x] Uncut sheets with mouse bites: cut lines that stop at the tabs, router bit path, the bit's cut shown in the preview
- [ ] Open a KiCad export in real KiCad 8/9 and run its DRC (`kicad-cli pcb drc`); KiCad
      wasn't available on the development machine yet
- [ ] Upload a real Gerber ZIP to JLCPCB/PCBWay and check their viewer; order a test board
- [ ] Better routes/traces and shapes (the owner's next focus)
- [ ] Components on the bottom side
- [ ] Flow-following bus texture (traces following image gradients, like robe folds)
- [ ] Functional circuits: schematic/netlist → place parts at art positions → route real
      nets with an image-cost A* router in the art's style
