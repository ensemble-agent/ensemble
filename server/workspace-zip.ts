import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const MAX_ZIP_FILES = 5000;
const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', '.git']);

// Precomputed IEEE 802.3 CRC-32 lookup table.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(ms: number): { date: number; time: number } {
  const d = new Date(ms);
  const year = Math.max(1980, d.getFullYear());
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { date, time };
}

interface ZipEntry {
  name: string;
  data: Buffer;
  mtimeMs: number;
}

function collectFiles(
  rootReal: string,
  currentAbs: string,
  currentRel: string,
  out: ZipEntry[],
  state: { totalBytes: number },
  includeHidden: boolean
): void {
  const dirents = readdirSync(currentAbs, { withFileTypes: true });
  for (const d of dirents) {
    if (out.length >= MAX_ZIP_FILES) {
      throw new Error(`Archive exceeds maximum file limit (${MAX_ZIP_FILES}).`);
    }
    if (!includeHidden && d.name.startsWith('.')) continue;
    if (d.isDirectory() && SKIP_DIRS.has(d.name)) continue;

    const abs = join(currentAbs, d.name);
    let lst;
    try {
      lst = lstatSync(abs);
    } catch {
      continue;
    }
    if (lst.isSymbolicLink()) continue;

    let realAbs: string;
    try {
      realAbs = realpathSync(abs);
    } catch {
      continue;
    }
    if (realAbs !== rootReal && !realAbs.startsWith(`${rootReal}/`)) continue;

    const rel = currentRel ? posix.join(currentRel, d.name) : d.name;
    if (lst.isDirectory()) {
      collectFiles(rootReal, realAbs, rel, out, state, includeHidden);
    } else if (lst.isFile()) {
      state.totalBytes += lst.size;
      if (state.totalBytes > MAX_ZIP_TOTAL_BYTES) {
        throw new Error(`Archive exceeds maximum size limit (${Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MB).`);
      }
      const data = readFileSync(realAbs);
      out.push({ name: rel, data, mtimeMs: lst.mtimeMs });
    }
  }
}

export function createZipBufferFromDirectory(
  targetDir: string,
  options?: { rootPrefix?: string; includeHidden?: boolean }
): Buffer {
  const rootReal = realpathSync(targetDir);
  const entries: ZipEntry[] = [];
  const state = { totalBytes: 0 };
  const includeHidden = options?.includeHidden ?? true;
  collectFiles(rootReal, rootReal, options?.rootPrefix ?? '', entries, state, includeHidden);

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = entry.data;
    const crc = crc32(uncompressed);
    const compressed = deflateRawSync(uncompressed, { level: 6 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const { date, time } = dosDateTime(entry.mtimeMs);

    // Local file header (30 bytes + filename)
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(uncompressed.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    // Central directory header (46 bytes + filename)
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(uncompressed.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, payload);
    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}
