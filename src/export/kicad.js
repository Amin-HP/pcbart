// Board model → KiCad 8 project: the board (.kicad_pcb), its design rules and DRC
// settings (.kicad_pro) and custom rules for fine-pitch parts (.kicad_dru). Opened in
// KiCad, the board has its nets, editable footprints and zones, and passes the DRC.
//
// KiCad uses mm with Y down like the board model; the board is placed ORIGIN mm from the
// page corner, which is also set as the plot origin. Footprint angles in KiCad turn
// counter-clockwise on screen, the model's turn clockwise.
import { FOOTPRINTS } from '../board/footprints.js';
import { splitHoles } from '../geom/clip.js';
import { EDGE_CLEARANCE } from '../params.js';

const FILE_VERSION = 20240108; // KiCad 8.0
const ORIGIN = 10;

export function kicadFiles(board, name = 'pcb-art') {
  return {
    [`${name}.kicad_pcb`]: kicadPcb(board),
    [`${name}.kicad_pro`]: kicadPro(board, name),
    [`${name}.kicad_dru`]: kicadDru(board),
  };
}

// ---- s-expression helpers ------------------------------------------------------

const num = (n) => String(Math.round(n * 1e6) / 1e6 || 0);
const str = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const xy = ([x, y]) => `${num(x + ORIGIN)} ${num(y + ORIGIN)}`;
const local = ([x, y]) => `${num(x)} ${num(y)}`;

// UUIDs are counted, not random, so the same board always gives the same file.
function uuids() {
  let n = 0;
  return () => `(uuid "00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}")`;
}

const stroke = (w) => `(stroke (width ${num(w)}) (type solid))`;

// Model rotation (clockwise) → KiCad angle (counter-clockwise).
const kicadAngle = (rotation) => (360 - rotation) % 360;

// Model turn by a multiple of 90° (Y down, +90 = clockwise on screen); see components.js.
function rot([x, y], deg) {
  switch (deg) {
    case 90: return [-y, x];
    case 180: return [-x, -y];
    case 270: return [y, -x];
    default: return [x, y];
  }
}

// ---- .kicad_pcb ----------------------------------------------------------------------

const LAYERS = [
  [0, 'F.Cu', 'signal'], [31, 'B.Cu', 'signal'],
  [32, 'B.Adhes', 'user', 'B.Adhesive'], [33, 'F.Adhes', 'user', 'F.Adhesive'],
  [34, 'B.Paste', 'user'], [35, 'F.Paste', 'user'],
  [36, 'B.SilkS', 'user', 'B.Silkscreen'], [37, 'F.SilkS', 'user', 'F.Silkscreen'],
  [38, 'B.Mask', 'user'], [39, 'F.Mask', 'user'],
  [40, 'Dwgs.User', 'user', 'User.Drawings'], [41, 'Cmts.User', 'user', 'User.Comments'],
  [42, 'Eco1.User', 'user', 'Cut lines'], [43, 'Eco2.User', 'user', 'User.Eco2'],
  [44, 'Edge.Cuts', 'user'], [45, 'Margin', 'user'],
  [46, 'B.CrtYd', 'user', 'B.Courtyard'], [47, 'F.CrtYd', 'user', 'F.Courtyard'],
  [48, 'B.Fab', 'user'], [49, 'F.Fab', 'user'],
];

