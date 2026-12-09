# PCB Art

Turns an image into circuit-board artwork: traces, vias and solder mask that follow the
shape in the picture. The output is a board model in millimetres, built so it can later
be exported to KiCad and manufactured.

## Run

```sh
npm install
npm run dev        # http://localhost:5173
npm run check      # headless DRC-style check over many boards (run after generator changes)
```

Working with Claude Code? Start with [CLAUDE.md](CLAUDE.md): architecture, the rules that keep
boards manufacturable, how to verify changes, and the roadmap.

The app has two steps:

1. **Image & tones**: choose **1 layer** (art on top) or **2 layers** (art on both sides, one
   image per side), load the image(s) (**Open image…**, drag and drop, or a sample) and set
   up each side's tone layers, with the original and the tone map side by side.
2. **Board**: traces, components, vias, board outline and finish, in 2D or 3D; switch between
   the top and bottom side on two-layer boards. Drag parts to move them; double-click to
   rotate. The outline can be a rectangle, follow the art (top shape, bottom shape, or the
   union of both, grown by a margin), or **follow transparency**: the board is exactly the
   PNG's opaque area, with its sharp corners and cut-outs and no margin. *Art inset* keeps
   the art that far from the edge; copper always stays 0.3 mm from it, as fabs require.

On two-layer boards the bottom image is mirrored so it reads correctly when the board is
turned over. Vias go through the board, so each side's copper keeps clearance from every
via, and the bottom's vias only go where the top has no copper. Where a bottom trace passes
over a via that ends a top trace, it runs into that via and connects the two sides
(*Bottom traces connect to top vias*, on by default). *Mirror image* flips a side's image
left to right.

**Save project** writes one `.pcbart.json` file with the image, every setting and moved
parts; **Open project** (or dropping that file on the app) restores it exactly.

The image is split into up to four **tone layers** (darkest first; *Auto thresholds* picks them from the
histogram). Each tone gets a texture, and the texture decides which board layers it uses:

| Texture | Layers |
|---|---|
| Traces · mask open | copper + mask opening (gold traces), thicker where darker |
| Traces · under mask | copper under mask (a lighter shade of the mask colour), thicker where darker |
| Maze | branching traces on a grid, vias at dead ends, + mask opening; thicker where darker |
| Copper grid | crosshatched copper (one net) + mask opening |
| Copper area · mask open / under mask | solid copper zone |
| Copper + via density / via field · mask open | exposed copper zone with via holes through it, denser where darker / an even grid; *Via spacing in copper* 0–1 goes from as close as the fab drills holes (0.25 mm of board between them) to a normal via pitch |
| Via density | vias, denser where darker (error diffusion) |
| Via rings / via field | rows of vias along the outline / an even via grid |
| Silkscreen hatch | lines, thicker where darker |
| Silkscreen crosshatch | more line directions where darker |
| Silkscreen halftone dots / stipple | bigger dots / more dots where darker |
| Silkscreen contour lines / outline rings | lines of equal brightness (topographic) / rings along the outline |
| Bare board window | mask opening with no copper (FR4 shows) |

Thresholds are found automatically (*Auto thresholds*); each tone's card sets its
texture and, for line textures, the width in light and in dark areas. **Shape: 0°/45°/90° only**
(on by default) straightens the tone's shape to PCB angles; turn it off to keep the image's own
angles, e.g. for a copper border along a slanted edge. With the shape free, **Tracks: 0°/45°/90°
only** keeps the traces inside it at PCB angles, laid out like a snapped tone's (rings with breaks and
vias), inside the image's shape: long runs with 45° turns, and a short jog where a run would leave the shape. For
the cleanest octagon look on curves, keep the shape rule on; a free shape is for edges that must follow the image. Along a shaped board outline they follow the
outline, as before. A free tone keeps all of its own pixels: a snapped neighbour gives way to it instead of bending over
it. Two-layer boards are coming soon.

**Components** come from a part list you build in the board step: pick a footprint (QFN,
TQFP, SOIC, SOT-23, crystal, 0603/0805 resistors and capacitors) and how many, with
*+ Add component* for more rows. They are placed automatically inside the art (chips
first); drag a part to move it.

The **3D** tab shows the board with real thickness, drill holes and parts; exposed copper
is metallic, everything else is mask. *Components* in the toolbar shows or hides the parts;
*Place components* in the sidebar turns them off entirely.

## Manufacturing

**Export → Gerber** downloads a ZIP that PCB factories (JLCPCB, PCBWay, OSH Park…) accept:

