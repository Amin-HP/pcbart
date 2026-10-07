// Every generator/finish parameter, with its UI control. Lengths are in mm.
import { FOOTPRINTS } from './board/footprints.js';

// Footprints for the part list, grouped as the menu shows them.
const PART_GROUPS = [
  ['Chips', Object.keys(FOOTPRINTS).filter((k) => !['resistor', 'capacitor'].includes(FOOTPRINTS[k].kind))],
  ['Resistors & capacitors', Object.keys(FOOTPRINTS).filter((k) => ['resistor', 'capacitor'].includes(FOOTPRINTS[k].kind))],
].map(([group, keys]) => [group, keys.map((k) => [k, FOOTPRINTS[k].label])]);

// Textures a tone can be drawn with, and the layers each one uses.
export const STYLES = [
  ['traces', 'Traces · mask open'],
  ['traces-masked', 'Traces · under mask'],
  ['pour', 'Copper area · mask open'],
  ['pour-masked', 'Copper area · under mask'],
  ['grid', 'Copper grid · mask open'],
  ['maze', 'Maze · mask open'],
  ['via-rings', 'Via rings'],
  ['via-field', 'Via field'],
  ['silk-hatch', 'Silkscreen hatch'],
  ['silk-contour', 'Silkscreen contours'],
  ['silk-dots', 'Silkscreen halftone'],
  ['bare', 'Bare board window'],
  ['none', 'Nothing'],
];

// Up to four tones, darkest first: a threshold and a texture for each.
const toneParams = [1, 2, 3, 4].flatMap((i) => [
  { key: `t${i}`, label: `Tone ${i} · darker than`, type: 'range', min: 0.02, max: 0.98, step: 0.01, visibleIf: (s) => s.tones >= i },
  { key: `style${i}`, label: `Tone ${i} texture`, type: 'select', options: STYLES, visibleIf: (s) => s.tones >= i },
]);

