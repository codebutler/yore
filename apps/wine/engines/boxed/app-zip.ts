// app-zip.ts — store-method ZIP builder for BoxedWine `-mount` app content.
// DOM-free leaf (Uint8Array only). Packs the PE + sibling files into a zip
// that mirrors the guest C:\files layout (flat or with subdirs).

export interface ZipEntry {
  /** Path inside the zip using `/` separators (e.g. "notepad.exe", "dlls/x.dll"). */
  path: string;
  bytes: Uint8Array;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (ISO 3309 / ZIP). */
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u16(n: number): Uint8Array {
  const b = new Uint8Array(2);
  b[0] = n & 0xff;
  b[1] = (n >>> 8) & 0xff;
  return b;
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = n & 0xff;
  b[1] = (n >>> 8) & 0xff;
  b[2] = (n >>> 16) & 0xff;
  b[3] = (n >>> 24) & 0xff;
  return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function normalizePath(p: string): string {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
}

/**
 * Build an uncompressed (store) ZIP. BoxedWine `-mount` accepts this the same
 * as upstream deflated demo zips; store keeps us dependency-free in-browser.
 */
export function buildStoreZip(entries: ZipEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const ent of entries) {
    const name = normalizePath(ent.path);
    if (!name) continue;
    const nameBytes = new TextEncoder().encode(name);
    const data = ent.bytes;
    const crc = crc32(data);
    const size = data.length;

    const local = concat([
      u32(0x04034b50), // local file header sig
      u16(20), // version needed
      u16(0), // flags
      u16(0), // method = store
      u16(0), // mod time
      u16(0), // mod date
      u32(crc),
      u32(size),
      u32(size),
      u16(nameBytes.length),
      u16(0), // extra len
      nameBytes,
      data,
    ]);
    locals.push(local);

    const central = concat([
      u32(0x02014b50), // central directory sig
      u16(20), // version made by
      u16(20), // version needed
      u16(0), // flags
      u16(0), // method
      u16(0), // time
      u16(0), // date
      u32(crc),
      u32(size),
      u32(size),
      u16(nameBytes.length),
      u16(0), // extra
      u16(0), // comment
      u16(0), // disk start
      u16(0), // int attrs
      u32(0), // ext attrs
      u32(offset),
      nameBytes,
    ]);
    centrals.push(central);
    offset += local.length;
  }

  const centralDir = concat(centrals);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(centrals.length),
    u16(centrals.length),
    u32(centralDir.length),
    u32(offset),
    u16(0),
  ]);
  return concat([...locals, centralDir, end]);
}

/** Pack a PE + gatherSiblings() material into an app zip for BoxedWine. */
export function buildAppZipFromSiblings(
  program: string,
  exeBytes: Uint8Array,
  siblings: Array<{ relPath: string; bytes: Uint8Array }>,
): Uint8Array {
  const entries: ZipEntry[] = [{ path: program, bytes: exeBytes }];
  const seen = new Set([normalizePath(program).toLowerCase()]);
  for (const s of siblings) {
    const path = normalizePath(s.relPath);
    if (!path) continue;
    const key = path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ path, bytes: s.bytes });
  }
  return buildStoreZip(entries);
}
