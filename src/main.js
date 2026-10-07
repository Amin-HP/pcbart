import './style.css';
import { SCHEMA, BOARD_DEFAULTS, SIDE_DEFAULTS, SIDE_KEYS, STYLES, fabWarnings } from './params.js';
import { buildControls } from './ui/controls.js';
import { loadImageFile, loadImageUrl, imageToDataUrl, rasterize } from './image/load.js';
import { toGray, toneThresholds } from './image/raster.js';
import { SAMPLES } from './samples.js';
import { generate } from './gen/generate.js';
import { renderSVG } from './render/svg2d.js';
import { Viewer2D } from './render/viewer2d.js';
import { fabricationFiles } from './export/gerber.js';
import { zip } from './export/zip.js';
import { download } from './export/download.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const SIDES = ['top', 'bottom'];
const SIDE_LABEL = { top: 'Top side', bottom: 'Bottom side' };

// Shared board settings; each side has its own image and image/tone/texture settings.
const state = { ...BOARD_DEFAULTS };
const sides = Object.fromEntries(
  SIDES.map((name) => [name, { params: { ...SIDE_DEFAULTS }, image: null, imageUrl: null, name: '', source: null, controls: null, ui: null }]),
);
const view = {
  step: 'image',
  imageSide: 'top', // side shown in step 1
  side: 'top', // side shown on the board
  tab: '2d',
  mode: 'real',
  layers: { substrate: true, edge: true, copper: true, mask: true, silk: true, drill: true, parts: true, shape: false, source: false },
};
// Chip labels per view: realistic 2D, CAD layers, 3D.
const LAYER_CHIPS = [
  { key: 'substrate', real: 'Substrate' },
  { key: 'edge', layers: 'Edge.Cuts' },
  { key: 'copper', real: 'Copper', layers: 'Cu' },
  { key: 'mask', real: 'Solder mask', layers: 'Mask' },
  { key: 'silk', real: 'Silkscreen', layers: 'SilkS' },
  { key: 'drill', real: 'Holes', layers: 'Drill' },
  { key: 'parts', real: 'Components', layers: 'F.Fab', '3d': 'Components' },
  { key: 'shape', real: 'Shape', layers: 'Shape' },
  { key: 'source', real: 'Source image', layers: 'Source image' },
];

let projectName = 'pcb-art';
let result = null;
let refit = true;
let timer = 0;
// Parts the user moved or rotated, by reference, in shape coordinates.
let placement = {};
let viewer3d = null; // created on first visit to the 3D tab
let refit3d = true;

const twoLayers = () => state.layers === 2;

const viewer = new Viewer2D($('#viewer'), {
  onPartMove(ref, dx, dy) {
    const c = findPart(ref);
    if (c && view.side === 'top') setPlacement(c, c.x + dx, c.y + dy, c.rotation);
  },
  onPartRotate(ref) {
    const c = findPart(ref);
    if (c && view.side === 'top') setPlacement(c, c.x, c.y, (c.rotation + 90) % 360);
  },
});

const findPart = (ref) => result?.board.components.find((c) => c.ref === ref);

function setPlacement(c, x, y, rotation) {
  const { offset } = result.board;
  placement = { ...placement, [c.ref]: { footprint: c.footprint, x: x - offset.x, y: y - offset.y, rotation } };
  schedule(0);
}

// ---- controls ----------------------------------------------------------

const boardControls = buildControls(() => $('#controls-board'), SCHEMA.filter((s) => s.step === 'board'), state, (p) => {
  if (p.key === 'resetPlacement') {
    placement = {};
    schedule(0);
    return;
  }
  // Finish-only changes don't need a new board, just a redraw.
  if (['maskColor', 'finish'].includes(p.key)) draw();
  else schedule();
});

for (const name of SIDES) {
  const side = sides[name];
  side.ui = sidePanel(name);
  side.controls = buildControls(() => side.ui.controls, SCHEMA.filter((s) => s.step === 'image'), side.params, (p) => {
    if (p.key === 'autoTones') {
      autoTones(name);
      schedule(0);
      return;
    }
    if (p.reload) rasterizeSide(name);
    schedule();
  });
}

