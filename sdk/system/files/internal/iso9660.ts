// ISO 9660 image parser — pure, browser-free leaf module (bun-tested).
// Understands plain ISO 9660 plus both long-filename extensions:
//   - Rock Ridge (SUSP "NM" entries on the primary tree, incl. CE
//     continuation areas and the SP skip field) — Linux-style ISOs.
//   - Joliet (supplementary volume descriptor, UCS-2 names) — the
//     Windows-style extension.
// Name preference: Rock Ridge when any NM entry exists, else Joliet
// when a Joliet SVD exists, else bare primary names (";1" stripped).
//
// parseIso(source) → { volumeLabel, nameSource, root }
//   source: Blob | ArrayBuffer | Uint8Array (the whole image; reads are
//           lazy slices, so handing a 600MB Blob is fine).
//   root:   { name: '', isDir: true, lba, size, children: Node[] }
//   Node:   { name, isDir, lba, size, children? }
// File bytes live at byte offset lba*2048, length size — callers slice
// the source themselves (see vfs/backends/iso-fs.js).

import { promiseFrom } from "../../../std/promise.ts";
const SECTOR = 2048;

export interface IsoNode {
  name: string;
  isDir: boolean;
  lba: number;
  size: number;
  children?: IsoNode[];
}

type Reader = (off: number, len: number) => Promise<Uint8Array>;

interface RockRidgeState {
  skip: number;
  found: boolean;
}

function byteAt(bytes: Uint8Array, index: number): number {
  const byte = bytes[index];
  if (byte === undefined) throw new RangeError(`ISO image byte ${String(index)} is missing`);
  return byte;
}

function u32le(b: Uint8Array, o: number) {
  if (o < 0 || o + 4 > b.length) throw new RangeError("Truncated ISO 32-bit field");
  return (
    (byteAt(b, o) | (byteAt(b, o + 1) << 8) | (byteAt(b, o + 2) << 16)) +
    byteAt(b, o + 3) * 0x1000000
  );
}

function latin1(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(byteAt(bytes, i));
  return s;
}

// Decode one or more byte chunks as a single UTF-8 string (Rock Ridge names).
const UTF8 = new TextDecoder("utf-8");
function utf8(parts: Uint8Array[]) {
  if (parts.length === 1) {
    const part = parts[0];
    if (!part) throw new Error("ISO UTF-8 chunk list is inconsistent");
    return UTF8.decode(part);
  }
  let total = 0;
  for (const p of parts) total += p.length;
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.length;
  }
  return UTF8.decode(buf);
}

// UCS-2 big-endian (Joliet). Manual decode — avoids relying on the
// runtime shipping a 'utf-16be' TextDecoder.
function ucs2be(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    s += String.fromCharCode((byteAt(bytes, i) << 8) | byteAt(bytes, i + 1));
  }
  return s;
}

// Strip the ISO 9660 file-version suffix (";1") and a trailing dot
// (a file with no extension is recorded as "NAME." at level 1).
function cleanIsoName(name: string) {
  const semi = name.indexOf(";");
  if (semi >= 0) name = name.slice(0, semi);
  if (name.endsWith(".")) name = name.slice(0, -1);
  return name;
}

function makeReader(source: Blob | Uint8Array): Reader {
  if (source instanceof Uint8Array) {
    return (off: number, len: number) => promiseFrom(() => source.subarray(off, off + len));
  }
  // Blob (also covers File).
  return async (off: number, len: number) =>
    new Uint8Array(await source.slice(off, off + len).arrayBuffer());
}

// ── SUSP / Rock Ridge ────────────────────────────────────────────────
// Walk the System Use area of one directory record, collecting the
// Rock Ridge alternate name (NM, possibly split across CONTINUE flags
// and CE continuation areas). Returns the name string or null.
async function rockRidgeName(read: Reader, su: Uint8Array, skip: number, state: RockRidgeState) {
  let area = skip > 0 ? su.subarray(Math.min(skip, su.length)) : su;
  // NM payloads are UTF-8 (the de-facto encoding modern writers — xorriso,
  // genisoimage — emit; ASCII is a subset, so plain names are unaffected). A
  // multibyte char can be split across CONTINUE chunks / CE areas, so collect
  // the raw bytes and decode once at the end.
  const parts: Uint8Array[] = [];
  let sawNm = false;
  for (let depth = 0; depth < 8; depth++) {
    let ce = null;
    let p = 0;
    while (p + 4 <= area.length) {
      const sig = String.fromCharCode(byteAt(area, p), byteAt(area, p + 1));
      const len = byteAt(area, p + 2);
      if (len < 4 || p + len > area.length) break;
      if (
        sig === "SP" &&
        len >= 7 &&
        byteAt(area, p + 4) === 0xbe &&
        byteAt(area, p + 5) === 0xef
      ) {
        state.skip = byteAt(area, p + 6);
      } else if (sig === "NM" && len >= 5) {
        const flags = byteAt(area, p + 4);
        // CURRENT(2)/PARENT(4) refer to "."/".." — no alternate name.
        if (!(flags & 6)) {
          sawNm = true;
          parts.push(area.subarray(p + 5, p + len));
          if (!(flags & 1)) {
            state.found = true;
            return utf8(parts);
          }
        }
      } else if (sig === "CE" && len >= 28) {
        ce = {
          lba: u32le(area, p + 4),
          off: u32le(area, p + 12),
          len: u32le(area, p + 20),
        };
      } else if (sig === "ST") {
        break;
      }
      p += len;
    }
    if (!ce) break;
    area = await read(ce.lba * SECTOR + ce.off, ce.len);
  }
  if (sawNm) state.found = true;
  return sawNm ? utf8(parts) : null;
}