// `step` says which page a section lives on: 'image' (image & tones, one set of settings
// per board side) or 'board' (shared by the whole board).
export const SCHEMA = [
  {
    title: 'Image',
    step: 'image',
    params: [
      { key: 'workRes', label: 'Resolution', type: 'range', min: 128, max: 1024, step: 32, unit: 'px', reload: true },
      { key: 'blur', label: 'Blur', type: 'range', min: 0, max: 8, step: 1, unit: 'px' },
      { key: 'invert', label: 'Swap dark and light', type: 'checkbox' },
      { key: 'mirror', label: 'Mirror image', type: 'checkbox', reload: true },
    ],
  },
  {
    title: 'Tone layers',
    step: 'image',
    params: [
      { key: 'tones', label: 'Tones', type: 'range', min: 1, max: 4, step: 1 },
      ...toneParams,
      { key: 'autoTones', label: 'Auto thresholds', type: 'button' },
    ],
  },
  {
    title: 'Textures',
    step: 'image',
    params: [
      { key: 'silkWidth', label: 'Silkscreen line', type: 'range', min: 0.1, max: 0.6, step: 0.01, unit: 'mm' },
      { key: 'silkPitch', label: 'Silkscreen spacing', type: 'range', min: 0.3, max: 3, step: 0.05, unit: 'mm' },
      { key: 'hatchAngle', label: 'Hatch angle', type: 'select', options: [[45, '45°'], [135, '135°'], [0, '0°'], [90, '90°']] },
      { key: 'dotPitch', label: 'Halftone dot spacing', type: 'range', min: 0.4, max: 3, step: 0.05, unit: 'mm' },
      { key: 'gridPitch', label: 'Copper grid spacing', type: 'range', min: 0.5, max: 4, step: 0.05, unit: 'mm' },
      { key: 'gridWidth', label: 'Copper grid line', type: 'range', min: 0.1, max: 0.8, step: 0.01, unit: 'mm' },
      { key: 'mazeStraight', label: 'Maze straightness', type: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'mazeBreaks', label: 'Maze breaks', type: 'range', min: 0, max: 0.6, step: 0.01 },
      { key: 'viaSpacing', label: 'Via ring / field spacing', type: 'range', min: 1, max: 4, step: 0.05, unit: '×' },
    ],
  },
  {
    title: 'Shape',
    step: 'image',
    params: [
      { key: 'artWidth', label: 'Image width', type: 'range', min: 10, max: 250, step: 1, unit: 'mm' },
      { key: 'smooth', label: 'Smoothing', type: 'range', min: 0, max: 3, step: 0.05, unit: 'mm' },
      { key: 'minArea', label: 'Drop islands under', type: 'range', min: 0, max: 50, step: 0.5, unit: 'mm²' },
      { key: 'simplify', label: 'Simplify', type: 'range', min: 0.05, max: 4, step: 0.05, unit: 'mm' },
      { key: 'octilinear', label: '0° / 45° / 90° only', type: 'checkbox' },
    ],
  },
  {
    title: 'Traces',
    step: 'board',
    params: [
      { key: 'traceWidth', label: 'Trace width', type: 'range', min: 0.1, max: 1.5, step: 0.01, unit: 'mm' },
      { key: 'clearance', label: 'Clearance', type: 'range', min: 0.1, max: 1.5, step: 0.01, unit: 'mm' },
      { key: 'maxRings', label: 'Max rings (0 = fill)', type: 'range', min: 0, max: 100, step: 1 },
      { key: 'segmentLength', label: 'Segment length', type: 'range', min: 2, max: 150, step: 1, unit: 'mm' },
      { key: 'segmentJitter', label: 'Length variation', type: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'gap', label: 'Break gap', type: 'range', min: 0.2, max: 5, step: 0.05, unit: 'mm' },
      { key: 'minPiece', label: 'Shortest trace', type: 'range', min: 0.2, max: 10, step: 0.1, unit: 'mm' },
    ],
  },
  {
    title: 'Components',
    step: 'board',
    params: [
      { key: 'parts', label: 'Place components', type: 'checkbox' },
      { key: 'partList', label: 'Parts', type: 'partlist', groups: PART_GROUPS, max: 99 },
      { key: 'partRings', label: 'Rings around each part', type: 'range', min: 0, max: 8, step: 1 },
      { key: 'fanout', label: 'Pin escape', type: 'select', options: [['vias', 'Stubs + vias'], ['stubs', 'Stubs only'], ['none', 'None']] },
      { key: 'escape', label: 'Escape length', type: 'range', min: 0.2, max: 3, step: 0.05, unit: 'mm' },
      { key: 'showRefs', label: 'Reference labels (U1, R1…)', type: 'checkbox' },
      { type: 'note', text: 'Drag a part to move it · double-click to rotate' },
      { key: 'resetPlacement', label: 'Reset moved parts', type: 'button' },
    ],
  },
  {
    title: 'Vias',
    step: 'board',
    params: [
      { key: 'viaRatio', label: 'Ends with via', type: 'range', min: 0, max: 1, step: 0.05 },
      { key: 'viaDiameter', label: 'Via pad', type: 'range', min: 0.4, max: 2, step: 0.05, unit: 'mm' },
      { key: 'viaDrill', label: 'Via drill', type: 'range', min: 0.2, max: 1.2, step: 0.05, unit: 'mm' },
      { key: 'linkVias', label: 'Bottom traces connect to top vias', type: 'checkbox', visibleIf: (s) => s.layers === 2 },
    ],
  },
  {
    title: 'Board',
    step: 'board',
    params: [
      {
        key: 'outline',
        label: 'Outline',
        type: 'select',
        options: [['rect', 'Rectangle'], ['contour', 'Follow top shape'], ['contour-bottom', 'Follow bottom shape'], ['contour-union', 'Follow both (union)']],
      },
      { type: 'note', text: 'Bottom and union need two layers; with one layer they follow the top.' },
      { key: 'margin', label: 'Margin', type: 'range', min: 0.5, max: 30, step: 0.5, unit: 'mm' },
      { key: 'cornerRadius', label: 'Corner radius', type: 'range', min: 0, max: 20, step: 0.5, unit: 'mm' },
      { key: 'label', label: 'Silkscreen label', type: 'text' },
    ],
  },
  {
    title: 'Finish',
    step: 'board',
    params: [
      {
        key: 'maskColor',
        label: 'Solder mask',
        type: 'select',
        options: [['blue', 'Blue'], ['green', 'Green'], ['black', 'Black'], ['red', 'Red'], ['purple', 'Purple'], ['white', 'White'], ['yellow', 'Yellow']],
      },
      { key: 'finish', label: 'Surface finish', type: 'select', options: [['enig', 'ENIG (gold)'], ['hasl', 'HASL (silver)'], ['bare', 'Bare copper']] },
      { key: 'tentVias', label: 'Cover vias with mask', type: 'checkbox' },
      { key: 'maskExpansion', label: 'Mask expansion', type: 'range', min: 0, max: 0.2, step: 0.01, unit: 'mm' },
    ],
  },
  {
    title: 'Variation',
    step: 'board',
    params: [{ key: 'seed', label: 'Seed', type: 'seed' }],
  },
];