// One sidebar panel per side: image input, sample picker and the side's settings.
function sidePanel(name) {
  const root = document.createElement('div');
  root.className = 'side-panel';
  root.dataset.side = name;
  root.innerHTML = `
    <section class="input">
      <div class="input-row">
        <label class="btn primary file">Open image…<input type="file" accept="image/*" hidden /></label>
        <select aria-label="Sample image"></select>
      </div>
      <span class="source-name"></span>
    </section>
    <div class="side-controls"></div>`;
  $('#side-panels').append(root);
  const file = root.querySelector('input[type=file]');
  const sample = root.querySelector('select');
  sample.append(new Option('Samples…', ''));
  for (const [key, s] of Object.entries(SAMPLES)) sample.append(new Option(s.label, key));
  file.addEventListener('change', () => {
    openFile(name, file.files[0]);
    file.value = '';
  });
  sample.addEventListener('change', () => {
    const s = SAMPLES[sample.value];
    if (!s) return;
    for (const [k, v] of Object.entries(s.params ?? {})) sides[name].controls.set(k, v);
    setImage(name, s.make().toDataURL(), `${s.label} (sample)`);
  });
  return { root, controls: root.querySelector('.side-controls'), sample, label: root.querySelector('.source-name') };
}

// ---- layers and sides in step 1 -----------------------------------------

function setLayerCount(n) {
  state.layers = n;
  if (n === 1) view.imageSide = 'top';
  syncSideUi();
  refit = refit3d = true;
  schedule(0);
}

function setImageSide(name) {
  view.imageSide = name;
  syncSideUi();
  drawTones();
}

function syncSideUi() {
  for (const b of $$('#layer-count button')) b.classList.toggle('active', Number(b.dataset.layers) === state.layers);
  $('#side-tabs').hidden = !twoLayers();
  for (const b of $$('#side-tabs button')) b.classList.toggle('active', b.dataset.side === view.imageSide);
  for (const name of SIDES) sides[name].ui.root.hidden = name !== view.imageSide;
  if (!twoLayers()) view.side = 'top';
}

for (const b of $$('#layer-count button')) b.addEventListener('click', () => setLayerCount(Number(b.dataset.layers)));
for (const b of $$('#side-tabs button')) b.addEventListener('click', () => setImageSide(b.dataset.side));

// ---- images ------------------------------------------------------------

// Loads a side's image from a data URL. The board is always generated from exactly the
// PNG that a saved project stores (at most 2048 px, decoded the same way), so reopening
// a project reproduces the board exactly. `options.stored` marks a URL that already is
// that PNG; `options.keepTones` skips auto thresholds (a project's are saved).
async function setImage(name, url, label, options = {}) {
  const side = sides[name];
  const stored = options.stored ? url : imageToDataUrl(await loadImageUrl(url, label));
  side.image = await loadImageUrl(stored, label);
  side.imageUrl = stored;
  side.name = label;
  side.ui.label.textContent = label;
  if (name === 'top') {
    placement = {};
    projectName = slug(label);
    $('#project-name').textContent = label;
  }
  rasterizeSide(name);
  if (!options.keepTones) autoTones(name);
  refit = refit3d = true;
  schedule(0);
}

function clearImage(name) {
  Object.assign(sides[name], { image: null, imageUrl: null, name: '', source: null });
  sides[name].ui.label.textContent = '';
  sides[name].ui.sample.value = '';
}

