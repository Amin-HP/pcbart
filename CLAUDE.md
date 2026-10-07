# PCB Art — notes for Claude

A browser app that turns an image into circuit-board artwork and exports it for
manufacturing. The owner's long-term plan:

1. **Art board** (done): image(s) → traces, vias, mask, silkscreen, parts → Gerbers, with art
   on one side or on both sides (one image per side).
2. **KiCad export** (next): write `.kicad_pcb` so the board can be edited and checked with
   KiCad's DRC.
3. **Functional art**: a schematic (e.g. LEDs + MCU) whose real nets are placed and routed
   in the artwork's visual style.

Reference look: boards where a picture is drawn with copper — a cat filled with parallel
gold traces wrapping around chips, an icon with a via-ringed halo and maze-like texture.

## Commands

```sh
npm install
npm run dev      # Vite dev server, http://localhost:5173
npm run build    # production build (Three.js is a separate lazy chunk)
npm run check    # headless clearance regression check (~5 s) — run after any generator change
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
      ─► board model    plain object in mm, see src/board/model.md
      ─► src/render     svg2d.js (2D, realistic + KiCad-style layers), parts.js (part
                         drawings), viewer2d.js (pan/zoom/drag), viewer3d.js (Three.js)
      ─► src/export     gerber.js (RS-274X X2 + Excellon), zip.js, download.js
```

The generator never draws; renderers and exporters only read the board model. New output
formats (KiCad) should be new modules in `src/export/` reading the same model.

Key files:

| File | Role |
|---|---|
| `src/params.js` | every parameter, its UI control, which step it lives on, defaults, fab warnings; `SIDE_KEYS` = settings each board side has its own copy of |
| `src/gen/generate.js` | pipeline; `tonesOf`, the per-tone `switch (tone.style)`, mask openings |
| `src/gen/contourFill.js` | contour rings (`contourRings`) and cutting them into traces + vias (`cutRings`) |
| `src/gen/textures.js` | hatch, copper grid, halftone, silk contours, via rings/field, maze |
| `src/gen/components.js` | placement, pin escape (fan-out), keep-out boxes |
| `src/gen/repair.js` | final clearance repair pass |
| `src/gen/copperIndex.js` | spatial index of one side's copper, used to place the other side's vias |
| `src/board/footprints.js` | footprint library (IPC-ish land patterns) |
| `src/board/strokeFont.js` | single-stroke font; silkscreen text everywhere (Gerber has no fonts) |
| `src/main.js` | UI wiring: steps, 1/2 layers and side panels, project save/open, exports, 2D/3D tabs, board side switch |

### One or two layers

`state.layers` is 1 or 2. Each side (`sides.top`, `sides.bottom` in main.js) has its own image
and its own copy of the image/tone/texture settings (`SIDE_KEYS`); everything else is shared.
`generate({ top, bottom }, boardParams, { top, bottom }, placement)`.

- The bottom image is **mirrored when rasterised** (`rasterize(..., { flipX })`), so all
  geometry stays in top-view coordinates (like KiCad) and the art reads correctly from below.
  The bottom image is centred on the top image.
- The outline is `rect`, `contour` (top shape), `contour-bottom` or `contour-union`; the other
  side's art is clipped to a followed shape so nothing hangs off the board.
- Components are top-only for now.
- Renderers draw one side at a time (`renderSVG(..., { side, mirror })`); Gerber writes
  F_/B_ copper, mask and silkscreen; 3D paints both faces.

### Tone layers

The image is split into up to 4 tones (darkest first). Each tone's **texture** decides which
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
- Tracks that are meant to touch share a `net` (grid lines, maze branches); everything with
  the same net may touch. KiCad export must keep these nets.
- Pads inside one footprint may be closer than `clearance` (0.5 mm QFN), as on real boards.
- **Vias go through the board.** The top is generated first (incl. repair); then bottom copper
  regions get discs of `via radius + clearance` cut out around every top via, and a bottom via
  is only placed where `CopperIndex.fits` says the top has no copper within clearance. Every
  via-producing texture takes a `viaOk` veto for this. Bottom repair treats top vias as
  obstacles (with their `art` flag stripped so they are never dropped).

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
- CSS selectors: `[data-tab=3d]` is invalid (unquoted value starting with a digit); quote it.
- `.row { display: grid }` beats the `hidden` attribute; there is a global
  `[hidden] { display: none !important }`.
- 3D: the textured top face sits 2 µm above the slab; it needs `polygonOffset` or it
  z-fights into streaks. Only parts cast shadows (slab self-shadow = acne).
- Copper under mask looks almost like bare laminate unless rendered with a light tint
  (`COVERED_TINT`); real boards show it as a lighter shade of the mask.
- Project reproducibility: the board is generated from exactly the PNG a project stores
  (decoded the same way). Generating from a canvas while saving a PNG gave different boards.

## Project files

`*.pcbart.json` version 2: `{ app: 'pcb-art', version: 2, name, params, sides: { top, bottom },
placement, view }` where each side is `{ name, params, image }` (or null) and `image` is a PNG
data URL (≤ 2048 px). Version 1 files (one `image`, side settings inside `params`) still open. Opening ignores unknown params and fills missing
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
- [ ] KiCad `.kicad_pcb` export (tracks with nets, vias, footprints, zones, silk, outline)
- [ ] Upload a real Gerber ZIP to JLCPCB/PCBWay and check their viewer; order a test board
- [ ] Better routes/traces and shapes (the owner's next focus)
- [ ] Components on the bottom side
- [ ] Flow-following bus texture (traces following image gradients, like robe folds)
- [ ] Functional circuits: schematic/netlist → place parts at art positions → route real
      nets with an image-cost A* router in the art's style
