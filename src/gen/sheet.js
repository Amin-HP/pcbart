// Sheets: many finished boards laid out on one manufacturable board. A sheet prints several
// times, so a piece needed `need` times goes on ceil(need / prints) times. Pieces are nested by
// their real shape on a grid (a triangle's empty half is free for the next piece), turning
// in 90° steps because the art may not be mirrored or stretched. Every piece sits in its own
// window of the frame (milled gap, frame web, milled gap between pieces) and hangs from it by one
// tab per side, perforated with mouse bites so it snaps out cleanly; everything else around it is
// milled away. The bites sit a little off the piece, so breaking can't chip it: the nub left
// on the piece is filed flat.
//
// Or the fab doesn't cut at all (`cutting: 'self'`): the sheet is one plain rectangle with the
// pieces' art, which a fab counts as a single design, and `cuts` holds the pieces' outlines for a
// router or waterjet elsewhere. Pieces are then just `spacing` apart (at least the bit's width).
import { toClip, fromClip, union, difference, offset, area, islands, pointInPolys } from '../geom/clip.js';
import { simplifyClosedIndices } from '../geom/polyline.js';
import { assignNets } from '../board/nets.js';
import { repairClearance } from './repair.js';
import { EDGE_CLEARANCE, DEFAULTS } from '../params.js';

const ROTATIONS = [0, 90, 180, 270];
// Tabs and mouse bites as JLCPCB asks for them (panelization guide, help centre, Dec 2026):
// tabs with mouse bites at least 5 mm wide, sets of 5–8 holes of 0.6 mm with 0.3–0.4 mm of board
// between them, a set every 50–60 mm of edge, holes reaching about a third into the board so the
// break is flush with the edge. Here they sit `biteOffset` outside the piece instead (JLCPCB's other
// position is the middle of the gap), so the break leaves a nub to file off rather than a chipped
// edge.
const TAB_WIDTH = 5;
const NARROW_TAB = 1.5; // last resort for a piece with no room for a full tab
const MAX_TAB = 10; // longest tab, mm
const TAB_EVERY = 55; // a side longer than this gets one more tab per 55 mm
const MIN_SIDE = TAB_WIDTH + 2; // shorter sides (with their corners) get no tab of their own
const CORNER = (30 * Math.PI) / 180; // a sharper turn of the outline ends a side
export const BITE = { drill: 0.6, pitch: 0.95, count: 5 };
const MIN_FRAME = 1.2; // thinner frame slivers are milled away: they would snap off (webs between pieces are at least 1.5)
const MIN_PIECE = 2; // narrower pieces can't be milled or held by a tab
// Corner marks on the rim. Fiducials (JLCPCB's assembly marks): a bare copper dot (1 mm) in a
// mask opening (2 mm), at three corners by default (three, so a camera can tell which way the
// sheet lies; four for an LPKF mill, whose guides ask for four). Pin holes, for lining an uncut
// sheet up on a router bed (3 mm; 1.5 mm is what LPKF's camera takes as a drilled fiducial), take
// those corners and the fiducials move along the rail beside them. Centres sit `inset` from the
// sheet's edges. Sizes and places are settings (`MARKS` are the defaults).
export const MARKS = { corners: 3, inset: 2.5, pinDrill: 3, fidDiameter: 1, fidOpening: 2, fidStep: 5 };
const PIN_EDGE = 0.5; // board left between a pin hole and an edge

// Turns a board-coordinate point clockwise on screen (Y down) and moves it.
function placer({ width: W, height: H }, rot, x, y) {
  switch (rot) {
    case 90: return ([px, py]) => [x + H - py, y + px];
    case 180: return ([px, py]) => [x + W - px, y + H - py];
    case 270: return ([px, py]) => [x + py, y + W - px];
    default: return ([px, py]) => [x + px, y + py];
  }
}

// A placement's outline (planSheets' { item, rot, x, y }) on the sheet.
export const placedOutline = ({ item, rot, x, y }) => item.board.outline.map((poly) => poly.map(placer(item.board, rot, x, y)));

const turned = (board, rot) => (rot % 180 ? [board.height, board.width] : [board.width, board.height]);

// ---- nesting -----------------------------------------------------------------------

