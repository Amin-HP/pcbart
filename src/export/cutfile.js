// Cut file for an uncut sheet: where to route the pieces out, for a CNC router, PCB mill or
// waterjet elsewhere. The fab never sees it (cut lines in its files would make the sheet look like
// many designs). Three forms, all in mm with the sheet's bottom-left corner at the origin, exactly
// as the fab's Gerbers, so they overlay the made board one to one:
//  - Gerber (`-cut.gm1`, X2 Profile): the pieces' outlines, for PCB milling software (LPKF
//    CircuitPro, Bantam, FlatCAM…), which routes a board outline layer; `-cut-marks.gbr` holds the
//    fiducials and pin holes as a reference layer (never milled), and `-cut-pins.drl` the pin holes
//    the fab drilled, in Excellon.
//  - DXF R12 (POLYLINE entities, the dialect every CAM program reads); DXF has Y up too.
//  - SVG (Y down, for a look or a vector program).
//
// Layers: CUT_INSIDE (cut-outs inside pieces: cut these first, while the piece is still held),
// CUT_OUTSIDE (the pieces' outer edges), SHEET (the board's edge), PINS (pin holes, to line the
// sheet up on the bed) and FIDUCIALS (copper marks, for a camera). Lines are the exact edges:
// the CAM program puts the tool outside them.
import { islands } from '../geom/clip.js';
import { GerberLayer, drillFile } from './gerber.js';

export function cutFiles(board, name) {
  const pieces = islands(board.cuts ?? []);
  const layers = {
    CUT_INSIDE: pieces.flatMap((p) => p.holes),
    CUT_OUTSIDE: pieces.map((p) => p.outer),
    SHEET: board.outline,
  };
  const circles = {
    PINS: (board.holes ?? []).filter((h) => h.group?.startsWith('PIN')).map((h) => ({ x: h.x, y: h.y, r: h.drill / 2 })),
    FIDUCIALS: (board.fiducials ?? []).map((f) => ({ x: f.x, y: f.y, r: f.diameter / 2 })),
  };
  const pins = (board.holes ?? []).filter((h) => h.group?.startsWith('PIN'));
  // The route: every piece's outline and cut-out, not the sheet's own edge (that would cut the frame off).
  const route = new GerberLayer('Profile,NP', 'Positive', board.height);
  for (const poly of [...layers.CUT_INSIDE, ...layers.CUT_OUTSIDE]) route.polyline(poly, true, 0.1);
  // Marks to line the sheet up by: fiducial dots and pin-hole rings, plus the sheet's edge.
  const marks = new GerberLayer('Other,Alignment marks', 'Positive', board.height);
  for (const f of board.fiducials ?? []) marks.flashCircle(f.x, f.y, f.diameter);
  for (const h of pins) marks.polyline(ring(h.x, h.y, h.drill / 2), true, 0.1);
  for (const poly of board.outline) marks.polyline(poly, true, 0.1);
  return {
    [`${name}-cut.gm1`]: route.text(),
    [`${name}-cut-marks.gbr`]: marks.text(),
    ...(pins.length && { [`${name}-cut-pins.drl`]: drillFile(pins, board.height, 'NonPlated,1,2,NPTH') }),
    [`${name}-cut.dxf`]: dxf(board, layers, circles),
    [`${name}-cut.svg`]: svg(board, layers, circles),
    [`${name}-cut-README.txt`]: readme(board, name, pins),
  };
}

// A circle as a closed polyline (Gerber draws: a ring to see, not a filled flash).
const ring = (x, y, r, n = 48) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)]);

