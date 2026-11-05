// Pixel-level helpers. Grayscale fields are Float32Array in [0, 1], row-major.

// Luminance, with transparent pixels treated as white background.
export function toGray({ data, width, height }) {
  const out = new Float32Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    const a = data[j + 3] / 255;
    const l = (0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2]) / 255;
    out[i] = a * l + (1 - a);
  }
  return out;
}

// The grey levels of the pixels you can see: transparent ones are not part of the picture,
// and counted as white they would pull the tone thresholds towards white.
export function opaquePixels(gray, alpha) {
  if (!alpha) return gray;
  return gray.filter((_, i) => alpha[i] >= 128);
}

// Three box-blur passes approximate a gaussian with sigma ≈ radius.
export function blur(src, w, h, radius) {
  const r = Math.round(radius);
  if (r <= 0) return src;
  const a = Float32Array.from(src);
  const b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    boxH(a, b, w, h, r);
    boxV(b, a, w, h, r);
  }
  return a;
}

function boxH(src, dst, w, h, r) {
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(Math.max(k, 0), w - 1)];
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * norm;
      acc += src[row + Math.min(x + r + 1, w - 1)] - src[row + Math.max(x - r, 0)];
    }
  }
}

function boxV(src, dst, w, h, r) {
  const norm = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[Math.min(Math.max(k, 0), h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * norm;
      acc += src[Math.min(y + r + 1, h - 1) * w + x] - src[Math.max(y - r, 0) * w + x];
    }
  }
}

// Otsu's method: the threshold that best separates the histogram into two classes.
export function otsu(gray) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, Math.round(gray[i] * 255)))]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = gray.length - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  return (thr + 0.5) / 255;
}

// Thresholds splitting the histogram into `n` tones plus a background: 1-D k-means
// with n + 1 clusters, cut halfway between neighbouring cluster centres.
export function toneThresholds(gray, n) {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, Math.round(gray[i] * 255)))]++;
  const k = n + 1;
  let centres = Array.from({ length: k }, (_, i) => ((i + 0.5) / k) * 255);
  for (let iter = 0; iter < 50; iter++) {
    const sum = new Float64Array(k), count = new Float64Array(k);
    for (let v = 0; v < 256; v++) {
      if (!hist[v]) continue;
      let best = 0;
      for (let c = 1; c < k; c++) if (Math.abs(v - centres[c]) < Math.abs(v - centres[best])) best = c;
      sum[best] += v * hist[v];
      count[best] += hist[v];
    }
    const next = centres.map((c, i) => (count[i] ? sum[i] / count[i] : c));
    if (next.every((c, i) => Math.abs(c - centres[i]) < 0.01)) break;
    centres = next;
  }
  centres.sort((a, b) => a - b);
  return centres.slice(0, n).map((c, i) => (c + centres[i + 1]) / 2 / 255);
}
