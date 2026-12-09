import './style.css';
import { SCHEMA, BOARD_DEFAULTS, SIDE_DEFAULTS, SIDE_KEYS, STYLES, STYLE_COLORS, MAX_TONES, fabWarnings } from './params.js';
import { buildControls } from './ui/controls.js';
import { loadImageFile, loadImageUrl, imageToDataUrl, rasterize } from './image/load.js';
import { toGray, toneThresholds, opaquePixels } from './image/raster.js';
import { colorSamples, pickColors, rgbToHex } from './image/color.js';
import { SAMPLES } from './samples.js';
import { generate } from './gen/generate.js';
import { legacyPartList } from './gen/components.js';
import { renderSVG } from './render/svg2d.js';
import { Viewer2D } from './render/viewer2d.js';
import { fabricationFiles } from './export/gerber.js';
import { kicadFiles } from './export/kicad.js';
import { zip } from './export/zip.js';
import { download } from './export/download.js';
import { readBatch, outputFiles, sheetsCsv } from './batch.js';
import { planSheets, buildSheet, sheetUse, MARKS, BITE } from './gen/sheet.js';
import { mirrorBoard } from './gen/mirror.js';
import { cutFiles } from './export/cutfile.js';
import { saveSession, loadSession, toBase64, fromBase64 } from './session.js';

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
// Setting changes don't regenerate (a big board can take seconds): they mark the board
// out of date and turn the step's main button into Update. Loading an image or project
// and moving parts do regenerate. `generatedKey` is the settings the shown board was
// made from, so undoing back to them needs no update.
let generatedKey = null;
let queued = false;
let statsLine = '';
let imageCount = 0; // ids for loaded images, so settingsKey() can tell images apart
// Parts the user moved or rotated, by reference, in shape coordinates.
let placement = {};
// The open batch, or null: { name, file, zip, entries, panels, current, scale, grays, colors, token, job }.
let batch = null;
// The session is kept in the browser (session.js) a second after each change. Nothing is
// stored while the last session is being brought back.
let restoring = true;
let saveTimer = 0;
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
  recordChange();
  regenerate();
}

// ---- controls ----------------------------------------------------------

const boardControls = buildControls(() => $('#controls-board'), SCHEMA.filter((s) => s.step === 'board'), state, (p) => {
  if (p.key === 'resetPlacement') {
    placement = {};
    recordChange();
    regenerate();
    return;
  }
  recordChange();
  // Finish-only changes don't need a new board, just a redraw.
  if (DRAW_ONLY.includes(p.key)) draw();
  else markPending();
});

for (const name of SIDES) {
  const side = sides[name];
  side.ui = sidePanel(name);
  side.controls = buildControls(() => side.ui.controls, SCHEMA.filter((s) => s.step === 'image'), side.params, (p) => {
    if (p.pick) return startPicking(name, p.key);
    // Auto thresholds and colours follow the image: they are worked out again whenever what
    // they come from changes. Setting one by hand switches them off for this side.
    if (/^t\d+$/.test(p.key)) side.controls.set('autoThresholds', false);
    else if (/^c\d+$/.test(p.key)) side.controls.set('autoColors', false);
    else if (['autoThresholds', 'autoColors', 'toneMode', 'tones', 'invert', 'mirror', 'workRes'].includes(p.key)) autoFit(name);
    // Re-reading the image at a new resolution is slow too; it waits for Update.
    if (p.reload) side.stale = true;
    recordChange();
    markPending();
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
  if (n !== 1) return; // two-layer boards are coming soon (the generator supports them)
  boardControls.set('layers', n);
  if (n === 1) view.imageSide = 'top';
  syncSideUi();
  refit = refit3d = true;
  recordChange();
  markPending();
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
  if (name === 'top' && batch) {
    batch.current = options.panel ?? null;
    $('#batch-panel').value = options.panel?.path ?? '';
    syncBatchSelection();
    if (!options.panel) side.controls.set('batchSized', false);
  }
  side.image = await loadImageUrl(stored, label);
  side.imageUrl = stored;
  side.imageId = ++imageCount;
  side.name = label;
  side.ui.label.textContent = label;
  if (name === 'top') {
    placement = options.panel?.placement ?? {};
    projectName = slug(label);
    $('#project-name').textContent = label;
  }
  rasterizeSide(name);
  if (!options.keepTones) autoFit(name);
  refit = refit3d = true;
  recordChange();
  regenerate();
}

function clearImage(name) {
  Object.assign(sides[name], { image: null, imageUrl: null, imageId: null, name: '', source: null });
  sides[name].ui.label.textContent = '';
  sides[name].ui.sample.value = '';
}

const slug = (s) => s.replace(/\.[a-z0-9]+$/i, '').replace(/\(sample\)/i, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pcb-art';

// The bottom image is mirrored: it is seen from below, so it reads correctly when the
// board is turned over. A side's "Mirror image" setting flips it once more.
function rasterizeSide(name) {
  const side = sides[name];
  const flipX = (name === 'bottom') !== !!side.params.mirror;
  if (side.image) side.source = rasterize(side.image, side.params.workRes, { flipX });
  side.stale = false;
}

// Whichever of auto thresholds / auto colours the side's tone mode uses, if it is on.
function autoFit(name) {
  const p = sides[name].params;
  if (p.toneMode === 'color') {
    if (p.autoColors) autoColors(name);
  } else if (p.autoThresholds) autoTones(name);
}

// The image's main colours, one per tone. Batch panels share them, found in all panels.
function autoColors(name) {
  const side = sides[name];
  if (!side.source) return;
  const samples = name === 'top' && batch?.current ? batch.colors : colorSamples([side.source]);
  pickColors(samples, side.params.tones).forEach((hex, i) => side.controls.set(`c${i + 1}`, hex));
}

// Splits a side's histogram into its current number of tones.
function autoTones(name) {
  const side = sides[name];
  if (!side.source) return;
  // Batch panels share one set of thresholds, split from all their pixels together.
  let gray = name === 'top' && batch?.current ? batch.grays : opaquePixels(toGray(side.source.imageData), side.source.alpha);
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
    else if (/\.zip$/i.test(file?.name ?? '')) openBatch(file);
    else openFile(view.step === 'image' ? view.imageSide : 'top', file);
  });
}

// ---- project files -----------------------------------------------------

// Everything a project holds: settings, images, moved parts and, with a batch open, the
// batch's ZIP as it came (so exports still return its files byte for byte), each panel's
// counts and moved parts, its size scale and the sheet settings. `zipAs` turns the ZIP's
// bytes into what the store takes: base64 in a project file, raw bytes in the browser.
function projectData(zipAs = (bytes) => bytes) {
  const sideData = (name) =>
    sides[name].image ? { name: sides[name].name, params: { ...sides[name].params }, image: sides[name].imageUrl } : null;
  return {
    app: 'pcb-art',
    version: 3,
    savedAt: new Date().toISOString(),
    name: $('#project-name').textContent,
    params: { ...state },
    sides: { top: sideData('top'), bottom: sideData('bottom') },
    placement,
    view: { mode: view.mode, layers: { ...view.layers }, step: view.step },
    batch: batch && {
      file: batch.file,
      zip: zipAs(batch.zip),
      scale: batch.scale,
      current: batch.current?.path ?? null,
      panels: Object.fromEntries(batch.panels.map((p) => [p.path, { asIs: p.asIs, flipped: p.flipped, placement: placementOf(p) }])),
      sheets: { ...sheetOptions },
      view: batchView,
    },
  };
}

function saveProject() {
  if (!sides.top.image) return;
  const name = batch ? slug(batch.name) : projectName;
  download(`${name}.pcbart.json`, JSON.stringify(projectData(toBase64)), 'application/json');
  setStatus(`Saved ${name}.pcbart.json${batch ? ` with the batch (${batch.panels.length} panels)` : ''}`, false);
}

async function openProject(file) {
  try {
    await restoreProject(JSON.parse(await file.text()), file.name);
  } catch (err) {
    console.error(err);
    setStatus(`Could not open project: ${err.message}`, true);
  }
}

// Puts a project (a file's, or the session kept in the browser) back on screen.
async function restoreProject(project, fileName) {
  if (project.app !== 'pcb-art') throw new Error(`${fileName} is not a PCB Art project`);
  // Version 1 files have one image and keep its settings in `params`.
  const saved = project.sides ?? { top: { name: project.name, params: project.params, image: project.image } };
  if (!saved.top?.image) throw new Error(`${fileName} has no image`);

  // Unknown keys are ignored and missing ones fall back to defaults, so older
  // project files keep opening as parameters are added. Projects from before the part
  // list had random part counts; they get the list those counts made.
  const params = { ...project.params };
  if (!params.partList) params.partList = legacyPartList({ ...BOARD_DEFAULTS, ...params });
  if (params.layers === 2) {
    params.layers = 1;
    setStatus('Two-layer boards are coming soon: this project opens with its top side only.', false);
  }
  for (const key of Object.keys(BOARD_DEFAULTS)) boardControls.set(key, params[key] ?? BOARD_DEFAULTS[key]);
  for (const name of SIDES) {
    const sideParams = { ...saved[name]?.params };
    // Before shading, a tone's lines had one width (the board's trace width, or the
    // silkscreen line for hatching) and thresholds were always the saved ones.
    if (saved[name]?.params && !('wMin1' in sideParams)) {
      for (let i = 1; i <= MAX_TONES; i++) {
        const w = sideParams[`style${i}`] === 'silk-hatch' ? sideParams.silkWidth ?? SIDE_DEFAULTS.silkWidth : params.traceWidth ?? BOARD_DEFAULTS.traceWidth;
        sideParams[`wMin${i}`] = sideParams[`wMax${i}`] = w;
      }
      sideParams.autoThresholds = false;
    }
    // Before each tone had its own 45° setting, one setting covered every tone.
    if (sideParams.octilinear === false && !('snap1' in sideParams)) for (let i = 1; i <= MAX_TONES; i++) sideParams[`snap${i}`] = false;
    // Before tracks had a setting of their own, they followed the shape.
    for (let i = 1; i <= MAX_TONES; i++) if (sideParams[`snap${i}`] === false && !(`snapTracks${i}` in sideParams)) sideParams[`snapTracks${i}`] = false;
    for (const key of SIDE_KEYS) sides[name].controls.set(key, sideParams[key] ?? SIDE_DEFAULTS[key]);
  }
  view.mode = project.view?.mode ?? 'real';
  Object.assign(view.layers, project.view?.layers);
  syncViewButtons();

  // A batch brings its panels back and opens the panel that was being tuned.
  if (project.batch) {
    const { zip: bytes } = project.batch;
    await loadBatch(typeof bytes === 'string' ? fromBase64(bytes) : bytes, project.batch.file, project.batch);
  } else closeBatch();
  if (!batch?.current) await setImage('top', saved.top.image, saved.top.name || project.name || fileName, { stored: true, keepTones: true });
  if (saved.bottom?.image) await setImage('bottom', saved.bottom.image, saved.bottom.name || 'bottom', { stored: true, keepTones: true });
  else clearImage('bottom');
  for (const name of SIDES) sides[name].ui.sample.value = '';
  if (!batch?.current) placement = project.placement ?? {};
  view.imageSide = 'top';
  syncSideUi();
  clearHistory();
  regenerate();
  const step = project.view?.step ?? (batch ? 'batch' : view.step);
  if (step !== 'batch' || batch) setStep(step);
}

// ---- session -----------------------------------------------------------

// Kept a second after the last change, and at once when the page is hidden (the browser may
// discard a hidden tab, and the dev server reloads it).
function scheduleSave() {
  if (restoring) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(storeSession, 1000);
}

function storeSession() {
  clearTimeout(saveTimer);
  if (restoring || !sides.top.image) return;
  saveSession(projectData()).catch((err) => console.warn('Could not keep the session:', err));
}

addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') storeSession();
});
addEventListener('pagehide', storeSession);