// Grid cells a group of boards covers: rows of [first, last] column runs, relative to the
// group's top-left corner. `parts` = [{ item, rot, dx, dy }]: each board turned by `rot` with
// its top-left corner at (dx, dy). A cell is taken if its square touches a board grown by
// `grow`, so boards in separate cells are at least 2 × grow apart.
function footprint(parts, grow, cell) {
  const outlines = parts.flatMap(({ item, rot, dx, dy }) => {
    const place = placer(item.board, rot, dx, dy);
    return islands(item.board.outline).map((i) => i.outer.map(place));
  });
  const outer = fromClip(offset(toClip(outlines), grow + cell * Math.SQRT1_2, 'round'));
  const ys = outer.flat().map((q) => q[1]);
  const r0 = Math.floor(Math.min(...ys) / cell), r1 = Math.ceil(Math.max(...ys) / cell);
  const rows = [];
  let c0 = Infinity, c1 = -Infinity;
  for (let r = r0; r <= r1; r++) {
    const y = (r + 0.5) * cell;
    const xs = [];
    for (const poly of outer) {
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xa, ya] = poly[i], [xb, yb] = poly[j];
        if (ya > y !== yb > y) xs.push(xa + ((y - ya) * (xb - xa)) / (yb - ya));
      }
    }
    xs.sort((a, b) => a - b);
    const runs = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const first = Math.round(xs[i] / cell - 0.5), last = Math.round(xs[i + 1] / cell - 0.5);
      if (last >= first) runs.push([first, last]);
    }
    if (runs.length) {
      rows.push({ r, runs });
      c0 = Math.min(c0, runs[0][0]);
      c1 = Math.max(c1, runs[runs.length - 1][1]);
    }
  }
  return { parts, rows, c0, c1, r0: rows[0].r, r1: rows[rows.length - 1].r };
}

// The ways a unit can lie: one board in four turns, or a board beside its mirror twin. A twin
// turned the other way (360° − rot) is the exact mirror image of its board, so the pair reads
// as an open book; the twin goes on either side, since the edge they share may be either.
function layouts(unit, space) {
  const [a, b] = unit;
  return ROTATIONS.flatMap((rot) => {
    if (!b) return [[{ item: a, rot, dx: 0, dy: 0 }]];
    const back = (360 - rot) % 360;
    const wa = turned(a.board, rot)[0], wb = turned(b.board, back)[0];
    return [
      [{ item: a, rot, dx: 0, dy: 0 }, { item: b, rot: back, dx: wa + space, dy: 0 }],
      [{ item: b, rot: back, dx: 0, dy: 0 }, { item: a, rot, dx: wb + space, dy: 0 }],
    ];
  });
}

// Whether score list a comes before b (first differing entry is smaller).
function before(a, b) {
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] < b[k];
  return false;
}

class Occupancy {
  constructor(nx, ny) {
    this.nx = nx;
    this.ny = ny;
    this.sums = Array.from({ length: ny }, () => new Int32Array(nx + 1)); // taken cells left of each column
    this.placements = [];
    this.right = this.bottom = 0; // the last column and row in use
  }

  free(fp, i, j) {
    for (const { r, runs } of fp.rows) {
      const row = this.sums[r + j];
      for (const [a, b] of runs) if (row[b + i + 1] !== row[a + i]) return false;
    }
    return true;
  }

  // The first spot from the top, scanning each row from the left.
  firstFit(fp) {
    for (let j = -fp.r0; j + fp.r1 < this.ny; j++) {
      for (let i = -fp.c0; i + fp.c1 < this.nx; i++) if (this.free(fp, i, j)) return { i, j };
    }
    return null;
  }

  take(fp, i, j) {
    for (const { r, runs } of fp.rows) {
      const row = this.sums[r + j];
      const add = new Int32Array(this.nx + 1);
      for (const [a, b] of runs) {
        for (let c = a + i; c <= b + i; c++) add[c + 1] = 1;
      }
      let taken = 0, before = 0;
      for (let c = 0; c < this.nx; c++) {
        const was = row[c + 1] - before;
        before = row[c + 1];
        taken += was || add[c + 1];
        row[c + 1] = taken;
      }
    }
  }
}

