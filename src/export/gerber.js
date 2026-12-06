// Board model → fabrication files: Gerber RS-274X (with X2 attributes, the format KiCad
// writes) for each layer, plus an Excellon drill file. Units are mm, format 4.6.
// Board coordinates have Y down; Gerber Y goes up, so y is flipped about the board height.
import { strokeText, strokeWidthFor } from '../board/strokeFont.js';
import { pointInPolys } from '../geom/clip.js';

const VERSION = '0.4';

export function fabricationFiles(board, name = 'pcb-art') {
  const H = board.height;
  const layer = (fn, polarity) => new GerberLayer(fn, polarity, H);
  const on = (side) => (o) => (o.layer ?? 'F.Cu')[0] === side;

  // Copper: zones first (their holes are cleared), then everything drawn on top. Vias
  // are plated through, so every via has a land on both sides.
  const copper = (side, fn) => {
    const g = layer(fn, 'Positive');
    for (const z of (board.zones ?? []).filter(on(side))) g.regionsWithHoles(z.polys);
    for (const t of board.tracks.filter(on(side))) g.polyline(t.pts, t.closed, t.width);
    for (const v of board.vias) g.flashCircle(v.x, v.y, v.diameter);
    for (const pd of board.pads.filter(on(side))) g.roundRect(pd);
    if (side === 'F') for (const fd of board.fiducials ?? []) g.flashCircle(fd.x, fd.y, fd.diameter);
    return g;
  };

  // Solder mask files show the openings (negative polarity, as KiCad writes them).
  const mask = (side, fn) => {
    const g = layer(fn, 'Negative');
    const open = board.maskOpenings.filter(on(side));
    for (const o of open.filter((o) => o.kind === 'poly')) g.regionsWithHoles(o.polys);
    for (const o of open.filter((o) => o.kind === 'track')) g.polyline(o.pts, o.closed, o.width);
    for (const o of open.filter((o) => o.kind === 'circle')) g.flashCircle(o.x, o.y, o.diameter);
    for (const o of open.filter((o) => o.kind === 'rect')) g.roundRect(o);
    return g;
  };

  const legend = (side, fn) => {
    const g = layer(fn, 'Positive');
    for (const s of board.silk.filter(on(side))) {
      if (s.kind === 'line') g.polyline(s.pts, s.closed, s.width);
      else if (s.kind === 'dot') g.flashCircle(s.x, s.y, s.r * 2);
      else if (s.kind === 'text') {
        for (const pts of strokeText(s.text, s.x, s.y, s.size, s.anchor)) g.polyline(pts, false, strokeWidthFor(s.size));
      }
    }
    return g;
  };

  const fPaste = layer('Paste,Top', 'Positive');
  for (const pd of board.pads.filter(on('F'))) fPaste.roundRect(pd);

  const edge = layer('Profile,NP', 'Positive');
  for (const poly of board.outline) edge.polyline(poly, true, 0.1);

  return {
    [`${name}-F_Cu.gtl`]: copper('F', 'Copper,L1,Top').text(),
    [`${name}-B_Cu.gbl`]: copper('B', 'Copper,L2,Bot').text(),
    [`${name}-F_Mask.gts`]: mask('F', 'Soldermask,Top').text(),
    [`${name}-B_Mask.gbs`]: mask('B', 'Soldermask,Bot').text(),
    [`${name}-F_Silkscreen.gto`]: legend('F', 'Legend,Top').text(),
    ...(board.layers === 2 && { [`${name}-B_Silkscreen.gbo`]: legend('B', 'Legend,Bot').text() }),
    [`${name}-F_Paste.gtp`]: fPaste.text(),
    [`${name}-Edge_Cuts.gm1`]: edge.text(),
    [`${name}-PTH.drl`]: drillFile(board.vias, board.height, 'Plated,1,2,PTH'),
    ...((board.holes ?? []).length && { [`${name}-NPTH.drl`]: drillFile(board.holes, board.height, 'NonPlated,1,2,NPTH') }),
    [`${name}-README.txt`]: readme(board, name),
  };
}