export function kicadPcb(board) {
  const id = uuids();
  const netIds = new Map(board.nets.map((n, i) => [n, i + 1]));
  const net = (name) => `(net ${netIds.get(name)} ${str(name)})`;
  const netRef = (name) => `(net ${netIds.get(name)})`;
  const r = board.rules;
  const out = [
    '(kicad_pcb',
    `\t(version ${FILE_VERSION})`,
    '\t(generator "pcb_art")',
    '\t(generator_version "0.5")',
    '\t(general (thickness 1.6) (legacy_teardrops no))',
    `\t(paper "User" ${num(board.width + 2 * ORIGIN)} ${num(board.height + 2 * ORIGIN)})`,
    '\t(layers',
    ...LAYERS.map(([n, nm, type, user]) => `\t\t(${n} ${str(nm)} ${type}${user ? ` ${str(user)}` : ''})`),
    '\t)',
    `\t(setup (pad_to_mask_clearance ${num(r.maskExpansion)}) (allow_soldermask_bridges_in_footprints no)` +
      ` (aux_axis_origin ${num(ORIGIN)} ${num(ORIGIN)}) (grid_origin ${num(ORIGIN)} ${num(ORIGIN)}))`,
    '\t(net 0 "")',
    ...board.nets.map((n, i) => `\t(net ${i + 1} ${str(n)})`),
  ];
  const add = (s) => out.push(`\t${s}`);

  // Footprints. Pad and text angles are absolute in the file; positions are local.
  const padsOf = new Map();
  for (const pd of board.pads) padsOf.set(`${pd.ref}/${pd.num}`, pd);
  const labelOf = new Map(board.silk.filter((s) => s.kind === 'text' && s.ref).map((s) => [s.ref, s]));
  for (const c of board.components) {
    const fp = FOOTPRINTS[c.footprint];
    const A = kicadAngle(c.rotation);
    const back = (360 - c.rotation) % 360; // model turn from board back to footprint-local
    const toLocal = ([x, y]) => rot([x - c.x, y - c.y], back);
    const [h0, h1] = toLocal([c.hole[0], c.hole[1]]), [h2, h3] = toLocal([c.hole[2], c.hole[3]]);
    const label = labelOf.get(c.ref);
    const refAt = label ? toLocal([label.x, label.y - label.size / 2]) : [0, -(Math.abs(h3 - h1) / 2 + 0.6)];
    const text = (size) => `(effects (font (size ${num(size)} ${num(size)}) (thickness ${num(Math.max(0.1, size * 0.15))})))`;
    const lines = [
      `(footprint ${str(`PCB_Art:${c.footprint}`)}`,
      '\t(layer "F.Cu")',
      `\t${id()}`,
      `\t(at ${xy([c.x, c.y])} ${A})`,
      `\t(property "Reference" ${str(c.ref)} (at ${local(refAt)} ${A}) (layer "F.SilkS")${label ? '' : ' (hide yes)'} ${id()} ${text(label?.size ?? 0.8)})`,
      `\t(property "Value" ${str(c.footprint)} (at 0 0 ${A}) (layer "F.Fab") (hide yes) ${id()} ${text(0.8)})`,
      `\t(property "Footprint" ${str(`PCB_Art:${c.footprint}`)} (at 0 0 ${A}) (layer "F.Fab") (hide yes) ${id()} ${text(1)})`,
      '\t(attr smd)',
      ...fp.silk.map((s) =>
        s.kind === 'line'
          ? `\t(fp_line (start ${local(s.pts[0])}) (end ${local(s.pts[1])}) ${stroke(0.15)} (layer "F.SilkS") ${id()})`
          : `\t(fp_circle (center ${local([s.x, s.y])}) (end ${local([s.x + s.r, s.y])}) ${stroke(0)} (fill solid) (layer "F.SilkS") ${id()})`,
      ),
      `\t(fp_rect (start ${local([-c.body.w / 2, -c.body.h / 2])}) (end ${local([c.body.w / 2, c.body.h / 2])}) ${stroke(0.1)} (fill none) (layer "F.Fab") ${id()})`,
      `\t(fp_rect (start ${local([Math.min(h0, h2), Math.min(h1, h3)])}) (end ${local([Math.max(h0, h2), Math.max(h1, h3)])}) ${stroke(0.05)} (fill none) (layer "F.CrtYd") ${id()})`,
      ...fp.pads.map((p) => {
        const pd = padsOf.get(`${c.ref}/${p.num}`);
        return `\t(pad ${str(p.num)} smd roundrect (at ${local([p.x, p.y])} ${A}) (size ${num(p.w)} ${num(p.h)})` +
          ` (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25) ${net(pd.net)} ${id()})`;
      }),
      ')',
    ];
    out.push(...lines.map((l) => `\t${l}`));
  }

  // Mouse bites and pin holes (sheets): KiCad has unplated holes only in footprints, so each
  // tab's row of holes (or each pin hole) is one footprint of np_thru_hole pads, kept out of
  // the BOM and placement files.
  const bites = new Map();
  for (const h of board.holes ?? []) {
    if (!bites.has(h.group)) bites.set(h.group, []);
    bites.get(h.group).push(h);
  }
  for (const [group, holes] of bites) {
    const [cx, cy] = [holes.reduce((s, h) => s + h.x, 0) / holes.length, holes.reduce((s, h) => s + h.y, 0) / holes.length];
    const local = ([x, y]) => `${num(x - cx)} ${num(y - cy)}`;
    const kind = group.startsWith('PIN') ? 'PinHole' : 'MouseBite';
    const lines = [
      `(footprint "PCB_Art:${kind}"`,
      '\t(layer "F.Cu")',
      `\t${id()}`,
      `\t(at ${xy([cx, cy])})`,
      `\t(property "Reference" ${str(group)} (at 0 -1.5) (layer "F.Fab") (hide yes) ${id()} (effects (font (size 0.8 0.8) (thickness 0.12))))`,
      `\t(property "Value" "${kind}" (at 0 1.5) (layer "F.Fab") (hide yes) ${id()} (effects (font (size 0.8 0.8) (thickness 0.12))))`,
      '\t(attr exclude_from_pos_files exclude_from_bom)',
      ...holes.map((h) => `\t(pad "" np_thru_hole circle (at ${local([h.x, h.y])}) (size ${num(h.drill)} ${num(h.drill)}) (drill ${num(h.drill)}) (layers "*.Cu" "*.Mask") ${id()})`),
      ')',
    ];
    out.push(...lines.map((l) => `\t${l}`));
  }

  // Fiducials (sheets): KiCad's usual kind, a copper dot whose pad opens the mask wider.
  for (const [k, fd] of (board.fiducials ?? []).entries()) {
    const lines = [
      '(footprint "PCB_Art:Fiducial"',
      '\t(layer "F.Cu")',
      `\t${id()}`,
      `\t(at ${xy([fd.x, fd.y])})`,
      `\t(property "Reference" "FID${k + 1}" (at 0 -1.8) (layer "F.Fab") (hide yes) ${id()} (effects (font (size 0.8 0.8) (thickness 0.12))))`,
      `\t(property "Value" "Fiducial" (at 0 1.8) (layer "F.Fab") (hide yes) ${id()} (effects (font (size 0.8 0.8) (thickness 0.12))))`,
      '\t(attr smd exclude_from_bom)',
      `\t(pad "1" smd circle (at 0 0) (size ${num(fd.diameter)} ${num(fd.diameter)}) (layers "F.Cu" "F.Mask") (solder_mask_margin ${num((fd.opening - fd.diameter) / 2)}) ${id()})`,
      ')',
    ];
    out.push(...lines.map((l) => `\t${l}`));
  }

  // Cut lines of an uncut sheet, on a user layer: drawn for reference, never milled.
  for (const { pts, closed } of board.cutLines ?? []) {
    for (let i = 0; i < (closed ? pts.length : pts.length - 1); i++) {
      add(`(gr_line (start ${xy(pts[i])}) (end ${xy(pts[(i + 1) % pts.length])}) ${stroke(0.1)} (layer "Eco1.User") ${id()})`);
    }
  }

  // Board outline.
  for (const poly of board.outline) {
    for (let i = 0; i < poly.length; i++) {
      add(`(gr_line (start ${xy(poly[i])}) (end ${xy(poly[(i + 1) % poly.length])}) ${stroke(0.1)} (layer "Edge.Cuts") ${id()})`);
    }
  }

  // Copper.
  for (const t of board.tracks) {
    for (const [a, b] of segments(t.pts, t.closed)) {
      add(`(segment (start ${xy(a)}) (end ${xy(b)}) (width ${num(t.width)}) (layer ${str(t.layer)}) ${netRef(t.net)} ${id()})`);
    }
  }
  for (const v of board.vias) {
    add(`(via (at ${xy([v.x, v.y])}) (size ${num(v.diameter)}) (drill ${num(v.drill)}) (layers "F.Cu" "B.Cu") ${netRef(v.net)} ${id()})`);
  }
  // Zones are written unfilled (KiCad fills them on DRC, or press B). They never connect
  // to pads, so islands are kept rather than removed.
  for (const z of board.zones) {
    add(
      `(zone ${net(z.net)} (layer ${str(z.layer)}) ${id()} (hatch edge 0.5) (connect_pads (clearance ${num(r.clearance)}))` +
        ` (min_thickness ${num(Math.min(0.25, r.traceWidth))}) (filled_areas_thickness no)` +
        ' (fill (thermal_gap 0.5) (thermal_bridge_width 0.5) (island_removal_mode 1))' +
        z.polys.map((poly) => ` (polygon (pts ${poly.map((q) => `(xy ${xy(q)})`).join(' ')}))`).join('') +
        ')',
    );
  }

  // Solder mask openings are drawn on the mask layers (pads open their own).
  for (const o of board.maskOpenings) {
    const layer = str(o.layer);
    if (o.kind === 'track') {
      const segs = segments(o.pts, o.closed);
      if (!segs.length) add(dot(o.pts[0], o.width / 2, layer, id));
      for (const [a, b] of segs) add(`(gr_line (start ${xy(a)}) (end ${xy(b)}) ${stroke(o.width)} (layer ${layer}) ${id()})`);
    } else if (o.kind === 'circle') {
      add(dot([o.x, o.y], o.diameter / 2, layer, id));
    } else if (o.kind === 'poly') {
      for (const poly of splitHoles(o.polys)) add(polygon(poly, layer, id));
    }
  }

  // Silkscreen outside footprints. Text uses KiCad's font, so it stays editable.
  for (const s of board.silk) {
    if (s.ref) continue;
    const layer = str(s.layer);
    if (s.kind === 'dot') add(dot([s.x, s.y], s.r, layer, id));
    else if (s.kind === 'line' && s.closed && s.pts.length > 2) {
      add(`(gr_poly (pts ${s.pts.map((q) => `(xy ${xy(q)})`).join(' ')}) ${stroke(s.width)} (fill none) (layer ${layer}) ${id()})`);
    } else if (s.kind === 'line') {
      for (const [a, b] of segments(s.pts, false)) add(`(gr_line (start ${xy(a)}) (end ${xy(b)}) ${stroke(s.width)} (layer ${layer}) ${id()})`);
    } else if (s.kind === 'text') {
      const justify = `${s.anchor === 'middle' ? '' : 'left '}bottom${s.layer[0] === 'B' ? ' mirror' : ''}`;
      add(
        `(gr_text ${str(s.text)} (at ${xy([s.x, s.y])} 0) (layer ${layer}) ${id()}` +
          ` (effects (font (size ${num(s.size)} ${num(s.size)}) (thickness ${num(Math.max(0.15, s.size * 0.13))})) (justify ${justify})))`,
      );
    }
  }

  out.push(')', '');
  return out.join('\n');
}