function readme(board, name, pins) {
  const fids = board.fiducials ?? [];
  const at = (list) => list.map((p) => `(${p.x.toFixed(2)}, ${(board.height - p.y).toFixed(2)})`).join(', ');
  return [
    `${name}: where to cut the pieces out of the sheet`,
    '',
    `Sheet ${board.width.toFixed(2)} x ${board.height.toFixed(2)} mm. All files in mm, origin at the sheet's bottom-left`,
    "corner (as seen from the top, art side up): the same coordinates as the fab's Gerbers.",
    '',
    `  ${name}-cut.gm1          Gerber outline of every piece (and its cut-outs): import as the`,
    '                         board outline / contour layer of your PCB milling software',
    `  ${name}-cut-marks.gbr    fiducials and pin holes, for lining up only: import as a`,
    '                         reference layer, never as copper (the mill would isolate it)',
    ...(pins.length ? [`  ${name}-cut-pins.drl     the pin holes the fab already drilled (Excellon), to place pins`] : []),
    `  ${name}-cut.dxf          the same as DXF R12 for CNC routers (layers CUT_INSIDE, CUT_OUTSIDE,`,
    '                         SHEET, PINS, FIDUCIALS)',
    `  ${name}-cut.svg          the same as a drawing`,
    '',
    ...(fids.length ? [`Fiducials (${fids[0].diameter} mm copper dots in ${fids[0].opening} mm mask openings) at ${at(fids)}.`] : ['No fiducials on this sheet.']),
    ...(pins.length ? [`Pin holes (${pins[0].drill} mm, unplated) at ${at(pins)}.`] : ['No pin holes on this sheet.']),
    '',
    'The lines are the pieces\' exact edges: route with the tool outside them (outside contour).',
    'Cut CUT_INSIDE first, while each piece is still held. Copper stays 0.3 mm inside every line.',
    'The fab cuts the sheet\'s own edge with about 0.2 mm tolerance: line up on the fiducials or pins,',
    'not on the edge. Router or waterjet, not a laser (FR4 chars and gives off toxic fumes); wear a',
    'mask, glass-fibre dust is bad for the lungs.',
    '',
  ].join('\n');
}

const COLORS = { CUT_INSIDE: 1, CUT_OUTSIDE: 5, SHEET: 8, PINS: 3, FIDUCIALS: 2 }; // AutoCAD colour numbers

function dxf(board, layers, circles) {
  const H = board.height;
  const n = (v) => (Math.round(v * 1e4) / 1e4).toString();
  const out = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009', // R12 has no units setting: the numbers are mm
    '9', '$EXTMIN', '10', '0', '20', '0',
    '9', '$EXTMAX', '10', n(board.width), '20', n(H),
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER', '70', String(Object.keys(COLORS).length),
    ...Object.entries(COLORS).flatMap(([layer, color]) => ['0', 'LAYER', '2', layer, '70', '0', '62', String(color), '6', 'CONTINUOUS']),
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];
  for (const [layer, polys] of Object.entries(layers)) {
    for (const poly of polys) {
      out.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1', '10', '0', '20', '0', '30', '0');
      for (const [x, y] of poly) out.push('0', 'VERTEX', '8', layer, '10', n(x), '20', n(H - y), '30', '0');
      out.push('0', 'SEQEND', '8', layer);
    }
  }
  for (const [layer, list] of Object.entries(circles)) {
    for (const c of list) out.push('0', 'CIRCLE', '8', layer, '10', n(c.x), '20', n(H - c.y), '30', '0', '40', n(c.r));
  }
  out.push('0', 'ENDSEC', '0', 'EOF', '');
  return out.join('\r\n');
}

const SVG_COLORS = { CUT_INSIDE: '#d62728', CUT_OUTSIDE: '#1f5fd6', SHEET: '#808080', PINS: '#2a9d3a', FIDUCIALS: '#c7a020' };

function svg(board, layers, circles) {
  const f = (v) => (Math.round(v * 1e4) / 1e4).toString();
  const groups = [
    ...Object.entries(layers).map(([layer, polys]) =>
      `<g id="${layer}" stroke="${SVG_COLORS[layer]}">${polys.map((p) => `<path d="M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z"/>`).join('')}</g>`,
    ),
    ...Object.entries(circles).map(([layer, list]) =>
      `<g id="${layer}" stroke="${SVG_COLORS[layer]}">${list.map((c) => `<circle cx="${f(c.x)}" cy="${f(c.y)}" r="${f(c.r)}"/>`).join('')}</g>`,
    ),
  ];
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f(board.width)}mm" height="${f(board.height)}mm" viewBox="0 0 ${f(board.width)} ${f(board.height)}">` +
    `<g fill="none" stroke-width="0.1">${groups.join('')}</g></svg>\n`
  );
}
