# PCB Art

**Turn an image into circuit-board artwork you can actually manufacture.** PCB Art draws your
picture with copper traces, vias, solder mask and silkscreen, keeps every gap a fab needs, and
exports Gerbers, a KiCad project and a 3D model.

[![CI](https://github.com/Amin-HP/pcbart/actions/workflows/ci.yml/badge.svg)](https://github.com/Amin-HP/pcbart/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey.svg)](LICENSE)

### [▶ Open PCB Art in your browser](https://amin-hp.github.io/pcbart/)

Everything runs on your own computer, in the browser: no account, no upload, no install.

![A cat drawing becomes a black circuit board with gold traces wrapped around real chip footprints, shown flat and in 3D](docs/images/hero.webp)

## What it does

- **Image → board.** Open a PNG/JPG (or a built-in sample). The picture is split into tones
  (by brightness or by colour), and each tone gets its own texture: gold traces, traces under
  the mask, mazes, copper grids, via fields, silkscreen hatching, halftone dots and more.
- **Follows the shading.** Inside a tone, darker means thicker traces, bigger or denser dots
  and more hatch lines, so gradients and shadows survive the trip into copper.
- **Real parts.** Chips, transistors, resistors, capacitors and crystals are placed inside the art
  with real footprints and pin escapes; the traces wrap around them. Drag to move,
  double-click to rotate.
- **Manufacturable by construction.** Traces stay on 0°/45°/90°, unconnected copper always keeps
  its clearance, copper keeps 0.3 mm from the board edge, and every piece of copper has a net.
  Defaults pass JLCPCB's limits for exposed gold traces, and the status line warns when a
  setting doesn't.
- **Any board shape.** A rectangle, the outline of the art, or exactly a transparent PNG's
  shape, cut-outs and sharp corners included.
- **Exports:** Gerber + Excellon ZIP for any fab, a KiCad 8 project with nets and design rules,
  a 3D model (GLB), SVG and JSON.
- **Batch and sheets:** turn a ZIP of images into boards with one look, then nest them on
  panels with frames, tabs and mouse bites to order, or as one uncut sheet with a cut file for
  your own CNC router or PCB mill.

## Quick start

**In the browser:** open **[amin-hp.github.io/pcbart](https://amin-hp.github.io/pcbart/)**. The *Colour
orbs* sample loads; press **Continue to board →** to see it as a board.

**Locally** (needs [Node.js](https://nodejs.org/) 20.19+ or 22.12+):

```sh
git clone https://github.com/Amin-HP/pcbart.git
cd pcbart
npm install
npm run dev        # → http://localhost:5173
```

`npm run build` makes a static site in `dist/` that you can host anywhere.

## How to use it

### 1 · Image & tones

![The image step: the original image beside its tone map, with a texture chosen for each tone](docs/images/app-image.webp)

Open an image (**Open image…**, drag and drop, or **Samples…**). The picture is split into up to
ten **tone layers**, darkest first, and the tone map on the right shows which texture each part
of the image will get.

- **Tones by brightness** (default): *Auto thresholds* picks the splits from the histogram;
  move a threshold to set it yourself.
- **Tones by colour:** each tone has a colour. Set it with the colour box, or press **Pick** and
  click the original. Every pixel joins the tone with the nearest colour, so two colours that
  are equally bright (gold and teal) can still get different textures. *Auto colours* finds the
  image's main colours and leaves out a plain background.
- Each tone's card sets its **texture** and, for line textures, the width in light and dark areas.
  *Shape: 0°/45°/90° only* straightens the tone's shape to PCB angles; turn it off to follow the
  image's own angles, for example a border along a slanted edge. *Tracks: 0°/45°/90° only* then
  keeps the traces inside it at PCB angles.

### 2 · Board

![The board step: the generated board in the realistic 2D view, with settings for traces, components and vias](docs/images/app-board.webp)

Press **Continue to board →**. Here you set the traces (clearance, segment length, breaks), the
**components** (pick footprints and counts: QFN, TQFP, SOIC, SOT-23, crystal, 0603/0805
resistors and capacitors), vias, the **board outline**, mask colour and surface finish.

Settings don't regenerate on every change, because big images take a few seconds: **Update**
lights up when the board is out of date (or press Ctrl/⌘+Enter). Undo and redo cover every
setting, image and moved part.

The view shows the board as it will look (**Realistic**) or as CAD layers (**Layers**), with
chips to show or hide substrate, copper, mask, silkscreen, holes, parts and the source image.
The **3D** tab shows the board with real thickness, drill holes and parts:

![The same board in the 3D view: blue mask, gold traces and chips](docs/images/app-3d.webp)

### 3 · Export

| Export | What you get |
|---|---|
| **Gerber** | A ZIP for PCB fabs (JLCPCB, PCBWay, OSH Park…): copper, mask, silkscreen, paste, outline and drill files |
| **KiCad** | A KiCad 8 project (`.kicad_pcb`, `.kicad_pro`, `.kicad_dru`) to keep editing and run KiCad's DRC |
| **3D model** | The board as a binary glTF (`.glb`) at real size, for Blender, 3D viewers and renders |
| **SVG** | The artwork of the side shown, at real size |
| **JSON** | The board model and all settings |

**Save project** writes one `.pcbart.json` file holding the image, every setting and moved parts;
**Open project** (or dropping the file on the app) restores it exactly. The app also keeps your
session in the browser, so a reload brings your work back.

## Textures

Each tone gets one texture, and the texture decides which board layers it uses. All of these
follow the image's shading; here every one is drawn on the same shaded sphere:

![Eighteen textures on the same shaded sphere: traces, maze, copper grid, copper areas, via patterns, bare board and six silkscreen textures](docs/images/textures.webp)

| Texture | Board layers |
|---|---|
| Traces · mask open | copper + mask opening (gold traces), thicker where darker |
| Traces · under mask | copper under the mask (shows as a lighter shade of the mask), thicker where darker |
| Maze | branching traces on a grid with vias at dead ends, + mask opening |
| Copper grid | crosshatched copper (one net) + mask opening |
| Copper area · mask open / under mask | a solid copper zone |
| Copper + via density / via field | exposed copper with via holes through it: denser where darker, or an even grid |
| Via density / via field / via rings | vias denser where darker / an even grid / rows along the outline |
| Bare board window | a mask opening with no copper, so the board material shows |
| Silkscreen hatch, crosshatch | lines thicker where darker / more line directions where darker |
| Silkscreen halftone, stipple | bigger dots / more dots where darker |
| Silkscreen contour lines, outline rings | lines of equal brightness (topographic) / rings along the outline |

## Examples

The four built-in samples, each with a different mask colour:

![Four samples and their boards: a cat on black, gradient text on green, a sunset on purple and colour orbs on blue](docs/images/examples.webp)

## Ordering a board

**Export → Gerber** gives a ZIP that fabs accept as it is:

| File | Layer |
|---|---|
| `*-F_Cu.gtl` / `*-B_Cu.gbl` | top / bottom copper |
| `*-F_Mask.gts` / `*-B_Mask.gbs` | top / bottom solder mask openings |
| `*-F_Silkscreen.gto` / `*-B_Silkscreen.gbo` | silkscreen; text is plotted with a built-in stroke font |
| `*-F_Paste.gtp` | paste stencil for the part pads |
| `*-Edge_Cuts.gm1` | board outline |
| `*-PTH.drl` / `*-NPTH.drl` | plated / unplated holes (Excellon, metric) |

Gerbers are RS-274X with X2 attributes. Order a **2-layer, 1.6 mm** board, choose **ENIG** so
exposed copper comes out gold and flat, and pick the mask colour you designed with.

**Fab limits** (JLCPCB, checked Dec 2026): traces under the mask can be 0.10 mm wide and apart,
but **traces the mask leaves bare need at least 0.25 mm width and spacing, with ENIG** (HASL can
short them). The defaults (0.25 mm clearance, 0.25–0.45 mm traces, 0.3 mm vias in 0.6 mm pads,
0.15 mm silkscreen) pass, and the status line warns when a setting doesn't. Other fabs have
similar rules; check theirs.

**KiCad:** every piece of copper has a net (touching copper shares one), footprints are real
footprints with pads, copper areas are zones (press **B** to fill them), and the net class and
rules come from the board's settings. Art traces end in the open on purpose, so the project
tells KiCad's DRC to ignore dangling tracks and vias.

> **Before you pay for boards:** the Gerbers pass the app's own design checks, and
> `scripts/render_gerbers.py` can check them with an independent parser, but always look at the
> files in your fab's online viewer before ordering. If you
> order a board, a photo in an issue is very welcome. See [Status](#status).

## Batch and sheets

The **Batch** step takes a ZIP of images (optionally with a CSV of IDs, sizes and counts) and
makes every panel with the same settings: export them all as 3D models, or open **Sheets** to nest
them by their real shape on panels to order. Each piece sits in its own frame window and hangs by
tabs with mouse bites; flipped copies sit beside their twin. To avoid per-design fees, a sheet can
also go to the fab as one plain rectangle with a DXF/SVG/Gerber cut file for your own router.

![A sheet: eight pieces nested in their frame windows, each flipped piece beside its twin](docs/images/sheets.webp)

All the details (CSV columns, counts, tabs and mouse bites, frame, fiducials, cut files, what to
upload) are in **[docs/batch-and-sheets.md](docs/batch-and-sheets.md)**.

## Status

PCB Art is young and under active development. What to know:

- **One art layer for now.** The generator can put art on both sides, but in the app *2 layers*
  is marked *Soon* while the single-layer experience is finished. Components are top-side only.
- **Fabrication isn't proven by a real order yet.** Gerbers are checked by the app's own DRC
  and parse with an independent reader ([pygerber](https://github.com/Argmaster/pygerber), see
  `scripts/render_gerbers.py`), but no board from this version has been ordered yet.
- **The KiCad export hasn't been opened in a real KiCad yet**: it is written to KiCad 8's file
  format and checked by parsing it back, but reports from KiCad users are wanted.
- Generation runs in the browser's main thread, so very large images take a few seconds.

## How it works

```
image ─► grayscale / colour labels ─► tone thresholds ─► marching-squares outline per tone
      ─► smoothing ─► 0°/45°/90° snapping ─► tone regions (darkest first)
      ─► board outline ─► component placement (keep-outs, pin escape)
      ─► per-tone texture (contour-parallel traces with breaks and vias, mazes, grids, vias, silkscreen…)
      ─► clearance repair ─► shading (line widths) ─► nets ─► board model (mm)
      ─► 2D SVG view · 3D view (Three.js) · Gerber · KiCad · GLB · SVG · JSON
```

| Folder | What lives there |
|---|---|
| `src/image/` | loading, grayscale/blur, tone thresholds, colour tones (CIELAB), marching squares |
| `src/geom/` | Clipper wrapper, polyline maths, octilinear snapping and fitting |
| `src/gen/` | the generator: pipeline, textures, shading, components, clearance repair, sheets |
| `src/board/` | the [board model](src/board/model.md), nets, footprint library, stroke font, colours |
| `src/render/` | SVG renderer, part drawings, pan/zoom viewer, 3D viewer |
| `src/export/` | Gerber, KiCad, GLB, cut files, ZIP |

The generator never draws; renderers and exporters only read the board model. All geometry is in
millimetres with Y pointing down, like KiCad. Every random choice goes through a seeded generator,
so a project reproduces its board exactly.

## Development

```sh
npm run dev          # dev server with hot reload
npm run check        # headless DRC-style regression check over many boards (~5 s)
npm run build        # production build into dist/
npm run docs:images  # with the dev server running: regenerate the pictures in docs/images
```

`npm run check` generates one- and two-layer boards across sizes, textures and outlines and
verifies clearance, nets, edge clearance, the KiCad export, batch ZIPs and sheets. Run it after
any change in `src/gen` or `src/geom`; CI runs it on every push and pull request.

The stack is deliberately small: plain JavaScript ES modules, [Vite](https://vite.dev/),
[clipper-lib](https://www.npmjs.com/package/clipper-lib) for polygon operations and
[three.js](https://threejs.org/) for the 3D view. No framework, no TypeScript.

**[CLAUDE.md](CLAUDE.md)** is the in-depth developer guide (written for Claude Code, but meant for
any contributor): architecture, the invariants that keep boards manufacturable and why each one
exists, how to verify UI changes, and fab details. Start with **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Roadmap

- [x] Image → octilinear traces with vias, tone layers with a texture per tone, shading
- [x] Components with real footprints, pin escape and clearance repair
- [x] Gerber + Excellon, KiCad 8 project, 3D model (GLB), SVG export
- [x] Tones by colour, free-angle shapes, follow-transparency outline
- [x] Batch ZIP → boards and 3D models; fab-ready sheets and uncut sheets with cut files
- [ ] Order and photograph a real board; open the KiCad export in KiCad and run its DRC
- [ ] Two art layers in the UI; components on the bottom side
- [ ] Better routes and shapes; a flow-following bus texture (traces following the image's gradients)
- [ ] Functional art: a real schematic (e.g. LEDs + MCU) placed and routed in the artwork's style

## License

[MIT](LICENSE). Boards you make with PCB Art are yours.
