// Every generator/finish parameter, with its UI control. Lengths are in mm.
import { FOOTPRINTS } from './board/footprints.js';

// Closest copper may come to the board edge (mm). Fabs mill the outline with some
// tolerance; KiCad's DRC checks the same value (kicad.js).
export const EDGE_CLEARANCE = 0.3;
// The thinnest copper a fab etches reliably (JLCPCB: 0.10 mm tracks). Pours drop anything thinner.
export const MIN_COPPER = 0.1;

// Most tones an image can be split into (darkest first: tone 1 … tone MAX_TONES).
export const MAX_TONES = 10;
const TONE_INDEXES = Array.from({ length: MAX_TONES }, (_, i) => i + 1);

// Footprints for the part list, grouped as the menu shows them.
const PART_GROUPS = [
  ['Chips', Object.keys(FOOTPRINTS).filter((k) => !['resistor', 'capacitor'].includes(FOOTPRINTS[k].kind))],
  ['Resistors & capacitors', Object.keys(FOOTPRINTS).filter((k) => ['resistor', 'capacitor'].includes(FOOTPRINTS[k].kind))],
].map(([group, keys]) => [group, keys.map((k) => [k, FOOTPRINTS[k].label])]);

// Textures a tone can be drawn with, grouped by the board layer they use. Most follow the
// image's shading inside their tone (see gen/shading.js).
export const STYLE_GROUPS = [
  ['Copper', [
    ['traces', 'Traces · mask open'],
    ['traces-masked', 'Traces · under mask'],
    ['maze', 'Maze · mask open'],
    ['grid', 'Copper grid · mask open'],
    ['pour', 'Copper area · mask open'],
    ['pour-vias', 'Copper + via density · mask open'],
    ['pour-via-field', 'Copper + via field · mask open'],
    ['pour-masked', 'Copper area · under mask'],
  ]],
  ['Vias', [
    ['via-density', 'Via density'],
    ['via-field', 'Via field (even)'],
    ['via-rings', 'Via rings'],
  ]],
  ['Silkscreen', [
    ['silk-hatch', 'Hatch'],
    ['silk-crosshatch', 'Crosshatch'],
    ['silk-dots', 'Halftone dots'],
    ['silk-stipple', 'Stipple'],
    ['silk-iso', 'Contour lines'],
    ['silk-contour', 'Outline rings'],
  ]],
  ['Other', [
    ['bare', 'Bare board window'],
    ['none', 'Nothing'],
  ]],
];
export const STYLES = STYLE_GROUPS.flatMap(([group, options]) => options.map(([v, l]) => [v, group === 'Silkscreen' ? `Silkscreen ${l.toLowerCase()}` : l]));

// Tone-map colour of each texture (also the swatch on its tone card): gold for exposed
// copper, blue for copper under mask, greys for silkscreen.
export const STYLE_COLORS = {
  traces: [220, 179, 92],
  'traces-masked': [74, 112, 190],
  pour: [240, 202, 112],
  'pour-vias': [226, 184, 98],
  'pour-via-field': [212, 172, 86],
  'pour-masked': [96, 134, 206],
  grid: [186, 146, 66],
  maze: [205, 160, 70],
  'via-rings': [232, 196, 120],
  'via-field': [170, 140, 80],
  'via-density': [214, 168, 96],
  'silk-hatch': [238, 238, 232],
  'silk-crosshatch': [226, 226, 220],
  'silk-contour': [214, 214, 208],
  'silk-iso': [204, 204, 198],
  'silk-dots': [178, 178, 172],
  'silk-stipple': [192, 192, 186],
  bare: [201, 183, 125],
  none: [44, 48, 56],
};

// Textures drawn with lines whose width follows the shading (light → dark widths).
export const WIDTH_STYLES = ['traces', 'traces-masked', 'maze', 'silk-hatch'];

// Copper areas with via holes through them. The holes are the area's own copper (one net), so
// they may sit closer than vias of different nets: `pourViaSpacing` 0 puts them as close as the
// fab drills holes of one net (SAME_NET_HOLE_GAP of board between them), 1 a normal via pitch
// (pad + clearance, as the other via textures at 1×).
export const POUR_VIA_STYLES = ['pour-vias', 'pour-via-field'];
// JLCPCB's via-to-via clearance for the same net (capabilities, Dec 2026; 0.5 mm between nets).
export const SAME_NET_HOLE_GAP = 0.254;
export const pourViaPitch = (p) => {
  const min = p.viaDrill + SAME_NET_HOLE_GAP, max = Math.max(min, p.viaDiameter + p.clearance);
  return min + Math.min(1, Math.max(0, p.pourViaSpacing ?? 0.5)) * (max - min);
};