export class GerberLayer {
  constructor(fileFunction, polarity, boardHeight) {
    this.H = boardHeight;
    this.header = [
      `%TF.GenerationSoftware,PCB Art,pcb-art,${VERSION}*%`,
      `%TF.CreationDate,${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}*%`,
      '%TF.SameCoordinates,Original*%',
      `%TF.FileFunction,${fileFunction}*%`,
      `%TF.FilePolarity,${polarity}*%`,
      '%FSLAX46Y46*%',
      'G04 Gerber Fmt 4.6, Leading zero omitted, Abs format (unit mm)*',
      '%MOMM*%',
      '%LPD*%',
    ];
    this.apertures = new Map();
    this.defs = [];
    this.body = ['G01*'];
    this.current = null;
    this.polarity = 'D';
  }

  xy([x, y]) {
    return `X${Math.round(x * 1e6)}Y${Math.round((this.H - y) * 1e6)}`;
  }

  circle(d) {
    const k = d.toFixed(4);
    if (!this.apertures.has(k)) {
      const code = 10 + this.apertures.size;
      this.apertures.set(k, code);
      this.defs.push(`%ADD${code}C,${d.toFixed(6)}*%`);
    }
    const code = this.apertures.get(k);
    if (this.current !== code) {
      this.body.push(`D${code}*`);
      this.current = code;
    }
  }

  setPolarity(p) {
    if (p !== this.polarity) {
      this.body.push(`%LP${p}*%`);
      this.polarity = p;
    }
  }

  polyline(pts, closed, width) {
    if (!pts.length) return;
    this.circle(width);
    const all = closed ? [...pts, pts[0]] : pts;
    if (all.length === 1 || all.every((q) => q[0] === all[0][0] && q[1] === all[0][1])) {
      this.body.push(`${this.xy(all[0])}D03*`);
      return;
    }
    this.body.push(`${this.xy(all[0])}D02*`);
    for (let i = 1; i < all.length; i++) this.body.push(`${this.xy(all[i])}D01*`);
  }

  flashCircle(x, y, d) {
    this.circle(d);
    this.body.push(`${this.xy([x, y])}D03*`);
  }

  region(poly) {
    this.body.push('G36*', `${this.xy(poly[0])}D02*`);
    for (let i = 1; i < poly.length; i++) this.body.push(`${this.xy(poly[i])}D01*`);
    this.body.push(`${this.xy(poly[0])}D01*`, 'G37*');
  }

  // Polygons with holes and islands-in-holes: draw by nesting depth, dark for even
  // depths and clear for odd ones, so each level punches or refills the one below.
  regionsWithHoles(polys) {
    const depth = polys.map((poly, i) =>
      polys.reduce((n, other, j) => n + (j !== i && pointInPolys(poly[0][0], poly[0][1], [other]) ? 1 : 0), 0),
    );
    const order = polys.map((_, i) => i).sort((a, b) => depth[a] - depth[b]);
    for (const i of order) {
      this.setPolarity(depth[i] % 2 ? 'C' : 'D');
      this.region(polys[i]);
    }
    this.setPolarity('D');
  }

