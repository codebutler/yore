// Pure VT/ANSI sequence encoding for the mobile extra-keys accessory bar and
// sticky Ctrl/Alt modifiers. Browser-free and headless-testable.

const enc = new TextEncoder();

export type ExtraKeyId =
  | "esc"
  | "tab"
  | "left"
  | "down"
  | "up"
  | "right"
  | "pipe"
  | "slash"
  | "dash"
  | "tilde";

export interface StickyModifiers {
  ctrl: boolean;
  alt: boolean;
}

const ARROW_FINAL: Partial<Record<ExtraKeyId, string>> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
};

const CHAR_KEYS: Partial<Record<ExtraKeyId, string>> = {
  pipe: "|",
  slash: "/",
  dash: "-",
  tilde: "~",
};

function csiModParam(mods: StickyModifiers): number {
  let code = 1;
  if (mods.alt) code += 2;
  if (mods.ctrl) code += 4;
  return code;
}

function ctrlByteForAscii(code: number): number | null {
  if (code >= 0x41 && code <= 0x5a) return code & 0x1f; // A-Z
  if (code >= 0x61 && code <= 0x7a) return code & 0x1f; // a-z
  if (code === 0x40 || code === 0x20 || code === 0x32) return 0x00; // @, space, 2
  if (code === 0x5b || code === 0x33) return 0x1b; // [, 3
  if (code === 0x5c || code === 0x34) return 0x1c; // \, 4
  if (code === 0x5d || code === 0x35) return 0x1d; // ], 5
  if (code === 0x5e || code === 0x36) return 0x1e; // ^, 6
  if (code === 0x5f || code === 0x2f || code === 0x2d || code === 0x37) return 0x1f; // _, /, -, 7
  if (code === 0x3f || code === 0x38) return 0x7f; // ?, 8
  return null;
}

/** Applies sticky Ctrl/Alt modifiers to an outgoing terminal byte sequence. */
export function applyStickyModifiers(bytes: Uint8Array, mods: StickyModifiers): Uint8Array {
  if ((!mods.ctrl && !mods.alt) || bytes.length === 0) return bytes;

  // Plain CSI arrow key: ESC [ A/B/C/D -> ESC [ 1 ; <mod> A/B/C/D
  if (
    bytes.length === 3 &&
    bytes[0] === 0x1b &&
    bytes[1] === 0x5b &&
    (bytes[2] === 0x41 || bytes[2] === 0x42 || bytes[2] === 0x43 || bytes[2] === 0x44)
  ) {
    const finalChar = String.fromCharCode(bytes[2]);
    return enc.encode(`\x1b[1;${String(csiModParam(mods))}${finalChar}`);
  }

  let out = bytes;
  if (mods.ctrl && bytes.length === 1) {
    const mapped = ctrlByteForAscii(bytes[0] ?? 0);
    if (mapped !== null) {
      out = new Uint8Array([mapped]);
    }
  }
  if (mods.alt) {
    const prefixed = new Uint8Array(out.length + 1);
    prefixed[0] = 0x1b;
    prefixed.set(out, 1);
    out = prefixed;
  }
  return out;
}

/** Encodes a mobile extra-key tap into exact VT/ANSI bytes with active sticky modifiers. */
export function encodeExtraKey(key: ExtraKeyId, mods: StickyModifiers): Uint8Array {
  const arrow = ARROW_FINAL[key];
  if (arrow) {
    if (mods.ctrl || mods.alt) {
      return enc.encode(`\x1b[1;${String(csiModParam(mods))}${arrow}`);
    }
    return enc.encode(`\x1b[${arrow}`);
  }
  if (key === "esc") {
    return new Uint8Array([0x1b]);
  }
  if (key === "tab") {
    return mods.alt ? new Uint8Array([0x1b, 0x09]) : new Uint8Array([0x09]);
  }
  const ch = CHAR_KEYS[key];
  if (ch) {
    return applyStickyModifiers(enc.encode(ch), mods);
  }
  return new Uint8Array(0);
}
