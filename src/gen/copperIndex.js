// Spatial index of one side's finished copper (tracks, vias, pads, zones). Vias go
// through the whole board, so a via placed by the other side's art must keep clearance
// from all of this copper; `fits` answers that.
import { pointInPolys } from '../geom/clip.js';
import { bbox } from '../geom/polyline.js';

const CELL = 2; // mm

export class CopperIndex {
  constructor() {
    this.items = [];
    this.cells = new Map();
  }

  add(item, box) {
    const k = this.items.push(item) - 1;
    for (let i = Math.floor(box[0] / CELL); i <= Math.floor(box[2] / CELL); i++) {
      for (let j = Math.floor(box[1] / CELL); j <= Math.floor(box[3] / CELL); j++) {
        const key = i * 1e6 + j;
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(k);
      }
    }
  }

  addTrack(t) {
    const n = t.pts.length;
    for (let i = 0; i < (t.closed ? n : n - 1); i++) {
      const a = t.pts[i], b = t.pts[(i + 1) % n], r = t.width / 2;
      this.add({ kind: 'seg', a, b, r }, [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r]);
    }
  }

  addCircle(x, y, r) {
    this.add({ kind: 'seg', a: [x, y], b: [x, y], r }, [x - r, y - r, x + r, y + r]);
  }

  addBox({ x, y, w, h }) {
    this.add({ kind: 'box', x, y, w, h }, [x - w / 2, y - h / 2, x + w / 2, y + h / 2]);
  }

  addZone(polys) {
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        this.add({ kind: 'seg', a, b, r: 0 }, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      }
    }
    const [x0, y0, x1, y1] = polys.map(bbox).reduce((p, q) => [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[2], q[2]), Math.max(p[3], q[3])]);
    this.add({ kind: 'area', polys }, [x0, y0, x1, y1]);
  }

  // True if a disc of radius r at (x, y) keeps `clearance` from all indexed copper.
  fits(x, y, r, clearance) {
    const need = r + clearance;
    const seen = new Set();
    for (let i = Math.floor((x - need) / CELL); i <= Math.floor((x + need) / CELL); i++) {
      for (let j = Math.floor((y - need) / CELL); j <= Math.floor((y + need) / CELL); j++) {
        for (const k of this.cells.get(i * 1e6 + j) ?? []) {
          if (seen.has(k)) continue;
          seen.add(k);
          const it = this.items[k];
          if (it.kind === 'area') {
            if (pointInPolys(x, y, it.polys)) return false;
          } else if (it.kind === 'box') {
            const d = Math.hypot(Math.max(Math.abs(x - it.x) - it.w / 2, 0), Math.max(Math.abs(y - it.y) - it.h / 2, 0));
            if (d < need) return false;
          } else if (pointSegDist(x, y, it.a, it.b) - it.r < need) {
            return false;
          }
        }
      }
    }
    return true;
  }
}

function pointSegDist(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
  return Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y);
}
