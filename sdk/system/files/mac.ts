// mac.ts — how a Mac file's Finder information and extended attributes live
// on a YoreFS record, for every program that shows Yore files to a Mac: the
// classic Mac emulators (Executor reads type, creator and flags as a 16-byte
// FInfo) and Mac OS X (Champagne's /Volumes/Yore asks for extended
// attributes by name).
//
// A record keeps them as:
//
//   macType, macCreator, finderFlags   the FInfo fields Filer shows and edits
//   forks.rsrc                         the resource fork (com.apple.ResourceFork)
//   forks["xattr:<name>"]              any other extended attribute, as given:
//                                      com.apple.TextEncoding, and the whole
//                                      32-byte com.apple.FinderInfo, so its
//                                      other bytes (location, extended flags)
//                                      come back as the Mac wrote them
//
// The FInfo fields win over the stored FinderInfo bytes, so a type changed
// in Filer is what the Mac sees. Pure: no file system import, loads headless.

/** The classic FInfo: type (4), creator (4), flags (2), location (4), folder (2). */
export const FINFO_SIZE = 16;
/** com.apple.FinderInfo: an FInfo followed by an FXInfo. */
export const FINDER_INFO_SIZE = 32;
/** The extended attribute holding the Finder information. */
export const FINDER_INFO_XATTR = "com.apple.FinderInfo";
/** The extended attribute holding the resource fork. */
export const RESOURCE_FORK_XATTR = "com.apple.ResourceFork";

const XATTR_FORK = "xattr:";

/** A file's type, creator and Finder flags. */
export interface FinderInfo {
  macType: string;
  macCreator: string;
  finderFlags: number;
}

/** The Mac fields of a record, as Files.stat returns them. */
export interface MacFields {
  macType?: unknown;
  macCreator?: unknown;
  finderFlags?: unknown;
  forks?: unknown;
}

/** An FInfo of 16 big-endian bytes; short codes are padded with spaces. */
export function encodeFInfo(info: FinderInfo): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(FINFO_SIZE);
  for (let i = 0; i < 4; i++) {
    out[i] = (info.macType.charCodeAt(i) || 0x20) & 0xff;
    out[4 + i] = (info.macCreator.charCodeAt(i) || 0x20) & 0xff;
  }
  out[8] = (info.finderFlags >> 8) & 0xff;
  out[9] = info.finderFlags & 0xff;
  return out;
}

/** The type, creator and flags at the start of an FInfo, or null if it is too short. */
export function decodeFInfo(bytes: Uint8Array | null): FinderInfo | null {
  if (!bytes || bytes.length < 10) return null;
  const byteAt = (offset: number) => {
    const byte = bytes[offset];
    if (byte === undefined)
      throw new RangeError(`Finder info offset ${String(offset)} is out of range`);
    return byte;
  };
  const cc = (o: number) =>
    String.fromCharCode(byteAt(o), byteAt(o + 1), byteAt(o + 2), byteAt(o + 3));
  return {
    macType: cc(0),
    macCreator: cc(4),
    finderFlags: (byteAt(8) << 8) | byteAt(9),
  };
}

/** The fork of a record that holds the extended attribute `name`. */
export function xattrFork(name: string): string {
  return name === RESOURCE_FORK_XATTR ? "rsrc" : XATTR_FORK + name;
}

/** The extended attribute a fork holds, or null for a fork that holds none. */
export function forkXattr(fork: string): string | null {
  if (fork === "rsrc") return RESOURCE_FORK_XATTR;
  return fork.startsWith(XATTR_FORK) ? fork.slice(XATTR_FORK.length) : null;
}

/** A record's forks that are Blobs, by name. */
export function recordForks(rec: MacFields): Record<string, Blob> {
  const out: Record<string, Blob> = {};
  if (rec.forks && typeof rec.forks === "object") {
    for (const [name, value] of Object.entries(rec.forks))
      if (value instanceof Blob) out[name] = value;
  }
  return out;
}

function fieldsOf(rec: MacFields): FinderInfo | null {
  if (typeof rec.macType !== "string" || typeof rec.macCreator !== "string") return null;
  return {
    macType: rec.macType,
    macCreator: rec.macCreator,
    finderFlags: typeof rec.finderFlags === "number" ? rec.finderFlags : 0,
  };
}

/**
 * A record's com.apple.FinderInfo (32 bytes), or null when it has none: the
 * bytes the Mac last set, with type, creator and flags from the record's fields.
 */
export async function finderInfoOf(rec: MacFields): Promise<Uint8Array | null> {
  const stored = recordForks(rec)[xattrFork(FINDER_INFO_XATTR)];
  const fields = fieldsOf(rec);
  if (!stored && !fields) return null;
  const out = new Uint8Array(FINDER_INFO_SIZE);
  if (stored) out.set(new Uint8Array(await stored.arrayBuffer()).subarray(0, FINDER_INFO_SIZE));
  if (fields) out.set(encodeFInfo(fields).subarray(0, 10));
  return out;
}

/**
 * The record fields a com.apple.FinderInfo value sets: type, creator and
 * flags, or all three cleared when the Mac left type and creator empty.
 */
export function finderInfoFields(bytes: Uint8Array): {
  macType: string | undefined;
  macCreator: string | undefined;
  finderFlags: number | undefined;
} {
  const info = decodeFInfo(bytes);
  if (!info || bytes.subarray(0, 8).every((b) => b === 0))
    return { macType: undefined, macCreator: undefined, finderFlags: undefined };
  return info;
}

/** The names of a record's extended attributes, as a Mac lists them. */
export function xattrNames(rec: MacFields): string[] {
  const forks = recordForks(rec);
  const names: string[] = [];
  if (fieldsOf(rec) || forks[xattrFork(FINDER_INFO_XATTR)]) names.push(FINDER_INFO_XATTR);
  for (const [fork, blob] of Object.entries(forks)) {
    const name = forkXattr(fork);
    if (!name || name === FINDER_INFO_XATTR) continue;
    if (name === RESOURCE_FORK_XATTR && blob.size === 0) continue;
    names.push(name);
  }
  return names;
}