// The last session if there is one, else the default sample.
async function startSession() {
  try {
    const saved = await loadSession();
    if (saved?.app === 'pcb-art') {
      await restoreProject(saved, 'the last session');
      restoring = false;
      return;
    }
  } catch (err) {
    console.error(err);
    setStatus(`Could not bring back the last session (${err.message}), starting with a sample`, true);
  }
  const sample = SAMPLES.orbs;
  for (const [k, v] of Object.entries(sample.params ?? {})) sides.top.controls.set(k, v);
  sides.top.ui.sample.value = 'orbs';
  await setImage('top', sample.make().toDataURL(), `${sample.label} (sample)`);
  restoring = false;
}

$('#save-project').addEventListener('click', saveProject);
$('#open-project').addEventListener('click', () => $('#project-file').click());
$('#project-file').addEventListener('change', (e) => {
  if (e.target.files[0]) openProject(e.target.files[0]);
  e.target.value = '';
});

// ---- generate & draw ---------------------------------------------------

// Settings that only change how the board is drawn, not the board itself.
const DRAW_ONLY = ['maskColor', 'finish'];

// Everything the board is generated from, as a string to compare.
function settingsKey() {
  const board = Object.fromEntries(Object.entries(state).filter(([k]) => !DRAW_ONLY.includes(k)));
  return JSON.stringify([board, sides.top.params, sides.bottom.params, placement, sides.top.imageId, sides.bottom.imageId]);
}

const isPending = () => !!result && settingsKey() !== generatedKey;

function markPending() {
  if (!result) return regenerate(); // nothing on screen yet
  syncButtons();
}

// Generates on the next frame, after "Updating…" has been painted (generation blocks
// the page until it is done).
function regenerate() {
  if (queued) return;
  queued = true;
  syncButtons();
  requestAnimationFrame(() =>
    setTimeout(() => {
      queued = false;
      run();
    }, 0),
  );
}

// The image page's main button is "Continue to board" while the board is up to date and
// "Update" once a setting changed; the board page has an Update button in the same spot.
function syncButtons() {
  const pending = isPending();
  const next = $('#to-board');
  next.classList.toggle('pending', pending || queued);
  next.disabled = queued;
  next.textContent = queued ? 'Updating…' : pending ? 'Update' : 'Continue to board →';
  const update = $('#update-board');
  update.disabled = !pending || queued;
  update.classList.toggle('pending', pending && !queued);
  update.textContent = queued ? 'Updating…' : 'Update';
  $('#undo').disabled = !edits.undo.length;
  $('#redo').disabled = !edits.redo.length;
  if (queued) setStatus(`Updating…${statsLine ? ` · ${statsLine}` : ''}`, false);
  else if (pending) setStatus(`Settings changed · press Update (${isMac ? '⌘' : 'Ctrl'}+Enter) · shown: ${statsLine}`, false);
  else if (statsLine) setStatus(statsLine, false);
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
$('#to-board').addEventListener('click', () => (isPending() ? regenerate() : setStep('board')));
$('#update-board').addEventListener('click', regenerate);

// ---- undo / redo -------------------------------------------------------

// Snapshots of every setting, the images and the moved parts. A burst of changes (one
// slider drag) is one step: the snapshot from before the burst is what undo goes back to.
const edits = { undo: [], redo: [] };
let committed = null; // snapshot of how things are now
let burst = 0;

function snapshot() {
  const side = (n) => {
    const { params, image, imageUrl, imageId, name, source, stale } = sides[n];
    return { params: { ...params }, image, imageUrl, imageId, name, source, stale };
  };
  return { state: { ...state }, sides: { top: side('top'), bottom: side('bottom') }, placement };
}

function recordChange() {
  if (committed && !burst) {
    edits.undo.push(committed);
    if (edits.undo.length > 100) edits.undo.shift();
    edits.redo = [];
  }
  clearTimeout(burst);
  burst = setTimeout(() => (burst = 0), 600);
  committed = snapshot();
  syncButtons();
  scheduleSave();
}

function clearHistory() {
  edits.undo = [];
  edits.redo = [];
  committed = snapshot();
  syncButtons();
}

function restore(snap) {
  const drawChanged = DRAW_ONLY.some((k) => state[k] !== snap.state[k]);
  for (const [k, v] of Object.entries(snap.state)) boardControls.set(k, v);
  for (const n of SIDES) {
    const { params, ...rest } = snap.sides[n];
    for (const [k, v] of Object.entries(params)) sides[n].controls.set(k, v);
    Object.assign(sides[n], rest);
    sides[n].ui.label.textContent = rest.name;
  }
  placement = snap.placement;
  if (sides.top.name) {
    projectName = slug(sides.top.name);
    $('#project-name').textContent = sides.top.name;
  }
  if (batch) {
    batch.current = batch.panels.find((p) => p.imageId === sides.top.imageId) ?? null;
    $('#batch-panel').value = batch.current?.path ?? '';
    syncBatchSelection();
  }
  if (!twoLayers()) view.imageSide = 'top';
  syncSideUi();
  drawTones();
  committed = snap;
  if (drawChanged) draw();
  syncButtons();
  scheduleSave();
}

function undo() {
  if (!edits.undo.length) return;
  clearTimeout(burst);
  burst = 0;
  edits.redo.push(committed);
  restore(edits.undo.pop());
}

function redo() {
  if (!edits.redo.length) return;
  clearTimeout(burst);
  burst = 0;
  edits.undo.push(committed);
  restore(edits.redo.pop());
}

$('#undo').addEventListener('click', undo);
$('#redo').addEventListener('click', redo);

addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey)) return;
  // Text and number fields keep their own typing undo.
  const typing = e.target.matches?.('input[type=text], input[type=number], textarea');
  const key = e.key.toLowerCase();
  if (key === 'enter' && isPending()) {
    e.preventDefault();
    regenerate();
  } else if (!typing && key === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
  } else if (!typing && key === 'y') {
    e.preventDefault();
    redo();
  }
});

