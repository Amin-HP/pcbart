// Batch input: a ZIP of images, usually with a CSV that says what each one is (for example
// the print files another app exported). Only the images get turned into boards. The result
// is the same ZIP, every original file byte for byte under its own name, with a model named
// after each image next to it, so whatever reads that ZIP still finds its files.
import { unzip } from './export/unzip.js';

const IMAGE = /\.(png|jpe?g|webp)$/i;
const JUNK = /(^|\/)(__MACOSX\/|\.)/; // Finder's __MACOSX folder, .DS_Store and other dot files

const baseName = (path) => path.split('/').pop();
const stem = (name) => name.replace(/\.[^.]+$/, '');

export const modelPath = (path) => `${stem(path)}.glb`;

// Rows of cells; quotes may hold commas, doubled quotes and line breaks.
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c !== '')) rows.push(row);
    row = [];
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') endCell();
    else if (ch === '\n') endRow();
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) endRow();
  return rows;
}

// How many copies an image's name asks for: "LW__x6.png" is 6, "VS__x6+6flip.png" is 6 as
// they are and 6 mirrored.
function countsInName(file) {
  const m = /__x(\d+)(?:\+(\d+)flip)?/i.exec(file);
  return m ? { asIs: Number(m[1]), flipped: Number(m[2] ?? 0) } : { asIs: 1, flipped: 0 };
}

// What the CSV says per image name: { id, piece, widthMm, asIs?, flipped? }. Columns are found
// by name, and any of them may be missing.
function csvInfo(text) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return new Map();
  const names = head.map((h) => h.trim().toLowerCase());
  const col = (...options) => names.findIndex((n) => options.includes(n));
  const file = col('file', 'filename', 'file name', 'image');
  if (file < 0) return new Map();
  const id = col('id');
  const piece = col('piece', 'place', 'name');
  const cm = col('width cm'), mm = col('width mm');
  const asIs = col('print as is', 'count', 'qty', 'quantity'), flipped = col('print flipped');
  const count = (r, c) => (c >= 0 && r[c] !== '' && Number.isFinite(Number(r[c])) ? Number(r[c]) : undefined);
  const info = new Map();
  for (const r of rows) {
    if (!r[file]) continue;
    const width = mm >= 0 ? Number(r[mm]) : cm >= 0 ? Number(r[cm]) * 10 : 0;
    info.set(baseName(r[file]), { id: r[id], piece: r[piece], widthMm: width > 0 ? width : null, asIs: count(r, asIs), flipped: count(r, flipped) });
  }
  return info;
}

// A ZIP's contents → { entries, panels, csv, missing }. `entries` is everything to keep;
// `panels` the images, in the CSV's order (images it doesn't list come after);
// `missing` the files the CSV lists that aren't in the ZIP.
export async function readBatch(buffer) {
  const entries = (await unzip(buffer)).filter((e) => !JUNK.test(e.name));
  // A ZIP can hold other tables too: the CSV to use is the first that lists files.
  const tables = entries.filter((e) => /\.csv$/i.test(e.name)).map((e) => ({ name: e.name, info: csvInfo(new TextDecoder().decode(e.bytes)) }));
  const csv = tables.find((t) => t.info.size);
  const info = csv?.info ?? new Map();
  const panels = entries
    .filter((e) => IMAGE.test(e.name))
    .map((e) => {
      const file = baseName(e.name);
      const row = info.get(file);
      const named = countsInName(file);
      return {
        path: e.name,
        file,
        bytes: e.bytes,
        id: row?.id || stem(file).split('__')[0],
        piece: row?.piece ?? '',
        widthMm: row?.widthMm ?? null,
        asIs: row?.asIs ?? named.asIs,
        flipped: row?.flipped ?? named.flipped,
      };
    });
  if (!panels.length) throw new Error('there are no PNG images in it');
  const order = [...info.keys()];
  const rank = (p) => (order.includes(p.file) ? order.indexOf(p.file) : order.length);
  panels.sort((a, b) => rank(a) - rank(b)); // stable: unlisted images keep the ZIP's order
  const found = new Set(panels.map((p) => p.file));
  return { entries, panels, csv: csv?.name ?? null, missing: order.filter((f) => !found.has(f)) };
}

// `models`: Map(panel path → GLB bytes) → the files of the result ZIP, each model right after
// its image. A model from an earlier run in the input is replaced, not kept twice.
export function outputFiles(entries, models) {
  const made = new Set([...models.keys()].map(modelPath));
  const files = {};
  for (const e of entries) {
    if (made.has(e.name)) continue;
    files[e.name] = e.bytes;
    if (models.has(e.name)) files[modelPath(e.name)] = models.get(e.name);
  }
  return files;
}

const csvCell = (v) => `"${String(v).replace(/"/g, '""')}"`;

// sheets: [{ placements }] with items { panel, flipped, board }, a row per piece, coordinates of its top-left corner on the sheet.
export function sheetsCsv(sheets, prints) {
  const head = ['sheet', 'prints of this sheet', 'id', 'file', 'piece', 'variant', 'x mm', 'y mm', 'rotation', 'width mm', 'height mm'];
  const rows = sheets.flatMap(({ placements }, s) =>
    placements.map(({ item, rot, x, y }) => {
      const { panel, flipped, board } = item;
      const [w, h] = rot % 180 ? [board.height, board.width] : [board.width, board.height];
      return [s + 1, prints, panel.id, panel.file, panel.piece, flipped ? 'flipped' : 'as is', x.toFixed(2), y.toFixed(2), rot, w.toFixed(1), h.toFixed(1)];
    }),
  );
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}