// ── Directory tree ───────────────────────────────────────────────────

async function readDirectory(
  read: Reader,
  lba: number,
  size: number,
  opts: { joliet: boolean; rockRidge: boolean },
  visited: Set<number>,
  state: RockRidgeState,
): Promise<IsoNode[]> {
  const children: IsoNode[] = [];
  if (visited.has(lba)) return children;
  visited.add(lba);
  const data = await read(lba * SECTOR, size);
  let off = 0;
  while (off < data.length) {
    const len = byteAt(data, off);
    if (len === 0) {
      // Records never cross a sector boundary — hop to the next one.
      off = (Math.floor(off / SECTOR) + 1) * SECTOR;
      continue;
    }
    if (len < 33 || off + len > data.length) break;
    const rec = data.subarray(off, off + len);
    off += len;
    const nameLen = byteAt(rec, 32);
    const nameBytes = rec.subarray(33, 33 + nameLen);
    // Skip "." (0x00) and ".." (0x01).
    if (nameLen === 1 && (byteAt(nameBytes, 0) === 0 || byteAt(nameBytes, 0) === 1)) {
      // Root "." may carry the SUSP SP entry that sets the skip length
      // for every record in the volume.
      if (opts.rockRidge && byteAt(nameBytes, 0) === 0) {
        const su = rec.subarray(33 + nameLen + (nameLen % 2 === 0 ? 1 : 0));
        await rockRidgeName(read, su, 0, state);
      }
      continue;
    }
    const extentLba = u32le(rec, 2);
    const dataLen = u32le(rec, 10);
    const isDir = (byteAt(rec, 25) & 2) !== 0;
    let name = opts.joliet ? ucs2be(nameBytes) : cleanIsoName(latin1(nameBytes));
    if (opts.rockRidge) {
      const su = rec.subarray(33 + nameLen + (nameLen % 2 === 0 ? 1 : 0));
      const alt = await rockRidgeName(read, su, state.skip, state);
      if (alt != null && alt !== "") name = alt;
    }
    if (!name || name === "." || name === "..") continue;
    const node: IsoNode = { name, isDir, lba: extentLba, size: dataLen };
    if (isDir) {
      node.children = await readDirectory(read, extentLba, dataLen, opts, visited, state);
    }
    children.push(node);
  }
  children.sort((a, b) => a.name.localeCompare(b.name));
  return children;
}

function rootRecordOf(vd: Uint8Array) {
  const rec = vd.subarray(156, 156 + 34);
  return { lba: u32le(rec, 2), size: u32le(rec, 10) };
}

function isJolietEscape(vd: Uint8Array) {
  // Escape sequences field at offset 88: 25 2F 40|43|45 (UCS-2 lvl 1-3).
  return (
    vd[88] === 0x25 && vd[89] === 0x2f && (vd[90] === 0x40 || vd[90] === 0x43 || vd[90] === 0x45)
  );
}

export async function parseIso(source: Blob | Uint8Array) {
  const read = makeReader(source);
  let pvd: Uint8Array | null = null;
  let svd: Uint8Array | null = null;
  for (let s = 16; s < 16 + 64; s++) {
    const vd = await read(s * SECTOR, SECTOR);
    if (vd.length < SECTOR) break;
    if (latin1(vd.subarray(1, 6)) !== "CD001") break;
    const type = vd[0];
    if (type === 1 && !pvd) pvd = vd;
    else if (type === 2 && !svd && isJolietEscape(vd)) svd = vd;
    else if (type === 255) break;
  }
  if (!pvd) {
    throw new YoreError("Not an ISO 9660 image (no primary volume descriptor)", "ENOTISO");
  }

  // Primary tree first, picking up Rock Ridge names when present.
  const state = { skip: 0, found: false };
  const pRoot = rootRecordOf(pvd);
  const primaryChildren = await readDirectory(
    read,
    pRoot.lba,
    pRoot.size,
    { joliet: false, rockRidge: true },
    new Set(),
    state,
  );

  let nameSource = state.found ? "rockridge" : "primary";
  let children = primaryChildren;
  let volumeLabel = latin1(pvd.subarray(40, 72)).trim();
  // The Joliet label keeps its original case (the primary label is
  // forced to upper-case d-characters) — prefer it whenever present,
  // regardless of which tree supplies the file names.
  if (svd) {
    // Labels are space-padded per spec; some writers NUL-pad instead.
    const jLabel = ucs2be(svd.subarray(40, 72)).split("\u0000")[0]?.trim() ?? "";
    if (jLabel) volumeLabel = jLabel;
  }

  if (!state.found && svd) {
    const jRoot = rootRecordOf(svd);
    children = await readDirectory(
      read,
      jRoot.lba,
      jRoot.size,
      { joliet: true, rockRidge: false },
      new Set(),
      { skip: 0, found: false },
    );
    nameSource = "joliet";
  }

  return {
    volumeLabel,
    nameSource,
    root: { name: "", isDir: true, lba: pRoot.lba, size: pRoot.size, children },
  };
}
import { YoreError } from "../../../std/errors.ts";
