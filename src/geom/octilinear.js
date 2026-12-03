// Turning a smooth outline into PCB-style geometry: every edge at 0°, 45° or 90°.
import { simplifyClosedIndices } from './polyline.js';

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

export function simplifyPolygon(pts, tol) {
  const idx = simplifyClosedIndices(pts, tol);
  return idx.length >= 3 ? idx.map((i) => pts[i]) : null;
}

// Simplify, then replace each off-angle edge P→Q with a straight run plus a 45° run.
// The bend goes on whichever side the original curve bulged, so the result hugs it.
export function snapPolygon(pts, tol) {
  const idx = simplifyClosedIndices(pts, tol);
  if (idx.length < 3) return null;
  const n = pts.length;
  const out = [];
  for (let k = 0; k < idx.length; k++) {
    const i0 = idx[k], i1 = idx[(k + 1) % idx.length];
    const P = pts[i0], Q = pts[i1];
    out.push(P);
    const dx = Q[0] - P[0], dy = Q[1] - P[1];
    const ax = Math.abs(dx), ay = Math.abs(dy);
    const diag = Math.min(ax, ay), straight = Math.max(ax, ay) - diag;
    if (diag < 1e-9 || straight < 1e-9) continue; // already axis-aligned or 45°

    let bulge = 0;
    for (let j = (i0 + 1) % n; j !== i1; j = (j + 1) % n) {
      bulge += cross(dx, dy, pts[j][0] - P[0], pts[j][1] - P[1]);
    }
    const sx = Math.sign(dx), sy = Math.sign(dy);
    const S = ax > ay ? [P[0] + sx * straight, P[1]] : [P[0], P[1] + sy * straight];
    const D = [P[0] + sx * diag, P[1] + sy * diag];
    const sideS = cross(dx, dy, S[0] - P[0], S[1] - P[1]);
    if (bulge === 0) out.push(k % 2 ? S : D);
    else out.push(Math.sign(sideS) === Math.sign(bulge) ? S : D);
  }
  return out;
}

// An octilinear polygon inside a closed loop, routed the way a PCB designer would draw it:
// long runs in the nearest of the eight directions to the loop's own, a 45° turn where the
// loop bends past 30° from the run (curves become octagon-like, corners chamfered), and a
// short 45° jog to a parallel run where a run would leave the loop by more than `tol`. Each
// run lies on the loop's innermost point along it, so the result stays inside (the region is
// on the left of the loop when `left`). Snapping each edge on its own put a bend in every
// short edge of a curve, and curves came out as a fine sawtooth.
export function fitInside(pts, left, tol) {
  const P = resampleClosed(pts, Math.min(tol / 2, 0.1));
  const M = P.length;
  if (M < 4) return null;
  const want = left ? 1 : -1;
  const at = (i) => P[((i % M) + M) % M];
  const h = P.reduce((s, p, i) => s + Math.hypot(at(i + 1)[0] - p[0], at(i + 1)[1] - p[1]), 0) / M;
  // The loop's direction at each point, over a window: a tangent per point would turn at
  // every pixel step of the traced outline.
  const w = Math.max(1, Math.round(Math.max(tol, 0.3) / h));
  const angle = P.map((_, i) => Math.atan2(at(i + w)[1] - at(i - w)[1], at(i + w)[0] - at(i - w)[0]));
  const nearest = angle.map((a) => (((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8));
  const off = (a, d) => Math.abs(Math.atan2(Math.sin(a - (d * Math.PI) / 4), Math.cos(a - (d * Math.PI) / 4)));
  const frame = (d) => {
    const u = [Math.cos((d * Math.PI) / 4), Math.sin((d * Math.PI) / 4)];
    return { u, n: [-want * u[1], want * u[0]] }; // n points into the region
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

  // Start where the direction changes, so a run doesn't straddle the seam.
  let start = nearest.findIndex((d, i) => d !== nearest[(i + M - 1) % M]);
  if (start < 0) start = 0;
  const runs = [];
  let cur = null;
  for (let t = 0; t < M; t++) {
    const i = (start + t) % M, p = P[i];
    if (cur) {
      const g = dot(cur.n, p);
      if (Math.max(cur.gMax, g) - Math.min(cur.gMin, g) <= tol && off(angle[i], cur.d) <= Math.PI / 6) {
        cur.gMax = Math.max(cur.gMax, g);
        cur.gMin = Math.min(cur.gMin, g);
        cur.last = p;
        continue;
      }
    }
    const d = nearest[i], { u, n } = frame(d), g = dot(n, p);
    cur = { d, u, n, gMax: g, gMin: g, first: p, last: p };
    runs.push(cur);
  }
  if (runs.length < 2) return null;

  // Each run's line goes through its innermost point; corners are where lines meet.
  const on = (r, a) => [a * r.u[0] + r.gMax * r.n[0], a * r.u[1] + r.gMax * r.n[1]];
  const out = [];
  // Two points joined by a straight and a 45° run, bent inwards (a fallback).
  const join = (A, B) => {
    out.push(A);
    const dx = B[0] - A[0], dy = B[1] - A[1], ax = Math.abs(dx), ay = Math.abs(dy);
    const diag = Math.min(ax, ay), straight = Math.max(ax, ay) - diag;
    if (diag > 1e-9 && straight > 1e-9) {
      const sx = Math.sign(dx), sy = Math.sign(dy);
      const S = ax > ay ? [A[0] + sx * straight, A[1]] : [A[0], A[1] + sy * straight];
      const D = [A[0] + sx * diag, A[1] + sy * diag];
      out.push(Math.sign(cross(dx, dy, S[0] - A[0], S[1] - A[1])) === want ? S : D);
    }
    out.push(B);
  };
  for (let k = 0; k < runs.length; k++) {
    const A = runs[k], B = runs[(k + 1) % runs.length];
    const turn = (B.d - A.d + 8) % 8;
    if (turn === 0) {
      // A parallel run: a 45° jog, inwards before the break or outwards after it, so it
      // never leaves the loop.
      const dg = B.gMax - A.gMax, a = dot(A.u, B.first);
      if (Math.abs(dg) < 1e-9) continue;
      out.push(dg > 0 ? on(A, a - dg) : on(A, a), dg > 0 ? on(B, a) : on(B, a - dg));
    } else if (turn === 4) {
      // Back the other way (a spike): a cap across at the end of A.
      const V = on(A, dot(A.u, A.last));
      out.push(V, on(B, dot(B.u, V)));
    } else {
      const s = (B.gMax - A.gMax * dot(A.n, B.n)) / dot(B.n, A.u);
      const X = [A.gMax * A.n[0] + s * A.u[0], A.gMax * A.n[1] + s * A.u[1]];
      const brk = B.first;
      if (Math.hypot(X[0] - brk[0], X[1] - brk[1]) <= 2 * tol + 4 * h) out.push(X);
      else join(on(A, dot(A.u, A.last)), on(B, dot(B.u, B.first)));
    }
  }
  return out.length >= 3 ? out : null;
}

// Points every `step` (about) along a closed loop, its corners kept.
function resampleClosed(pts, step) {
  const out = [];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });
  return out;
}