// Consecutive point pairs of a polyline, without zero-length pieces.
function segments(pts, closed) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) out.push([a, b]);
  }
  return out;
}

const dot = (c, radius, layer, id) =>
  `(gr_circle (center ${xy(c)}) (end ${xy([c[0] + radius, c[1]])}) ${stroke(0)} (fill solid) (layer ${layer}) ${id()})`;

const polygon = (poly, layer, id) =>
  `(gr_poly (pts ${poly.map((q) => `(xy ${xy(q)})`).join(' ')}) ${stroke(0)} (fill solid) (layer ${layer}) ${id()})`;

// ---- .kicad_pro ----------------------------------------------------------------------

// Design rules from the board's own settings (the minimums actually used, so fan-out
// stubs narrower than the art traces pass) and DRC severities: art traces end in the open
// and vias connect on one layer on purpose, the footprints aren't in a KiCad library, and
// art zones have no pads to connect to.
export function kicadPro(board, name) {
  const r = board.rules;
  const floor = (v) => Math.floor(v * 1000 + 1e-6) / 1000;
  const min = (list, fallback) => (list.length ? floor(Math.min(...list)) : fallback);
  const project = {
    board: {
      design_settings: {
        meta: { version: 2 },
        rule_severities: {
          track_dangling: 'ignore',
          via_dangling: 'ignore',
          isolated_copper: 'ignore',
          lib_footprint_issues: 'ignore',
          lib_footprint_mismatch: 'ignore',
        },
        rules: {
          min_clearance: 0,
          min_track_width: min(board.tracks.map((t) => t.width), r.traceWidth),
          min_via_diameter: min(board.vias.map((v) => v.diameter), r.viaDiameter),
          min_through_hole_diameter: min(board.vias.map((v) => v.drill), r.viaDrill),
          min_via_annular_width: min(board.vias.map((v) => (v.diameter - v.drill) / 2), 0.1),
          min_hole_to_hole: 0.25,
          min_hole_clearance: 0.25,
          min_copper_edge_clearance: EDGE_CLEARANCE,
          solder_mask_to_copper_clearance: 0,
        },
      },
    },
    meta: { filename: `${name}.kicad_pro`, version: 1 },
    net_settings: {
      classes: [
        {
          name: 'Default',
          clearance: r.clearance,
          track_width: r.traceWidth,
          via_diameter: r.viaDiameter,
          via_drill: r.viaDrill,
          microvia_diameter: 0.3,
          microvia_drill: 0.1,
          diff_pair_width: 0.2,
          diff_pair_gap: 0.25,
          diff_pair_via_gap: 0.25,
          wire_width: 6,
          bus_width: 12,
          line_style: 0,
          pcb_color: 'rgba(0, 0, 0, 0.000)',
          schematic_color: 'rgba(0, 0, 0, 0.000)',
        },
      ],
      meta: { version: 3 },
    },
  };
  return JSON.stringify(project, null, 2) + '\n';
}