| File | Layer |
|---|---|
| `*-F_Cu.gtl` / `*-B_Cu.gbl` | top copper / bottom copper (bottom art, or only via lands) |
| `*-F_Mask.gts` / `*-B_Mask.gbs` | top / bottom mask openings |
| `*-F_Silkscreen.gto` / `*-B_Silkscreen.gbo` | silkscreen (bottom on two-layer boards); text is plotted with a built-in stroke font |
| `*-F_Paste.gtp` | paste stencil for the part pads |
| `*-Edge_Cuts.gm1` | board outline |
| `*-PTH.drl` | plated holes (Excellon, metric) |

Gerbers are RS-274X with X2 attributes, 4.6 mm format. Order a 2-layer, 1.6 mm board; choose
ENIG for gold exposed copper and pick the mask colour you designed with.

JLCPCB's limits (Dec 2026): traces under mask 0.10 mm wide and apart at the least (0.15 is safer), but
**traces left bare by the mask (gold) at least 0.25 mm wide and 0.25 mm apart, ENIG only**. The status
line warns when a setting is below these. The defaults (0.25 mm clearance, 0.25–0.45 mm traces, 0.3 mm
via drill in a 0.6 mm pad, 0.15 mm silkscreen) pass.

**Export → KiCad** downloads a KiCad 8 project (`.kicad_pcb`, `.kicad_pro`, `.kicad_dru`) to
edit the board and run KiCad's DRC. Every piece of copper has a net (touching copper shares
one), footprints are real footprints with pads, copper areas are zones (press **B** to fill
them), and the net class and design rules come from the board's settings. Art traces end in
the open on purpose, so the project tells the DRC to ignore dangling tracks and vias.

**Export → 3D model** downloads the board as the 3D view shows it (painted faces, drill holes and,
if *Components* is on, the parts) as a binary glTF file (`.glb`) at real size, for Blender,
Windows 3D Viewer, online glTF viewers and renders. It is a picture model, not a mechanical one:
use KiCad's STEP export for enclosure CAD.

## Tones by colour

Tones can come from brightness (thresholds) or from colour. With **Tones by → Colour**, each tone
card has a colour: set it with the colour box, or press **Pick** and click the original image. Every
pixel joins the tone with the nearest colour, so two colours that are equally bright (gold and
teal) can get different textures. **Colour match** is how far a pixel may be from every tone's
colour and still get art; a larger value covers more. **Auto colours** finds the image's main
colours (leaving out a plain background) until you set one yourself; in a batch it looks at all
panels together.

## Batch

The **Batch** step turns a whole ZIP of PNGs into 3D models with one set of settings. Open a ZIP of
PNGs (with a CSV if you have one) and all panels appear together, drawn as boards. Click one to
tune it in the normal steps; every panel gets the same settings. **Export all as 3D (ZIP)** gives
back the same ZIP, every file byte for byte under its own name, with a `.glb` named after each
image next to it.

A CSV needs a `file` column; `id`, `piece` (or `place`) and `width cm` (or `width mm`) are used when
they are there. With a width, a panel is made at that real size, so traces match across panels;
*Panel size* scales them all. Without one, panels use the *Image width* setting.

### Sheets

The **Sheets** view in the Batch step arranges everything on boards to order. Each panel's counts
come from the CSV (`print as is`, `print flipped`) or its name (`__x6+6flip`), and you can edit
them on its card. Set **Prints of each sheet**, the number of copies you order of each sheet: with
5 prints, a panel you need 6 of goes on twice. Pieces are nested by their real shape and turned in
90° steps. The frame round the sheet has its own width at the sides (*Frame left and right*) and at
the top and bottom (*Frame top and bottom*). Every piece sits in its own window of the frame (milled gap, frame web, milled gap) and
hangs from it by 5 mm tabs, with mouse bites: five 0.6 mm unplated holes (JLCPCB's
guidelines) set *Bites away from piece* (0.5 mm) off its edge, so breaking can't chip the piece; file
the small nub flat. The defaults (1.6 mm milled gap, 2 mm frame web) keep pieces close; widen them in
the Sheets panel for a sturdier frame. *Tab width*, *Holes per tab*, *Hole size* and *Board between
holes* set the tabs and their mouse bites (holes that don't fit across a tab are left off, and the status
line says so). **Tabs** puts one tab on *half the sides* (the default: a
rectangle hangs by two opposite sides, a triangle by its longest) or *one per side*. **Flipped pieces** are a *mirrored copy*
of the as-is board (the same art, mirrored; parts keep their normal footprints at the mirrored spots)
or *generated again* from the mirrored image (new art). Each flipped piece sits beside its
twin as its mirror image, and the preview labels every piece with its ID (⇆ marks flipped ones).

**Export sheets (ZIP)** gives, per sheet, a Gerber ZIP ready to upload, a KiCad project and an SVG,
plus `sheets.csv` listing where every piece went. Flipped pieces are generated from the mirrored
image, so they are not exact mirrors. Pieces narrower than 2 mm can't be milled and are left out;
the status line lists them. Copper near the mouse bites is trimmed back if they sit close enough to need it. With
*Mouse bites on tabs* off, tabs are solid: cut them with snips or a saw.