// items: [{ key, board, need, twin? }], options: { width, height, gap, web, rim, prints, trim,
// pairs } in mm. → { sheets: [{ placements: [{ item, rot, x, y }], width, height }], unfit, thin,
// pieces }. Pieces are at least `2 gap + web` apart (a frame web between two milled gaps), and
// `rim + gap` from the sheet's edge, which leaves the frame `rim` wide. `trim` cuts each sheet
// down to its pieces. With `pairs`, an item and its
// `twin` (its flipped version) are placed together as mirror images as often as both need.
// `unfit` lists items too big for the sheet, `thin` those too narrow for a fab to mill.
export function planSheets(allItems, { width, height, gap, web = 0, rim, prints, trim = false, pairs = false }) {
  const tooThin = (item) => Math.min(item.board.width, item.board.height) < MIN_PIECE;
  const thin = allItems.filter(tooThin);
  const items = allItems.filter((item) => !tooThin(item));
  const cell = Math.max(0.5, Math.max(width, height) / 400);
  const space = 2 * gap + web;
  const grow = space / 2;
  const inset = rim + gap - grow; // the grid starts here: boards may grow into the milled gap
  const nx = Math.floor((width - 2 * inset) / cell), ny = Math.floor((height - 2 * inset) / cell);
  const copiesOf = (item) => Math.ceil(item.need / Math.max(1, prints));
  // Units to place: pairs of twins first (as many as both need), then what is left singly.
  const units = [];
  const left = new Map(items.map((item) => [item, copiesOf(item)]));
  if (pairs) {
    for (const a of items) {
      const b = a.twin;
      if (!b || !left.has(b) || units.some((u) => u.parts[1] === a)) continue;
      const n = Math.min(left.get(a), left.get(b));
      if (!n) continue;
      units.push({ parts: [a, b], copies: n });
      left.set(a, left.get(a) - n);
      left.set(b, left.get(b) - n);
    }
  }
  for (const [item, n] of left) if (n) units.push({ parts: [item], copies: n });
  const areaOf = (u) => u.parts.reduce((s, i) => s + i.board.width * i.board.height, 0);
  units.sort((a, b) => areaOf(b) - areaOf(a));
  const sheets = [];
  const unfit = [];
  let pieces = 0;
  for (const unit of units) {
    const { copies } = unit;
    const fps = layouts(unit.parts, space).map((parts) => footprint(parts, grow, cell));
    for (let n = 0; n < copies; n++) {
      let done = false;
      for (let s = 0; s <= sheets.length && !done; s++) {
        const sheet = s < sheets.length ? sheets[s] : new Occupancy(nx, ny);
        let best = null;
        for (const fp of fps) {
          const at = sheet.firstFit(fp);
          if (!at) continue;
          // The way that grows the sheet's used box least (then the lowest bottom edge): pieces
          // fill the corner they start in instead of spreading out (tried on real panels: a few
          // percent more per sheet than lowest-bottom-first; finer turns and shuffled orders
          // didn't help).
          const right = Math.max(sheet.right, at.i + fp.c1), bottom = Math.max(sheet.bottom, at.j + fp.r1);
          const score = [(right + 1) * (bottom + 1), at.j + fp.r1, at.i];
          if (!best || before(score, best.score)) best = { fp, at, score };
        }
        if (!best) continue;
        if (s === sheets.length) sheets.push(sheet);
        sheet.take(best.fp, best.at.i, best.at.j);
        sheet.right = Math.max(sheet.right, best.at.i + best.fp.c1);
        sheet.bottom = Math.max(sheet.bottom, best.at.j + best.fp.r1);
        for (const { item, rot, dx, dy } of best.fp.parts) {
          sheet.placements.push({ item, rot, x: inset + best.at.i * cell + dx, y: inset + best.at.j * cell + dy });
          pieces++;
        }
        done = true;
      }
      if (!done) {
        // A pair too wide for any sheet may still fit as two single pieces.
        if (unit.parts.length > 1) units.push(...unit.parts.map((item) => ({ parts: [item], copies: copies - n })));
        else unfit.push(unit.parts[0]);
        break;
      }
    }
  }
  const edge = rim + gap;
  const size = (placements, axis) => {
    const far = placements.map((p) => (axis === 0 ? p.x : p.y) + turned(p.item.board, p.rot)[axis]);
    return Math.ceil(Math.max(...far) + edge);
  };
  return {
    sheets: sheets.map(({ placements }) => ({
      placements,
      width: trim ? size(placements, 0) : width,
      height: trim ? size(placements, 1) : height,
    })),
    unfit,
    thin,
    pieces,
  };
}

// ---- one sheet as a board ------------------------------------------------------------

// A board's contents at its place on the sheet. `tag` keeps nets and references of different
// pieces apart, so the sheet checks and exports like any other board.
function placeBoard(board, rot, x, y, tag) {
  const T = placer(board, rot, x, y);
  const pts = (list) => list.map(T);
  const at = (o) => {
    const [nx, ny] = T([o.x, o.y]);
    return { ...o, x: nx, y: ny };
  };
  const box = (o) => (rot % 180 ? { ...at(o), w: o.h, h: o.w } : at(o));
  const net = (o) => (o.net ? { net: `${tag}_${o.net}` } : {});
  const ref = (o) => (o.ref ? { ref: `${tag}.${o.ref}` } : {});
  const turnDir = ([dx, dy]) => {
    const [ax, ay] = T([dx, dy]), [bx, by] = T([0, 0]);
    return [Math.round(ax - bx), Math.round(ay - by)];
  };
  return {
    outline: board.outline.map(pts),
    shapes: board.shapes.top.map(pts),
    nets: (board.nets ?? []).map((n) => `${tag}_${n}`),
    tracks: board.tracks.map((t) => ({ ...t, pts: pts(t.pts), ...net(t) })),
    zones: board.zones.map((z) => ({ ...z, polys: z.polys.map(pts), ...net(z) })),
    vias: board.vias.map((v) => ({ ...at(v), ...net(v) })),
    pads: board.pads.map((pd) => ({ ...box(pd), ...(pd.dir && { dir: turnDir(pd.dir) }), ...net(pd), ...ref(pd) })),
    components: board.components.map((c) => {
      const [a, b] = [T([c.hole[0], c.hole[1]]), T([c.hole[2], c.hole[3]])];
      return {
        ...at(c),
        ...ref(c),
        rotation: (c.rotation + rot) % 360,
        hole: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
      };
    }),
    maskOpenings: board.maskOpenings.map((o) => {
      if (o.kind === 'track') return { ...o, pts: pts(o.pts) };
      if (o.kind === 'poly') return { ...o, polys: o.polys.map(pts) };
      return o.kind === 'rect' ? box(o) : at(o);
    }),
    silk: board.silk.map((s) => ({ ...(s.kind === 'line' ? { ...s, pts: pts(s.pts) } : at(s)), ...ref(s) })),
  };
}