function run() {
  if (!sides.top.source) return;
  for (const name of SIDES) if (sides[name].stale) rasterizeSide(name);
  // Undo snapshots hold the side as it was; keep the fresh raster in the current one.
  if (committed) for (const name of SIDES) Object.assign(committed.sides[name], { source: sides[name].source, stale: false });
  generatedKey = settingsKey();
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
  statsLine =
    `${board.width.toFixed(1)} × ${board.height.toFixed(1)} mm · ${board.layers === 2 ? 'art on both sides' : 'art on top'} · ` +
    `${s.components} parts · ${s.tracks} tracks · ${s.vias} vias${board.layers === 2 ? ` (${s.linkedVias} link both sides)` : ''} · ` +
    `${(s.copperLength / 1000).toFixed(2)} m of trace · ${ms.toFixed(0)} ms` +
    (warn.length ? ` · ⚠ ${warn.join(', ')}` : '');
  syncButtons();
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
const BACKGROUND = [12, 12, 12]; // tone-map background, matches the neutral UI
const STYLE_LABELS = Object.fromEntries(STYLES);

// ---- picking a tone's colour from the original ---------------------------

let picking = null; // { name, key } while waiting for a click on the original

function startPicking(name, key) {
  picking = { name, key };
  $('#original').classList.add('picking');
  setStatus(`Click the original to pick Tone ${key.slice(1)}'s colour · Esc cancels`, false);
}

function stopPicking(message) {
  picking = null;
  $('#original').classList.remove('picking');
  if (message) setStatus(message, false);
  else syncButtons();
}

// The click lands on the shown image (scaled to fit, maybe mirrored by CSS); the colour comes
// from the raster the board is made from (also maybe mirrored), averaged over 3 × 3 pixels.
$('#original').addEventListener('click', (e) => {
  if (!picking) return;
  const { name, key } = picking;
  const side = sides[name];
  const img = e.currentTarget, src = side.source;
  if (!src) return stopPicking();
  const r = img.getBoundingClientRect();
  const k = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
  const w = img.naturalWidth * k, h = img.naturalHeight * k;
  let u = (e.clientX - r.left - (r.width - w) / 2) / w;
  const v = (e.clientY - r.top - (r.height - h) / 2) / h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  if (img.classList.contains('mirror')) u = 1 - u;
  if ((name === 'bottom') !== !!side.params.mirror) u = 1 - u;
  const { data, width: W, height: H } = src.imageData;
  const cx = Math.min(W - 1, Math.floor(u * W)), cy = Math.min(H - 1, Math.floor(v * H));
  if (src.alpha && src.alpha[cy * W + cx] < 128) return stopPicking('That spot is transparent: nothing was picked');
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.max(0, cy - 1); y <= Math.min(H - 1, cy + 1); y++) {
    for (let x = Math.max(0, cx - 1); x <= Math.min(W - 1, cx + 1); x++) {
      if (src.alpha && src.alpha[y * W + x] < 128) continue;
      for (let c = 0; c < 3; c++) sum[c] += data[(y * W + x) * 4 + c];
      n++;
    }
  }
  side.controls.set(key, rgbToHex(sum.map((s) => s / n)));
  side.controls.set('autoColors', false);
  stopPicking();
  recordChange();
  markPending();
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && picking) stopPicking();
});

