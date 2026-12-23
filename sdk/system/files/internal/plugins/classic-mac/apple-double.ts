// A Mac file on a disk that knows no forks: its data under its name, and all
// else, the resource fork and what the Finder knows, in an AppleDouble file
// beside it, `%Name` or `._Name` (RFC 1740).

export interface MacFork {
  readonly macType: string;
  readonly macCreator: string;
  readonly finderFlags?: number;
  readonly rsrc: Uint8Array;
}

/** What the AppleDouble file beside `name` is called. */
export const doubleName = (name: string) => `%${name}`;
/** The same, as others call it too. */
export const doubleNames = (name: string) => [doubleName(name), `._${name}`];

const [MAGIC, NEWEST, HEADER] = [0x00051607, 0x00020000, 26];
const [FINDER_INFO, RESOURCE_FORK] = [9, 2];

export function appleDouble(fork: MacFork): Uint8Array<ArrayBuffer> {
  const [header, info] = [HEADER + 2 * 12, 32];
  const bytes = new Uint8Array(header + info + fork.rsrc.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC);
  view.setUint32(4, NEWEST);
  view.setUint16(24, 2);
  const entries = [
    ...[FINDER_INFO, header, info],
    ...[RESOURCE_FORK, header + info, fork.rsrc.length],
  ];
  for (const [at, value] of entries.entries()) view.setUint32(HEADER + 4 * at, value);
  for (const [at, code] of [fork.macType, fork.macCreator].entries())
    for (let n = 0; n < 4; n++) bytes[header + 4 * at + n] = code.charCodeAt(n) || 0x20;
  view.setUint16(header + 8, fork.finderFlags ?? 0);
  bytes.set(fork.rsrc, header + info);
  return bytes;
}

/** What an AppleDouble file holds; null for any other. */
export function parseAppleDouble(bytes: Uint8Array): MacFork | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER || view.getUint32(0) !== MAGIC || view.getUint32(4) > NEWEST)
    return null;
  let [info, rsrc] = [new Uint8Array(0), new Uint8Array(0)];
  for (let n = 0; n < view.getUint16(24); n++) {
    const at = HEADER + 12 * n;
    if (at + 12 > bytes.length) return null;
    const [id, from, length] = [0, 4, 8].map((part) => view.getUint32(at + part));
    const entry = bytes.slice(from, (from ?? 0) + (length ?? 0));
    if (id === FINDER_INFO) info = entry;
    if (id === RESOURCE_FORK) rsrc = entry;
  }
  if (info.length < 10) return null;
  const code = (at: number) => String.fromCharCode(...info.subarray(at, at + 4));
  return {
    macType: code(0),
    macCreator: code(4),
    finderFlags: ((info[8] ?? 0) << 8) | (info[9] ?? 0),
    rsrc,
  };
}