// Points along an open polyline by distance, and how far the line strays from a chord.
function along(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const length = cum[cum.length - 1];
  const at = (d) => {
    d = Math.max(0, Math.min(length, d));
    let i = 1;
    while (i < pts.length - 1 && cum[i] < d) i++;
    const f = cum[i] > cum[i - 1] ? (d - cum[i - 1]) / (cum[i] - cum[i - 1]) : 0;
    return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
  };
  // Largest distance from the chord between d0 and d1 of the line between them.
  const bow = (d0, d1) => {
    const a = at(d0), b = at(d1), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let worst = 0;
    for (let i = 0; i < pts.length; i++) {
      if (cum[i] > d0 && cum[i] < d1) worst = Math.max(worst, Math.abs((pts[i][0] - a[0]) * (b[1] - a[1]) - (pts[i][1] - a[1]) * (b[0] - a[0])) / len);
    }
    return worst;
  };
  return { length, at, bow };
}

// The sides of a piece's outline: runs between corners (turns sharper than CORNER, on the
// outline simplified to 0.2 mm), as open polylines. A curve is one side; a shape with no
// corners at all (a disc) is one side all round.
function sidesOf(outer) {
  const ring = simplifyClosedIndices(outer, 0.2).map((i) => outer[i]);
  const n = ring.length;
  const corners = [];
  for (let i = 0; i < n; i++) {
    const p = ring[(i + n - 1) % n], q = ring[i], r = ring[(i + 1) % n];
    const turn = Math.abs(Math.atan2((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]), (q[0] - p[0]) * (r[0] - q[0]) + (q[1] - p[1]) * (r[1] - q[1])));
    if (turn > CORNER) corners.push(i);
  }
  if (!corners.length) return [[...ring, ring[0]]];
  return corners.map((c, k) => {
    const end = corners[(k + 1) % corners.length];
    const run = [];
    for (let i = c; ; i = (i + 1) % n) {
      run.push(ring[i]);
      if (i === end && run.length > 1) break;
    }
    return run;
  });
}

// A tab spot at distance `d` along a side: straight across the milled gap, perpendicular to the
// side, landing on `want` (what `solid` says is at a point: 'own', a piece number, 'frame' or
// null) across its whole width. Null where the side bends under the tab or something else is
// in the way.
function spotAt(side, d, solid, half, want) {
  const a = side.at(d - half), b = side.at(d + half), m = side.at(d);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < half * 1.9 || side.bow(d - half, d + half) > 0.15) return null;
  const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  let dir = [u[1], -u[0]];
  if (solid(m[0] + dir[0] * 0.05, m[1] + dir[1] * 0.05) === 'own') dir = [-dir[0], -dir[1]];
  for (let t = 0.5; t <= MAX_TAB; t += 0.25) {
    const hits = [-half, -half / 2, 0, half / 2, half].map((s) => solid(m[0] + u[0] * s + dir[0] * t, m[1] + u[1] * s + dir[1] * t));
    if (hits.includes('own')) return null;
    if (hits.every((h) => h !== null)) return hits.every(want) ? { m, u, n: dir, reach: t, reaches: [...new Set(hits)], half } : null;
    if (hits.some((h) => h !== null)) return null; // half on something: a corner of it
  }
  return null;
}

// One tab in the middle of each side long enough for one (one per TAB_EVERY mm on long sides),
// slid along the side when the middle is blocked. Only tabs to the frame: pieces never hang
// from each other. `clear(spot)` vetoes spots too near a part.
function sideTabs(outer, solid, clear) {
  const half = TAB_WIDTH / 2;
  const out = [];
  for (const pts of sidesOf(outer)) {
    const side = along(pts);
    if (side.length < MIN_SIDE) continue;
    const n = Math.ceil(side.length / TAB_EVERY);
    const share = side.length / n;
    for (let k = 0; k < n; k++) {
      const mid = (k + 0.5) * share;
      const room = share / 2 - half - 0.5; // stay off the corners and the next tab's share
      // The middle first, then ever further either way.
      for (let step = 0; step * 0.5 <= Math.max(0, room); step++) {
        const off = step % 2 ? Math.ceil(step / 2) * 0.5 : -(step / 2) * 0.5;
        const spot = spotAt(side, mid + off, solid, half, (h) => h === 'frame');
        if (spot && clear(spot)) {
          out.push(spot);
          break;
        }
      }
    }
  }
  return out;
}

// Tab spots along a piece's outline, shortest reach first: bridges straight out to other
// material. The fallback for pieces the side tabs couldn't hold: spots are walked along the
// perimeter, so curves (all short edges) get them too.
function tabSpots(outer, solid, width = TAB_WIDTH, want = () => true) {
  const side = along([...outer, outer[0]]);
  const half = width / 2;
  const step = width < TAB_WIDTH ? 1 : Math.max(TAB_WIDTH, side.length / 48);
  const spots = [];
  for (let at = step / 2; at < side.length; at += step) {
    const spot = spotAt(side, at, solid, half, want);
    if (spot) spots.push(spot);
  }
  return spots.sort((p, q) => p.reach - q.reach);
}

