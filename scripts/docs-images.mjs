// Regenerates the pictures in docs/images/ that the README shows, from the real app: drives
// headless Chrome over the DevTools protocol against a running dev server.
//
//   npm run dev                       # in another terminal
//   npm run docs:images               # or: node scripts/docs-images.mjs [url] [only]
//
// `only` is a comma-separated list of shot names (see SHOTS at the end). Chrome is found at
// its usual macOS / Linux paths; set CHROME=/path/to/chrome to choose another. Needs Node 22+
// (global WebSocket).
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = process.argv[2] || 'http://localhost:5173/';
const ONLY = process.argv[3]?.split(',');
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'images');
const PORT = 9333 + Math.floor(Math.random() * 500);

const CHROMES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a minimal DevTools client ------------------------------------------------

async function launch() {
  const chrome = CHROMES.find((p) => existsSync(p));
  if (!chrome) throw new Error('Chrome not found; set CHROME=/path/to/chrome');
  const profile = mkdtempSync(join(tmpdir(), 'pcbart-shots-'));
  const proc = spawn(chrome, [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`, // a fresh profile: no saved session, so the default sample loads
    '--hide-scrollbars',
    '--use-angle=swiftshader', // WebGL for the 3D view
    '--enable-unsafe-swiftshader',
    '--window-size=1600,1000',
    'about:blank',
  ], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
    } catch { /* not up yet */ }
  }
  if (!target) throw new Error('Chrome did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, e) => { ws.onopen = r; ws.onerror = e; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      console.error('page error:', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    waiting.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const close = () => {
    ws.close();
    proc.kill();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, close };
}

function page(send) {
  // Runs an expression (or async function body) in the page and returns its value.
  const js = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expr, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js(expr)) return;
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const size = (width, height, scale = 2) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
  // WebP by default: GitHub shows it, and fine copper keeps its edges at a third of PNG's size.
  const shot = async (name, clip, format = 'webp') => {
    const { data } = await send('Page.captureScreenshot', { format, ...(format === 'webp' ? { quality: 90 } : {}), ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    writeFileSync(join(OUT, `${name}.${format}`), Buffer.from(data, 'base64'));
    console.log(`wrote docs/images/${name}.${format}`);
  };
  return { js, until, size, shot };
}

// ---- the app ------------------------------------------------------------------

// Waits until a board is generated and nothing is pending.
const boardReady = `(() => { const s = document.querySelector('#status')?.textContent || ''; return / mm · /.test(s) && !/Updating/.test(s); })()`;

async function openApp(p, send, width = 1440, height = 900) {
  await p.size(width, height);
  // The app keeps its session in IndexedDB; start every shot from the default sample.
  await send('Storage.clearDataForOrigin', { origin: new URL(URL_).origin, storageTypes: 'all' });
  await send('Page.navigate', { url: URL_ });
  await p.until(`document.readyState === 'complete'`, 'the page');
  await p.until(boardReady, 'the first board');
  await sleep(300);
}

const click = (sel) => `document.querySelector(${JSON.stringify(sel)}).click()`;

// Sets a visible sidebar control by its label (range, select or checkbox) as a user would.
const setControl = (label, value) => `(() => {
  const row = [...document.querySelectorAll('label.row')].find((r) => r.offsetParent && r.querySelector('span')?.textContent.trim() === ${JSON.stringify(label)});
  const el = row?.querySelector('input, select');
  if (!el) throw new Error('no control ' + ${JSON.stringify(label)});
  if (el.type === 'checkbox') el.checked = ${JSON.stringify(value)}; else el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', { bubbles: true }));
})()`;

// Picks a built-in sample on the image step (the side panel's sample menu).
const pickSample = (key) => `(() => {
  const sel = document.querySelector('#side-panels select');
  sel.value = ${JSON.stringify(key)};
  sel.dispatchEvent(new Event('change', { bubbles: true }));
})()`;

// ---- boards made in the page --------------------------------------------------------

// Runs in the page (served by Vite, so the app's own modules import from /src). Builds a
// board per tile with the app's defaults plus the tile's params, auto thresholds as the app
// finds them, and lays the realistic renders out as captioned tiles. Tiles take either a
// built-in `sample` or `draw`, the source of a function drawing on a 2D canvas context.
const BOARDS_PAGE = String.raw`async (spec) => {
  const [{ generate }, { DEFAULTS, SIDE_KEYS, STYLES }, { renderSVG }, { rasterize }, { toGray, opaquePixels, toneThresholds }, { SAMPLES }] =
    await Promise.all(['/src/gen/generate.js', '/src/params.js', '/src/render/svg2d.js', '/src/image/load.js', '/src/image/raster.js', '/src/samples.js'].map((m) => import(m)));
  const pick = (o, keep) => Object.fromEntries(Object.entries(o).filter(([k]) => SIDE_KEYS.includes(k) === keep));
  const label = Object.fromEntries(STYLES);
  const picture = (t) => {
    if (t.sample) return SAMPLES[t.sample].make();
    const c = document.createElement('canvas');
    c.width = t.w ?? 400;
    c.height = t.h ?? 400;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    new Function('ctx', 'w', 'h', t.draw)(ctx, c.width, c.height);
    return c;
  };
  const tiles = [];
  for (const t of spec.tiles) {
    const img = picture(t);
    const p = { ...DEFAULTS, ...(t.sample ? SAMPLES[t.sample].params : {}), ...spec.params, ...t.params };
    const source = rasterize(img, p.workRes);
    if (p.autoThresholds && p.toneMode !== 'color') {
      toneThresholds(opaquePixels(toGray(source.imageData), source.alpha), p.tones).forEach((v, i) => { p['t' + (i + 1)] = Math.round(v * 100) / 100; });
    }
    const { board } = generate({ top: source }, pick(p, false), { top: pick(p, true), bottom: pick(DEFAULTS, true) }, {});
    const px = [1200, Math.round(1200 * board.height / board.width)];
    // As an <img>: SVGs inline in one page would share their mask and clip ids.
    const svg = '<img src="data:image/svg+xml;charset=utf-8,' + encodeURIComponent(renderSVG(board, { mode: t.mode ?? 'real', layers: { source: false, shape: false }, finish: p.finish, maskColor: p.maskColor, forExport: true, side: 'top', mirror: false, pixelSize: px })) + '">';
    tiles.push({ svg, img: img.toDataURL(), after: t.after, caption: t.caption ?? label[p.style1] ?? '', sub: t.sub ?? '' });
  }
  const css = '*{box-sizing:border-box;margin:0}body{background:#0b0b0b;color:#e8e8e8;font:15px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Helvetica,Arial,sans-serif;padding:' + (spec.pad ?? 28) + 'px;width:' + spec.width + 'px}' +
    '.grid{display:grid;grid-template-columns:repeat(' + spec.cols + ',1fr);gap:' + (spec.gap ?? 20) + 'px}' +
    '.tile{background:#151515;border:1px solid #242424;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}' +
    '.art{display:flex;gap:10px;align-items:center}.art>*{flex:1;min-width:0}' +
    '.art img{width:100%;height:auto;border-radius:6px;display:block}.arrow{flex:0 0 auto;color:#777;font-size:22px}' +
    'b{font-weight:600;font-size:15px}small{display:block;color:#8d8d8d;font-size:12.5px;margin-top:2px}' +
    'h1{font-size:22px;font-weight:650;margin-bottom:4px}p.lead{color:#9a9a9a;margin-bottom:18px}' + (spec.css ?? '');
  document.head.innerHTML = '<style>' + css + '</style>';
  document.body.innerHTML = (spec.title ? '<h1>' + spec.title + '</h1><p class="lead">' + (spec.lead ?? '') + '</p>' : '') +
    '<div class="grid">' + tiles.map((t) => '<div class="tile"><div class="art">' +
      (spec.withSource ? '<img src="' + t.img + '"><span class="arrow">→</span>' : '') + t.svg +
      (t.after ? '<span class="arrow">→</span><img class="after" src="' + t.after + '">' : '') + '</div>' +
      (t.caption ? '<div><b>' + t.caption + '</b><small>' + t.sub + '</small></div>' : '') + '</div>').join('') + '</div>';
  await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { width: document.body.scrollWidth, height: document.body.scrollHeight };
}`;

async function boardsShot(p, send, name, spec) {
  await p.size(spec.width, 800, spec.scale);
  // Any file of the dev server that isn't the app: same origin for the /src imports, and
  // the app doesn't start underneath what we draw.
  await send('Page.navigate', { url: new URL('src/board/model.md', URL_).href });
  await p.until(`document.readyState === 'complete'`, 'the page');
  const box = await p.js(`(${BOARDS_PAGE})(${JSON.stringify(spec)})`);
  await p.size(spec.width, box.height, spec.scale);
  await sleep(300);
  await p.shot(name, { x: 0, y: 0, width: spec.width, height: box.height }, spec.format);
}

// A grey sphere lit from the top left on white, with a bite out of it: shading for the
// textures to follow, and a concave edge for rings and outlines to wrap around.
const SPHERE = `
  const g = ctx.createRadialGradient(w * 0.36, h * 0.34, w * 0.02, w * 0.5, h * 0.5, w * 0.46);
  g.addColorStop(0, '#9c9c9c');
  g.addColorStop(0.55, '#3a3a3a');
  g.addColorStop(1, '#050505');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, w * 0.45, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(w * 0.86, h * 0.2, w * 0.2, 0, Math.PI * 2);
  ctx.fill();`;

// ---- shots ----------------------------------------------------------------------

const TEXTURES = [
  ['traces', 'copper + mask opening, wider where darker'],
  ['traces-masked', 'copper under the mask, wider where darker'],
  ['maze', 'branching copper, vias at dead ends'],
  ['grid', 'crosshatched copper, one net'],
  ['pour', 'solid exposed copper'],
  ['pour-masked', 'solid copper under the mask'],
  ['pour-vias', 'exposed copper, holes denser where darker'],
  ['pour-via-field', 'exposed copper, an even field of holes'],
  ['via-density', 'vias, denser where darker'],
  ['via-field', 'an even grid of vias'],
  ['via-rings', 'rows of vias along the outline'],
  ['bare', 'mask opening, no copper: the board shows'],
  ['silk-hatch', 'silkscreen lines, thicker where darker'],
  ['silk-crosshatch', 'more line directions where darker'],
  ['silk-dots', 'halftone: bigger dots where darker'],
  ['silk-stipple', 'more dots where darker'],
  ['silk-iso', 'lines of equal brightness'],
  ['silk-contour', 'rings along the outline'],
];

const SHOTS = {
  async hero({ p, send }) {
    // The cat in the app's 3D view, framed tight: a stage about the board's shape.
    await openApp(p, send, 1180, 760);
    await p.js(pickSample('cat'));
    await p.until(`/Alex/.test(document.querySelector('#project-name').textContent)`, 'the cat sample');
    await p.until(boardReady, 'the cat board');
    await p.js(click('[data-step=board]'));
    await p.js(setControl('Solder mask', 'black'));
    await p.js(click('[data-tab="3d"]'));
    await p.until(`!!document.querySelector('#viewer3d canvas')`, 'the 3D view');
    await sleep(5000);
    // Overlays off, and the empty floor round the board cropped away.
    await p.js(`document.querySelectorAll('.stage-action, .drop-hint').forEach((e) => (e.style.display = 'none'))`);
    const r = await p.js(`(() => { const b = document.querySelector('#viewer3d').getBoundingClientRect(); return { x: b.x + b.width * 0.07, y: b.y + b.height * 0.17, width: b.width * 0.86, height: b.height * 0.72 }; })()`);
    const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } });
    await boardsShot(p, send, 'hero', {
      width: 1800,
      cols: 1,
      pad: 0,
      css: '.tile{background:#0b0b0b;border:0;padding:24px 28px}.art{gap:22px}.art>img:first-child{flex:0.8}.art>img.after{flex:1.35;border-radius:12px}',
      withSource: true,
      tiles: [{ sample: 'cat', params: { maskColor: 'black' }, caption: '', after: `data:image/png;base64,${data}` }],
    });
  },
  // GitHub's social preview (Settings → Social preview) and the page's og:image: 1280 × 640 PNG.
  async social({ p, send }) {
    await boardsShot(p, send, 'social', {
      width: 1280,
      scale: 1,
      format: 'png',
      cols: 1,
      pad: 56,
      title: 'PCB Art',
      lead: 'Turn any image into circuit-board artwork you can manufacture.<span class="tags">Gerber · KiCad · 3D model · fab-ready sheets</span>',
      css: 'body{height:640px;display:grid;grid-template-columns:440px 1fr;grid-template-rows:1fr auto auto 1fr;column-gap:48px}' +
        'h1{grid-column:1;grid-row:2;font-size:64px;letter-spacing:-1.5px;margin:0}' +
        'p.lead{grid-column:1;grid-row:3;font-size:25px;line-height:1.3;color:#cfcfcf;margin:14px 0 0}' +
        '.tags{display:block;margin-top:22px;font-size:17px;color:#8a8a8a}' +
        '.grid{grid-column:2;grid-row:1/5;align-self:center}.tile{background:none;border:0;padding:0}',
      tiles: [{ sample: 'cat', params: { maskColor: 'black' }, caption: '' }],
    });
  },
  async sheets({ p, send }) {
    // A batch of transparent panels, made in the page and opened like a user's ZIP.
    await openApp(p, send, 1280, 860);
    const b64 = await p.js(`(async () => {
      const { zip } = await import('/src/export/zip.js');
      const shapes = {
        'kite.png': [[0.5, 0], [1, 0.42], [0.5, 1], [0, 0.42]],
        'tri.png': [[0, 1], [0.5, 0.05], [1, 1]],
        'hex.png': [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
        'wing.png': [[0, 0], [1, 0.3], [1, 1], [0.35, 0.75]],
        'arch.png': null,
      };
      const files = {};
      for (const [name, pts] of Object.entries(shapes)) {
        const c = document.createElement('canvas');
        c.width = c.height = 400;
        const ctx = c.getContext('2d');
        ctx.beginPath();
        if (pts) pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x * 400, y * 400));
        else { ctx.moveTo(0, 400); ctx.lineTo(0, 200); ctx.arc(200, 200, 200, Math.PI, 0); ctx.lineTo(400, 400); }
        ctx.closePath();
        const g = ctx.createRadialGradient(140, 120, 10, 200, 200, 300);
        g.addColorStop(0, '#d8d8d8');
        g.addColorStop(0.5, '#5a5a5a');
        g.addColorStop(1, '#0a0a0a');
        ctx.fillStyle = g;
        ctx.fill();
        files[name] = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
      }
      files['parts.csv'] = 'id,file,width cm,print as is,print flipped\\nK1,kite.png,4.5,2,2\\nT1,tri.png,4,2,2\\nH1,hex.png,3.5,3,0\\nW1,wing.png,4.5,2,2\\nA1,arch.png,3.5,2,0\\n';
      const bytes = zip(files);
      let bin = '';
      for (const x of bytes) bin += String.fromCharCode(x);
      return btoa(bin);
    })()`);
    const dir = mkdtempSync(join(tmpdir(), 'pcbart-batch-'));
    const file = join(dir, 'panels.zip');
    writeFileSync(file, Buffer.from(b64, 'base64'));
    await p.js(click('[data-step=batch]'));
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#batch-file' });
    await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await p.until(`document.querySelectorAll('#batch-grid > *').length >= 5`, 'the batch panels');
    await sleep(3000);
    await p.js(click('[data-view=sheets]'));
    await p.until(`!!document.querySelector('#batch-sheets svg, #batch-sheets img')`, 'the sheets');
    await sleep(3000);
    const r = await p.js(`(() => { const b = document.querySelector('#batch-sheets').firstElementChild.getBoundingClientRect(); return { x: b.x - 10, y: b.y - 10, width: b.width + 20, height: b.height + 20 }; })()`);
    await p.shot('sheets', r);
    rmSync(dir, { recursive: true, force: true });
  },
  async textures({ p, send }) {
    await boardsShot(p, send, 'textures', {
      width: 1800,
      cols: 6,
      params: { tones: 1, autoThresholds: false, t1: 0.75, parts: false, artWidth: 30, margin: 2, label: '', wMin1: 0.2, wMax1: 0.6 },
      tiles: TEXTURES.map(([style, sub]) => ({ draw: SPHERE, params: { style1: style }, sub })),
    });
  },
  async examples({ p, send }) {
    await boardsShot(p, send, 'examples', {
      width: 1800,
      cols: 2,
      withSource: true,
      tiles: [
        { sample: 'cat', params: { maskColor: 'black' }, caption: 'Alex', sub: 'exposed gold traces + traces under the mask, wrapped around the parts' },
        { sample: 'text', params: { maskColor: 'green' }, caption: 'Gradient text', sub: 'traces thicker where darker + silkscreen halftone dots' },
        { sample: 'sunset', params: { maskColor: 'purple' }, caption: 'Sunset', sub: 'traces, via density and silkscreen hatch, one texture per tone' },
        { sample: 'orbs', caption: 'Colour orbs', sub: 'traces + silkscreen stipple; the default sample' },
      ],
    });
  },
  async 'app-image'({ p, send }) {
    await openApp(p, send);
    await p.shot('app-image');
  },
  async 'app-board'({ p, send }) {
    await openApp(p, send);
    await p.js(click('[data-step=board]'));
    await p.until(boardReady, 'the board');
    await sleep(800);
    await p.shot('app-board');
  },
  async 'app-3d'({ p, send }) {
    await openApp(p, send);
    await p.js(click('[data-step=board]'));
    await p.js(click('[data-tab="3d"]'));
    await p.until(`!!document.querySelector('#viewer3d canvas')`, 'the 3D view');
    await sleep(4000);
    await p.shot('app-3d');
  },
};

mkdirSync(OUT, { recursive: true });
const { send, close } = await launch();
try {
  await send('Page.enable');
  await send('Runtime.enable');
  const p = page(send);
  for (const [name, fn] of Object.entries(SHOTS)) {
    if (ONLY && !ONLY.includes(name)) continue;
    await fn({ p, send });
  }
} finally {
  close();
}