// Textures made of rings that follow the tone's shape: only their tracks can keep 0°/45°/90°
// inside a free-angle shape (the other line textures are straight or on a grid anyway).
export const RING_STYLES = ['traces', 'traces-masked', 'silk-contour'];

// Whether any tone in use has one of `styles`.
const uses = (s, styles) => TONE_INDEXES.some((i) => i <= s.tones && styles.includes(s[`style${i}`]));

const byColor = (s) => s.toneMode === 'color';

// One card per tone, darkest first: its texture, where it starts (a brightness, or a colour in
// colour mode), and (for line textures) the line width in the lightest and darkest parts of
// the tone.
const toneCards = TONE_INDEXES.map((i) => ({
  type: 'card',
  key: `tone${i}`,
  title: `Tone ${i}`,
  swatch: (s) => STYLE_COLORS[s[`style${i}`]],
  visibleIf: (s) => s.tones >= i,
  params: [
    { key: `c${i}`, label: 'Colour', type: 'color', visibleIf: byColor },
    { key: `style${i}`, label: 'Texture', type: 'select', groups: STYLE_GROUPS },
    // Off: the tone's shape keeps the image's own angles (a border along a slanted edge).
    { key: `snap${i}`, label: 'Shape: 0° / 45° / 90° only', type: 'checkbox' },
    // A free shape can still hold straight tracks: they stop at its slanted edges.
    { key: `snapTracks${i}`, label: 'Tracks: 0° / 45° / 90° only', type: 'checkbox', visibleIf: (s) => !s[`snap${i}`] && RING_STYLES.includes(s[`style${i}`]) },
    { key: `t${i}`, label: 'Darker than', type: 'range', min: 0.02, max: 0.98, step: 0.01, visibleIf: (s) => !byColor(s) },
    { key: `wMin${i}`, label: 'Width · light areas', type: 'range', min: 0.1, max: 1.5, step: 0.05, unit: 'mm', visibleIf: (s) => WIDTH_STYLES.includes(s[`style${i}`]) },
    { key: `wMax${i}`, label: 'Width · dark areas', type: 'range', min: 0.1, max: 1.5, step: 0.05, unit: 'mm', visibleIf: (s) => WIDTH_STYLES.includes(s[`style${i}`]) },
  ],
}));