// The tab's rectangle, from `back` inside the piece to `end` past it, `half` + `grow` wide.
const tabRect = ({ m, u, n: dir, half }, back, end, grow = 0) => {
  const w = half + grow;
  return [
    [m[0] - u[0] * w - dir[0] * back, m[1] - u[1] * w - dir[1] * back],
    [m[0] + u[0] * w - dir[0] * back, m[1] + u[1] * w - dir[1] * back],
    [m[0] + u[0] * w + dir[0] * end, m[1] + u[1] * w + dir[1] * end],
    [m[0] - u[0] * w + dir[0] * end, m[1] - u[1] * w + dir[1] * end],
  ];
};

// How far a tab's holes stay off the piece's edge: `biteOffset`, but never so far that they
// come within 0.15 mm of the frame across the gap.
const biteGap = (spot, biteOffset) => Math.max(0, Math.min(biteOffset, spot.reach - BITE.drill - 0.15));

// A tab's mouse bites: a row of holes along the piece's edge, `gap` outside it.
function bitesOf(spot, gap) {
  const { m, u, n: dir } = spot;
  const { drill, pitch, count } = BITE;
  const out = gap + drill / 2;
  return Array.from({ length: count }, (_, k) => {
    const s = (k - (count - 1) / 2) * pitch;
    return { x: m[0] + u[0] * s + dir[0] * out, y: m[1] + u[1] * s + dir[1] * out, drill };
  });
}

// The [t0, t1] stretch of segment a→b inside a convex polygon (Cyrus–Beck), or null.
function insideT(a, b, poly) {
  const n = poly.length;
  const turn = poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * p[1], 0) > 0 ? 1 : -1;
  const d = [b[0] - a[0], b[1] - a[1]];
  let t0 = 0, t1 = 1;
  for (let i = 0; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    const inward = [-(q[1] - p[1]) * turn, (q[0] - p[0]) * turn];
    const num = inward[0] * (a[0] - p[0]) + inward[1] * (a[1] - p[1]); // ≥ 0 inside
    const den = inward[0] * d[0] + inward[1] * d[1];
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
    } else if (den > 0) t0 = Math.max(t0, -num / den);
    else t1 = Math.min(t1, -num / den);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

// The parts of a polyline outside some convex polygons, exactly (points it keeps are the
// original ones; Clipper's open-path clipping rounds and can reorder them).
function cutPolyline(pts, polys) {
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const out = [];
  let cur = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const spans = polys.map((p) => insideT(a, b, p)).filter(Boolean).sort((x, y) => x[0] - y[0]);
    let t = 0;
    for (const [t0, t1] of spans) {
      if (t0 > t) {
        cur ??= [t === 0 ? a : lerp(a, b, t)];
        cur.push(lerp(a, b, t0));
      }
      if (cur) out.push(cur);
      cur = null;
      t = Math.max(t, t1);
    }
    if (t < 1) {
      cur ??= [t === 0 ? a : lerp(a, b, t)];
      cur.push(b);
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Clears a piece's copper around its mouse bites: everything keeps `clearance` from the holes.
// The area is a rectangle over each row of holes, so the copper gets one clean notch per tab.
// Tracks are cut back, vias in it dropped, pours notched, mask openings cut to match. Returns
// whether anything changed (nets must be named again: a cut track is two pieces).
function clearBites(piece, spots, biteOffset, { clearance, maskExpansion = 0 }) {
  // Copper is EDGE_CLEARANCE inside the edge already; holes further out than the rest of the
  // clearance need nothing cut.
  spots = spots.filter((s) => biteGap(s, biteOffset) + EDGE_CLEARANCE < clearance + 1e-9);
  if (!spots.length) return false;
  const before = piece.maskOpenings;
  const { drill, pitch, count } = BITE;
  const past = Math.max(0, ((count - 1) / 2) * pitch + drill / 2 - spots[0].half); // holes past the tab's half width
  // How far into the piece the keep-out goes (negative: it starts outside the edge).
  const depthOf = (s) => clearance - biteGap(s, biteOffset);
  // The keep-out rectangles grown by `grow` (a track's half width, a via's radius).
  const rects = (grow) => spots.map((s) => tabRect(s, depthOf(s) + grow, 2 + grow, past + clearance + grow));
  const inRects = (x, y, grow) => rects(grow).some((r) => insideT([x, y], [x, y], r));
  const length = (pts) => pts.reduce((sum, q, i) => (i ? sum + Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) : 0), 0);
  let changed = false;
  const cut = (list, growOf) =>
    list.flatMap((t) => {
      const pts = t.closed ? [...t.pts, t.pts[0]] : t.pts;
      const parts = cutPolyline(pts, rects(growOf(t)));
      if (parts.length === 1 && parts[0].length === pts.length && parts[0].every((q, i) => q === pts[i])) return [t];
      changed = true;
      return parts.filter((q) => length(q) > 0.05).map((q) => ({ ...t, pts: q, closed: false }));
    });
  piece.tracks = cut(piece.tracks, (t) => t.width / 2);
  const kept = piece.vias.filter((v) => !inRects(v.x, v.y, v.diameter / 2));
  changed ||= kept.length !== piece.vias.length;
  piece.vias = kept;
  const area0 = union(toClip(rects(0)));
  const box = (() => {
    const q = rects(0).flat();
    return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))];
  })();
  // Whether a polygon's bounding box overlaps the keep-out's: only those can be notched.
  const nearBox = (pts) =>
    Math.max(...pts.map((q) => q[0])) >= box[0] && Math.min(...pts.map((q) => q[0])) <= box[2] &&
    Math.max(...pts.map((q) => q[1])) >= box[1] && Math.min(...pts.map((q) => q[1])) <= box[3];
  piece.zones = piece.zones.flatMap((z) => {
    if (!nearBox(z.polys.flat())) return [z];
    const before = toClip(z.polys).reduce((a, p) => a + area(p), 0);
    const left = difference(toClip(z.polys), area0);
    if (Math.abs(left.reduce((a, p) => a + area(p), 0) - before) < 1e-6) return [z];
    changed = true;
    return islands(fromClip(left))
      .filter(({ outer }) => Math.abs(area(toClip([outer])[0])) > 0.05)
      .map(({ outer, holes }) => ({ ...z, polys: [outer, ...holes] }));
  });
  // Mask openings follow their copper: cut where it was cut.
  const viaGone = (o) => !piece.vias.some((v) => Math.abs(v.x - o.x) < 1e-6 && Math.abs(v.y - o.y) < 1e-6);
  piece.maskOpenings = piece.maskOpenings.flatMap((o) => {
    if (o.kind === 'track') return []; // made again from the tracks (trackOpenings)
    if (o.kind === 'poly') {
      if (!nearBox(o.polys.flat())) return [o];
      const polys = fromClip(difference(toClip(o.polys), area0));
      return polys.length ? [{ ...o, polys }] : [];
    }
    if (o.kind === 'circle') return inRects(o.x, o.y, 0) && viaGone(o) ? [] : [o];
    return [o];
  });
  if (changed) piece.maskOpenings.push(...trackOpenings(piece.tracks, maskExpansion));
  else piece.maskOpenings = before;
  return changed;
}

