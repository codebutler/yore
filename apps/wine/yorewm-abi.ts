// yorewm-abi.ts — host↔guest codec for Wine rootless (`/dev/yorewm` + future
// assembly adapter). Pure leaf: no DOM, bun-testable. Binary frames are
// little-endian; see docs/boxedwine-integration-report.md §4.5.
//
// Guest → host: CREATE…QUIT, ICON, CLIPBOARD_SET, FULLSCREEN
// Host → guest: INPUT / CHROME / CLIPBOARD

const MAGIC = 0x45524f59; // 'YORE' LE
const VERSION = 1;

/** Guest → host opcodes. */
export const YORE_G2H = {
  CREATE: 1,
  DESTROY: 2,
  POS: 3,
  TITLE: 4,
  SURFACE_FLUSH: 5,
  CURSOR: 6,
  QUIT: 7,
  ICON: 8,
  CLIPBOARD_SET: 9,
  FULLSCREEN: 13, // keep clear of H2G 10–12
} as const;

/** Host → guest opcodes. */
export const YORE_H2G = {
  INPUT: 10,
  CHROME: 11,
  CLIPBOARD: 12,
} as const;

/** Pixel format for SURFACE_FLUSH (Wine DIB / window_surface). */
export const YORE_FMT = {
  BGRA32: 1,
} as const;

export type YoreInputKind = "down" | "up" | "move" | "wheel" | "keydown" | "keyup" | "keypress";

const INPUT_KIND_TO_CODE: Record<YoreInputKind, number> = {
  down: 1,
  up: 2,
  move: 3,
  wheel: 4,
  keydown: 5,
  keyup: 6,
  keypress: 7,
};

const INPUT_CODE_TO_KIND: Record<number, YoreInputKind> = {
  1: "down",
  2: "up",
  3: "move",
  4: "wheel",
  5: "keydown",
  6: "keyup",
  7: "keypress",
};

export type YoreChromeAction = "close" | "minimize" | "restore" | "resize" | "move";

const CHROME_ACTION_TO_CODE: Record<YoreChromeAction, number> = {
  close: 1,
  minimize: 2,
  restore: 3,
  resize: 4,
  move: 5,
};

const CHROME_CODE_TO_ACTION: Record<number, YoreChromeAction> = {
  1: "close",
  2: "minimize",
  3: "restore",
  4: "resize",
  5: "move",
};

export type DecodedYoreMessage =
  | {
      type: "CREATE";
      hwnd: number;
      /**
       * Window parent (0 for a desktop child). NOT the owner: a dialog and
       * the window that owns it are siblings under the desktop, so this is 0
       * for both. Ownership arrives on POS instead — see its `owner`.
       */
      parent: number;
      style: number;
      exstyle: number;
      x: number;
      y: number;
      w: number;
      h: number;
      title: string;
    }
  | { type: "DESTROY"; hwnd: number }
  | {
      type: "POS";
      hwnd: number;
      x: number;
      y: number;
      w: number;
      h: number;
      flags: number;
      /**
       * Guest owner hwnd (0 = none), from win32u's own `owner_hint` — the
       * value it hands every driver in pWindowPosChanged, and what
       * winewayland uses to decide which toplevel a surface belongs to.
       * Ownership rides here rather than on CREATE because it can change
       * over a window's life, and because a window is always positioned
       * before it can paint.
       */
      owner?: number;
    }
  | { type: "TITLE"; hwnd: number; title: string }
  | {
      type: "SURFACE_FLUSH";
      hwnd: number;
      x: number;
      y: number;
      w: number;
      h: number;
      format: number;
      pitch: number;
      /** BGRA rows for the dirty rect; each row is `pitch` bytes. */
      pixels: Uint8Array;
    }
  | { type: "CURSOR"; name: string }
  | { type: "QUIT"; reason: string }
  | { type: "ICON"; hwnd: number; png: Uint8Array }
  | { type: "CLIPBOARD_SET"; text: string }
  | { type: "FULLSCREEN"; hwnd: number; enter: boolean };

export interface YoreInput {
  hwnd: number;
  kind: YoreInputKind;
  x?: number;
  y?: number;
  /** Native mode: coords are absolute Yore-desktop px. */
  abs?: boolean;
  button?: number;
  deltaY?: number;
  vk?: number;
  ch?: number;
  dbl?: boolean;
}

