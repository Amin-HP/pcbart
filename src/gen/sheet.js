// Sheets: many finished boards laid out on one manufacturable board. A sheet prints several
// times, so a piece needed `need` times goes on ceil(need / prints) times. Pieces are nested by
// their real shape on a grid (a triangle's empty half is free for the next piece), turning
// in 90° steps because the art may not be mirrored or stretched. Each piece is held by tabs,
// to the frame or to its neighbour; everything else around it is milled away.
import { toClip, fromClip, union, difference, offset, area, islands, pointInPolys } from '../geom/clip.js';
import { EDGE_CLEARANCE } from '../params.js';

const ROTATIONS = [0, 90, 180, 270];
const TAB_WIDTH = 3;
const NARROW_TAB = 1.5;
const MAX_TAB = 10; // longest tab, mm
const MIN_FRAME = 3; // thinner frame slivers are milled away: they would snap off
const MIN_PIECE = 2; // narrower pieces can't be milled or held by a tab

// Turns a board-coordinate point clockwise on screen (Y down) and moves it.
function placer({ width: W, height: H }, rot, x, y) {
  switch (rot) {
    case 90: return ([px, py]) => [x + H - py, y + px];
    case 180: return ([px, py]) => [x + W - px, y + H - py];
    case 270: return ([px, py]) => [x + py, y + W - px];
    default: return ([px, py]) => [x + px, y + py];
  }
}

const turned = (board, rot) => (rot % 180 ? [board.height, board.width] : [board.width, board.height]);

// ---- nesting -----------------------------------------------------------------------

// Grid cells a board covers at one rotation: rows of [first, last] column runs, relative to the
// board's top-left corner. A cell is taken if its square touches the board grown by `grow`,
// so two boards in separate cells are at least 2 × grow apart.
function footprint(board, rot, grow, cell) {
  const place = placer(board, rot, 0, 0);
  const outer = fromClip(offset(toClip(islands(board.outline).map((i) => i.outer.map(place))), grow + cell * Math.SQRT1_2, 'round'));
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
  return { rot, rows, c0, c1, r0: rows[0].r, r1: rows[rows.length - 1].r };
}