// Solder-mask openings of exposed tracks, as generate makes them.
const trackOpenings = (tracks, maskExpansion) =>
  tracks.filter((t) => t.exposed).map((t) => ({ kind: 'track', layer: `${t.layer[0]}.Mask`, pts: t.pts, closed: t.closed, width: t.width + 2 * maskExpansion }));

// After cutting, pieces of one trace are different nets, and where such a trace ran close to
// itself (a hairpin) or touched another only through what was cut, they are now too close:
// the clearance repair cuts them back (it only removes copper), nets are named again, until
// nothing more is cut.
function settle(piece, tag, rules) {
  const p = { gap: DEFAULTS.gap, minPiece: DEFAULTS.minPiece, ...rules };
  for (let pass = 0; pass < 4; pass++) {
    renameNets(piece, tag);
    const fixed = repairClearance(piece.tracks, piece.vias, piece.pads, p);
    if (!fixed.repairs) break;
    piece.tracks = fixed.tracks;
    piece.vias = fixed.vias;
    const gone = (o) => o.kind === 'circle' && !piece.vias.some((v) => Math.abs(v.x - o.x) < 1e-6 && Math.abs(v.y - o.y) < 1e-6);
    piece.maskOpenings = [...piece.maskOpenings.filter((o) => o.kind !== 'track' && !gone(o)), ...trackOpenings(piece.tracks, rules.maskExpansion ?? 0)];
  }
  renameNets(piece, tag);
}

// Names a piece's nets again after its copper was cut, keeping them apart from other pieces'.
function renameNets(piece, tag) {
  const named = assignNets({ tracks: piece.tracks, vias: piece.vias, pads: piece.pads, zones: piece.zones });
  const own = (name) => (name.startsWith(`${tag}_`) || name.startsWith('Net-(') ? name : `${tag}_${name}`);
  for (const o of [...named.tracks, ...named.vias, ...named.pads, ...named.zones]) o.net = own(o.net);
  piece.zones = named.zones;
  piece.nets = named.nets.map(own);
}

