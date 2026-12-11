# Batch and sheets

The **Batch** step in [PCB Art](../README.md) turns a whole ZIP of images into boards with one set
of settings, and its **Sheets** view nests those boards on panels you can order from a fab, or cut
yourself with a CNC router or PCB mill.

## Batch: many images, one look

The **Batch** step turns a whole ZIP of PNGs into 3D models with one set of settings. Open a ZIP of
PNGs (with a CSV if you have one) and all panels appear together, drawn as boards. Click one to
tune it in the normal steps; every panel gets the same settings. **Export all as 3D (ZIP)** gives
back the same ZIP, every file byte for byte under its own name, with a `.glb` named after each
image next to it.

A CSV needs a `file` column; `id`, `piece` (or `place`) and `width cm` (or `width mm`) are used when
they are there. With a width, a panel is made at that real size, so traces match across panels;
*Panel size* scales them all. Without one, panels use the *Image width* setting.

## Sheets: pieces nested on boards to order

![A sheet: eight pieces nested in their frame windows, flipped twins side by side](images/sheets.webp)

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
plus `sheets.csv` listing where every piece went. Pieces narrower than 2 mm can't be milled and are left out;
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

## Saving

**Save project** keeps the whole batch (its ZIP, counts, moved parts and sheet settings), and the
app keeps your session in the browser, so a reload brings everything back.
