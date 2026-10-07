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