export interface YoreChrome {
  hwnd: number;
  action: YoreChromeAction;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function writeHeader(dv: DataView, opcode: number, payloadLen: number): void {
  // [magic u32][version u16][opcode u16][payloadLen u32] = 12 byte header
  dv.setUint32(0, MAGIC, true);
  dv.setUint16(4, VERSION, true);
  dv.setUint16(6, opcode, true);
  dv.setUint32(8, payloadLen, true);
}

const HDR = 12;

function alloc(opcode: number, payloadLen: number): { buf: Uint8Array; dv: DataView } {
  const buf = new Uint8Array(HDR + payloadLen);
  const dv = new DataView(buf.buffer);
  writeHeader(dv, opcode, payloadLen);
  return { buf, dv };
}

function writeStr(buf: Uint8Array, off: number, s: string): number {
  const bytes = enc.encode(s);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  dv.setUint32(off, bytes.length, true);
  buf.set(bytes, off + 4);
  return 4 + bytes.length;
}

function readStr(buf: Uint8Array, off: number): { s: string; next: number } {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = dv.getUint32(off, true);
  const start = off + 4;
  const s = dec.decode(buf.subarray(start, start + n));
  return { s, next: start + n };
}

/** Encode host→guest INPUT. */
export function encodeInput(msg: YoreInput): Uint8Array {
  const kind = INPUT_KIND_TO_CODE[msg.kind];
  if (!kind) throw new Error(`yore: bad input kind ${msg.kind}`);
  // hwnd i32, kind u16, flags u16, x i32, y i32, button i32, deltaY f64, vk i32, ch i32
  const { buf, dv } = alloc(YORE_H2G.INPUT, 4 + 2 + 2 + 4 + 4 + 4 + 8 + 4 + 4);
  let o = HDR;
  dv.setInt32(o, msg.hwnd | 0, true);
  o += 4;
  dv.setUint16(o, kind, true);
  o += 2;
  let flags = 0;
  if (msg.abs) flags |= 1;
  if (msg.dbl) flags |= 2;
  dv.setUint16(o, flags, true);
  o += 2;
  dv.setInt32(o, msg.x ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.y ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.button ?? 0, true);
  o += 4;
  dv.setFloat64(o, msg.deltaY ?? 0, true);
  o += 8;
  dv.setInt32(o, msg.vk ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.ch ?? 0, true);
  return buf;
}

/** Encode host→guest CHROME (close / minimize / restore / resize / move). */
export function encodeChrome(msg: YoreChrome): Uint8Array {
  const action = CHROME_ACTION_TO_CODE[msg.action];
  if (!action) throw new Error(`yore: bad chrome action ${msg.action}`);
  // hwnd i32, action u16, flags u16, x i32, y i32, w i32, h i32
  const { buf, dv } = alloc(YORE_H2G.CHROME, 4 + 2 + 2 + 4 + 4 + 4 + 4);
  let o = HDR;
  dv.setInt32(o, msg.hwnd | 0, true);
  o += 4;
  dv.setUint16(o, action, true);
  o += 2;
  dv.setUint16(o, 0, true);
  o += 2;
  dv.setInt32(o, msg.x ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.y ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.w ?? 0, true);
  o += 4;
  dv.setInt32(o, msg.h ?? 0, true);
  return buf;
}

/** Encode a guest→host message (tests + guest `/dev/yorewm` writer). */
export function encodeGuestMessage(msg: DecodedYoreMessage): Uint8Array {
  switch (msg.type) {
    case "CREATE": {
      const titleBytes = enc.encode(msg.title);
      const { buf, dv } = alloc(YORE_G2H.CREATE, 8 * 4 + 4 + titleBytes.length);
      let o = HDR;
      for (const n of [msg.hwnd, msg.parent, msg.style, msg.exstyle, msg.x, msg.y, msg.w, msg.h]) {
        dv.setInt32(o, n | 0, true);
        o += 4;
      }
      writeStr(buf, o, msg.title);
      return buf;
    }
    case "DESTROY": {
      const { buf, dv } = alloc(YORE_G2H.DESTROY, 4);
      dv.setInt32(HDR, msg.hwnd | 0, true);
      return buf;
    }
    case "POS": {
      const { buf, dv } = alloc(YORE_G2H.POS, 7 * 4);
      let o = HDR;
      for (const n of [msg.hwnd, msg.x, msg.y, msg.w, msg.h, msg.flags, msg.owner ?? 0]) {
        dv.setInt32(o, n | 0, true);
        o += 4;
      }
      return buf;
    }
    case "TITLE": {
      const titleBytes = enc.encode(msg.title);
      const { buf, dv } = alloc(YORE_G2H.TITLE, 4 + 4 + titleBytes.length);
      dv.setInt32(HDR, msg.hwnd | 0, true);
      writeStr(buf, HDR + 4, msg.title);
      return buf;
    }
    case "SURFACE_FLUSH": {
      const pix = msg.pixels;
      const { buf, dv } = alloc(YORE_G2H.SURFACE_FLUSH, 7 * 4 + 4 + pix.byteLength);
      let o = HDR;
      for (const n of [msg.hwnd, msg.x, msg.y, msg.w, msg.h, msg.format, msg.pitch]) {
        dv.setInt32(o, n | 0, true);
        o += 4;
      }
      dv.setUint32(o, pix.byteLength, true);
      o += 4;
      buf.set(pix, o);
      return buf;
    }
    case "CURSOR": {
      const nameBytes = enc.encode(msg.name);
      const { buf } = alloc(YORE_G2H.CURSOR, 4 + nameBytes.length);
      writeStr(buf, HDR, msg.name);
      return buf;
    }
    case "QUIT": {
      const reasonBytes = enc.encode(msg.reason);
      const { buf } = alloc(YORE_G2H.QUIT, 4 + reasonBytes.length);
      writeStr(buf, HDR, msg.reason);
      return buf;
    }
    case "ICON": {
      const png = msg.png;
      const { buf, dv } = alloc(YORE_G2H.ICON, 4 + 4 + png.byteLength);
      dv.setInt32(HDR, msg.hwnd | 0, true);
      dv.setUint32(HDR + 4, png.byteLength, true);
      buf.set(png, HDR + 8);
      return buf;
    }
    case "CLIPBOARD_SET": {
      const textBytes = enc.encode(msg.text);
      const { buf } = alloc(YORE_G2H.CLIPBOARD_SET, 4 + textBytes.length);
      writeStr(buf, HDR, msg.text);
      return buf;
    }
    case "FULLSCREEN": {
      const { buf, dv } = alloc(YORE_G2H.FULLSCREEN, 8);
      dv.setInt32(HDR, msg.hwnd | 0, true);
      dv.setInt32(HDR + 4, msg.enter ? 1 : 0, true);
      return buf;
    }
  }
}

/** Decode one guest→host frame. Returns null on truncated / bad magic. */
export function decodeYoreMessage(bytes: Uint8Array): DecodedYoreMessage | null {
  if (bytes.byteLength < HDR) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) return null;
  if (dv.getUint16(4, true) !== VERSION) return null;
  const opcode = dv.getUint16(6, true);
  const payloadLen = dv.getUint32(8, true);
  if (bytes.byteLength < HDR + payloadLen) return null;
  const p = HDR;