  // Rounded rectangle pad as a region (corner arcs as short segments).
  roundRect({ x, y, w, h, rx = 0 }) {
    const r = Math.max(0, Math.min(rx, w / 2, h / 2));
    const pts = [];
    const corners = [[x + w / 2 - r, y - h / 2 + r, -90], [x + w / 2 - r, y + h / 2 - r, 0], [x - w / 2 + r, y + h / 2 - r, 90], [x - w / 2 + r, y - h / 2 + r, 180]];
    for (const [cx, cy, a0] of corners) {
      const steps = r > 0 ? 6 : 0;
      for (let i = 0; i <= steps; i++) {
        const a = ((a0 + (90 * i) / Math.max(1, steps)) * Math.PI) / 180;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
    }
    this.region(pts);
  }

  text() {
    return [...this.header, ...this.defs, ...this.body, 'M02*', ''].join('\n');
  }
}

// Excellon drill file for `holes` ({ x, y, drill }): vias (plated) or mouse bites (unplated).
export function drillFile(holes, height, fileFunction) {
  const byDrill = new Map();
  for (const v of holes) {
    const k = v.drill.toFixed(3);
    if (!byDrill.has(k)) byDrill.set(k, []);
    byDrill.get(k).push(v);
  }
  const fmt = (n) => n.toFixed(4);
  const lines = [
    'M48',
    `; DRILL file {PCB Art ${VERSION}} date ${new Date().toISOString()}`,
    '; FORMAT={-:-/ absolute / metric / decimal}',
    `; #@! TF.FileFunction,${fileFunction}`,
    'FMAT,2',
    'METRIC',
  ];
  const tools = [...byDrill.keys()];
  tools.forEach((d, i) => lines.push(`T${i + 1}C${d}`));
  lines.push('%', 'G90', 'G05');
  tools.forEach((d, i) => {
    lines.push(`T${i + 1}`);
    for (const v of byDrill.get(d)) lines.push(`X${fmt(v.x)}Y${fmt(height - v.y)}`);
  });
  lines.push('M30', '');
  return lines.join('\n');
}

// Unplated holes by kind: mouse bites on tabs (groups MB…) and pin holes for an uncut sheet (PIN…).
function holeKinds(holes = [], short = false) {
  const bites = holes.filter((h) => !h.group?.startsWith('PIN')), pins = holes.filter((h) => h.group?.startsWith('PIN'));
  return [
    ...(bites.length ? [short ? 'mouse bites on the tabs' : `${bites.length} unplated mouse-bite holes, ${bites[0].drill} mm`] : []),
    ...(pins.length ? [short ? 'pin holes in the corners' : `${pins.length} unplated pin holes in the corners, ${pins[0].drill} mm`] : []),
  ];
}

function readme(board, name) {
  const drills = [...new Set(board.vias.map((v) => v.drill))].sort();
  return [
    `${name} — fabrication files from PCB Art ${VERSION}`,
    '',
    `Board size:     ${board.width.toFixed(2)} × ${board.height.toFixed(2)} mm`,
    `Layers:         2 copper (${board.layers === 2 ? 'art on both sides' : 'top art, bottom via lands only'})`,
    'Thickness:      1.6 mm (suggested)',
    `Drills:         ${board.vias.length} plated holes, ${drills.map((d) => `${d} mm`).join(', ') || 'none'}`,
    ...holeKinds(board.holes).map((h) => `                ${h}`),
    `Components:     ${board.components.length} footprints (pads on top copper, paste on F_Paste)`,
    ...(board.fiducials?.length ? [`Fiducials:      ${board.fiducials.length} on the frame, ${board.fiducials[0].diameter} mm copper in a ${board.fiducials[0].opening} mm mask opening`] : []),
    '',
    'Files',
    `  ${name}-F_Cu.gtl          top copper`,
    `  ${name}-B_Cu.gbl          bottom copper${board.layers === 2 ? '' : ' (via lands)'}`,
    `  ${name}-F_Mask.gts        top solder mask (openings)`,
    `  ${name}-B_Mask.gbs        bottom solder mask (openings${board.layers === 2 ? '' : '; none, vias tented'})`,
    `  ${name}-F_Silkscreen.gto  top silkscreen`,
    ...(board.layers === 2 ? [`  ${name}-B_Silkscreen.gbo  bottom silkscreen`] : []),
    `  ${name}-F_Paste.gtp       top paste stencil`,
    `  ${name}-Edge_Cuts.gm1     board outline`,
    `  ${name}-PTH.drl           plated drill holes (Excellon, metric)`,
    ...(board.holes?.length ? [`  ${name}-NPTH.drl          unplated holes: ${holeKinds(board.holes, true).join(', ')} (Excellon, metric)`] : []),
    '',
    'Order with ENIG surface finish to get gold exposed copper.',
    '',
  ].join('\n');
}
