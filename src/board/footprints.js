// Footprint library. Local coordinates in mm, origin at the part centre, pin 1 top-left,
// Y down. Pads: { num, x, y, w, h, dir, idx } where dir is the outward escape direction
// (null = no escape) and idx is the pad's position along its side (used for staggering).
// Dimensions follow common IPC-7351 nominal land patterns.

function dual(n, pitch, span, padL, padW) {
  const pads = [];
  for (let i = 0; i < n; i++) {
    pads.push({ num: String(i + 1), x: -span, y: (i - (n - 1) / 2) * pitch, w: padL, h: padW, dir: [-1, 0], idx: i });
  }
  for (let i = 0; i < n; i++) {
    pads.push({ num: String(n + i + 1), x: span, y: ((n - 1) / 2 - i) * pitch, w: padL, h: padW, dir: [1, 0], idx: i });
  }
  return pads;
}

// Counter-clockwise from pin 1: left side down, bottom right, right side up, top left.
function quad(n, pitch, span, padL, padW) {
  const pads = [];
  const off = (i) => (i - (n - 1) / 2) * pitch;
  let num = 1;
  for (let i = 0; i < n; i++) pads.push({ num: String(num++), x: -span, y: off(i), w: padL, h: padW, dir: [-1, 0], idx: i });
  for (let i = 0; i < n; i++) pads.push({ num: String(num++), x: off(i), y: span, w: padW, h: padL, dir: [0, 1], idx: i });
  for (let i = 0; i < n; i++) pads.push({ num: String(num++), x: span, y: -off(i), w: padL, h: padW, dir: [1, 0], idx: i });
  for (let i = 0; i < n; i++) pads.push({ num: String(num++), x: -off(i), y: -span, w: padW, h: padL, dir: [0, -1], idx: i });
  return pads;
}

const twoPad = (span, padL, padW) => [
  { num: '1', x: -span, y: 0, w: padL, h: padW, dir: [-1, 0], idx: 0 },
  { num: '2', x: span, y: 0, w: padL, h: padW, dir: [1, 0], idx: 0 },
];

const exposedPad = (n, size) => ({ num: String(n), x: 0, y: 0, w: size, h: size, dir: null, idx: 0, exposed: true });

const line = (x0, y0, x1, y1) => ({ kind: 'line', pts: [[x0, y0], [x1, y1]] });
const dot = (x, y) => ({ kind: 'dot', x, y, r: 0.15 });

// Silk lines along the two pin-free edges of a dual-row part.
const dualSilk = (w, h) => {
  const y = h / 2 + 0.15;
  return [line(-w / 2, -y, w / 2, -y), line(-w / 2, y, w / 2, y), dot(-w / 2 - 0.3, -y - 0.3)];
};

// Short corner brackets around a quad part.
const quadSilk = (size) => {
  const c = size / 2 + 0.15, l = 0.35;
  return [
    line(-c, -c + l, -c, -c), line(-c, -c, -c + l, -c),
    line(c - l, -c, c, -c), line(c, -c, c, -c + l),
    line(c, c - l, c, c), line(c, c, c - l, c),
    line(-c + l, c, -c, c), line(-c, c, -c, c - l),
    dot(-c - 0.35, -c - 0.35),
  ];
};