  switch (opcode) {
    case YORE_G2H.CREATE: {
      if (payloadLen < 8 * 4 + 4) return null;
      const hwnd = dv.getInt32(p, true);
      const parent = dv.getInt32(p + 4, true);
      const style = dv.getInt32(p + 8, true);
      const exstyle = dv.getInt32(p + 12, true);
      const x = dv.getInt32(p + 16, true);
      const y = dv.getInt32(p + 20, true);
      const w = dv.getInt32(p + 24, true);
      const h = dv.getInt32(p + 28, true);
      const { s: title } = readStr(bytes, p + 32);
      return { type: "CREATE", hwnd, parent, style, exstyle, x, y, w, h, title };
    }
    case YORE_G2H.DESTROY:
      return { type: "DESTROY", hwnd: dv.getInt32(p, true) };
    case YORE_G2H.POS:
      return {
        type: "POS",
        // `owner` was appended after the original 6-field POS; tolerate a
        // short frame so a host update can precede the guest FS channel
        // catching up (the disc ships on its own schedule).
        owner: payloadLen >= 7 * 4 ? dv.getInt32(p + 24, true) : 0,
        hwnd: dv.getInt32(p, true),
        x: dv.getInt32(p + 4, true),
        y: dv.getInt32(p + 8, true),
        w: dv.getInt32(p + 12, true),
        h: dv.getInt32(p + 16, true),
        flags: dv.getInt32(p + 20, true),
      };
    case YORE_G2H.TITLE: {
      const hwnd = dv.getInt32(p, true);
      const { s: title } = readStr(bytes, p + 4);
      return { type: "TITLE", hwnd, title };
    }
    case YORE_G2H.SURFACE_FLUSH: {
      if (payloadLen < 7 * 4 + 4) return null;
      const hwnd = dv.getInt32(p, true);
      const x = dv.getInt32(p + 4, true);
      const y = dv.getInt32(p + 8, true);
      const w = dv.getInt32(p + 12, true);
      const h = dv.getInt32(p + 16, true);
      const format = dv.getInt32(p + 20, true);
      const pitch = dv.getInt32(p + 24, true);
      const n = dv.getUint32(p + 28, true);
      const start = p + 32;
      if (start + n > bytes.byteLength) return null;
      return {
        type: "SURFACE_FLUSH",
        hwnd,
        x,
        y,
        w,
        h,
        format,
        pitch,
        pixels: bytes.subarray(start, start + n),
      };
    }
    case YORE_G2H.CURSOR: {
      const { s: name } = readStr(bytes, p);
      return { type: "CURSOR", name };
    }
    case YORE_G2H.QUIT: {
      const { s: reason } = readStr(bytes, p);
      return { type: "QUIT", reason };
    }
    case YORE_G2H.ICON: {
      if (payloadLen < 8) return null;
      const hwnd = dv.getInt32(p, true);
      const n = dv.getUint32(p + 4, true);
      const start = p + 8;
      if (start + n > bytes.byteLength) return null;
      return { type: "ICON", hwnd, png: bytes.subarray(start, start + n) };
    }
    case YORE_G2H.CLIPBOARD_SET: {
      const { s: text } = readStr(bytes, p);
      return { type: "CLIPBOARD_SET", text };
    }
    case YORE_G2H.FULLSCREEN:
      return {
        type: "FULLSCREEN",
        hwnd: dv.getInt32(p, true),
        enter: dv.getInt32(p + 4, true) !== 0,
      };
    default:
      return null;
  }
}