// `placements` from planSheets → a board model (as generate() returns), plus `loose`: the
// placements no tab could hold to the sheet. `holes` are the mouse bites (unplated).
// Corner marks in the rim: fiducials and (on an uncut sheet) pin holes. With three corners the
// top-left one is left to the sheet's label; with four the label starts after its marks.
// → { fiducials: [{ x, y, diameter, opening }], pins: [holes], problems: [text], labelX }
export function cornerMarks(W, H, rim, { fiducials = false, pins = false, ...options } = {}) {
  const m = { ...MARKS, ...options };
  const c = m.inset;
  const opening = Math.max(m.fidOpening, m.fidDiameter);
  const corners = [[W - c, c, -1], [W - c, H - c, -1], [c, H - c, 1], ...(Number(m.corners) === 4 ? [[c, c, 1]] : [])];
  const problems = [];
  // A mark has to sit in the rim: a pin hole keeps PIN_EDGE of board on both sides, a fiducial's
  // copper the edge clearance (a fab-cut sheet's frame window is an edge too).
  const fits = (r, keep) => c - r >= keep - 1e-9 && c + r <= rim - keep + 1e-9;
  let withPins = pins;
  if (pins && !fits(m.pinDrill / 2, PIN_EDGE)) {
    withPins = false;
    problems.push(`no pin holes: ${m.pinDrill} mm holes ${c} mm from the edge don't fit a ${rim} mm frame`);
  }
  let withFids = fiducials;
  if (fiducials && !fits(m.fidDiameter / 2, EDGE_CLEARANCE)) {
    withFids = false;
    problems.push(`no fiducials: ${m.fidDiameter} mm dots ${c} mm from the edge don't fit a ${rim} mm frame`);
  }
  // Beside a pin hole, the fiducial's opening keeps 0.3 mm of board from the hole.
  const step = withPins ? Math.max(m.fidStep, m.pinDrill / 2 + opening / 2 + 0.3) : 0;
  const reach = withPins || withFids ? step + Math.max(withPins ? m.pinDrill : 0, withFids ? opening : 0) / 2 : 0;
  return {
    fiducials: withFids ? corners.map(([x, y, dir]) => ({ x: x + dir * step, y, diameter: m.fidDiameter, opening })) : [],
    pins: withPins ? corners.map(([x, y], k) => ({ x, y, drill: m.pinDrill, group: `PIN${k + 1}` })) : [],
    problems,
    labelX: corners.length === 4 && reach ? c + reach + 1 : EDGE_CLEARANCE + 2,
  };
}

