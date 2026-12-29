// A Windows shortcut (`.lnk`), as Microsoft's "Shell Link Binary File Format"
// ([MS-SHLLINK]) lays it out: what an installer leaves in the Start menu.
// Read only for what it names; it is Wine that follows it.

export interface Shortcut {
  /** "C:\\Program Files\\…" */
  readonly target: string;
  /** The file its picture is in; "" is the target. */
  readonly icon: string;
}

const HEADER = 0x4c;
const [HAS_ID_LIST, HAS_LINK_INFO, UNICODE] = [1 << 0, 1 << 1, 1 << 7];
/** The flags of the texts after the link info, in order: a name, a relative
 *  path, a folder, arguments, and where the picture is. */
const TEXTS = [1 << 2, 1 << 3, 1 << 4, 1 << 5, 1 << 6];
const ICON = 1 << 6;
/** The block that has the target with `%…%` in it: in bytes, then in words. */
const [ENVIRONMENT_BLOCK, NARROW_CHARS] = [0xa0000001, 260];

/** Null: it is no shortcut to a file. */
export function parseShortcut(bytes: Uint8Array): Shortcut | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The old texts do not say what they are in.
  const narrow = new TextDecoder("windows-1252");
  const wide = new TextDecoder("utf-16le");
  /** The text at `at`, up to its zero. */
  const text = (at: number, isWide: boolean): string => {
    const size = isWide ? 2 : 1;
    let end = at;
    while (end + size <= bytes.length && (isWide ? view.getUint16(end, true) : bytes[end]))
      end += size;
    return (isWide ? wide : narrow).decode(bytes.subarray(at, end));
  };
  try {
    if (view.getUint32(0, true) !== HEADER) return null;
    const flags = view.getUint32(20, true);
    let at = HEADER;
    if (flags & HAS_ID_LIST) at += 2 + view.getUint16(at, true);
    let target = "";
    if (flags & HAS_LINK_INFO) {
      const [LOCAL, WITH_WIDE] = [1, 0x24];
      if (view.getUint32(at + 8, true) & LOCAL) {
        const isWide = view.getUint32(at + 4, true) >= WITH_WIDE;
        const base = view.getUint32(at + (isWide ? 28 : 16), true);
        const rest = view.getUint32(at + (isWide ? 32 : 24), true);
        target = text(at + base, isWide) + (rest ? text(at + rest, isWide) : "");
      }
      at += view.getUint32(at, true);
    }
    let icon = "";
    for (const flag of TEXTS) {
      if (!(flags & flag)) continue;
      const isWide = (flags & UNICODE) !== 0;
      const from = at + 2;
      at = from + view.getUint16(at, true) * (isWide ? 2 : 1);
      if (flag === ICON) icon = (isWide ? wide : narrow).decode(bytes.subarray(from, at));
    }
    while (!target && at + 8 <= bytes.length) {
      const size = view.getUint32(at, true);
      if (size < 8) break;
      if (view.getUint32(at + 4, true) === ENVIRONMENT_BLOCK)
        target = text(at + 8 + NARROW_CHARS, true) || text(at + 8, false);
      at += size;
    }
    return target ? { target, icon } : null;
  } catch (error) {
    if (error instanceof RangeError) return null; // cut short
    throw error;
  }
}