/** Encode host→guest CLIPBOARD (paste into guest). */
export function encodeClipboard(text: string): Uint8Array {
  const textBytes = enc.encode(text);
  const { buf } = alloc(YORE_H2G.CLIPBOARD, 4 + textBytes.length);
  writeStr(buf, HDR, text);
  return buf;
}

/** Decode host→guest CLIPBOARD. */
export function decodeClipboard(bytes: Uint8Array): string | null {
  if (bytes.byteLength < HDR + 4) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC || dv.getUint16(6, true) !== YORE_H2G.CLIPBOARD) {
    return null;
  }
  return readStr(bytes, HDR).s;
}

/** Decode host→guest INPUT (tests / guest side). */
export function decodeInput(bytes: Uint8Array): YoreInput | null {
  if (bytes.byteLength < HDR + 36) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC || dv.getUint16(6, true) !== YORE_H2G.INPUT) return null;
  const o = HDR;
  const kind = INPUT_CODE_TO_KIND[dv.getUint16(o + 4, true)];
  if (!kind) return null;
  const flags = dv.getUint16(o + 6, true);
  return {
    hwnd: dv.getInt32(o, true),
    kind,
    abs: !!(flags & 1),
    dbl: !!(flags & 2),
    x: dv.getInt32(o + 8, true),
    y: dv.getInt32(o + 12, true),
    button: dv.getInt32(o + 16, true),
    deltaY: dv.getFloat64(o + 20, true),
    vk: dv.getInt32(o + 28, true),
    ch: dv.getInt32(o + 32, true),
  };
}

/** Decode host→guest CHROME (tests / guest side). */
export function decodeChrome(bytes: Uint8Array): YoreChrome | null {
  if (bytes.byteLength < HDR + 24) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC || dv.getUint16(6, true) !== YORE_H2G.CHROME) return null;
  const action = CHROME_CODE_TO_ACTION[dv.getUint16(HDR + 4, true)];
  if (!action) return null;
  return {
    hwnd: dv.getInt32(HDR, true),
    action,
    x: dv.getInt32(HDR + 8, true),
    y: dv.getInt32(HDR + 12, true),
    w: dv.getInt32(HDR + 16, true),
    h: dv.getInt32(HDR + 20, true),
  };
}