// `marks`: the corner marks' settings (MARKS' keys).
export function buildSheet(placements, { width: W, height: H, gap, rim = 5, mouseBites = true, biteOffset = 0.5, cutting = 'fab', fiducials = false, pins = false, marks: markOptions = {} }, label = '') {
  const placed = placements.map((p, n) => placeBoard(p.item.board, p.rot, p.x, p.y, `P${n + 1}`));
  const marks = cornerMarks(W, H, rim, { ...markOptions, fiducials, pins: cutting === 'self' && pins });
  const fidOpenings = marks.fiducials.map((f) => ({ kind: 'circle', layer: 'F.Mask', x: f.x, y: f.y, diameter: f.opening }));
  const rails = Math.min(...placed.map((p) => Math.min(...p.outline.flat().map((q) => q[1]))));
  const size = Math.min(2.4, Math.max(1, rails * 0.3));
  const labelSilk = label ? [{ kind: 'text', layer: 'F.SilkS', text: label, x: marks.labelX, y: size + 1, size }] : [];
  // Read when the sheet is returned: clearing copper from mouse bites changes the pieces.
  const common = () => ({
    units: 'mm',
    layers: 1,
    width: W,
    height: H,
    offset: { x: 0, y: 0 },
    shapes: { top: placed.flatMap((p) => p.shapes), bottom: [] },
    nets: placed.flatMap((p) => p.nets),
    tracks: placed.flatMap((p) => p.tracks),
    zones: placed.flatMap((p) => p.zones),
    vias: placed.flatMap((p) => p.vias),
    pads: placed.flatMap((p) => p.pads),
    components: placed.flatMap((p) => p.components),
    silk: [...placed.flatMap((p) => p.silk), ...labelSilk],
    fiducials: marks.fiducials,
    markProblems: marks.problems,
    maskOpenings: [...placed.flatMap((p) => p.maskOpenings), ...fidOpenings],
    rules: placements[0].item.board.rules,
    sources: { top: null, bottom: null },
  });
  // Uncut: one rectangle; the pieces' outlines are what the router follows.
  if (cutting === 'self') {
    return {
      ...common(),
      outline: [[[0, 0], [W, 0], [W, H], [0, H]]],
      holes: marks.pins,
      cuts: placed.flatMap((p) => p.outline),
      stats: { ...sumStats(placements), tabs: 0, windows: 0 },
      loose: [],
    };
  }
  const pieces = union(placed.flatMap((p) => toClip(p.outline)));

  // The frame: the sheet minus the milled gap around all pieces. Slivers and pockets cut off
  // from the rails go too: they would come loose.
  const rect = toClip([[[0, 0], [W, 0], [W, H], [0, H]]]);
  const raw = difference(rect, offset(pieces, gap, 'round'));
  const opened = offset(offset(raw, -MIN_FRAME / 2, 'miter', 4), MIN_FRAME / 2, 'miter', 4);
  const frameParts = islands(fromClip(opened)).sort((a, b) => area(toClip([b.outer])[0]) - area(toClip([a.outer])[0]));
  const frame = frameParts.length ? [frameParts[0].outer, ...frameParts[0].holes] : [];

  const boxes = placed.map((p) => {
    const q = p.outline.flat();
    return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))];
  });
  const inside = (n, x, y) => x >= boxes[n][0] && x <= boxes[n][2] && y >= boxes[n][1] && y <= boxes[n][3] && pointInPolys(x, y, placed[n].outline);
  // What's at a point, seen from piece n.
  const solidFor = (n) => (x, y) => {
    if (inside(n, x, y)) return 'own';
    if (pointInPolys(x, y, frame)) return 'frame';
    const m = placed.findIndex((_, k) => k !== n && inside(k, x, y));
    return m < 0 ? null : m;
  };
  // Mouse bites keep away from parts (their pads and fan-out).
  const clearOf = (n) => (spot) => placed[n].components.every(({ hole: [x0, y0, x1, y1] }) => {
    const dx = Math.max(x0 - spot.m[0], 0, spot.m[0] - x1), dy = Math.max(y0 - spot.m[1], 0, spot.m[1] - y1);
    return Math.hypot(dx, dy) > spot.half + 1;
  });

  const FRAME = placed.length;
  const parent = Array.from({ length: FRAME + 1 }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const tabs = [];
  const bitten = placed.map(() => []); // spots with mouse bites, per piece
  const addTab = (n, spot, bites = mouseBites) => {
    tabs.push(tabRect(spot, 0.5, spot.reach + 0.25)); // reaches into both sides, curves included
    if (bites) bitten[n].push(spot);
    for (const t of spot.reaches) parent[find(t === 'frame' ? FRAME : t)] = find(n);
  };
  // One tab per side, to the frame.
  placed.forEach((p, n) => {
    const solid = solidFor(n);
    const outers = islands(p.outline).map((i) => i.outer);
    const chosen = outers.flatMap((outer) => sideTabs(outer, solid, clearOf(n)));
    // Too few sides (a disc, a sliver): the most spread-out spots round the outline instead.
    if (chosen.length < 2) {
      const size = Math.max(boxes[n][2] - boxes[n][0], boxes[n][3] - boxes[n][1]);
      const spots = outers.flatMap((outer) => tabSpots(outer, solid, TAB_WIDTH, (h) => h === 'frame')).filter(clearOf(n));
      for (const spot of spots) {
        if (chosen.length >= 2) break;
        if (chosen.every((c) => Math.hypot(c.m[0] - spot.m[0], c.m[1] - spot.m[1]) >= size / 3)) chosen.push(spot);
      }
    }
    for (const spot of chosen) addTab(n, spot);
  });
  // A piece the frame doesn't reach (boxed in by others) is bridged to whatever is nearest,
  // with a narrow tab if needed.
  const spotsOf = placed.map((p, n) => islands(p.outline).flatMap(({ outer }) => tabSpots(outer, solidFor(n))));
  for (let narrow = false; ;) {
    let best = null;
    spotsOf.forEach((spots, n) => {
      if (find(n) === find(FRAME)) return;
      for (const spot of spots) {
        if (spot.reaches.some((t) => find(t === 'frame' ? FRAME : t) !== find(n)) && (!best || spot.reach < best.spot.reach)) best = { n, spot };
      }
    });
    if (best) addTab(best.n, best.spot, mouseBites && best.spot.half * 2 >= TAB_WIDTH);
    else if (!narrow) {
      narrow = true;
      spotsOf.forEach((_, n) => {
        if (find(n) !== find(FRAME)) spotsOf[n] = islands(placed[n].outline).flatMap(({ outer }) => tabSpots(outer, solidFor(n), NARROW_TAB));
      });
    } else break;
  }
  // Copper keeps its clearance from the mouse bites.
  const rules = placements[0].item.board.rules;
  placed.forEach((p, n) => {
    if (clearBites(p, bitten[n], biteOffset, rules)) settle(p, `P${n + 1}`, rules);
  });
  const holes = bitten.flatMap((spots, n) => spots.flatMap((spot, k) => bitesOf(spot, biteGap(spot, biteOffset)).map((h) => ({ ...h, group: `MB${n + 1}_${k + 1}` }))));

  // Tabs are wound either way; a clockwise one would cut a hole where it overlaps a piece.
  const tabPaths = toClip(tabs).map((path) => (area(path) < 0 ? path.reverse() : path));
  const material = union([...pieces, ...toClip(frame), ...tabPaths]);
  const outline = fromClip(material);
  const loose = placements.filter((_, n) => find(n) !== find(FRAME));

  return {
    ...common(),
    outline,
    holes,
    stats: { ...sumStats(placements), tabs: tabs.length, windows: frameParts.length ? frameParts[0].holes.length : 0 },
    loose,
  };
}

function sumStats(placements) {
  const out = { rings: 0, tracks: 0, vias: 0, components: 0, unplaced: 0, overlaps: 0, repairs: 0, linkedVias: 0, copperLength: 0 };
  for (const { item } of placements) for (const k of Object.keys(out)) out[k] += item.board.stats[k] ?? 0;
  return out;
}

// Share of a sheet's usable area that pieces cover (0…1).
export function sheetUse(placements, { width, height }) {
  const covered = placements.reduce((s, { item }) => s + item.board.outline.reduce((a, poly) => a + area(toClip([poly])[0]), 0), 0);
  return Math.abs(covered) / (width * height);
}