// ---- .kicad_dru ----------------------------------------------------------------------

// Pads of one fine-pitch part (and their escape stubs and vias) sit closer than the art
// clearance, as on real boards: a 0.5 mm QFN has 0.22 mm between pads. One rule per such
// part allows exactly the gap it has, inside its courtyard.
export function kicadDru(board) {
  const rules = ['(version 1)'];
  for (const c of board.components) {
    const gap = footprintGap(board, c);
    if (gap >= board.rules.clearance) continue;
    rules.push(
      `(rule ${str(`${c.ref} fine pitch`)}`,
      `\t(constraint clearance (min ${num(Math.floor(gap * 1000 - 1) / 1000)}))`,
      `\t(condition "A.intersectsCourtyard('${c.ref}') && B.intersectsCourtyard('${c.ref}')"))`,
    );
  }
  return rules.join('\n') + '\n';
}

// Smallest copper gap between different nets among one part's pads and the tracks and
// vias connected to them.
export function footprintGap(board, c) {
  const pads = board.pads.filter((pd) => pd.ref === c.ref);
  const nets = new Set(pads.map((pd) => pd.net));
  const shapes = [
    ...pads.map((pd) => ({ net: pd.net, box: pd })),
    ...board.tracks.filter((t) => nets.has(t.net)).flatMap((t) => segments(t.pts, t.closed).map(([a, b]) => ({ net: t.net, a, b, r: t.width / 2 }))),
    ...board.vias.filter((v) => nets.has(v.net)).map((v) => ({ net: v.net, a: [v.x, v.y], b: [v.x, v.y], r: v.diameter / 2 })),
  ];
  let best = Infinity;
  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      if (shapes[i].net !== shapes[j].net) best = Math.min(best, shapeGap(shapes[i], shapes[j]));
    }
  }
  return best;
}

function shapeGap(p, q) {
  if (p.box && q.box) {
    return Math.hypot(
      Math.max(Math.abs(p.box.x - q.box.x) - (p.box.w + q.box.w) / 2, 0),
      Math.max(Math.abs(p.box.y - q.box.y) - (p.box.h + q.box.h) / 2, 0),
    );
  }
  if (q.box) [p, q] = [q, p];
  if (p.box) return segBoxDist(q.a, q.b, p.box) - q.r;
  return segSegDist(p.a, p.b, q.a, q.b) - p.r - q.r;
}

function segBoxDist(a, b, { x, y, w, h }) {
  const inside = (q) => Math.abs(q[0] - x) <= w / 2 && Math.abs(q[1] - y) <= h / 2;
  if (inside(a) || inside(b)) return 0;
  const c = [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]];
  return Math.min(...c.map((p, i) => segSegDist(a, b, p, c[(i + 1) % 4])));
}

function segSegDist(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(pointSeg(a, c, d), pointSeg(b, c, d), pointSeg(c, a, b), pointSeg(d, a, b));
}

function pointSeg(q, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
}
