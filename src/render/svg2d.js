// Board model → SVG string. Two modes:
//  'real'   – what the manufactured board should look like (mask over copper, finish, holes, parts)
//  'layers' – CAD-style view, each layer in its own colour (like KiCad)
import { MASK_COLORS, FINISHES, FR4, MASK_OPACITY, COVERED_TINT, CAD, CAD_BOTTOM } from '../board/colors.js';
import { componentBody } from './parts.js';
import { strokeText, strokeWidthFor } from '../board/strokeFont.js';

const f = (n) => Math.round(n * 1000) / 1000;
const ptsD = (pts, closed) => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L') + (closed ? 'Z' : '');
const polysD = (polys) => polys.map((p) => ptsD(p, true)).join('');

function strokes(items, color, opacity = 1) {
  const byWidth = new Map();
  for (const t of items) {
    if (!byWidth.has(t.width)) byWidth.set(t.width, []);
    byWidth.get(t.width).push(ptsD(t.pts, t.closed));
  }
  let out = '';
  for (const [w, ds] of byWidth) {
    out += `<path d="${ds.join('')}" fill="none" stroke="${color}" stroke-width="${f(w)}" stroke-linecap="round" stroke-linejoin="round"${opacity < 1 ? ` stroke-opacity="${opacity}"` : ''}/>`;
  }
  return out;
}

const circles = (items, r, color) =>
  items.map((c) => `<circle cx="${f(c.x)}" cy="${f(c.y)}" r="${f(r(c))}" fill="${color}"/>`).join('');

const rects = (items, color) =>
  items
    .map((r) => `<rect x="${f(r.x - r.w / 2)}" y="${f(r.y - r.h / 2)}" width="${f(r.w)}" height="${f(r.h)}" rx="${f(r.rx ?? 0)}" fill="${color}"/>`)
    .join('');

// Text is drawn with the plotter font so the preview matches the Gerber output.
function silk(items, color) {
  const textLines = items
    .filter((s) => s.kind === 'text')
    .flatMap((t) => strokeText(t.text, t.x, t.y, t.size, t.anchor).map((pts) => ({ pts, width: strokeWidthFor(t.size) })));
  let out = strokes([...items.filter((s) => s.kind === 'line'), ...textLines], color);
  out += circles(items.filter((s) => s.kind === 'dot'), (d) => d.r, color);
  return out;
}

// One group per part: its body (if shown) plus an invisible hit box for dragging.
function parts(board, bodyFn, interactive) {
  const padsByRef = new Map();
  for (const pd of board.pads) {
    if (!padsByRef.has(pd.ref)) padsByRef.set(pd.ref, []);
    padsByRef.get(pd.ref).push(pd);
  }
  let out = '';
  for (const c of board.components) {
    const body = bodyFn ? bodyFn(c, padsByRef.get(c.ref) ?? []) : '';
    if (!interactive) {
      out += body;
      continue;
    }
    const [x0, y0, x1, y1] = c.hole;
    out +=
      `<g class="comp" data-ref="${c.ref}">${body}` +
      `<rect class="comp-hit" x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}"><title>${c.ref} · ${c.footprint}</title></rect></g>`;
  }
  return out;
}

function fabOutline(c) {
  const swap = c.rotation % 180 !== 0;
  const w = swap ? c.body.h : c.body.w, h = swap ? c.body.w : c.body.h;
  const [x0, y0, x1, y1] = c.hole;
  return (
    `<rect x="${f(c.x - w / 2)}" y="${f(c.y - h / 2)}" width="${f(w)}" height="${f(h)}" fill="none" stroke="#a8b0ba" stroke-width="0.08"/>` +
    `<rect x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}" fill="none" stroke="#ff4fd8" stroke-width="0.05" stroke-dasharray="0.3 0.2"/>`
  );
}

const fills = (polysList, color) =>
  polysList.length ? `<path d="${polysList.map(polysD).join('')}" fill="${color}" fill-rule="evenodd"/>` : '';

