// Analog shading: how dark a point is inside its tone, and turning that into line widths.
// Textures use it so darker parts of the image get thicker traces, bigger or denser dots,
// more hatch directions, and so on.
import { cumulativeClosed, pointAtClosed, sliceClosed } from '../geom/polyline.js';

// 0 at the light end of the tone's band … 1 at its dark end. The dark end is the
// image's darkest grey (not pure black), so a flat black shape reaches 1.
export function shadeOf(sideData, tone) {
  const dark = Math.max(tone.low, Math.min(sideData.darkest, tone.threshold - 0.02));
  const span = Math.max(0.02, tone.threshold - dark);
  return (x, y) => Math.max(0, Math.min(1, (tone.threshold - sideData.sample(x, y)) / span));
}

// A width between wMin and wMax for shade s, in steps of `step` mm (fabs and KiCad like
// round numbers, and fewer distinct widths means fewer pieces).
export function quantizeWidth(s, wMin, wMax, step = 0.05) {
  if (wMax <= wMin) return wMin;
  const w = wMin + (wMax - wMin) * s;
  return Math.min(wMax, Math.max(wMin, wMin + Math.round((w - wMin) / step) * step));
}

// Cuts a polyline into consecutive pieces whose width follows widthAt(x, y): every
// `step` mm gets a width, runs shorter than `minRun` take their longer neighbour's width
// (so widths don't flicker), and each run becomes a piece. Pieces share their end points.
// Width 0 means "no line here"; those runs are left out. Returns [{ pts, width, closed }];
// a line of one width comes back unchanged.
export function splitByWidth(pts, closed, widthAt, { step = 0.25, minRun = 1 } = {}) {
  const cum = closed ? cumulativeClosed(pts) : cumulativeOpen(pts);
  const L = cum[cum.length - 1];
  if (!(L > 0)) return [];
  const at = (s) => (closed ? pointAtClosed(pts, cum, s) : pointAtOpen(pts, cum, s));
  const n = Math.max(1, Math.round(L / step)), dL = L / n;
  const w = Array.from({ length: n }, (_, k) => widthAt(...at((k + 0.5) * dL)));

  // Runs of equal width over interval indices; on a closed ring the last run may wrap
  // past n into the first.
  const group = () => {
    const runs = [];
    for (let k = 0; k < n; k++) {
      const last = runs[runs.length - 1];
      if (last && last.width === w[k]) last.to = k + 1;
      else runs.push({ from: k, to: k + 1, width: w[k] });
    }
    if (closed && runs.length > 1 && runs[0].width === runs[runs.length - 1].width) {
      const first = runs.shift();
      runs[runs.length - 1].to = n + first.to;
    }
    return runs;
  };
  let runs = group();
  const minK = Math.max(1, Math.round(minRun / dL));
  for (let guard = 0; guard < n && runs.length > 1; guard++) {
    let i = -1;
    runs.forEach((r, j) => {
      if (r.to - r.from < minK && (i < 0 || r.to - r.from < runs[i].to - runs[i].from)) i = j;
    });
    if (i < 0) break;
    const m = runs.length;
    const prev = closed || i > 0 ? runs[(i - 1 + m) % m] : null;
    const next = closed || i < m - 1 ? runs[(i + 1) % m] : null;
    const into = !next || (prev && prev.to - prev.from >= next.to - next.from) ? prev : next;
    for (let k = runs[i].from; k < runs[i].to; k++) w[k % n] = into.width;
    runs = group();
  }

  if (runs.length === 1) return runs[0].width > 0 ? [{ pts, width: runs[0].width, closed }] : [];
  const out = [];
  for (const r of runs) {
    if (r.width <= 0) continue;
    const a = r.from * dL, b = r.to === n ? L : r.to * dL;
    out.push({ pts: closed ? sliceClosed(pts, cum, a, b) : sliceOpen(pts, cum, a, b, L), width: r.width, closed: false });
  }
  return out;
}

function cumulativeOpen(pts) {
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return cum;
}

function pointAtOpen(pts, cum, s) {
  const n = pts.length;
  s = Math.max(0, Math.min(cum[n - 1], s));
  let lo = 0, hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = pts[lo], b = pts[lo + 1];
  const seg = cum[lo + 1] - cum[lo];
  const t = seg > 0 ? (s - cum[lo]) / seg : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

// The ends of the whole line are its own points exactly (they may sit on a via).
function sliceOpen(pts, cum, a, b, L) {
  const out = [a <= 0 ? pts[0] : pointAtOpen(pts, cum, a)];
  for (let i = 0; i < pts.length; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(b >= L ? pts[pts.length - 1] : pointAtOpen(pts, cum, b));
  return out;
}
