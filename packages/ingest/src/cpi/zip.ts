import { inflateRawSync } from "node:zlib";

/**
 * A small ZIP reader for iFlow archives: reads the central directory, then each entry stored or
 * deflated. Archives are untrusted, so sizes are capped before anything is inflated and an entry
 * that inflates past its declared size is rejected.
 */

export interface ZipEntry {
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  /** Largest uncompressed entry. Default 20 MB. */
  maxEntry?: number | undefined;
  /** Largest total uncompressed size. Default 100 MB. */
  maxTotal?: number | undefined;
  /** Most entries. Default 5,000. */
  maxEntries?: number | undefined;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export function readZip(buf: Buffer, limits: ZipLimits = {}): ZipEntry[] {
  const maxEntry = limits.maxEntry ?? 20_000_000;
  const maxTotal = limits.maxTotal ?? 100_000_000;
  const maxEntries = limits.maxEntries ?? 5000;

  // The end-of-central-directory record is in the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive: no end of central directory");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("zip64 archives are not supported");
  if (count > maxEntries) throw new Error(`zip has ${count} entries, more than ${maxEntries}`);

  const out: ZipEntry[] = [];
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL)
      throw new Error("corrupt zip central directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    // Bit 11: the name is UTF-8; otherwise CP437, read as latin1 (names here are ASCII in practice).
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 0x1) throw new Error(`encrypted zip entry ${name}`);
    if (usize > maxEntry) throw new Error(`zip entry ${name} is ${usize} bytes, more than ${maxEntry}`);
    total += usize;
    if (total > maxTotal) throw new Error(`zip expands past ${maxTotal} bytes`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL)
      throw new Error(`corrupt zip local header for ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
    else throw new Error(`zip entry ${name} uses compression method ${method}`);
    if (data.length !== usize)
      throw new Error(`zip entry ${name} inflated to ${data.length} bytes, not ${usize}`);
    out.push({ name, data });
  }
  return out;
}