class Occupancy {
  constructor(nx, ny) {
    this.nx = nx;
    this.ny = ny;
    this.sums = Array.from({ length: ny }, () => new Int32Array(nx + 1)); // taken cells left of each column
    this.placements = [];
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

// items: [{ key, board, need }], options: { width, height, gap, rim, prints, trim } in mm.
// → { sheets: [{ placements: [{ item, rot, x, y }], width, height }], unfit, thin, pieces }.
// A piece is at least `gap` from any other, and `rim + gap` from the sheet's edge, which leaves
// the frame `rim` wide. `trim` cuts each sheet down to its pieces. `unfit` lists items too big
// for the sheet, `thin` those too narrow for a fab to mill.
export function planSheets(allItems, { width, height, gap, rim, prints, trim = false }) {
  const tooThin = (item) => Math.min(item.board.width, item.board.height) < MIN_PIECE;
  const thin = allItems.filter(tooThin);
  const items = allItems.filter((item) => !tooThin(item));
  const cell = Math.max(0.5, Math.max(width, height) / 400);
  const grow = gap / 2;
  const inset = rim + gap - grow; // the grid starts here: boards may grow into the milled gap
  const nx = Math.floor((width - 2 * inset) / cell), ny = Math.floor((height - 2 * inset) / cell);
  const bySize = [...items].sort((a, b) => b.board.width * b.board.height - a.board.width * a.board.height);
  const sheets = [];
  const unfit = [];
  let pieces = 0;
  for (const item of bySize) {
    const copies = Math.ceil(item.need / Math.max(1, prints));
    const fps = ROTATIONS.map((rot) => footprint(item.board, rot, grow, cell));
    for (let n = 0; n < copies; n++) {
      let done = false;
      for (let s = 0; s <= sheets.length && !done; s++) {
        const sheet = s < sheets.length ? sheets[s] : new Occupancy(nx, ny);
        let best = null;
        for (const fp of fps) {
          const at = sheet.firstFit(fp);
          // Lowest bottom edge first, so pieces stack tightly from the top.
          if (at && (!best || at.j + fp.r1 < best.at.j + best.fp.r1 || (at.j + fp.r1 === best.at.j + best.fp.r1 && at.i < best.at.i))) best = { fp, at };
        }
        if (!best) continue;
        if (s === sheets.length) sheets.push(sheet);
        sheet.take(best.fp, best.at.i, best.at.j);
        sheet.placements.push({ item, rot: best.fp.rot, x: inset + best.at.i * cell, y: inset + best.at.j * cell });
        pieces++;
        done = true;
      }
      if (!done) {
        unfit.push(item);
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

// Tab spots along a piece's outline, shortest reach first: bridges straight out to other
// material. Spots are walked along the perimeter rather than taken per edge, because a curve
// is all short edges; corners are skipped, where the outline bends within a tab's width.
// `solid(x, y)` says what is at a point: 'own', another piece's number, 'frame' or null.
function tabSpots(outer, solid, width = TAB_WIDTH) {
  const spots = [];
  const half = width / 2;
  const n = outer.length;
  const lengths = outer.map((a, i) => Math.hypot(outer[(i + 1) % n][0] - a[0], outer[(i + 1) % n][1] - a[1]));
  const perimeter = lengths.reduce((sum, l) => sum + l, 0);
  const pointAt = (dist) => {
    let d = ((dist % perimeter) + perimeter) % perimeter;
    for (let i = 0; i < n; i++) {
      if (d <= lengths[i]) {
        const a = outer[i], b = outer[(i + 1) % n], f = lengths[i] ? d / lengths[i] : 0;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      d -= lengths[i];
    }
    return outer[0];
  };
  const step = width < TAB_WIDTH ? 1 : Math.max(TAB_WIDTH, perimeter / 48);
  for (let at = step / 2; at < perimeter; at += step) {
    const a = pointAt(at - half), b = pointAt(at + half), m = pointAt(at);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < width * 0.95) continue;
    const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let dir = [u[1], -u[0]];
    if (solid(m[0] + dir[0] * 0.05, m[1] + dir[1] * 0.05) === 'own') dir = [-dir[0], -dir[1]];
    for (let t = 0.5; t <= MAX_TAB; t += 0.25) {
      const hits = [-half, 0, half].map((s) => solid(m[0] + u[0] * s + dir[0] * t, m[1] + u[1] * s + dir[1] * t));
      if (hits.includes('own')) break;
      if (hits.every((h) => h !== null)) {
        spots.push({ m, u, n: dir, reach: t, reaches: [...new Set(hits)], half });
        break;
      }
    }
  }
  return spots.sort((p, q) => p.reach - q.reach);
}

// `placements` from planSheets → a board model (as generate() returns), plus `loose`: the
// placements no tab could hold to the sheet.
export function buildSheet(placements, { width: W, height: H, gap }, label = '') {
  const placed = placements.map((p, n) => placeBoard(p.item.board, p.rot, p.x, p.y, `P${n + 1}`));
  const pieces = union(placed.flatMap((p) => toClip(p.outline)));

  // The frame: the sheet minus the milled gap around all pieces. Slivers and pockets cut off
  // from the rails go too: they would come loose.
  const rect = toClip([[[0, 0], [W, 0], [W, H], [0, H]]]);
  const raw = difference(rect, offset(pieces, gap, 'round'));
  const opened = offset(offset(raw, -MIN_FRAME / 2, 'miter', 4), MIN_FRAME / 2, 'miter', 4);
  const frameParts = islands(fromClip(opened)).sort((a, b) => area(toClip([b.outer])[0]) - area(toClip([a.outer])[0]));
  const frame = frameParts.length ? [frameParts[0].outer, ...frameParts[0].holes] : [];

  // What's at a point, seen from one piece.
  const boxes = placed.map((p) => {
    const q = p.outline.flat();
    return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))];
  });
  const inside = (n, x, y) => x >= boxes[n][0] && x <= boxes[n][2] && y >= boxes[n][1] && y <= boxes[n][3] && pointInPolys(x, y, placed[n].outline);

  // Spots per piece. What's at a point, seen from that piece.
  const findSpots = (n, width) => {
    const solid = (x, y) => {
      if (inside(n, x, y)) return 'own';
      if (pointInPolys(x, y, frame)) return 'frame';
      const m = placed.findIndex((_, k) => k !== n && inside(k, x, y));
      return m < 0 ? null : m;
    };
    return islands(placed[n].outline).flatMap(({ outer }) => tabSpots(outer, solid, width)).sort((a, b) => a.reach - b.reach);
  };
  const spotsOf = placed.map((_, n) => findSpots(n));
  // Which pieces hang together, through tabs; the frame is one more member.
  const FRAME = placed.length;
  const parent = Array.from({ length: FRAME + 1 }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const tabs = [];
  const addTab = (n, { m, u, n: dir, reach, reaches, half }) => {
    const end = reach + 0.25, back = 0.5; // reaches into both sides, curves included
    tabs.push([
      [m[0] - u[0] * half - dir[0] * back, m[1] - u[1] * half - dir[1] * back],
      [m[0] + u[0] * half - dir[0] * back, m[1] + u[1] * half - dir[1] * back],
      [m[0] + u[0] * half + dir[0] * end, m[1] + u[1] * half + dir[1] * end],
      [m[0] - u[0] * half + dir[0] * end, m[1] - u[1] * half + dir[1] * end],
    ]);
    for (const t of reaches) parent[find(t === 'frame' ? FRAME : t)] = find(n);
  };
  // Each piece takes its shortest spots, well apart so it can't pivot.
  spotsOf.forEach((spots, n) => {
    const size = Math.max(boxes[n][2] - boxes[n][0], boxes[n][3] - boxes[n][1]);
    const wanted = size > 120 ? 4 : size > 40 ? 3 : 2;
    const apart = size / (wanted + 1);
    const chosen = [];
    for (const spot of spots) {
      if (chosen.length >= wanted) break;
      if (chosen.every((c) => Math.hypot(c.m[0] - spot.m[0], c.m[1] - spot.m[1]) >= apart)) chosen.push(spot);
    }
    for (const spot of chosen) addTab(n, spot);
  });
  // Tabs between neighbours can leave a group with no way to the frame: link groups up by
  // the shortest bridge between them until nothing more can join.
  // A tiny piece may have no room for a full tab; those look again for a narrow one.
  for (let narrow = false; ;) {
    let best = null;
    spotsOf.forEach((spots, n) => {
      if (find(n) === find(FRAME)) return;
      for (const spot of spots) {
        if (spot.reaches.some((t) => find(t === 'frame' ? FRAME : t) !== find(n)) && (!best || spot.reach < best.spot.reach)) best = { n, spot };
      }
    });
    if (best) addTab(best.n, best.spot);
    else if (!narrow) {
      narrow = true;
      spotsOf.forEach((_, n) => {
        if (find(n) !== find(FRAME)) spotsOf[n] = findSpots(n, NARROW_TAB);
      });
    } else break;
  }

  // Tabs are wound either way; a clockwise one would cut a hole where it overlaps a piece.
  const tabPaths = toClip(tabs).map((path) => (area(path) < 0 ? path.reverse() : path));
  const material = union([...pieces, ...toClip(frame), ...tabPaths]);
  const outline = fromClip(material);
  const loose = placements.filter((_, n) => find(n) !== find(FRAME));

  const rail = Math.min(...boxes.map((b) => b[1]));
  const size = Math.min(2.4, Math.max(1, rail * 0.3));
  return {
    units: 'mm',
    layers: 1,
    width: W,
    height: H,
    offset: { x: 0, y: 0 },
    outline,
    shapes: { top: placed.flatMap((p) => p.shapes), bottom: [] },
    nets: placed.flatMap((p) => p.nets),
    tracks: placed.flatMap((p) => p.tracks),
    zones: placed.flatMap((p) => p.zones),
    vias: placed.flatMap((p) => p.vias),
    pads: placed.flatMap((p) => p.pads),
    components: placed.flatMap((p) => p.components),
    maskOpenings: placed.flatMap((p) => p.maskOpenings),
    silk: [...placed.flatMap((p) => p.silk), ...(label ? [{ kind: 'text', layer: 'F.SilkS', text: label, x: EDGE_CLEARANCE + 2, y: size + 1, size }] : [])],
    rules: placements[0].item.board.rules,
    sources: { top: null, bottom: null },
    stats: sumStats(placements),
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
