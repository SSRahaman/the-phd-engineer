/**
 * A .zip reader and writer with no dependency — for a skill sent as one file, and for the
 * "download for claude.ai" package.
 *
 * >>> WHY our own reader: a .zip from a stranger is a classic way to attack the machine that
 * unpacks it — a path that climbs out of the folder ("../../etc/…"), a symbolic link, a few
 * kilobytes that unpack to gigabytes, two entries that share the same bytes. A general library
 * supports all of the format; a skill needs almost none of it. This reader takes plain and
 * deflated files only and REFUSES everything else, so there is nothing to mis-handle.
 *
 * >>> RULE: it trusts the central directory only (the list at the end of the file), never the
 * local headers scattered through it — two lists that disagree are how one .zip shows different
 * files to different tools.
 *
 * >>> RESTRICTION: no `node:` import and no side effect. The function that inflates is passed in,
 * so the browser can reuse this file to unpack a large .zip before uploading it (zipNode.ts holds
 * the Node wrapper).
 */

export class ZipError extends Error {
  constructor(message: string) { super(message); this.name = "ZipError"; }
}

export interface ZipEntry {
  /** The entry's name as stored: `/`-separated, no leading slash, no `..`. */
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: 0 | 8;
  crc32: number;
  compressedSize: number;
  size: number;
  /** Where the entry's (compressed) bytes start in the file. */
  dataStart: number;
}

export interface ZipLimits {
  /** Most entries (files and folders) the file may list. */
  maxEntries: number;
}

/** Inflate raw deflate data. MUST throw when the output would exceed `maxOutput` bytes. */
export type Inflate = (data: Uint8Array, maxOutput: number) => Uint8Array;
/** Deflate to raw deflate data. */
export type Deflate = (data: Uint8Array) => Uint8Array;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const END_MIN = 22;
const UINT32_MAX = 0xffffffff;
const UINT16_MAX = 0xffff;