// Only the layers of one side are drawn (`side`: 'top' or 'bottom'); vias and holes go
// through and appear on both. The bottom is mirrored by default, as seen from below
// (`mirror: false` keeps board coordinates, for 3D textures).
// `palette` overrides the realistic colours ({ substrate, copper, mask, maskOpacity, silk });
// the 3D view uses it to paint metal and relief maps. `pixelSize` = [w, h] sizes the SVG
// in pixels for rasterising.
export function renderSVG(fullBoard, opts) {
  const { mode = 'real', layers = {}, finish = 'enig', maskColor = 'green', sourceHref, forExport = false, palette = {}, pixelSize } = opts;
  const side = opts.side ?? 'top';
  const mirror = opts.mirror ?? side === 'bottom';
  const board = sideView(fullBoard, side);
  const cad = side === 'bottom' ? { ...CAD, ...CAD_BOTTOM } : CAD;
  const show = (k) => layers[k] !== false;
  const W = board.width, H = board.height;
  const region = `maskUnits="userSpaceOnUse" x="-1" y="-1" width="${f(W + 2)}" height="${f(H + 2)}"`;
  const outlineD = polysD(board.outline);
  const open = (kind) => board.maskOpenings.filter((o) => o.kind === kind);
  const interactive = !forExport;

  const defs = [];
  let body = '';

  if (mode === 'real') {
    const copperC = palette.copper ?? FINISHES[finish];
    const silkC = palette.silk ?? (maskColor === 'white' ? '#1b1b1b' : '#f3f2ec');
    const maskC = palette.mask ?? MASK_COLORS[maskColor];
    const maskOpacity = palette.maskOpacity ?? MASK_OPACITY;
    let pcb = '';
    if (show('substrate')) pcb += `<path d="${outlineD}" fill="${palette.substrate ?? FR4}" fill-rule="evenodd"/>`;
    if (show('copper')) {
      pcb += fills(board.zones.map((z) => z.polys), copperC);
      pcb += strokes(board.tracks, copperC) + circles(board.vias, (v) => v.diameter / 2, copperC) + rects(board.pads, copperC);
      pcb += circles(board.fiducials, (fd) => fd.diameter / 2, copperC);
    }
    if (show('mask') && maskOpacity > 0) {
      defs.push(
        `<mask id="pcb-mask-open" ${region}><path d="${outlineD}" fill="#fff" fill-rule="evenodd"/>` +
          fills(open('poly').map((o) => o.polys), '#000') +
          strokes(open('track'), '#000') +
          circles(open('circle'), (c) => c.diameter / 2, '#000') +
          rects(open('rect'), '#000') +
          `</mask>`,
      );
      pcb += `<path d="${outlineD}" fill="${maskC}" fill-opacity="${maskOpacity}" fill-rule="evenodd" mask="url(#pcb-mask-open)"/>`;
      // Mask over copper looks lighter than mask over bare laminate (copper is raised
      // and reflective), which is what makes covered traces readable as a tone.
      const tint = palette.tintOpacity ?? COVERED_TINT;
      if (tint > 0 && show('copper')) {
        pcb +=
          `<g mask="url(#pcb-mask-open)" opacity="${tint}">` +
          fills(board.zones.map((z) => z.polys), '#fff') +
          strokes(board.tracks, '#fff') +
          circles(board.vias, (v) => v.diameter / 2, '#fff') +
          `</g>`;
      }
    }
    if (show('silk')) pcb += silk(board.silk, silkC);
    const holes = show('drill') ? [...board.vias, ...(board.holes ?? [])] : []; // plated and unplated (mouse bites)
    // An uncut sheet's router cut (`milled`, when the preview asks for it) goes through like a hole.
    const milled = board.milled ?? [];
    if (holes.length || milled.length) {
      // Real holes: cut through everything drawn so far.
      defs.push(
        `<mask id="pcb-holes" ${region}><rect x="-1" y="-1" width="${f(W + 2)}" height="${f(H + 2)}" fill="#fff"/>` +
          circles(holes, (v) => v.drill / 2, '#000') +
          (milled.length ? fills([milled], '#000') : '') +
          `</mask>`,
      );
      body += `<g mask="url(#pcb-holes)">${pcb}</g>`;
    } else {
      body += pcb;
    }
    if (show('edge')) body += cutLines(board.cutLines, CAD.edge);
    body += parts(board, show('parts') ? componentBody : null, interactive);
  } else {
    if (show('edge')) body += `<path d="${outlineD}" fill="none" stroke="${CAD.edge}" stroke-width="0.15"/>`;
    if (show('copper')) {
      body += `<g opacity="0.9">${fills(board.zones.map((z) => z.polys), cad.copper)}</g>`;
      body += strokes(board.tracks, cad.copper, 0.9) + circles(board.vias, (v) => v.diameter / 2, cad.copper);
      body += `<g opacity="0.9">${rects(board.pads, cad.copper)}${circles(board.fiducials, (fd) => fd.diameter / 2, cad.copper)}</g>`;
    }
    if (show('mask')) {
      body +=
        `<g opacity="0.55">${fills(open('poly').map((o) => o.polys), cad.mask)}${strokes(open('track'), cad.mask)}` +
        `${circles(open('circle'), (c) => c.diameter / 2, cad.mask)}${rects(open('rect'), cad.mask)}</g>`;
    }
    if (show('silk')) body += silk(board.silk, cad.silk);
    if (show('drill')) body += circles([...board.vias, ...(board.holes ?? [])], (v) => v.drill / 2, CAD.drill);
    if (show('edge') && board.milled?.length) body += `<g opacity="0.3" pointer-events="none">${fills([board.milled], CAD.edge)}</g>`;
    if (show('edge')) body += cutLines(board.cutLines, CAD.edge);
    body += parts(board, show('parts') ? fabOutline : null, interactive);
  }

  if (mirror) body = `<g transform="matrix(-1 0 0 1 ${f(W)} 0)">${body}`;
  if (show('shape') && board.shape.length) {
    body += `<path d="${polysD(board.shape)}" fill="none" stroke="${CAD.shape}" stroke-width="0.1" vector-effect="non-scaling-stroke" pointer-events="none"/>`;
  }
  if (show('source') && sourceHref && board.source) {
    const s = board.source;
    body += `<image href="${sourceHref}" x="${f(s.x)}" y="${f(s.y)}" width="${f(s.width)}" height="${f(s.height)}" opacity="0.4" preserveAspectRatio="none" pointer-events="none"/>`;
  }
  if (mirror) body += '</g>';

  const size = pixelSize
    ? `width="${pixelSize[0]}" height="${pixelSize[1]}"`
    : forExport
      ? `width="${f(W)}mm" height="${f(H)}mm"`
      : 'width="100%" height="100%"';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 ${f(W)} ${f(H)}">` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') +
    body +
    `</svg>`
  );
}