export const DEFAULTS = {
  layers: 1,
  workRes: 512,
  blur: 1,
  invert: false,
  mirror: false,
  tones: 2,
  t1: 0.35,
  style1: 'traces',
  t2: 0.65,
  style2: 'traces-masked',
  t3: 0.8,
  style3: 'silk-hatch',
  t4: 0.92,
  style4: 'silk-dots',
  silkWidth: 0.15,
  silkPitch: 0.6,
  hatchAngle: 45,
  dotPitch: 0.8,
  gridPitch: 1,
  gridWidth: 0.2,
  mazeStraight: 0.6,
  mazeBreaks: 0.12,
  viaSpacing: 1.2,
  artWidth: 100,
  smooth: 0.4,
  minArea: 2,
  simplify: 0.6,
  octilinear: true,
  traceWidth: 0.3,
  clearance: 0.25,
  maxRings: 0,
  segmentLength: 25,
  segmentJitter: 0.6,
  gap: 0.6,
  minPiece: 1.5,
  parts: true,
  partList: [
    { footprint: 'QFN-32', count: 1 },
    { footprint: 'SOIC-8', count: 1 },
    { footprint: 'SOT-23', count: 1 },
    { footprint: 'R0603', count: 6 },
    { footprint: 'C0603', count: 6 },
  ],
  partRings: 2,
  fanout: 'vias',
  escape: 0.6,
  showRefs: false,
  viaRatio: 0.5,
  viaDiameter: 0.6,
  viaDrill: 0.3,
  linkVias: true,
  outline: 'rect',
  margin: 5,
  cornerRadius: 2,
  label: 'PCB ART',
  maskColor: 'blue',
  finish: 'enig',
  tentVias: false,
  maskExpansion: 0.05,
  seed: 1,
};

// Typical low-cost fab limits (JLCPCB/PCBWay standard process). `sides` are the
// per-side settings in use.
export function fabWarnings(p, sides = []) {
  const w = [];
  if (p.traceWidth < 0.127) w.push('trace width below 0.127 mm');
  if (p.clearance < 0.127) w.push('clearance below 0.127 mm');
  if (p.viaDrill < 0.3) w.push('via drill below 0.3 mm');
  if ((p.viaDiameter - p.viaDrill) / 2 < 0.125) w.push('via annular ring below 0.125 mm');
  if (sides.some((q) => q.silkWidth < 0.15)) w.push('silkscreen line below 0.15 mm');
  return w;
}

// Settings that belong to one side of the board (its image, tones and textures). Each
// side keeps its own copy; everything else in DEFAULTS is shared.
export const SIDE_KEYS = SCHEMA.filter((sec) => sec.step === 'image')
  .flatMap((sec) => sec.params.map((q) => q.key))
  .filter((k) => k in DEFAULTS);
export const SIDE_DEFAULTS = Object.fromEntries(SIDE_KEYS.map((k) => [k, DEFAULTS[k]]));
export const BOARD_DEFAULTS = Object.fromEntries(Object.entries(DEFAULTS).filter(([k]) => !SIDE_KEYS.includes(k)));