export const FOOTPRINTS = {
  R0603: { label: 'Resistor 0603', prefix: 'R', kind: 'resistor', pitch: Infinity, pads: twoPad(0.775, 0.8, 0.95), body: { w: 1.6, h: 0.8, height: 0.45 }, silk: [] },
  C0603: { label: 'Capacitor 0603', prefix: 'C', kind: 'capacitor', pitch: Infinity, pads: twoPad(0.775, 0.8, 0.95), body: { w: 1.6, h: 0.8, height: 0.8 }, silk: [] },
  R0805: { label: 'Resistor 0805', prefix: 'R', kind: 'resistor', pitch: Infinity, pads: twoPad(0.95, 1.0, 1.35), body: { w: 2.0, h: 1.25, height: 0.5 }, silk: [] },
  C0805: { label: 'Capacitor 0805', prefix: 'C', kind: 'capacitor', pitch: Infinity, pads: twoPad(0.95, 1.0, 1.35), body: { w: 2.0, h: 1.25, height: 1.0 }, silk: [] },
  'SOT-23': {
    label: 'SOT-23 transistor',
    prefix: 'Q',
    kind: 'gullwing',
    pitch: 1.9,
    pads: [
      { num: '1', x: -0.95, y: 1.1, w: 0.6, h: 0.8, dir: [0, 1], idx: 0 },
      { num: '2', x: 0.95, y: 1.1, w: 0.6, h: 0.8, dir: [0, 1], idx: 1 },
      { num: '3', x: 0, y: -1.1, w: 0.6, h: 0.8, dir: [0, -1], idx: 0 },
    ],
    body: { w: 2.9, h: 1.3, height: 1.0 },
    silk: [],
  },
  'SOIC-8': { label: 'SOIC-8', prefix: 'U', kind: 'gullwing', pitch: 1.27, pads: dual(4, 1.27, 2.7, 1.55, 0.6), body: { w: 3.9, h: 4.9, height: 1.5 }, silk: dualSilk(3.9, 4.9) },
  'SOIC-14': { label: 'SOIC-14', prefix: 'U', kind: 'gullwing', pitch: 1.27, pads: dual(7, 1.27, 2.7, 1.55, 0.6), body: { w: 3.9, h: 8.65, height: 1.5 }, silk: dualSilk(3.9, 8.65) },
  'TQFP-32': { label: 'TQFP-32 (0.8 mm pitch)', prefix: 'U', kind: 'gullwing', pitch: 0.8, pads: quad(8, 0.8, 4.2, 1.5, 0.55), body: { w: 7, h: 7, height: 1.2 }, silk: quadSilk(7) },
  'QFN-16': {
    label: 'QFN-16 (3 × 3 mm)',
    prefix: 'U',
    kind: 'qfn',
    pitch: 0.5,
    pads: [...quad(4, 0.5, 1.45, 0.8, 0.28), exposedPad(17, 1.7)],
    body: { w: 3, h: 3, height: 0.9 },
    silk: quadSilk(3),
  },
  'QFN-32': {
    label: 'QFN-32 (5 × 5 mm)',
    prefix: 'U',
    kind: 'qfn',
    pitch: 0.5,
    pads: [...quad(8, 0.5, 2.45, 0.8, 0.28), exposedPad(33, 3.4)],
    body: { w: 5, h: 5, height: 0.9 },
    silk: quadSilk(5),
  },
  'XTAL-3225': {
    label: 'Crystal 3225',
    prefix: 'Y',
    kind: 'crystal',
    pitch: 1.6,
    pads: [
      { num: '1', x: -1.1, y: 0.8, w: 1.4, h: 1.15, dir: [-1, 0], idx: 1 },
      { num: '2', x: 1.1, y: 0.8, w: 1.4, h: 1.15, dir: [1, 0], idx: 1 },
      { num: '3', x: 1.1, y: -0.8, w: 1.4, h: 1.15, dir: [1, 0], idx: 0 },
      { num: '4', x: -1.1, y: -0.8, w: 1.4, h: 1.15, dir: [-1, 0], idx: 0 },
    ],
    body: { w: 3.2, h: 2.5, height: 0.8 },
    silk: [],
  },
};

// Relative weights of the random part mix that boards used before the part list (kept so
// old projects convert to the list they produced; see legacyPartList).
export const CHIP_MIX = [['SOIC-8', 3], ['QFN-32', 2], ['TQFP-32', 2], ['QFN-16', 2], ['SOIC-14', 1], ['SOT-23', 3], ['XTAL-3225', 1]];
export const PASSIVE_MIX = [['R0603', 4], ['C0603', 4], ['R0805', 2], ['C0805', 2]];
