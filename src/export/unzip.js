// Minimal ZIP reader for what people actually zip: stored and deflated entries, no ZIP64 or
// encryption. Inflating uses the browser's own DecompressionStream, so no dependency.
import { crc32 } from './zip.js';

const decoder = new TextDecoder();

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ArrayBuffer → [{ name, bytes }] in the archive's order. Throws on a damaged archive.
export async function unzip(buffer) {
  const view = new DataView(buffer);
  const all = new Uint8Array(buffer);
  // The end record is the last thing in the file, followed only by a comment.
  let end = -1;
  for (let p = buffer.byteLength - 22; p >= Math.max(0, buffer.byteLength - 22 - 65535); p--) {
    if (view.getUint32(p, true) === 0x06054b50) {
      end = p;
      break;
    }
  }
  if (end < 0) throw new Error('this is not a ZIP file');

  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('the ZIP file is damaged');
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(all.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // a folder
    if (method !== 0 && method !== 8) throw new Error(`${name} uses a compression this app can't read`);
    // The local header repeats name and extra with its own lengths.
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = all.subarray(start, start + size);
    const bytes = method === 0 ? raw : await inflate(raw);
    if (crc32(bytes) !== crc) throw new Error(`${name} is damaged in the ZIP file`);
    out.push({ name, bytes });
  }
  return out;
}
