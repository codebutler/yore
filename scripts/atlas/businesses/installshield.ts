// scripts/atlas/businesses/installshield.ts — reads one file out of an
// InstallShield 3 `.Z` archive (`_SETUP.1` on ABI's discs, where the
// installer keeps the parts of the database it copies to the hard disk).
//
// Layout, little-endian (checked on AY32738B's and YPPAN98's _SETUP.1):
//   header  u32 0x8C655D13, u16 file count at 0x0C, u32 directory start at
//           0x29, u16 directory count at 0x31, u32 file entries at 0x33
//   dir     u16 files, u16 entry size, u16 name length, name
//   file    u8 volume, u16 directory index, u32 size, u32 packed size,
//           u32 data offset, u32 DOS date/time, u32, u16 entry size, u16
//           attributes, u8, u8, u8 name length, name
// Each file's data is one PKWARE DCL implode stream (blast.ts). Headless.

import { blast } from "./blast.ts";

export interface IsZEntry {
  dir: string;
  name: string;
  size: number;
  packed: number;
  offset: number;
}

const MAGIC = 0x8c655d13;

function latin1(b: Uint8Array): string {
  let s = "";
  for (const c of b) s += String.fromCharCode(c);
  return s;
}

/** The archive's files. Throws if the bytes are not an InstallShield 3 archive. */
export function listIsZ(buf: Uint8Array): IsZEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("not an InstallShield 3 archive");
  const nFiles = dv.getUint16(0x0c, true);
  let at = dv.getUint32(0x29, true);
  const nDirs = dv.getUint16(0x31, true);
  const dirs: { name: string; files: number }[] = [];
  for (let i = 0; i < nDirs; i++) {
    const files = dv.getUint16(at, true);
    const size = dv.getUint16(at + 2, true);
    const nameLen = dv.getUint16(at + 4, true);
    dirs.push({ files, name: latin1(buf.subarray(at + 6, at + 6 + nameLen)) });
    at += size;
  }
  at = dv.getUint32(0x33, true);
  const out: IsZEntry[] = [];
  for (let i = 0; i < nFiles; i++) {
    const dirIndex = dv.getUint16(at + 1, true);
    const size = dv.getUint32(at + 3, true);
    const packed = dv.getUint32(at + 7, true);
    const offset = dv.getUint32(at + 11, true);
    const entrySize = dv.getUint16(at + 23, true);
    const nameLen = buf[at + 29] ?? 0;
    const dir = dirs[dirIndex];
    if (!dir || entrySize < 30 + nameLen)
      throw new Error(`InstallShield entry ${String(i)} is malformed`);
    out.push({
      dir: dir.name,
      name: latin1(buf.subarray(at + 30, at + 30 + nameLen)),
      size,
      packed,
      offset,
    });
    at += entrySize;
  }
  return out;
}

/** One file's bytes, by name (case-insensitive); throws if it is absent or its size is wrong. */
export function extractIsZ(buf: Uint8Array, name: string): Uint8Array {
  const e = listIsZ(buf).find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (!e) throw new Error(`${name} is not in the InstallShield archive`);
  const data = blast(buf.subarray(e.offset, e.offset + e.packed));
  if (data.length !== e.size) {
    throw new Error(
      `${name}: inflated ${String(data.length)} bytes, the archive says ${String(e.size)}`,
    );
  }
  return data;
}