const slug = (s) => s.replace(/\.[a-z0-9]+$/i, '').replace(/\(sample\)/i, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pcb-art';

// The bottom image is mirrored: it is seen from below, so it reads correctly when the
// board is turned over.
function rasterizeSide(name) {
  const side = sides[name];
  if (side.image) side.source = rasterize(side.image, side.params.workRes, { flipX: name === 'bottom' });
}

// Splits a side's histogram into its current number of tones.
function autoTones(name) {
  const side = sides[name];
  if (!side.source) return;
  let gray = toGray(side.source.imageData);
  if (side.params.invert) gray = gray.map((v) => 1 - v);
  toneThresholds(gray, side.params.tones).forEach((t, i) => side.controls.set(`t${i + 1}`, Math.round(t * 100) / 100));
}

async function openFile(name, file) {
  if (!file) return;
  try {
    await setImage(name, (await loadImageFile(file)).src, file.name);
    sides[name].ui.sample.value = '';
  } catch (err) {
    setStatus(err.message, true);
  }
}

for (const target of $$('.drop-target')) {
  target.addEventListener('dragover', (e) => {
    e.preventDefault();
    target.classList.add('drop');
  });
  target.addEventListener('dragleave', (e) => {
    if (!target.contains(e.relatedTarget)) target.classList.remove('drop');
  });
  target.addEventListener('drop', (e) => {
    e.preventDefault();
    target.classList.remove('drop');
    const file = e.dataTransfer.files[0];
    if (file?.name.endsWith('.json')) openProject(file);
    else openFile(view.step === 'image' ? view.imageSide : 'top', file);
  });
}

// ---- project files -----------------------------------------------------

function saveProject() {
  if (!sides.top.image) return;
  const sideData = (name) =>
    sides[name].image ? { name: sides[name].name, params: sides[name].params, image: sides[name].imageUrl } : null;
  const project = {
    app: 'pcb-art',
    version: 2,
    savedAt: new Date().toISOString(),
    name: $('#project-name').textContent,
    params: state,
    sides: { top: sideData('top'), bottom: sideData('bottom') },
    placement,
    view: { mode: view.mode, layers: view.layers },
  };
  download(`${projectName}.pcbart.json`, JSON.stringify(project), 'application/json');
  setStatus(`Saved ${projectName}.pcbart.json`, false);
}

async function openProject(file) {
  try {
    const project = JSON.parse(await file.text());
    if (project.app !== 'pcb-art') throw new Error(`${file.name} is not a PCB Art project`);
    // Version 1 files have one image and keep its settings in `params`.
    const saved = project.sides ?? { top: { name: project.name, params: project.params, image: project.image } };
    if (!saved.top?.image) throw new Error(`${file.name} has no image`);

    // Unknown keys are ignored and missing ones fall back to defaults, so older
    // project files keep opening as parameters are added.
    for (const key of Object.keys(BOARD_DEFAULTS)) boardControls.set(key, project.params?.[key] ?? BOARD_DEFAULTS[key]);
    for (const name of SIDES) {
      for (const key of SIDE_KEYS) sides[name].controls.set(key, saved[name]?.params?.[key] ?? SIDE_DEFAULTS[key]);
    }
    view.mode = project.view?.mode ?? 'real';
    Object.assign(view.layers, project.view?.layers);
    syncViewButtons();

    await setImage('top', saved.top.image, saved.top.name || project.name || file.name, { stored: true, keepTones: true });
    if (saved.bottom?.image) await setImage('bottom', saved.bottom.image, saved.bottom.name || 'bottom', { stored: true, keepTones: true });
    else clearImage('bottom');
    for (const name of SIDES) sides[name].ui.sample.value = '';
    placement = project.placement ?? {};
    view.imageSide = 'top';
    syncSideUi();
    schedule(0);
  } catch (err) {
    setStatus(`Could not open project: ${err.message}`, true);
  }
}

$('#save-project').addEventListener('click', saveProject);
$('#open-project').addEventListener('click', () => $('#project-file').click());
$('#project-file').addEventListener('change', (e) => {
  if (e.target.files[0]) openProject(e.target.files[0]);
  e.target.value = '';
});

// ---- generate & draw ---------------------------------------------------

function schedule(delay = 40) {
  clearTimeout(timer);
  timer = setTimeout(run, delay);
}

function run() {
  if (!sides.top.source) return;
  try {
    result = generate(
      { top: sides.top.source, bottom: twoLayers() ? sides.bottom.source : null },
      state,
      { top: sides.top.params, bottom: sides.bottom.params },
      placement,
    );
    if (result.board.layers === 1) view.side = 'top';
    drawTones();
    syncBoardSide();
    draw();
  } catch (err) {
    console.error(err);
    setStatus(`Generation failed: ${err.message}`, true);
  }
}

function draw() {
  if (!result) return;
  if (view.step === 'board') {
    if (view.tab === '3d') update3d();
    else {
      viewer.show(renderOptions(false), result.board, refit);
      refit = false;
    }
  }
  const { board, ms } = result;
  const s = board.stats;
  const used = SIDES.filter((n) => n === 'top' || board.layers === 2).map((n) => sides[n].params);
  const warn = fabWarnings(state, used);
  if (twoLayers() && !sides.bottom.source) warn.push('no bottom image yet');
  if (s.unplaced) warn.push(`${s.unplaced} part${s.unplaced > 1 ? 's' : ''} didn't fit`);
  if (s.overlaps) warn.push(`${s.overlaps} overlapping part${s.overlaps > 1 ? 's' : ''}`);
  setStatus(
    `${board.width.toFixed(1)} × ${board.height.toFixed(1)} mm · ${board.layers === 2 ? 'art on both sides' : 'art on top'} · ` +
      `${s.components} parts · ${s.tracks} tracks · ${s.vias} vias · ${(s.copperLength / 1000).toFixed(2)} m of trace · ${ms.toFixed(0)} ms` +
      (warn.length ? ` · ⚠ ${warn.join(', ')}` : ''),
    false,
  );
}

function renderOptions(forExport) {
  return renderSVG(result.board, {
    mode: view.mode,
    layers: view.layers,
    side: view.side,
    finish: state.finish,
    maskColor: state.maskColor,
    sourceHref: sides[view.side].source?.href,
    forExport,
  });
}

async function update3d() {
  if (!viewer3d) {
    const { Viewer3D } = await import('./render/viewer3d.js');
    viewer3d = new Viewer3D($('#viewer3d'));
    viewer3d.setPartsVisible(view.layers.parts);
  }
  if (view.step !== 'board' || view.tab !== '3d' || !result) return;
  viewer3d.start();
  const refitNow = refit3d;
  refit3d = false;
  try {
    viewer3d.side = view.side;
    await viewer3d.show(result.board, { finish: state.finish, maskColor: state.maskColor, refit: refitNow });
  } catch (err) {
    console.error(err);
    setStatus(`3D view failed: ${err.message}`, true);
  }
}

// Tone map for the side shown in step 1: each pixel coloured by the texture of its tone,
// plus a legend with coverage.
const TONE_COLORS = {
  traces: [220, 179, 92],
  'traces-masked': [74, 112, 190],
  pour: [240, 202, 112],
  'pour-masked': [96, 134, 206],
  grid: [186, 146, 66],
  maze: [205, 160, 70],
  'via-rings': [232, 196, 120],
  'via-field': [170, 140, 80],
  'silk-hatch': [238, 238, 232],
  'silk-contour': [214, 214, 208],
  'silk-dots': [178, 178, 172],
  bare: [201, 183, 125],
  none: [44, 48, 56],
};
const BACKGROUND = [27, 30, 36];
const STYLE_LABELS = Object.fromEntries(STYLES);

function drawTones() {
  const name = view.imageSide;
  const side = sides[name];
  const info = result?.sides[name];
  $('#original-caption').textContent = name === 'bottom' ? 'Original · bottom side' : twoLayers() ? 'Original · top side' : 'Original';
  $('#original').hidden = !side.imageUrl;
  if (side.imageUrl) $('#original').src = side.imageUrl;
  $('#original').nextElementSibling.hidden = !!side.imageUrl;

  const c = $('#thumb');
  c.hidden = !info;
  c.nextElementSibling.hidden = !!info;
  // The bottom is generated from a mirrored image; show it the way it was loaded.
  c.classList.toggle('mirror', name === 'bottom');
  if (!info) {
    $('#tone-legend').replaceChildren();
    return;
  }
  const { width: w, height: h, gray, tones } = info;
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const counts = new Array(tones.length).fill(0);
  for (let i = 0; i < gray.length; i++) {
    const k = tones.findIndex((t) => gray[i] < t.threshold);
    if (k >= 0) counts[k]++;
    const [r, g, b] = k >= 0 ? TONE_COLORS[tones[k].style] : BACKGROUND;
    const j = i * 4;
    img.data[j] = r;
    img.data[j + 1] = g;
    img.data[j + 2] = b;
    img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);

  $('#tone-legend').replaceChildren(
    ...tones.map((t, k) => {
      const item = document.createElement('div');
      item.className = 'legend-item';
      const swatch = document.createElement('i');
      swatch.style.background = `rgb(${TONE_COLORS[t.style].join(',')})`;
      const label = document.createElement('span');
      label.textContent = `Tone ${t.index} · ${STYLE_LABELS[t.style]}`;
      const pct = document.createElement('small');
      pct.textContent = `${((100 * counts[k]) / gray.length).toFixed(0)}%`;
      item.append(swatch, label, pct);
      return item;
    }),
  );
}

function setStatus(text, isError) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ---- steps, tabs and toolbar -------------------------------------------

function setStep(step) {
  view.step = step;
  for (const b of $$('.steps button')) b.classList.toggle('active', b.dataset.step === step);
  $('#page-image').hidden = step !== 'image';
  $('#page-board').hidden = step !== 'board';
  if (step === 'board') {
    refit = true; // the viewer was hidden, so fit it to its real size now
    draw();
  } else viewer3d?.stop();
}

for (const b of $$('.steps button')) b.addEventListener('click', () => setStep(b.dataset.step));
$('#to-board').addEventListener('click', () => setStep('board'));

// Which side the board view shows (only offered on two-layer boards).
function syncBoardSide() {
  $('#board-side').hidden = result?.board.layers !== 2;
  for (const b of $$('#board-side button')) b.classList.toggle('active', b.dataset.side === view.side);
  buildChips();
}

for (const b of $$('#board-side button')) {
  b.addEventListener('click', () => {
    view.side = b.dataset.side;
    syncBoardSide();
    if (view.tab === '3d') viewer3d?.fit(view.side);
    else draw();
  });
}

function buildChips() {
  const root = $('#layer-chips');
  root.innerHTML = '';
  const prefix = view.side === 'bottom' ? 'B.' : 'F.';
  for (const chip of LAYER_CHIPS) {
    let label = chip[view.tab === '3d' ? '3d' : view.mode];
    if (!label) continue;
    // Components sit on top; there's nothing to toggle when looking at the bottom.
    if (chip.key === 'parts' && view.side === 'bottom' && view.tab !== '3d') continue;
    if (view.mode === 'layers' && ['Cu', 'Mask', 'SilkS'].includes(label)) label = prefix + label;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (view.layers[chip.key] ? ' on' : '');
    b.dataset.layer = chip.key;
    b.textContent = label;
    b.addEventListener('click', () => {
      view.layers[chip.key] = !view.layers[chip.key];
      b.classList.toggle('on', view.layers[chip.key]);
      if (chip.key === 'parts') viewer3d?.setPartsVisible(view.layers.parts);
      if (view.tab === '2d') draw();
    });
    root.append(b);
  }
}

function syncViewButtons() {
  for (const o of $$('#mode button')) o.classList.toggle('active', o.dataset.mode === view.mode);
  $('#viewer').classList.toggle('cad', view.mode === 'layers');
  buildChips();
}

for (const b of $$('#mode button')) {
  b.addEventListener('click', () => {
    view.mode = b.dataset.mode;
    syncViewButtons();
    draw();
  });
}

for (const b of $$('#toolbar .tabs button')) {
  b.addEventListener('click', () => {
    view.tab = b.dataset.tab;
    for (const o of $$('#toolbar .tabs button')) o.classList.toggle('active', o === b);
    const is3d = view.tab === '3d';
    $('#viewer').hidden = is3d;
    $('#viewer3d').hidden = !is3d;
    $('#mode').hidden = is3d;
    if (!is3d) {
      viewer3d?.stop();
      refit = true;
    }
    buildChips();
    draw();
  });
}

$('#fit').addEventListener('click', () => (view.tab === '3d' ? viewer3d?.fit(view.side) : viewer.fit()));

// ---- export ------------------------------------------------------------

$('#export-gerber').addEventListener('click', () => {
  if (!result) return;
  const files = fabricationFiles(result.board, projectName);
  download(`${projectName}-gerbers.zip`, zip(files), 'application/zip');
  const used = SIDES.filter((n) => n === 'top' || result.board.layers === 2).map((n) => sides[n].params);
  const warn = fabWarnings(state, used);
  setStatus(
    `Exported ${Object.keys(files).length} files to ${projectName}-gerbers.zip` +
      (warn.length ? ` · ⚠ check with your fab: ${warn.join(', ')}` : ' · ready to upload to a PCB fab'),
    false,
  );
});
$('#export-svg').addEventListener('click', () => {
  if (result) download(`${projectName}${view.side === 'bottom' ? '-bottom' : ''}.svg`, renderOptions(true), 'image/svg+xml');
});
$('#export-json').addEventListener('click', () => {
  if (!result) return;
  const sideParams = { top: sides.top.params, bottom: twoLayers() ? sides.bottom.params : null };
  download(`${projectName}.board.json`, JSON.stringify({ params: state, sides: sideParams, placement, board: result.board }), 'application/json');
});

syncSideUi();
buildChips();
sides.top.ui.sample.value = 'cat';
setImage('top', SAMPLES.cat.make().toDataURL(), 'Cat (sample)');
