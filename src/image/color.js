// Colours for the "by colour" tone mode. Pixels are matched to the picked colours in CIELAB,
// where distance follows what the eye sees: gold and teal of the same brightness, which a
// grey threshold can't tell apart, are far apart here.

export const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
export const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

const LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);

// sRGB (0…255) → CIELAB (D65).
export function rgbToLab(r, g, b) {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// The tone of every pixel: the nearest of `colors` (hex), or -1 when even that one is more
// than `tolerance` (CIELAB ΔE) away, or the pixel is transparent.
export function colorLabels({ data }, alpha, colors, tolerance) {
  const labs = colors.map((c) => rgbToLab(...hexToRgb(c)));
  const max2 = tolerance * tolerance;
  const out = new Int8Array(data.length / 4);
  const memo = new Map(); // images repeat colours a lot
  for (let i = 0; i < out.length; i++) {
    if (alpha && alpha[i] < 128) {
      out[i] = -1;
      continue;
    }
    const j = i * 4, key = (data[j] << 16) | (data[j + 1] << 8) | data[j + 2];
    let k = memo.get(key);
    if (k === undefined) {
      const lab = rgbToLab(data[j], data[j + 1], data[j + 2]);
      let best = -1, bestD = max2;
      labs.forEach((c, n) => {
        const d = dist2(lab, c);
        if (d <= bestD) [best, bestD] = [n, d];
      });
      memo.set(key, (k = best));
    }
    out[i] = k;
  }
  return out;
}

// What auto colours look at: the visible pixels of one or more rasters (as from rasterize),
// and, for opaque images, the colour around their border, which is taken to be background.
export function colorSamples(sources) {
  const parts = [];
  const border = new Map();
  let transparent = false;
  for (const { imageData: { data, width: w, height: h }, alpha } of sources) {
    transparent ||= !!alpha;
    const step = Math.max(1, Math.round((w * h) / 60000));
    const picked = [];
    for (let i = 0; i < w * h; i += step) if (!alpha || alpha[i] >= 128) picked.push(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    parts.push(picked);
    for (let i = 0; i < w * h; i++) {
      const x = i % w, y = (i / w) | 0;
      if (x && y && x < w - 1 && y < h - 1) continue;
      const key = ((data[i * 4] >> 3) << 10) | ((data[i * 4 + 1] >> 3) << 5) | (data[i * 4 + 2] >> 3);
      border.set(key, (border.get(key) ?? 0) + 1);
    }
  }
  const samples = Uint8Array.from(parts.flat());
  let background = null;
  if (!transparent && border.size) {
    const [key] = [...border].reduce((a, b) => (b[1] > a[1] ? b : a));
    background = [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4];
  }
  return { samples, background };
}

// The `count` main colours of `samples` (RGB triplets), darkest first, as hex. With a
// `background`, one more is found and the one nearest the background dropped: like the
// lightest band in brightness mode, it is the paper, not the picture. k-means in CIELAB over
// a histogram, started from the commonest colour and then the farthest well-used ones, so it
// is deterministic; each result is the commonest real colour of its cluster, not an average
// smeared by anti-aliased edges.
export function pickColors({ samples, background }, count) {
  const k = count + (background ? 1 : 0);
  const bins = new Map();
  for (let i = 0; i < samples.length; i += 3) {
    const key = ((samples[i] >> 3) << 10) | ((samples[i + 1] >> 3) << 5) | (samples[i + 2] >> 3);
    let b = bins.get(key);
    if (!b) bins.set(key, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n++;
    b.r += samples[i];
    b.g += samples[i + 1];
    b.b += samples[i + 2];
  }
  const items = [...bins.values()].map((b) => {
    const rgb = [b.r / b.n, b.g / b.n, b.b / b.n];
    return { n: b.n, rgb, lab: rgbToLab(...rgb.map(Math.round)) };
  });
  if (!items.length) return Array(count).fill('#808080');
  const centres = [items.reduce((a, b) => (b.n > a.n ? b : a)).lab];
  while (centres.length < Math.min(k, items.length)) {
    const far = items.reduce((a, b) => {
      const score = (it) => it.n * Math.min(...centres.map((c) => dist2(it.lab, c)));
      return score(b) > score(a) ? b : a;
    });
    centres.push(far.lab);
  }
  let member = new Int32Array(items.length);
  for (let iter = 0; iter < 30; iter++) {
    member = Int32Array.from(items, (it) => centres.reduce((best, c, m) => (dist2(it.lab, c) < dist2(it.lab, centres[best]) ? m : best), 0));
    let moved = 0;
    centres.forEach((c, m) => {
      let n = 0;
      const sum = [0, 0, 0];
      items.forEach((it, i) => {
        if (member[i] !== m) return;
        n += it.n;
        for (let a = 0; a < 3; a++) sum[a] += it.lab[a] * it.n;
      });
      if (!n) return;
      const next = sum.map((v) => v / n);
      moved = Math.max(moved, dist2(next, c));
      centres[m] = next;
    });
    if (moved < 0.01) break;
  }
  let clusters = centres.map((lab, m) => {
    const own = items.filter((_, i) => member[i] === m);
    const mode = own.length ? own.reduce((a, b) => (b.n > a.n ? b : a)) : { rgb: [128, 128, 128] };
    return { lab, rgb: mode.rgb };
  });
  if (background) {
    const bg = rgbToLab(...background);
    const drop = clusters.reduce((best, c, m) => (dist2(c.lab, bg) < dist2(clusters[best].lab, bg) ? m : best), 0);
    clusters = clusters.filter((_, m) => m !== drop);
  }
  clusters.sort((a, b) => a.lab[0] - b.lab[0]);
  const hex = clusters.map((c) => rgbToHex(c.rgb));
  while (hex.length < count) hex.push(hex[hex.length - 1] ?? '#808080');
  return hex;
}