let crcTable: Uint32Array | null = null;
/** CRC-32 (IEEE), the checksum a .zip stores for every file. */
export function crc32(data: Uint8Array, previous = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = previous ^ 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function entryName(raw: Uint8Array, utf8Flag: boolean): string {
  let name: string;
  try {
    name = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new ZipError("A file name in the .zip is not valid UTF-8. Re-create the .zip with a current tool.");
  }
  /*
    >>> WHY the "names are UTF-8" flag is not required: several current tools write UTF-8 names
    without setting it. A name that IS valid UTF-8 is taken as UTF-8; a name in an old code page
    with accented letters fails the decode above and is refused rather than guessed at.
  */
  void utf8Flag;
  if (/[\x00-\x1f\x7f]/.test(name)) throw new ZipError("A file name in the .zip holds a control character.");
  if (name.includes("\\")) throw new ZipError("A file name in the .zip uses \\ between folders. Re-create it with / (a current zip tool does).");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new ZipError("The .zip holds an absolute path. Zip the skill folder itself.");
  if (name.split("/").some((seg) => seg === "..")) throw new ZipError("The .zip holds a path that climbs out of its folder (..).");
  return name;
}

/**
 * The files a .zip lists — checked, not yet unpacked. Folders are left out.
 * Throws `ZipError` for anything this reader does not take.
 */
export function listZip(bytes: Uint8Array, limits: ZipLimits): ZipEntry[] {
  if (bytes.length < END_MIN) throw new ZipError("That is not a .zip file.");
  const dv = view(bytes);

  // The end record is the last thing in the file, followed only by its own comment (at most 65,535 bytes).
  let end = -1;
  for (let at = bytes.length - END_MIN; at >= Math.max(0, bytes.length - END_MIN - UINT16_MAX); at--) {
    if (dv.getUint32(at, true) === SIG_END && at + END_MIN + dv.getUint16(at + 20, true) === bytes.length) { end = at; break; }
  }
  if (end < 0) throw new ZipError("That is not a .zip file (its end record is missing or damaged).");
  if (dv.getUint16(end + 4, true) !== 0 || dv.getUint16(end + 6, true) !== 0) throw new ZipError("A .zip split over several files is not supported.");
  const count = dv.getUint16(end + 10, true);
  const cdSize = dv.getUint32(end + 12, true);
  const cdStart = dv.getUint32(end + 16, true);
  const zip64 = count === UINT16_MAX || cdSize === UINT32_MAX || cdStart === UINT32_MAX
    || dv.getUint16(end + 8, true) !== count
    || (end >= 20 && dv.getUint32(end - 20, true) === SIG_ZIP64_LOCATOR);
  if (zip64) throw new ZipError("This .zip uses the ZIP64 format (very large or very many files), which is not supported here. Use `phd skills push` for a skill this size.");
  if (count > limits.maxEntries) throw new ZipError(`The .zip lists ${count.toLocaleString("en-US")} entries; at most ${limits.maxEntries.toLocaleString("en-US")} are read.`);
  if (cdStart + cdSize !== end) throw new ZipError("The .zip is damaged (its file list is not where the end record says).");

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let at = cdStart;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || dv.getUint32(at, true) !== SIG_CENTRAL) throw new ZipError("The .zip is damaged (its file list is cut short).");
    const madeBy = dv.getUint16(at + 4, true);
    const flags = dv.getUint16(at + 8, true);
    const method = dv.getUint16(at + 10, true);
    const crc = dv.getUint32(at + 16, true);
    const compressedSize = dv.getUint32(at + 20, true);
    const size = dv.getUint32(at + 24, true);
    const nameLen = dv.getUint16(at + 28, true);
    const extraLen = dv.getUint16(at + 30, true);
    const commentLen = dv.getUint16(at + 32, true);
    const disk = dv.getUint16(at + 34, true);
    const external = dv.getUint32(at + 38, true);
    const localAt = dv.getUint32(at + 42, true);
    const next = at + 46 + nameLen + extraLen + commentLen;
    if (next > end) throw new ZipError("The .zip is damaged (its file list is cut short).");
    const name = entryName(bytes.subarray(at + 46, at + 46 + nameLen), (flags & 0x0800) !== 0);
    at = next;

    if (flags & 0x0001 || flags & 0x0040 || flags & 0x2000) throw new ZipError("The .zip is password-protected. Send it without a password.");
    if (compressedSize === UINT32_MAX || size === UINT32_MAX || localAt === UINT32_MAX || disk !== 0) {
      throw new ZipError("This .zip uses the ZIP64 format, which is not supported here. Use `phd skills push` for a skill this size.");
    }
    // A unix symbolic link: the file type bits of the mode say "link" (0o120000).
    const unixMode = madeBy >>> 8 === 3 ? external >>> 16 : 0;
    if ((unixMode & 0o170000) === 0o120000) throw new ZipError(`The .zip holds a symbolic link (${JSON.stringify(name.slice(0, 80))}). Replace it with the file it points to.`);
    const isFolder = name.endsWith("/") || (unixMode & 0o170000) === 0o040000 || (external & 0x10) !== 0;
    if (isFolder) {
      if (size !== 0) throw new ZipError("The .zip is damaged (a folder entry holds data).");
      continue;
    }
    if (name === "") throw new ZipError("The .zip holds a file with no name.");
    if (method !== 0 && method !== 8) throw new ZipError(`The .zip uses a compression method this reader does not take (${method}). Re-create it as a normal .zip (deflate).`);
    if (method === 0 && compressedSize !== size) throw new ZipError("The .zip is damaged (a stored file's two sizes differ).");
    if (seen.has(name)) throw new ZipError(`The .zip lists ${JSON.stringify(name.slice(0, 80))} twice.`);
    seen.add(name);

    // The local header only tells where the bytes start; its name and sizes are not believed.
    if (localAt + 30 > cdStart || dv.getUint32(localAt, true) !== SIG_LOCAL) throw new ZipError("The .zip is damaged (a file is not where the list says).");
    const dataStart = localAt + 30 + dv.getUint16(localAt + 26, true) + dv.getUint16(localAt + 28, true);
    if (dataStart + compressedSize > cdStart) throw new ZipError("The .zip is damaged (a file runs past the end of the data).");
    entries.push({ name, method: method as 0 | 8, crc32: crc, compressedSize, size, dataStart });
  }
  if (at !== end) throw new ZipError("The .zip is damaged (its file list has extra data).");

  /*
    >>> WHY overlap is refused: a "zip bomb" of the modern kind lists thousands of files that all
    point at the SAME compressed bytes, so a few kilobytes unpack to gigabytes. Honest tools never
    write two files over one range.
  */
  const byStart = [...entries].sort((a, b) => a.dataStart - b.dataStart);
  for (let i = 1; i < byStart.length; i++) {
    const prev = byStart[i - 1];
    if (prev.dataStart + prev.compressedSize > byStart[i].dataStart) throw new ZipError("The .zip is not safe to unpack (two files share the same data).");
  }
  return entries;
}