function drawTones() {
  const name = view.imageSide;
  const side = sides[name];
  const info = result?.sides[name];
  $('#original-caption').textContent = name === 'bottom' ? 'Original · bottom side' : twoLayers() ? 'Original · top side' : 'Original';
  $('#original').hidden = !side.imageUrl;
  if (side.imageUrl) $('#original').src = side.imageUrl;
  $('#original').classList.toggle('mirror', !!side.params.mirror);
  $('#original').nextElementSibling.hidden = !!side.imageUrl;

  const c = $('#thumb');
  c.hidden = !info;
  c.nextElementSibling.hidden = !!info;
  // The bottom is generated from a mirrored image; flip it back so the tone map matches
  // the original (with "Mirror image" set, both show mirrored).
  c.classList.toggle('mirror', name === 'bottom');
  if (!info) {
    $('#tone-legend').replaceChildren();
    return;
  }
  const { width: w, height: h, gray, labels, tones, darkest } = info;
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const counts = new Array(tones.length).fill(0);
  // Each tone in its texture's colour, brighter where it is darker inside the tone (the
  // same shading the textures follow), so the map shows what will get thicker or denser.
  const spans = tones.map((t) => {
    const dark = Math.max(t.low, Math.min(darkest, t.threshold - 0.02));
    return [dark, Math.max(0.02, t.threshold - dark)];
  });
  for (let i = 0; i < gray.length; i++) {
    const k = labels ? labels[i] : tones.findIndex((t) => gray[i] < t.threshold);
    if (k >= 0) counts[k]++;
    let [r, g, b] = BACKGROUND;
    if (k >= 0) {
      const shade = Math.max(0, Math.min(1, (tones[k].threshold - gray[i]) / spans[k][1]));
      const f = tones[k].style === 'none' ? 1 : 0.35 + 0.65 * shade;
      const c = STYLE_COLORS[tones[k].style];
      [r, g, b] = c.map((v, n) => BACKGROUND[n] + (v - BACKGROUND[n]) * f);
    }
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
      swatch.style.background = `rgb(${STYLE_COLORS[t.style].join(',')})`;
      const label = document.createElement('span');
      label.textContent = `Tone ${t.index} · ${STYLE_LABELS[t.style]}`;
      const pct = document.createElement('small');
      pct.textContent = `${((100 * counts[k]) / gray.length).toFixed(0)}%`;
      // By colour, the colour the tone was picked by, next to its texture.
      if (labels) {
        const picked = document.createElement('i');
        picked.className = 'picked';
        picked.style.background = t.color;
        picked.title = t.color;
        item.append(picked);
      }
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
  $('#page-batch').hidden = step !== 'batch';
  if (step === 'board') {
    refit = true; // the viewer was hidden, so fit it to its real size now
    draw();
  } else viewer3d?.stop();
  if (step === 'batch') refreshBatchView();
  scheduleSave();
}

for (const b of $$('.steps button')) b.addEventListener('click', () => setStep(b.dataset.step));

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

// ---- menus -------------------------------------------------------------

// A .menu is a toggle button and a panel. Clicking outside or Escape closes it; the export
// menu also closes when a format is chosen (the layer menu stays open for several toggles).
function setMenu(menu, open) {
  menu.classList.toggle('open', open);
  menu.querySelector('.menu-toggle').setAttribute('aria-expanded', String(open));
}
for (const menu of $$('.menu')) {
  menu.querySelector('.menu-toggle').addEventListener('click', () => setMenu(menu, !menu.classList.contains('open')));
}
addEventListener('pointerdown', (e) => {
  for (const menu of $$('.menu.open')) if (!menu.contains(e.target)) setMenu(menu, false);
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') for (const menu of $$('.menu.open')) setMenu(menu, false);
});
$('#export-menu .menu-panel').addEventListener('click', (e) => {
  if (e.target.closest('.menu-item')) setMenu($('#export-menu'), false);
});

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
$('#export-kicad').addEventListener('click', () => {
  if (!result) return;
  download(`${projectName}-kicad.zip`, zip(kicadFiles(result.board, projectName)), 'application/zip');
  setStatus(`Exported ${projectName}-kicad.zip · open ${projectName}.kicad_pro in KiCad 8 or later`, false);
});
$('#export-glb').addEventListener('click', async () => {
  if (!result) return;
  const board = result.board;
  setStatus('Exporting 3D model…', false);
  try {
    // Lazy, like the 3D view: Three.js loads only when needed.
    const { boardGLB } = await import('./export/glb.js');
    const glb = await boardGLB(board, { finish: state.finish, maskColor: state.maskColor, parts: view.layers.parts, name: projectName });
    download(`${projectName}.glb`, glb, 'model/gltf-binary');
    setStatus(`Exported ${projectName}.glb (${(glb.byteLength / 1e6).toFixed(1)} MB) · ${view.layers.parts ? 'with' : 'without'} parts, as shown`, false);
  } catch (err) {
    setStatus(`Could not export the 3D model: ${err.message}`, true);
  }
});
$('#export-svg').addEventListener('click', () => {
  if (result) download(`${projectName}${view.side === 'bottom' ? '-bottom' : ''}.svg`, renderOptions(true), 'image/svg+xml');
});
$('#export-json').addEventListener('click', () => {
  if (!result) return;
  const sideParams = { top: sides.top.params, bottom: twoLayers() ? sides.bottom.params : null };
  download(`${projectName}.board.json`, JSON.stringify({ params: state, sides: sideParams, placement, board: result.board }), 'application/json');
});

// ---- batch -------------------------------------------------------------

// All panels of a batch use the settings on screen, whichever panel they were tuned on. Only
// the size (from the CSV) and moved parts belong to a panel. Previews and the export make
// each board the same way the Board step does, and share them when nothing changed.

const pause = () => new Promise((resolve) => setTimeout(resolve, 16)); // lets the page paint

const widthOf = (panel, params = sides.top.params) => (panel.widthMm ? panel.widthMm * batch.scale : params.artWidth);
const placementOf = (panel) => (panel === batch.current ? placement : panel.placement ?? {});

function currentSettings() {
  return { board: { ...state, layers: 1 }, top: { ...sides.top.params }, bottom: { ...sides.bottom.params } };
}

// A flipped panel is a board of its own, generated from the mirrored image: a printed board
// can't be turned over, and mirroring the finished art would mirror the parts' footprints.
async function panelBoard(panel, settings, flipped = false) {
  const { maskColor: _m, finish: _f, ...board } = settings.board;
  const moved = flipped ? {} : placementOf(panel);
  const key = JSON.stringify([board, { ...settings.top, artWidth: 0, batchSized: false }, widthOf(panel, settings.top), moved]);
  const slot = flipped ? 'madeFlipped' : 'made';
  if (panel[slot]?.key === key) return panel[slot].board;
  const image = await loadImageUrl(panel.url, panel.file);
  const source = rasterize(image, settings.top.workRes, { flipX: !!settings.top.mirror !== flipped });
  const top = { ...settings.top, artWidth: widthOf(panel, settings.top) };
  const made = generate({ top: source, bottom: null }, settings.board, { top, bottom: settings.bottom }, moved);
  panel[slot] = { key, board: made.board };
  if (!flipped) panel.look = null; // the preview shows an older board
  return made.board;
}

function panelNote(panel) {
  const b = panel.made?.board;
  if (!b) return panel.widthMm ? `${(widthOf(panel) / 10).toFixed(1)} cm wide` : '';
  const size = `${(b.width / 10).toFixed(1)} × ${(b.height / 10).toFixed(1)} cm`;
  return b.stats.unplaced ? `${size} · ${b.stats.unplaced} part${b.stats.unplaced > 1 ? 's' : ''} didn't fit` : size;
}

// The cards draw all panels as boards, one at a time so the page stays responsive. A newer
// call (or an export) takes over through `token`.
async function refreshPreviews() {
  if (!batch) return;
  const token = ++batch.token;
  const settings = currentSettings();
  const layers = { ...view.layers, source: false, shape: false };
  const look = JSON.stringify([state.maskColor, state.finish, layers]);
  let done = 0;
  for (const panel of batch.panels) {
    await pause();
    if (!batch || token !== batch.token || view.step !== 'batch') return;
    try {
      const board = await panelBoard(panel, settings);
      if (token !== batch.token) return;
      if (panel.look !== look) {
        const k = Math.min(480 / board.width, 320 / board.height);
        const svg = renderSVG(board, { mode: 'real', layers, finish: state.finish, maskColor: state.maskColor, forExport: true, side: 'top', mirror: false, pixelSize: [Math.round(board.width * k), Math.round(board.height * k)] });
        URL.revokeObjectURL(panel.thumbUrl);
        panel.thumbUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        panel.card.querySelector('img').src = panel.thumbUrl;
        panel.look = look;
      }
      panel.error = null;
    } catch (err) {
      console.error(err);
      panel.error = err.message;
    }
    panel.card.classList.toggle('failed', !!panel.error);
    panel.card.querySelector('small.size').textContent = panel.error ? `Failed: ${panel.error}` : panelNote(panel);
    setStatus(`Drawing panels with the current settings… ${++done} of ${batch.panels.length}`, false);
  }
  const unfit = batch.panels.filter((p) => p.made?.board.stats.unplaced).length;
  setStatus(`${batch.panels.length} panels with the current settings${unfit ? ` · parts didn't all fit on ${unfit}` : ''} · click one to tune it`, false);
}

function syncBatchSelection() {
  for (const p of batch.panels) p.card.classList.toggle('active', p === batch.current);
  $('#batch-panel').hidden = false;
  $('#project-name').hidden = !!batch.current;
}

async function selectPanel(panel, options = {}) {
  if (batch.current) batch.current.placement = placement;
  const c = sides.top.controls;
  c.set('batchSized', !!panel.widthMm);
  if (panel.widthMm) c.set('artWidth', widthOf(panel));
  await setImage('top', panel.url, panel.file, { stored: true, keepTones: true, panel, ...options });
  panel.imageId = sides.top.imageId; // how undo finds the panel a snapshot shows
}

function panelCard(panel) {
  const card = document.createElement('div');
  card.className = 'batch-card';
  const thumb = document.createElement('button');
  thumb.type = 'button';
  thumb.className = 'thumb';
  thumb.title = 'Tune this panel';
  const img = new Image();
  img.alt = '';
  img.src = panel.url;
  thumb.append(img);
  const id = document.createElement('b');
  id.textContent = panel.id;
  const piece = document.createElement('small');
  piece.textContent = panel.piece;
  piece.title = panel.file;
  const size = document.createElement('small');
  size.className = 'size';
  const counts = document.createElement('div');
  counts.className = 'counts';
  for (const [key, label] of [['asIs', 'As is'], ['flipped', 'Flipped']]) {
    const field = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'number';
    input.min = 0;
    input.value = panel[key];
    input.addEventListener('change', () => {
      panel[key] = input.value = Math.max(0, Math.round(Number(input.value) || 0));
      scheduleSave();
    });
    field.append(label, input);
    counts.append(field);
  }
  card.append(thumb, id, piece, size, counts);
  thumb.addEventListener('click', async () => {
    if (panel !== batch.current) await selectPanel(panel);
    setStep('board');
  });
  return card;
}

async function openBatch(file) {
  if (batch?.job) return;
  try {
    await loadBatch(await file.arrayBuffer(), file.name);
    clearHistory();
    setBatchView('panels');
    setStep('batch');
  } catch (err) {
    console.error(err);
    setStatus(`Could not open ${file.name}: ${err.message}`, true);
  }
}

// Reads a batch ZIP and opens its first panel. `saved` is a project's batch: its counts,
// moved parts, size scale, sheet settings and the panel that was open come back instead
// of the ZIP's own; the project brings the settings.
async function loadBatch(buffer, fileName, saved = null) {
  setStatus(`Reading ${fileName}…`, false);
  const { entries, panels, csv, missing } = await readBatch(buffer);
  for (const p of panels) {
    const keep = saved?.panels?.[p.path];
    if (keep) Object.assign(p, { asIs: keep.asIs, flipped: keep.flipped, placement: keep.placement ?? {} });
  }
  // Panels decode the way setImage stores an image, so a panel's board here is the one
  // the Board step shows. A small copy of each goes into the shared thresholds.
  const grays = [], smalls = [];
  let transparent = false;
  for (const [i, panel] of panels.entries()) {
    setStatus(`Reading ${panel.file} (${i + 1} of ${panels.length})…`, false);
    await pause();
    const blobUrl = URL.createObjectURL(new Blob([panel.bytes], { type: panel.file.endsWith('.png') ? 'image/png' : '' }));
    try {
      const image = await loadImageUrl(blobUrl, panel.file);
      panel.url = imageToDataUrl(image);
      const iw = image.naturalWidth, ih = image.naturalHeight;
      panel.longest = (panel.widthMm ?? sides.top.params.artWidth) * Math.max(1, ih / iw);
      const small = rasterize(image, 128);
      grays.push(opaquePixels(toGray(small.imageData), small.alpha));
      smalls.push(small);
      transparent ||= !!small.alpha;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  const allGrays = new Float32Array(grays.reduce((n, g) => n + g.length, 0));
  grays.reduce((at, g) => (allGrays.set(g, at), at + g.length), 0);

  const name = fileName.replace(/\.zip$/i, '');
  closeBatch();
  batch = { name, file: fileName, zip: buffer, entries, panels, current: null, scale: saved?.scale ?? 1, grays: allGrays, colors: colorSamples(smalls), token: 0, job: null };
  $('#batch-name').textContent = `${fileName} · ${panels.length} image${panels.length > 1 ? 's' : ''}${csv ? ` · ${csv}` : ''}`;
  $('#batch-grid').replaceChildren(...panels.map((p) => (p.card = panelCard(p))));
  $('#batch-empty').hidden = true;
  $('#batch-toolbar').hidden = false;
  $('#batch-export').disabled = false;
  $('#batch-sheets').replaceChildren();
  $('#batch-panel').replaceChildren(...panels.map((p) => new Option(p.id, p.path)));
  if (saved) {
    // Before Dec 2026 one `rim` set the frame on all four sides.
    const legacy = saved.sheets && 'rim' in saved.sheets && !('rimX' in saved.sheets) ? { rimX: saved.sheets.rim, rimY: saved.sheets.rim } : {};
    for (const [key, value] of Object.entries({ ...saved.sheets, ...legacy })) if (key in sheetOptions) sheetControls.set(key, value);
  } else {
    // The sheet has to take the biggest piece, frame and milled gap included.
    const room = Math.ceil(Math.max(...panels.map((p) => p.longest * batch.scale)) + 2 * (Math.max(sheetOptions.rimX, sheetOptions.rimY) + sheetOptions.gap) + 1);
    for (const key of ['width', 'height']) sheetControls.set(key, Math.max(200, Math.ceil(room / 10) * 10));
  }
  const sized = panels.some((p) => p.widthMm);
  $('#batch-scale-row').hidden = !sized;
  $('#batch-scale').value = Math.round(batch.scale * 100);
  syncScale();
  $('#batch-note').textContent = sized
    ? 'Panels are made at the real size in the CSV, so traces match across them. Tune one panel; every panel gets the same settings.'
    : 'No sizes in a CSV, so every panel is as wide as the Image width setting. Tune one panel; every panel gets the same settings.';
  if (missing.length) setStatus(`The CSV lists files that aren't in the ZIP: ${missing.join(', ')}`, true);

  if (saved) {
    setBatchView(saved.view ?? 'panels');
    const open = panels.find((p) => p.path === saved.current);
    if (open) await selectPanel(open, { keepTones: true });
    return;
  }
  if (transparent) {
    boardControls.set('outline', 'alpha');
    boardControls.set('inset', 0);
  }
  await selectPanel(panels[0], { keepTones: false });
}

// Back to single images: the Batch step is empty again.
function closeBatch() {
  if (!batch) return;
  batch.token++;
  for (const p of batch.panels) URL.revokeObjectURL(p.thumbUrl);
  batch = null;
  $('#batch-name').textContent = '';
  $('#batch-grid').replaceChildren();
  $('#batch-sheets').replaceChildren();
  $('#batch-empty').hidden = false;
  $('#batch-toolbar').hidden = true;
  $('#batch-export').disabled = true;
  $('#batch-panel').hidden = true;
  $('#batch-scale-row').hidden = true;
  $('#project-name').hidden = false;
}

function syncScale() {
  $('#batch-scale-out').textContent = `${Math.round(batch.scale * 100)} % of the CSV`;
}

$('#batch-file').addEventListener('change', (e) => {
  if (e.target.files[0]) openBatch(e.target.files[0]);
  e.target.value = '';
});
$('#batch-panel').addEventListener('change', (e) => selectPanel(batch.panels.find((p) => p.path === e.target.value)));
$('#batch-scale').addEventListener('input', (e) => {
  batch.scale = Number(e.target.value) / 100;
  syncScale();
  if (batch.current?.widthMm) sides.top.controls.set('artWidth', widthOf(batch.current));
  markPending();
});
$('#batch-scale').addEventListener('change', () => {
  scheduleSave();
  refreshBatchView();
});

// ---- sheets ------------------------------------------------------------

// Laid out on demand: the Sheets view makes every board it needs (the flipped ones are
// extra), nests them, and keeps the result until a setting or a count changes.
const sheetOptions = {
  width: 200, height: 200, gap: 1.6, web: 2, rimX: 5, rimY: 5, prints: 5, trim: true, pairs: true, labels: true, flipMode: 'mirror',
  mouseBites: true, biteOffset: 0.5, cutting: 'fab', spacing: 3, bit: 2, tabs: 'half', pins: true, fiducials: false, sheetName: true, showCut: true,
  // Tabs and mouse bites (sheet.js BITE): tab width, holes per tab, hole size, board between holes.
  tabWidth: BITE.width, biteCount: BITE.count, biteDrill: BITE.drill, biteWeb: BITE.web,
  // Corner marks: how many corners, centres from the sheet's edge, sizes (sheet.js MARKS).
  markCorners: String(MARKS.corners), markInset: MARKS.inset, pinDrill: MARKS.pinDrill,
  fidDiameter: MARKS.fidDiameter, fidOpening: MARKS.fidOpening, fidStep: MARKS.fidStep,
};
const markOptions = (o = sheetOptions) => ({
  corners: Number(o.markCorners), inset: o.markInset, pinDrill: o.pinDrill, fidDiameter: o.fidDiameter, fidOpening: o.fidOpening, fidStep: o.fidStep,
});
const biteOptions = (o = sheetOptions) => ({ width: o.tabWidth, count: o.biteCount, drill: o.biteDrill, web: o.biteWeb });
const cutBySelf = () => sheetOptions.cutting === 'self';
// What the nesting keeps between pieces: milled gap + frame web + milled gap; uncut with tabs the
// same with the router bit as the gap; uncut without, the router's spacing (never less than the
// bit: its cut would reach the next piece), half on each side.
const nestOptions = () => {
  if (!cutBySelf()) return sheetOptions;
  const { bit, spacing } = sheetOptions;
  return sheetOptions.mouseBites ? { ...sheetOptions, gap: bit } : { ...sheetOptions, gap: Math.max(spacing, bit) / 2, web: 0 };
};
const sheetControls = buildControls(
  () => $('#sheet-controls'),
  [{
    title: 'Sheets',
    params: [
      { key: 'prints', label: 'Prints of each sheet', type: 'range', min: 1, max: 50, step: 1 },
      { key: 'width', label: 'Sheet width', type: 'range', min: 50, max: 600, step: 10, unit: 'mm' },
      { key: 'height', label: 'Sheet height', type: 'range', min: 50, max: 600, step: 10, unit: 'mm' },
      { key: 'trim', label: 'Trim each sheet to its pieces', type: 'checkbox' },
      {
        key: 'flipMode',
        label: 'Flipped pieces',
        type: 'select',
        options: [['mirror', 'Mirrored copy'], ['regenerate', 'Generated again']],
      },
      { key: 'pairs', label: 'Keep flipped pieces beside their twin', type: 'checkbox' },
      { key: 'labels', label: 'Show piece IDs (preview only)', type: 'checkbox' },
      {
        key: 'cutting',
        label: 'Cutting',
        type: 'select',
        options: [['fab', 'Fab mills it'], ['self', 'Cut it yourself']],
      },
      { key: 'mouseBites', label: 'Mouse bites on tabs', type: 'checkbox' },
      { key: 'gap', label: 'Milled gap', type: 'range', min: 1.2, max: 6, step: 0.1, unit: 'mm', visibleIf: (s) => s.cutting !== 'self' },
      { key: 'bit', label: 'Router bit', type: 'range', min: 0.8, max: 4, step: 0.1, unit: 'mm', visibleIf: (s) => s.cutting === 'self' },
      { key: 'web', label: 'Frame between pieces', type: 'range', min: 1.5, max: 10, step: 0.5, unit: 'mm', visibleIf: (s) => s.cutting !== 'self' || s.mouseBites },
      { key: 'spacing', label: 'Space between pieces', type: 'range', min: 1, max: 10, step: 0.5, unit: 'mm', visibleIf: (s) => s.cutting === 'self' && !s.mouseBites },
      { key: 'rimX', label: 'Frame left and right', type: 'range', min: 3, max: 20, step: 0.5, unit: 'mm' },
      { key: 'rimY', label: 'Frame top and bottom', type: 'range', min: 3, max: 20, step: 0.5, unit: 'mm' },
      {
        key: 'tabs',
        label: 'Tabs',
        type: 'select',
        options: [['half', 'Half the sides'], ['sides', 'One per side']],
        visibleIf: (s) => s.cutting !== 'self' || s.mouseBites,
      },
      { key: 'tabWidth', label: 'Tab width', type: 'range', min: 3, max: 12, step: 0.5, unit: 'mm', visibleIf: (s) => s.cutting !== 'self' || s.mouseBites },
      { key: 'biteCount', label: 'Holes per tab', type: 'range', min: 2, max: 12, step: 1, visibleIf: (s) => s.mouseBites },
      { key: 'biteDrill', label: 'Hole size', type: 'range', min: 0.5, max: 1.2, step: 0.05, unit: 'mm', visibleIf: (s) => s.mouseBites },
      { key: 'biteWeb', label: 'Board between holes', type: 'range', min: 0.2, max: 1, step: 0.05, unit: 'mm', visibleIf: (s) => s.mouseBites },
      { key: 'biteOffset', label: 'Bites away from piece', type: 'range', min: 0, max: 1.5, step: 0.1, unit: 'mm', visibleIf: (s) => s.mouseBites },
      { key: 'showCut', label: 'Show the router’s cut (preview only)', type: 'checkbox', visibleIf: (s) => s.cutting === 'self' },
      { key: 'pins', label: 'Pin holes in the corners', type: 'checkbox', visibleIf: (s) => s.cutting === 'self' },
      { key: 'pinDrill', label: 'Pin hole size', type: 'range', min: 1, max: 6, step: 0.1, unit: 'mm', visibleIf: (s) => s.cutting === 'self' && s.pins },
      { key: 'fiducials', label: 'Fiducials', type: 'checkbox' },
      { key: 'fidDiameter', label: 'Fiducial size', type: 'range', min: 0.5, max: 3, step: 0.1, unit: 'mm', visibleIf: (s) => s.fiducials },
      { key: 'fidOpening', label: 'Fiducial mask opening', type: 'range', min: 1, max: 6, step: 0.1, unit: 'mm', visibleIf: (s) => s.fiducials },
      {
        key: 'markCorners',
        label: 'Marks in',
        type: 'select',
        options: [['3', '3 corners'], ['4', '4 corners']],
        visibleIf: (s) => s.fiducials || (s.cutting === 'self' && s.pins),
      },
      { key: 'markInset', label: 'Marks from the edge', type: 'range', min: 1, max: 10, step: 0.1, unit: 'mm', visibleIf: (s) => s.fiducials || (s.cutting === 'self' && s.pins) },
      { key: 'fidStep', label: 'Fiducial beside pin hole', type: 'range', min: 2, max: 20, step: 0.5, unit: 'mm', visibleIf: (s) => s.fiducials && s.cutting === 'self' && s.pins },
      { key: 'sheetName', label: 'Sheet name on the frame', type: 'checkbox' },
      { type: 'note', visibleIf: (s) => s.cutting !== 'self', text: 'Each piece sits in its own frame window, held by tabs: one per side, or half the sides (a rectangle by two opposite sides, a triangle by its longest). Mouse bites: a row of unplated holes per tab, set off the piece so breaking can’t chip it; file the small nub flat. JLCPCB recommends a 1.6–2 mm milled gap, tabs of 5 mm or more, 5–8 holes of 0.6 mm with 0.3–0.4 mm of board between them.' },
      { type: 'note', visibleIf: (s) => s.cutting === 'self', text: 'The fab makes one plain rectangle (one design); you route the pieces out from the cut file (Gerber outline for PCB mills, DXF for routers). For an LPKF mill’s camera, 1.5 mm pin holes in 4 corners work as drilled fiducials. Cut FR4 with a router or waterjet, not a laser, and keep its dust out of your lungs.' },
      { type: 'note', visibleIf: (s) => s.cutting === 'self' && s.mouseBites, text: 'With mouse bites the fab drills them, and the cut lines stop at the tabs, so the pieces stay in the sheet until you snap them out. Set Router bit to your bit’s diameter: the gaps leave room for its round end. Without mouse bites the router cuts each piece free; pieces are then Space between pieces apart, at least the bit. The preview shows what the bit cuts away.' },
      { type: 'note', visibleIf: (s) => s.fiducials || (s.cutting === 'self' && s.pins), text: 'Marks sit on the frame, their centres “Marks from the edge” in from both sides; with 3 corners the top-left one keeps the sheet name. Fiducials are bare copper dots in mask openings, for a camera to line the sheet up.' },
    ],
  }],
  sheetOptions,
  () => {},
);
for (const input of $$('#sheet-controls input, #sheet-controls select')) {
  input.addEventListener('change', () => {
    scheduleSave();
    refreshBatchView();
  });
}

let batchView = 'panels';

function setBatchView(name) {
  batchView = name;
  for (const b of $$('#batch-view button')) b.classList.toggle('active', b.dataset.view === name);
  $('#batch-grid').hidden = name !== 'panels';
  $('#batch-sheets').hidden = name !== 'sheets';
  $('#sheet-controls').hidden = name !== 'sheets';
  $('#batch-summary').textContent = '';
  $('#batch-export').textContent = exportLabel();
  scheduleSave();
}
const exportLabel = () => (batchView === 'sheets' ? 'Export sheets (ZIP)' : 'Export all as 3D (ZIP)');

for (const b of $$('#batch-view button')) {
  b.addEventListener('click', () => {
    setBatchView(b.dataset.view);
    refreshBatchView();
  });
}

function refreshBatchView() {
  return batchView === 'sheets' ? refreshSheets() : refreshPreviews();
}

// Plans and builds the sheets for the current settings and counts, or returns the ones
// already made. Null if a newer call took over. Reports progress in the status line.
async function makeSheets(token) {
  const settings = currentSettings();
  const wanted = batch.panels.flatMap((panel) => [
    ...(panel.asIs ? [{ panel, flipped: false, need: panel.asIs }] : []),
    ...(panel.flipped ? [{ panel, flipped: true, need: panel.flipped }] : []),
  ]);
  const items = [];
  for (const [n, w] of wanted.entries()) {
    setStatus(`Making boards for the sheets… ${n + 1} of ${wanted.length}`, false);
    await pause();
    if (token !== batch.token) return null;
    // A mirrored copy is the as-is board turned over (identical art); otherwise the flipped piece
    // is generated from the mirrored image.
    const copy = w.flipped && sheetOptions.flipMode === 'mirror';
    const board = copy ? mirrorBoard(await panelBoard(w.panel, settings)) : await panelBoard(w.panel, settings, w.flipped);
    const boardKey = `${w.panel[w.flipped && !copy ? 'madeFlipped' : 'made'].key}${copy ? '/mirror' : ''}`;
    items.push({ ...w, key: `${w.panel.path}/${w.flipped}`, board, boardKey });
  }
  // A panel's flipped version is its as-is version's twin.
  for (const item of items) if (!item.flipped) item.twin = items.find((o) => o.flipped && o.panel === item.panel);
  const { labels: _labels, showCut: _showCut, ...layout } = sheetOptions; // labels and the cut only change the preview
  if (!cutBySelf()) Object.assign(layout, { spacing: null, bit: null, pins: null });
  else if (sheetOptions.mouseBites) Object.assign(layout, { gap: null, spacing: null });
  else Object.assign(layout, { gap: null, web: null, bit: null, tabs: null, biteOffset: null });
  const key = JSON.stringify([items.map((i) => [i.key, i.need, i.boardKey]), layout]);
  if (batch.sheets?.key === key) return batch.sheets;
  setStatus('Arranging pieces on sheets…', false);
  await pause();
  if (token !== batch.token) return null;
  const plan = planSheets(items, nestOptions());
  const sheets = [];
  for (const [s, { placements, width, height }] of plan.sheets.entries()) {
    setStatus(`Building sheet ${s + 1} of ${plan.sheets.length}…`, false);
    await pause();
    if (token !== batch.token) return null;
    // The name in the top-left corner of the frame (silkscreen); some want a blank frame.
    const label = sheetOptions.sheetName ? `${batch.name} sheet ${s + 1} of ${plan.sheets.length}` : '';
    const size = { width, height };
    const { gap, rimX, rimY, mouseBites, biteOffset, cutting, pins, fiducials, tabs, bit } = nestOptions();
    const board = buildSheet(placements, { ...size, gap, rimX, rimY, mouseBites, biteOffset, cutting, pins, fiducials, tabs, bit, bites: biteOptions(), marks: markOptions() }, label);
    sheets.push({ placements, ...size, board, use: sheetUse(placements, size) });
  }
  const options = { ...sheetOptions };
  const need = items.reduce((sum, i) => (plan.thin.includes(i) ? sum : sum + i.need), 0);
  batch.sheets = { key, sheets, options, unfit: plan.unfit, thin: plan.thin, pieces: plan.pieces, spare: plan.pieces * options.prints - need, wanted: need };
  return batch.sheets;
}

async function refreshSheets() {
  if (!batch) return;
  const token = ++batch.token;
  $('#batch-sheets').classList.add('busy');
  const out = await makeSheets(token).catch((err) => {
    console.error(err);
    setStatus(`Could not make the sheets: ${err.message}`, true);
    return null;
  });
  if (!out || token !== batch.token) return;
  $('#batch-sheets').classList.remove('busy');
  const layers = { ...view.layers, source: false, shape: false };
  const cards = [];
  for (const [s, sheet] of out.sheets.entries()) {
    const look = JSON.stringify([state.maskColor, state.finish, layers, sheetOptions.labels, sheetOptions.showCut]);
    if (sheet.url && sheet.look === look) {
      cards.push(sheet.card);
      continue;
    }
    setStatus(`Drawing sheet ${s + 1} of ${out.sheets.length}…`, false);
    await pause();
    if (token !== batch.token) return;
    const { board } = sheet;
    const k = Math.min(1800 / board.width, 1800 / board.height);
    // The router's cut shows as cut through (preview only; the sheet's files never have it).
    let svg = renderSVG(sheetOptions.showCut ? board : { ...board, milled: null }, { mode: 'real', layers, finish: state.finish, maskColor: state.maskColor, forExport: true, side: 'top', mirror: false, pixelSize: [Math.round(board.width * k), Math.round(board.height * k)] });
    if (sheetOptions.labels) svg = svg.replace(/<\/svg>\s*$/, `${pieceLabels(sheet.placements)}</svg>`);
    URL.revokeObjectURL(sheet.url);
    sheet.url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    sheet.look = look;
    sheet.card = sheetCard(sheet, s, out);
    cards.push(sheet.card);
  }
  $('#batch-sheets').replaceChildren(...cards);
  const { options } = out;
  const count = out.sheets.length;
  const summary = `${count} sheet${count === 1 ? '' : 's'} × ${options.prints} print${options.prints === 1 ? '' : 's'} · ${out.pieces} pieces on the sheets make ${out.pieces * options.prints} · you need ${out.wanted}, ${out.spare} spare`;
  $('#batch-summary').textContent = summary;
  const loose = out.sheets.flatMap((s) => s.board.loose).length;
  const problems = [
    out.unfit.length && `too big for this sheet: ${out.unfit.map(itemName).join(', ')}`,
    out.thin.length && `too thin to mill, left out: ${out.thin.map(itemName).join(', ')}`,
    loose && `${loose} piece${loose > 1 ? 's' : ''} without a tab`,
    ...new Set(out.sheets.flatMap((s) => s.board.markProblems ?? [])),
  ].filter(Boolean);
  setStatus(problems.length ? `⚠ ${problems.join(' · ')}` : `${summary}`, problems.length > 0);
}

const itemName = (item) => `${item.panel.id}${item.flipped ? ' flipped' : ''}`;

// Each piece's ID over its middle, flipped ones marked, for the preview only (never on the board).
function pieceLabels(placements) {
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  return placements
    .map(({ item, rot, x, y }) => {
      const [w, h] = rot % 180 ? [item.board.height, item.board.width] : [item.board.width, item.board.height];
      const text = item.flipped ? `${item.panel.id} ⇆` : item.panel.id;
      const size = Math.max(1.2, Math.min(3, (0.9 * w) / (0.62 * text.length), h * 0.4));
      return `<text x="${(x + w / 2).toFixed(2)}" y="${(y + h / 2).toFixed(2)}" font-size="${size.toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-family="system-ui, sans-serif" font-weight="600" fill="#fff" stroke="#000" stroke-width="${(size * 0.18).toFixed(2)}" paint-order="stroke">${esc(text)}</text>`;
    })
    .join('');
}

function sheetCard(sheet, s, out) {
  const card = document.createElement('div');
  card.className = 'sheet-card';
  const img = new Image();
  img.alt = `Sheet ${s + 1}`;
  img.src = sheet.url;
  img.title = 'Click for a bigger view';
  img.addEventListener('click', () => card.classList.toggle('wide'));
  const title = document.createElement('b');
  title.textContent = `Sheet ${s + 1} of ${out.sheets.length}`;
  const info = document.createElement('small');
  info.textContent = `${sheet.placements.length} pieces · ${Math.round(sheet.use * 100)} % of the sheet · ${sheet.width} × ${sheet.height} mm`;
  // The file a fab wants: only this sheet's Gerbers, at the top of the ZIP.
  const gerbers = document.createElement('button');
  gerbers.type = 'button';
  gerbers.className = 'btn small';
  gerbers.textContent = 'Gerber ZIP';
  gerbers.title = 'Ready to upload to JLCPCB, PCBWay…';
  gerbers.addEventListener('click', () => {
    const name = sheetFileName(s);
    download(`${name}-gerbers.zip`, zip(fabricationFiles(sheet.board, name)), 'application/zip');
    setStatus(`Downloaded ${name}-gerbers.zip · upload this file to the fab as it is`, false);
  });
  const head = document.createElement('div');
  head.className = 'sheet-head';
  head.append(title, gerbers);
  // An uncut sheet's cut lines, for the router: never part of what the fab gets.
  if (sheet.board.cuts) {
    const cut = document.createElement('button');
    cut.type = 'button';
    cut.className = 'btn small';
    cut.textContent = 'Cut file';
    cut.title = 'The pieces’ outlines as Gerber (PCB mills), DXF (CNC routers) and SVG, plus alignment marks';
    cut.addEventListener('click', () => {
      const name = sheetFileName(s);
      download(`${name}-cut.zip`, zip(cutFiles(sheet.board, name)), 'application/zip');
      setStatus(`Downloaded ${name}-cut.zip · for your router, not for the fab`, false);
    });
    head.append(cut);
  }
  card.append(img, head, info);
  return card;
}

const sheetFileName = (s) => `${slug(batch.name)}-sheet-${s + 1}`;

// The bundle holds ZIPs, which fabs can't read; this says what to upload.
const SHEETS_README = (count, prints, options) => `PCB Art sheets

${count} sheet${count === 1 ? '' : 's'}, each to be ordered ${prints} time${prints === 1 ? '' : 's'}.

To order a sheet, upload its *-sheet-N-gerbers.zip to the fab (JLCPCB, PCBWay...) as it is.
Don't upload this ZIP: it holds other ZIPs, and a fab looks for Gerber files at the top.

  *-gerbers.zip   Gerber + drill files of one sheet, ready to upload
  *-kicad.zip     the same sheet as a KiCad project, to edit or check
  *.svg           a drawing of the sheet
${options.cutting === 'self' ? `  *-cut.gm1       where to cut the pieces out, as a Gerber outline for PCB milling software
                  (also *-cut.dxf for CNC routers, *-cut.svg, and alignment marks; see *-cut-README.txt)
` : ''}  sheets.csv      every piece: which sheet, where, turned how, flipped or not

${options.cutting === 'self' ? `The sheets are NOT cut by the fab: each is one plain rectangle with the pieces' art on it,
which a fab counts as a single design. Cut the pieces out yourself from the -cut.gm1 (Gerber) or
-cut.dxf file. The DXF layers:
  CUT_INSIDE    cut-outs inside pieces: cut these first, while the piece is still held
  CUT_OUTSIDE   each piece's outer edge: put the tool outside the line${options.mouseBites ? `
  ROUTE         the same cut as the path of a ${options.bit} mm bit's centre: route on the line
  TABS          what holds each piece in the sheet: the cut lines stop there
  BITES         the mouse bites the fab drilled (${options.biteDrill} mm, in the -NPTH.drl file too)` : ''}
  SHEET         the board's edge
  PINS          ${options.pins ? `${options.pinDrill} mm unplated holes in ${options.markCorners} corners, to pin the sheet to the bed` : 'none on these sheets'}
  FIDUCIALS     ${options.fiducials ? 'the copper marks, for a camera' : 'none on these sheets'}
(Each sheet's -cut-README.txt lists the exact positions.)
Units are mm, origin at the sheet's bottom-left corner (DXF R12). ${options.mouseBites
  ? `Each piece hangs in the sheet by ${options.tabWidth} mm
tabs (${options.tabs === 'half' ? 'on half its sides' : 'one per side'}) with mouse bites; the cut lines stop at them, with room for a
${options.bit} mm bit's round end. Route, then bend the pieces out and file the nubs flat.`
  : `Pieces are ${Math.max(options.spacing, options.bit)} mm apart,
for a ${options.bit} mm bit (ROUTE is its centre).`} Copper stays 0.3 mm inside every cut line.
Use a router or waterjet, not a laser (FR4 chars and gives off toxic fumes), and wear a mask:
glass-fibre dust is bad for the lungs.
` : `Each piece sits in its own window of the frame and hangs from it by ${options.tabWidth} mm tabs (${options.tabs === 'half' ? 'on half its sides' : 'one per side'}).
The tabs have mouse bites: ${options.biteCount} unplated holes of ${options.biteDrill} mm (the -NPTH.drl file), set a little off
the piece so breaking can't chip its edge. Bend each tab to break it, then file the small nub
left on the piece flat.

Fabs often charge per separate design on a board, and count every piece that can be cut out
as one. Their engineers may also move mouse bites. Check the quote and review before you order.
`}${options.fiducials ? `
Fiducials: ${options.fidDiameter} mm bare copper dots in ${Math.max(options.fidOpening, options.fidDiameter)} mm mask openings on the frame, in ${options.markCorners}
corners ${options.markInset} mm from the edges, for machines that line the sheet up with a camera.
` : ''}`;

// One ZIP per sheet, ready to upload to a fab, its KiCad project and drawing, and a list of
// what went where. It's a separate download from the 3D ZIP: this one is for the fab.
async function exportSheets(job) {
  const token = ++batch.token;
  const out = await makeSheets(token);
  if (!out || job.cancelled) return setStatus('Export cancelled, nothing was downloaded', false);
  const files = {};
  const name = batch.name;
  for (const [s, { board }] of out.sheets.entries()) {
    setStatus(`Writing sheet ${s + 1} of ${out.sheets.length}…`, false);
    await pause();
    if (job.cancelled) return setStatus('Export cancelled, nothing was downloaded', false);
    const sheetName = sheetFileName(s);
    files[`${sheetName}-gerbers.zip`] = zip(fabricationFiles(board, sheetName));
    files[`${sheetName}-kicad.zip`] = zip(kicadFiles(board, sheetName));
    if (board.cuts) Object.assign(files, cutFiles(board, sheetName));
    files[`${sheetName}.svg`] = renderSVG(board, { mode: 'real', layers: { ...view.layers, source: false, shape: false }, finish: state.finish, maskColor: state.maskColor, forExport: true, side: 'top', mirror: false });
  }
  files['README.txt'] = SHEETS_README(out.sheets.length, out.options.prints, out.options);
  files['sheets.csv'] = sheetsCsv(out.sheets, out.options.prints);
  const result = zip(files);
  download(`${name}-sheets.zip`, result, 'application/zip');
  setStatus(`Exported ${name}-sheets.zip (${(result.length / 1e6).toFixed(1)} MB) · to order, upload each sheet's own Gerber ZIP (the button on its card, or the -gerbers.zip inside), not this file`, false);
}

// Turns every panel into a model with the settings as they were when it started. The
// download holds the input's files as they came, plus a model per image.
$('#batch-export').addEventListener('click', async () => {
  if (batch.job) {
    batch.job.cancelled = true;
    return;
  }
  if (batchView === 'sheets') {
    const job = (batch.job = { cancelled: false });
    $('#batch-export').textContent = 'Cancel';
    try {
      await exportSheets(job);
    } catch (err) {
      console.error(err);
      setStatus(`Export failed: ${err.message}`, true);
    } finally {
      batch.job = null;
      $('#batch-export').textContent = exportLabel();
    }
    return;
  }
  const job = (batch.job = { cancelled: false });
  batch.token++; // stops the previews
  const button = $('#batch-export');
  const bar = $('#batch-progress');
  const settings = currentSettings();
  const look = { finish: state.finish, maskColor: state.maskColor, parts: view.layers.parts };
  const { panels, entries, name } = batch;
  const models = new Map(), failed = [];
  bar.hidden = false;
  try {
    const { boardGLB } = await import('./export/glb.js');
    for (const [i, panel] of panels.entries()) {
      button.textContent = `Cancel (${i} of ${panels.length})`;
      bar.firstElementChild.style.width = `${(100 * i) / panels.length}%`;
      setStatus(`Making ${panel.id} (${i + 1} of ${panels.length})…`, false);
      await pause();
      if (job.cancelled) break;
      try {
        const board = await panelBoard(panel, settings);
        models.set(panel.path, new Uint8Array(await boardGLB(board, { ...look, name: panel.id })));
      } catch (err) {
        console.error(err);
        failed.push(`${panel.id} (${err.message})`);
      }
    }
    if (job.cancelled) setStatus('Export cancelled, nothing was downloaded', false);
    else {
      const out = zip(outputFiles(entries, models));
      download(`${name}-3d.zip`, out, 'application/zip');
      const message = `Exported ${name}-3d.zip · ${models.size} models with the original files · ${(out.length / 1e6).toFixed(1)} MB`;
      setStatus(failed.length ? `${message} · ⚠ no model for ${failed.join(', ')}` : message, failed.length > 0);
    }
  } catch (err) {
    console.error(err);
    setStatus(`Export failed: ${err.message}`, true);
  } finally {
    batch.job = null;
    bar.hidden = true;
    button.textContent = exportLabel();
  }
});

syncSideUi();
buildChips();
startSession();
