import type { WaylandCursor } from "../wayland/contract.ts";

export interface DamageRect {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}
export type WlToPage =
  | {
      w: "open";
      id: string;
      parent?: string;
      kind: "toplevel" | "popup";
      clientDecorated?: boolean;
      title?: string;
      x?: number;
      y?: number;
      /** The size of the first frame, which this message is sent with. */
      width?: number;
      height?: number;
      /** Set when reopening a previously unmapped toplevel surface. */
      remap?: true;
    }
  | { w: "drawn" | "move" | "focus-request"; id: string }
  | { w: "decoration"; id: string; clientDecorated: boolean }
  | { w: "resize-request"; id: string; edges: number }
  | { w: "maximize" | "fullscreen" | "minimize" | "attention"; id: string; on: boolean }
  | {
      w: "size-limits";
      id: string;
      minWidth: number;
      minHeight: number;
      maxWidth: number;
      maxHeight: number;
    }
  | { w: "title"; id: string; title: string }
  | { w: "frame"; id: string; width: number; height: number; rects: DamageRect[] }
  | ({ w: "cursor" } & WaylandCursor)
  | { w: "configure"; id: string; width: number; height: number }
  | { w: "destroy"; id: string }
  | {
      w: "selection";
      text?: string;
      html?: string;
      mimes?: Readonly<Record<string, Uint8Array>>;
      /** True when the guest set the selection via Wayland data-control
       *  (`ext-data-control-v1` / `wlr-data-control-unstable-v1`), which
       *  requires no focused Wayland surface. */
      dataControl?: true;
    };
export type PageToWl =
  /** The bound surfaces somebody can see; sent when it changes. */
  | { w: "visible"; ids: string[] }
  /** Display-paced surfaces whose frame callback came due this display frame. */
  | { w: "due"; ids: string[] }
  | { w: "bind"; id: string; canvas: OffscreenCanvas; displayPaced: boolean }
  | { w: "output"; width: number; height: number }
  | { w: "position"; id: string; x: number; y: number }
  | { w: "blur" | "leave"; id: string }
  | { w: "key"; id: string; code: string; key?: string; down: boolean }
  | {
      w: "pointer";
      id: string;
      x: number;
      y: number;
      buttons: number;
      kind: "move" | "down" | "up" | "wheel";
      dx?: number;
      dy?: number;
    }
  | { w: "resize"; id: string; width: number; height: number }
  | { w: "close" | "focus" | "popup-dismiss"; id: string }
  | {
      w: "selection";
      text?: string;
      html?: string;
      mimes?: Readonly<Record<string, Uint8Array>>;
    };

export function damageRects(
  width: number,
  height: number,
  damage: Int32Array,
  pixels: Uint8Array,
): DamageRect[] {
  const rects: DamageRect[] = [];
  let offset = 0;
  for (let i = 0; i < damage.length; i += 4) {
    const x = damage[i] ?? -1,
      y = damage[i + 1] ?? -1,
      w = damage[i + 2] ?? 0,
      h = damage[i + 3] ?? 0,
      end = offset + 4 * w * h;
    if (
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0 ||
      x + w > width ||
      y + h > height ||
      end > pixels.length
    )
      return [];
    rects.push({ x, y, w, h, data: new Uint8ClampedArray(pixels.subarray(offset, end)) });
    offset = end;
  }
  return rects;
}

const UNSHIFTED_KEY_CODES: Record<string, string> = {
  " ": "Space",
  "-": "Minus",
  "=": "Equal",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  "`": "Backquote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
};

const SHIFTED_KEY_CODES: Record<string, string> = {
  "!": "Digit1",
  "@": "Digit2",
  "#": "Digit3",
  $: "Digit4",
  "%": "Digit5",
  "^": "Digit6",
  "&": "Digit7",
  "*": "Digit8",
  "(": "Digit9",
  ")": "Digit0",
  _: "Minus",
  "+": "Equal",
  "{": "BracketLeft",
  "}": "BracketRight",
  "|": "Backslash",
  ":": "Semicolon",
  '"': "Quote",
  "~": "Backquote",
  "<": "Comma",
  ">": "Period",
  "?": "Slash",
};

const NAMED_KEY_CODES: Record<string, string> = {
  Enter: "Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Escape: "Escape",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Shift: "ShiftLeft",
  Control: "ControlLeft",
  Alt: "AltLeft",
  Meta: "MetaLeft",
  F1: "F1",
  F2: "F2",
  F3: "F3",
  F4: "F4",
  F5: "F5",
  F6: "F6",
  F7: "F7",
  F8: "F8",
  F9: "F9",
  F10: "F10",
  F11: "F11",
  F12: "F12",
};

/**
 * Maps a DOM `KeyboardEvent.key` value to a US-QWERTY `KeyboardEvent.code`
 * (and whether Shift is needed) when synthetic input (CDP, soft keyboards,
 * accessibility tools) dispatches key events with an empty `code`.
 */
export function domKeyToCode(key: string): { code: string; shift?: boolean } | undefined {
  if (key.length === 1) {
    const ch = key.charCodeAt(0);
    if (ch >= 97 && ch <= 122) return { code: "Key" + key.toUpperCase() };
    if (ch >= 65 && ch <= 90) return { code: "Key" + key, shift: true };
    if (ch >= 48 && ch <= 57) return { code: "Digit" + key };
    const unshifted = UNSHIFTED_KEY_CODES[key];
    if (unshifted) return { code: unshifted };
    const shifted = SHIFTED_KEY_CODES[key];
    if (shifted) return { code: shifted, shift: true };
    return undefined;
  }
  const named = NAMED_KEY_CODES[key];
  return named ? { code: named } : undefined;
}