/** One file's bytes, unpacked and verified (size and CRC-32). */
export function readZipEntry(bytes: Uint8Array, entry: ZipEntry, inflate: Inflate): Uint8Array {
  const packed = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
  let data: Uint8Array;
  if (entry.method === 0) data = packed;
  else {
    try {
      // >>> the cap is the size the list declared: an entry that unpacks to more is a lie, and stops here.
      data = inflate(packed, entry.size);
    } catch {
      throw new ZipError(`${JSON.stringify(entry.name.slice(0, 80))} in the .zip could not be unpacked (it is damaged, or larger than it says).`);
    }
  }
  if (data.length !== entry.size) throw new ZipError(`${JSON.stringify(entry.name.slice(0, 80))} in the .zip is not the size it says.`);
  if (crc32(data) !== entry.crc32) throw new ZipError(`${JSON.stringify(entry.name.slice(0, 80))} in the .zip is damaged (checksum mismatch).`);
  return data;
}

/* ── writer ── */

/**
 * Writes a .zip piece by piece: `add` returns the bytes for one file, `finish` the file list.
 * Concatenated in order they are the .zip. Files are deflated when that makes them smaller.
 *
 * >>> RULE: the output depends only on the files (fixed date, no host details), so the same
 * skill version always gives the same package.
 */
export class ZipWriter {
  private readonly central: Uint8Array[] = [];
  private offset = 0;
  private readonly names = new Set<string>();
  private readonly deflate?: Deflate;
  constructor(deflate?: Deflate) { this.deflate = deflate; }

  add(name: string, data: Uint8Array): Uint8Array {
    if (this.names.has(name)) throw new ZipError(`${JSON.stringify(name)} is listed twice`);
    if (this.names.size >= UINT16_MAX - 1) throw new ZipError("too many files for one .zip");
    this.names.add(name);
    const nameBytes = new TextEncoder().encode(name);
    if (nameBytes.length > UINT16_MAX) throw new ZipError("a file name is too long for a .zip");
    let method = 0;
    let body = data;
    if (this.deflate && data.length > 0) {
      const packed = this.deflate(data);
      if (packed.length < data.length) { method = 8; body = packed; }
    }
    if (data.length >= UINT32_MAX || this.offset + body.length + nameBytes.length + 30 >= UINT32_MAX) throw new ZipError("too large for one .zip");
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + body.length);
    const lv = view(local);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true);            // version needed: 2.0
    lv.setUint16(6, 0x0800, true);        // names are UTF-8
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);            // time 00:00:00
    lv.setUint16(12, 0x0021, true);       // date 1980-01-01
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(body, 30 + nameBytes.length);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = view(cd);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true);            // made by: 2.0, host 0 — no unix mode bits to interpret
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, this.offset, true);
    cd.set(nameBytes, 46);
    this.central.push(cd);
    this.offset += local.length;
    return local;
  }

  finish(): Uint8Array {
    const cdSize = this.central.reduce((n, c) => n + c.length, 0);
    if (this.offset + cdSize >= UINT32_MAX) throw new ZipError("too large for one .zip");
    const out = new Uint8Array(cdSize + END_MIN);
    let at = 0;
    for (const c of this.central) { out.set(c, at); at += c.length; }
    const ev = view(out);
    ev.setUint32(at, SIG_END, true);
    ev.setUint16(at + 8, this.central.length, true);
    ev.setUint16(at + 10, this.central.length, true);
    ev.setUint32(at + 12, cdSize, true);
    ev.setUint32(at + 16, this.offset, true);
    return out;
  }
}

/** A whole .zip in memory — for small sets of files and for tests. */
export function writeZip(files: readonly { name: string; data: Uint8Array }[], deflate?: Deflate): Uint8Array {
  const w = new ZipWriter(deflate);
  const parts = files.map((f) => w.add(f.name, f.data));
  parts.push(w.finish());
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