// `step` says which page a section lives on: 'image' (image & tones, one set of settings
// per board side) or 'board' (shared by the whole board).
export const SCHEMA = [
  {
    title: 'Image',
    step: 'image',
    params: [
      { key: 'workRes', label: 'Resolution', type: 'range', min: 128, max: 1024, step: 32, unit: 'px', reload: true },
      { key: 'blur', label: 'Blur', type: 'range', min: 0, max: 8, step: 1, unit: 'px' },
      { key: 'invert', label: 'Swap dark and light', type: 'checkbox', visibleIf: (s) => !byColor(s) },
      { key: 'mirror', label: 'Mirror image', type: 'checkbox', reload: true },
    ],
  },
  {
    title: 'Tone layers',
    step: 'image',
    params: [
      { key: 'toneMode', label: 'Tones by', type: 'select', options: [['gray', 'Brightness'], ['color', 'Colour']] },
      { key: 'tones', label: 'Tones', type: 'range', min: 1, max: MAX_TONES, step: 1 },
      { key: 'autoThresholds', label: 'Auto thresholds', type: 'checkbox', visibleIf: (s) => !byColor(s) },
      { key: 'autoColors', label: 'Auto colours', type: 'checkbox', visibleIf: byColor },
      // CIELAB ΔE: about 2 is just noticeable, 50 is a different colour.
      { key: 'colorTolerance', label: 'Colour match', type: 'range', min: 5, max: 100, step: 1, visibleIf: byColor },
      { type: 'note', text: 'Each tone takes the pixels nearest its colour; pick one with Pick, then click the original. Pixels further than Colour match from every tone get no art.', visibleIf: byColor },
      ...toneCards,
    ],
  },
  {
    title: 'Textures',
    step: 'image',
    params: [
      { type: 'note', text: 'Settings for the textures your tones use.' },
      { key: 'silkWidth', label: 'Silkscreen line', type: 'range', min: 0.1, max: 0.6, step: 0.01, unit: 'mm', visibleIf: (s) => uses(s, ['silk-crosshatch', 'silk-iso', 'silk-contour']) },
      { key: 'silkPitch', label: 'Line spacing', type: 'range', min: 0.3, max: 3, step: 0.05, unit: 'mm', visibleIf: (s) => uses(s, ['silk-hatch', 'silk-crosshatch', 'silk-contour']) },
      { key: 'hatchAngle', label: 'Hatch angle', type: 'select', options: [[45, '45°'], [135, '135°'], [0, '0°'], [90, '90°']], visibleIf: (s) => uses(s, ['silk-hatch', 'silk-crosshatch']) },
      { key: 'dotPitch', label: 'Dot spacing', type: 'range', min: 0.4, max: 3, step: 0.05, unit: 'mm', visibleIf: (s) => uses(s, ['silk-dots', 'silk-stipple']) },
      { key: 'isoLevels', label: 'Contour levels', type: 'range', min: 2, max: 24, step: 1, visibleIf: (s) => uses(s, ['silk-iso']) },
      { key: 'gridPitch', label: 'Copper grid spacing', type: 'range', min: 0.5, max: 4, step: 0.05, unit: 'mm', visibleIf: (s) => uses(s, ['grid']) },
      { key: 'gridWidth', label: 'Copper grid line', type: 'range', min: 0.1, max: 0.8, step: 0.01, unit: 'mm', visibleIf: (s) => uses(s, ['grid']) },
      { key: 'mazeStraight', label: 'Maze straightness', type: 'range', min: 0, max: 1, step: 0.05, visibleIf: (s) => uses(s, ['maze']) },
      { key: 'mazeBreaks', label: 'Maze breaks', type: 'range', min: 0, max: 0.6, step: 0.01, visibleIf: (s) => uses(s, ['maze']) },
      { key: 'viaSpacing', label: 'Via spacing', type: 'range', min: 1, max: 4, step: 0.05, unit: '×', visibleIf: (s) => uses(s, ['via-rings', 'via-field', 'via-density']) },
      { key: 'pourViaSpacing', label: 'Via spacing in copper', type: 'range', min: 0, max: 1, step: 0.05, visibleIf: (s) => uses(s, POUR_VIA_STYLES) },
    ],
  },
  {
    title: 'Shape',
    step: 'image',
    params: [
      // `batchSized` isn't a setting: main.js sets it while a batch panel's size comes from its CSV.
      { key: 'artWidth', label: 'Image width', type: 'range', min: 10, max: 250, step: 1, unit: 'mm', visibleIf: (s) => !s.batchSized },
      { type: 'note', text: 'Each batch panel is sized from its CSV (see Batch).', visibleIf: (s) => s.batchSized },
      { key: 'smooth', label: 'Smoothing', type: 'range', min: 0, max: 3, step: 0.05, unit: 'mm' },
      { key: 'minArea', label: 'Drop islands under', type: 'range', min: 0, max: 50, step: 0.5, unit: 'mm²' },
      { key: 'simplify', label: 'Simplify', type: 'range', min: 0.05, max: 4, step: 0.05, unit: 'mm' },
    ],
  },
  {
    title: 'Traces',
    step: 'board',
    params: [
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
      { key: 'traceWidth', label: 'Pin escape width', type: 'range', min: 0.1, max: 1.5, step: 0.01, unit: 'mm' },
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
        options: [['rect', 'Rectangle'], ['contour', 'Follow the art'], ['alpha', 'Follow transparency (PNG)']],
      },
      { key: 'margin', label: 'Margin', type: 'range', min: 0.5, max: 30, step: 0.5, unit: 'mm', visibleIf: (s) => s.outline !== 'alpha' },
      { key: 'cornerRadius', label: 'Corner radius', type: 'range', min: 0, max: 20, step: 0.5, unit: 'mm', visibleIf: (s) => s.outline === 'rect' },
      { key: 'inset', label: 'Art inset', type: 'range', min: 0, max: 10, step: 0.1, unit: 'mm', visibleIf: (s) => s.outline === 'alpha' },
      { type: 'note', text: `The board is the image's opaque area, exactly. Copper always stays ${EDGE_CLEARANCE} mm from the edge.`, visibleIf: (s) => s.outline === 'alpha' },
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

// Per-tone defaults. Tones 1–4 keep the values they had when 4 was the most, so projects
// saved then open with the same boards; tones 5–10 get lighter thresholds and greys and a
// spread of textures. Thresholds only need to rise (tonesOf clamps them anyway).
function toneDefaults() {
  const first = { t: [0.35, 0.65, 0.8, 0.92], c: ['#1e1e1e', '#5a5a5a', '#9a9a9a', '#d0d0d0'], style: ['traces', 'traces-masked', 'silk-hatch', 'silk-dots'] };
  const more = ['silk-stipple', 'maze', 'via-field', 'silk-crosshatch', 'grid', 'silk-iso'];
  const out = {};
  for (const i of TONE_INDEXES) {
    const k = i - 1;
    const grey = Math.min(255, 0xd0 + (i - 4) * 7).toString(16);
    out[`c${i}`] = first.c[k] ?? `#${grey}${grey}${grey}`;
    out[`t${i}`] = first.t[k] ?? Math.min(98, 92 + (i - 4)) / 100;
    out[`style${i}`] = first.style[k] ?? more[(k - 4) % more.length];
    out[`snap${i}`] = true;
    out[`snapTracks${i}`] = true;
    // 0.25 mm in light areas: JLCPCB's minimum for traces the mask leaves bare (fabWarnings).
    out[`wMin${i}`] = 0.25;
    out[`wMax${i}`] = 0.45;
  }
  return out;
}

export const DEFAULTS = {
  layers: 1,
  workRes: 512,
  blur: 1,
  invert: false,
  mirror: false,
  tones: 2,
  toneMode: 'gray',
  autoThresholds: true,
  autoColors: true,
  colorTolerance: 40,
  ...toneDefaults(),
  isoLevels: 8,
  silkWidth: 0.15,
  silkPitch: 0.6,
  hatchAngle: 45,
  dotPitch: 0.8,
  gridPitch: 1,
  gridWidth: 0.25,
  mazeStraight: 0.6,
  mazeBreaks: 0.12,
  viaSpacing: 1.2,
  pourViaSpacing: 0.5,
  artWidth: 100,
  smooth: 0.4,
  minArea: 2,
  simplify: 0.6,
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
  inset: 0,
  label: 'PCB ART',
  maskColor: 'blue',
  finish: 'enig',
  tentVias: false,
  maskExpansion: 0.05,
  seed: 1,
};

// Typical low-cost fab limits: JLCPCB's standard 1–2 layer, 1 oz process (capabilities page,
// checked Dec 2026). Traces left bare by the mask (gold art) need 0.25 mm width and spacing and
// ENIG ("high risk of short circuit with HASL"); covered ones go down to 0.10 mm, warned below
// 0.127 for margin. `sides` are the per-side settings in use.
export function fabWarnings(p, sides = []) {
  const w = [];
  const used = (q, styles) => TONE_INDEXES.filter((i) => i <= q.tones && styles.includes(q[`style${i}`]));
  const widthsOf = (styles) => sides.flatMap((q) => used(q, styles).map((i) => Math.min(q[`wMin${i}`], q[`wMax${i}`])));
  const exposed = sides.some((q) => used(q, ['traces', 'maze', 'grid']).length);
  if (p.traceWidth < 0.127 || widthsOf(['traces-masked']).some((v) => v < 0.127)) w.push('trace width below 0.127 mm');
  if (widthsOf(['traces', 'maze']).some((v) => v < 0.25) || (sides.some((q) => used(q, ['grid']).length) && p.gridWidth < 0.25)) w.push('exposed (unmasked) traces below 0.25 mm');
  if (p.clearance < 0.127) w.push('clearance below 0.127 mm');
  else if (exposed && p.clearance < 0.25) w.push('clearance below 0.25 mm with exposed traces');
  if (exposed && p.finish !== 'enig') w.push('exposed traces need ENIG');
  if (p.viaDrill < 0.3) w.push('via drill below 0.3 mm');
  if ((p.viaDiameter - p.viaDrill) / 2 < 0.125) w.push('via annular ring below 0.125 mm');
  if (sides.some((q) => q.silkWidth < 0.15) || widthsOf(['silk-hatch']).some((v) => v < 0.15)) w.push('silkscreen line below 0.15 mm');
  return w;
}

// Settings that belong to one side of the board (its image, tones and textures). Each
// side keeps its own copy; everything else in DEFAULTS is shared.
const flat = (params) => params.flatMap((q) => (q.type === 'card' ? flat(q.params) : [q]));
export const SIDE_KEYS = SCHEMA.filter((sec) => sec.step === 'image')
  .flatMap((sec) => flat(sec.params).map((q) => q.key))
  .filter((k) => k in DEFAULTS);
export const SIDE_DEFAULTS = Object.fromEntries(SIDE_KEYS.map((k) => [k, DEFAULTS[k]]));
export const BOARD_DEFAULTS = Object.fromEntries(Object.entries(DEFAULTS).filter(([k]) => !SIDE_KEYS.includes(k)));
