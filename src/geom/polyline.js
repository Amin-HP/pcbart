// Polyline helpers. Points are [x, y]; closed rings do not repeat the first point.

export function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

export function polylineLength(pts, closed) {
  let L = 0;
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    L += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return L;
}

// cum[i] = arc length at vertex i; cum[n] = total length (including the closing edge).
export function cumulativeClosed(pts) {
  const n = pts.length;
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return cum;
}

export function pointAtClosed(pts, cum, s) {
  const n = pts.length, L = cum[n];
  s = ((s % L) + L) % L;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  const a = pts[lo], b = pts[(lo + 1) % n];
  const seg = cum[lo + 1] - cum[lo];
  const t = seg > 0 ? (s - cum[lo]) / seg : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

// Open sub-path of a closed ring between arc lengths a < b (b may run past the seam once).
export function sliceClosed(pts, cum, a, b) {
  const n = pts.length, L = cum[n];
  const out = [pointAtClosed(pts, cum, a)];
  for (let lap = 0; lap < 2; lap++) {
    for (let i = 0; i < n; i++) {
      const s = cum[i] + lap * L;
      if (s > a && s < b) out.push(pts[i]);
    }
  }
  out.push(pointAtClosed(pts, cum, b));
  return out;
}

// Ramer–Douglas–Peucker on a closed ring; returns the indices of kept vertices.
export function simplifyClosedIndices(pts, tol) {
  const n = pts.length;
  if (n < 4) return pts.map((_, i) => i);
  let far = 0, best = -1;
  for (let i = 1; i < n; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > best) { best = d; far = i; }
  }
  const ext = pts.concat([pts[0]]);
  const keep = new Uint8Array(n + 1);
  keep[0] = keep[far] = keep[n] = 1;
  const stack = [[0, far], [far, n]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    let idx = -1, max = tol2;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(ext[i], ext[a], ext[b]);
      if (d > max) { max = d; idx = i; }
    }
    if (idx >= 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

function segDist2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + dx * t - p[0], y = a[1] + dy * t - p[1];
  return x * x + y * y;
}
