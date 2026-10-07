// Realistic top-view drawings of placed parts (SVG markup, board coordinates in mm).

const f = (n) => Math.round(n * 1000) / 1000;
const rect = (x, y, w, h, fill, extra = '') =>
  `<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" fill="${fill}"${extra}/>`;

const EPOXY = '#1d1e21';
const EPOXY_TOP = '#25272b';
const TIN = '#c9ccd1';
const MARKINGS = ['STM32', 'ATMEGA', 'ESP32', 'LM358', 'NE555', 'TPS62', 'CH340', 'AMS1117', 'MCP23', 'SN74'];
const CODES = ['103', '472', '220', '1001', '4R7', '000', '511', '104'];

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function label(text, x, y, size, color, vertical) {
  const rot = vertical ? ` transform="rotate(-90 ${f(x)} ${f(y)})"` : '';
  return `<text x="${f(x)}" y="${f(y)}" font-size="${f(size)}" text-anchor="middle" dominant-baseline="central" font-family="Menlo, monospace" fill="${color}"${rot}>${text}</text>`;
}

// Tinned gull-wing leads from the body edge out over each pad.
function leads(c, pads, bw, bh) {
  let out = '';
  for (const pd of pads) {
    if (!pd.dir) continue;
    const [dx, dy] = pd.dir;
    if (dx) {
      const from = c.x + dx * (bw / 2), to = pd.x + dx * pd.w * 0.2;
      const w = pd.h * 0.7;
      out += rect(Math.min(from, to), pd.y - w / 2, Math.abs(to - from), w, TIN);
    } else {
      const from = c.y + dy * (bh / 2), to = pd.y + dy * pd.h * 0.2;
      const w = pd.w * 0.7;
      out += rect(pd.x - w / 2, Math.min(from, to), w, Math.abs(to - from), TIN);
    }
  }
  return out;
}

// `vertical` turns the laser marking to run along a tall body.
function chip(c, pads, bw, bh, vertical) {
  const x0 = c.x - bw / 2, y0 = c.y - bh / 2;
  const inset = Math.min(bw, bh) * 0.06;
  let out = rect(x0, y0, bw, bh, EPOXY, ' rx="0.12"');
  out += rect(x0 + inset, y0 + inset, bw - 2 * inset, bh - 2 * inset, EPOXY_TOP, ' rx="0.1"');
  const pin1 = pads.find((pd) => pd.num === '1');
  if (pin1) {
    const r = Math.min(bw, bh) * 0.07;
    const sx = Math.sign(pin1.x - c.x) || -1, sy = Math.sign(pin1.y - c.y) || -1;
    out += `<circle cx="${f(c.x + sx * (bw / 2 - 2.2 * r))}" cy="${f(c.y + sy * (bh / 2 - 2.2 * r))}" r="${f(r)}" fill="#151618"/>`;
  }
  const size = Math.min(bw, bh) * 0.16;
  if (size > 0.25) {
    const text = MARKINGS[hash(c.ref) % MARKINGS.length];
    const long = vertical ? bh : bw;
    out += label(text, c.x, c.y, Math.min(size, (long * 0.8) / (text.length * 0.62)), '#6b6f75', vertical);
  }
  return out;
}

// Two-terminal part with metal end caps along its long axis.
function passive(c, bw, bh, vertical, fill, code) {
  const x0 = c.x - bw / 2, y0 = c.y - bh / 2;
  let out = rect(x0, y0, bw, bh, fill, ' rx="0.06"');
  if (!vertical) {
    const cap = bw * 0.2;
    out += rect(x0, y0, cap, bh, TIN, ' rx="0.05"') + rect(x0 + bw - cap, y0, cap, bh, TIN, ' rx="0.05"');
  } else {
    const cap = bh * 0.2;
    out += rect(x0, y0, bw, cap, TIN, ' rx="0.05"') + rect(x0, y0 + bh - cap, bw, cap, TIN, ' rx="0.05"');
  }
  if (code) out += label(code, c.x, c.y, Math.min(bw, bh) * 0.42, '#e8e6df', vertical);
  return out;
}

export function componentBody(c, pads) {
  const swap = c.rotation % 180 !== 0;
  const bw = swap ? c.body.h : c.body.w;
  const bh = swap ? c.body.w : c.body.h;
  const shadow = rect(c.x - bw / 2 + 0.08, c.y - bh / 2 + 0.12, bw, bh, '#000', ' rx="0.15" opacity="0.35"');

  switch (c.kind) {
    case 'gullwing':
      return shadow + leads(c, pads, bw, bh) + chip(c, pads, bw, bh, bh > bw * 1.05);
    case 'qfn':
      return shadow + chip(c, pads, bw, bh, false);
    case 'resistor':
      return shadow + passive(c, bw, bh, bw < bh, '#1c1c1c', CODES[hash(c.ref) % CODES.length]);
    case 'capacitor':
      return shadow + passive(c, bw, bh, bw < bh, '#b48a58', null);
    case 'crystal': {
      const x0 = c.x - bw / 2, y0 = c.y - bh / 2;
      return (
        shadow +
        rect(x0, y0, bw, bh, '#c4c8cd', ' rx="0.25" stroke="#8f949a" stroke-width="0.08"') +
        rect(x0 + 0.3, y0 + 0.3, bw - 0.6, bh - 0.6, '#d6d9dd', ' rx="0.15"')
      );
    }
    default:
      return shadow + rect(c.x - bw / 2, c.y - bh / 2, bw, bh, EPOXY);
  }
}