// An uncut sheet's cut lines (where the pieces are routed out later), dashed.
// An uncut sheet's cut lines (`{ pts, closed }`: open where a tab holds the piece), dashed.
const cutLines = (lines, color) =>
  lines.length
    ? `<path d="${lines.map((l) => `M${l.pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}${l.closed ? 'Z' : ''}`).join('')}" fill="none" stroke="${color}" stroke-width="0.15" stroke-dasharray="0.8 0.5" pointer-events="none"/>`
    : '';

// The parts of the board visible from one side.
function sideView(board, side) {
  const letter = side === 'bottom' ? 'B' : 'F';
  const on = (o) => (o.layer ?? 'F.Cu')[0] === letter;
  return {
    ...board,
    tracks: board.tracks.filter(on),
    zones: (board.zones ?? []).filter(on),
    pads: board.pads.filter(on),
    components: board.components.filter((c) => (c.side ?? 'top') === side),
    maskOpenings: board.maskOpenings.filter(on),
    silk: board.silk.filter(on),
    fiducials: side === 'top' ? board.fiducials ?? [] : [],
    cutLines: board.cutLines ?? [],
    shape: board.shapes?.[side] ?? board.shape ?? [],
    source: board.sources?.[side] ?? (side === 'top' ? board.source : null),
  };
}