To order, press **Gerber ZIP** on a sheet's card and upload that file as it is (or upload the
`…-sheet-N-gerbers.zip` files inside the sheets ZIP). Don't upload the sheets ZIP itself: it holds other
ZIPs, and the fab finds no Gerbers in it. Check the
quote first: JLCPCB counts every piece that can be cut apart as a separate design and charges for
each one, and a sheet full of different panels can have dozens.

To avoid that fee, set **Cutting** to *Cut it yourself*: the fab gets one plain rectangle with all
the art (one design), and each sheet card gets a **Cut file** button: the pieces' outlines as DXF
and SVG for your own CNC router or waterjet (not a laser: FR4 chars and gives off toxic fumes).
Pieces sit *Space between pieces* apart (at least your bit's width), and three 3 mm pin holes in
the corners help line the sheet up on the bed. **Fiducials** adds 1 mm copper marks in 2 mm
mask openings on the frame, for machines that align the sheet with a camera. Their size, the pin
holes' size, how far from the edge they sit and whether they take 3 or 4 corners are settings (for
an LPKF mill, 1.5 mm pin holes in 4 corners serve as its drilled fiducials). The cut file comes as a
Gerber outline (`-cut.gm1`, for PCB milling software) with an alignment-marks layer, a pin drill
file, DXF and SVG, all in the fab Gerbers' coordinates. *Sheet name on the frame* can be turned off.

With *Mouse bites on tabs* on (the default), an uncut sheet keeps the milled layout with **Router
bit** as the gap: the fab drills the mouse bites, and the cut lines stop at the tabs (with room for
the bit's round end), so the router leaves every piece hanging in the sheet; snap them out after.
The cut file then also has the bit's centre path (`-cut-route.gbr`, DXF layer ROUTE: route on the
line, for CAM programs that can't put a tool beside an open line), the tabs and the bites. Small
offcuts boxed in between pieces come free as the router goes round. With mouse bites off the router
cuts each piece free, and pieces are *Space between pieces* apart (at least the bit). The preview shows
what the bit cuts away as cut through (*Show the router's cut*), so you see the sheet as it comes off
the mill; the cut SVG shows it too.

**Save project** keeps the whole batch (its ZIP, counts, moved parts and sheet settings), and the
app keeps your session in the browser, so a reload brings everything back.

## How it works

```
image ─► grayscale + blur ─► tone thresholds ─► marching-squares outline per tone
      ─► smoothing (open/close) ─► 0°/45°/90° snapping ─► tone regions
      ─► component placement (keep-out boxes cut out of the shape, pin escape stubs/vias)
      ─► inward offset rings, one trace pitch apart (contour-parallel fill)
      ─► breaks + vias with keep-out ─► other tone textures ─► clearance repair ─► board model (mm)
      ─► 2D SVG view (realistic / layers) · 3D view (Three.js) · SVG, GLB & JSON export
```

| Folder | What lives there |
|---|---|
| `src/image/` | loading, grayscale/blur/Otsu, marching squares |
| `src/geom/` | Clipper wrapper, polyline maths, octilinear snapping |
| `src/gen/` | the generator pipeline, fill styles, component placement, clearance repair |
| `src/board/` | colours, footprint library and the [board model](src/board/model.md) |
| `src/render/` | SVG renderer, part drawings, pan/zoom/drag viewer, 3D viewer |

The generator never draws anything; renderers and exporters only read the board model.

Every board keeps `clearance` between unconnected copper: rings are offset step by step and
thin necks are opened, and a final repair pass cuts back any art trace that still comes too
close to other copper. Component fan-out is never cut.

In the viewer, drag a part to move it and double-click it to rotate; *Reset moved parts*
puts them back.

## Roadmap

- [x] Image → contour-parallel traces with vias, 2D viewer, SVG export
- [x] Tone layers with a texture per tone (exposed/covered traces, copper areas, copper grid, silkscreen hatch/contours/halftone, bare board)
- [x] Maze, via-ring and via-field textures
- [x] Two-step workflow (image & tones → board), save/open project
- [x] Two layers: an image per side; outline from top, bottom or union shape
- [x] Gerber + Excellon export
- [ ] More fill styles (flow-following buses)
- [x] Component footprints as obstacles (auto-placed, draggable, pin escape)
- [x] 3D viewer (Three.js)
- [x] KiCad export (to edit the board and run KiCad's DRC)
- [x] Batch ZIP → 3D models; sheets for a fab (frame, tabs, mouse bites, fiducials) or uncut with a router cut file
- [x] Copper areas with via holes (density or even field)
- [ ] Functional circuits routed in the art's style
