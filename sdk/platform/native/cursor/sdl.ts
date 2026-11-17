// The native desktop's pointer cursor through SDL: the toolkit's closed cursor
// value (a name, or an image with a hotspot) realized as an OS cursor. Named
// cursors arrive as the shared Yore SVG artwork rasterized by Skia; SDL's
// system cursors remain the fallback. An image cursor is decoded once and
// made a colour cursor. Called on the thread that pumps SDL's events.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen as runtimeDlopen } from "bun:ffi";
import type { PaintState } from "../../renderer/types.ts";

type Cursor = PaintState["cursor"];

const definitions = {
  SDL_GetError: { args: [], returns: "cstring" },
  SDL_CreateSystemCursor: { args: ["u32"], returns: "ptr" },
  SDL_CreateSurfaceFrom: { args: ["i32", "i32", "u32", "buffer", "i32"], returns: "ptr" },
  SDL_DestroySurface: { args: ["ptr"], returns: "void" },
  SDL_CreateColorCursor: { args: ["ptr", "i32", "i32"], returns: "ptr" },
  SDL_SetCursor: { args: ["ptr"], returns: "bool" },
  SDL_DestroyCursor: { args: ["ptr"], returns: "void" },
  SDL_ShowCursor: { args: [], returns: "bool" },
  SDL_HideCursor: { args: [], returns: "bool" },
};
type Sdl = {
  SDL_GetError(): string;
  SDL_CreateSystemCursor(id: number): number;
  SDL_CreateSurfaceFrom(
    w: number,
    h: number,
    format: number,
    pixels: Uint8Array,
    pitch: number,
  ): number;
  SDL_DestroySurface(surface: number): void;
  SDL_CreateColorCursor(surface: number, x: number, y: number): number;
  SDL_SetCursor(cursor: number): boolean;
  SDL_DestroyCursor(cursor: number): void;
  SDL_ShowCursor(): boolean;
  SDL_HideCursor(): boolean;
};
const open: (path: string, definitions: object) => { symbols: Sdl; close(): void } = runtimeDlopen;

/** SDL_SystemCursor (SDL 3.4) for each toolkit cursor name. */
const SYSTEM: Readonly<Record<string, number>> = {
  default: 0,
  text: 1,
  wait: 2,
  crosshair: 3,
  cell: 3,
  progress: 4,
  "nwse-resize": 5,
  "nesw-resize": 6,
  "ew-resize": 7,
  "col-resize": 7,
  "ns-resize": 8,
  "row-resize": 8,
  move: 9,
  grab: 9,
  grabbing: 9,
  "not-allowed": 10,
  pointer: 11,
};
const ABGR8888 = 0x16762004; // RGBA bytes in memory on a little-endian host
const IMAGES_KEPT = 8;
/** Cursor images larger than this are refused (an OS cursor is far smaller). */
const MAX_CURSOR_SIZE = 256;
const MAX_URL_LENGTH = 1 << 20;

/** Whether a PNG's header names a size a cursor may have; other formats pass
 *  (the decoder's own result is checked after). */
function plausibleCursorImage(bytes: Uint8Array): boolean {
  const png = bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[12] === 0x49;
  if (!png) return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width >= 1 && height >= 1 && width <= MAX_CURSOR_SIZE && height <= MAX_CURSOR_SIZE;
}

/** Straight RGBA pixels of an encoded image, or null when it does not decode. */
export type CursorImageDecoder = (
  bytes: Uint8Array,
) => { width: number; height: number; data: Uint8Array } | null;

/** The bytes of a `data:` URL, or null for any other address (a native host
 *  does not fetch a cursor image; its fallback name stands in). */
function dataUrlBytes(url: string): Uint8Array | null {
  // A cursor is small; refuse a huge address before decoding any of it.
  if (url.length > MAX_URL_LENGTH) return null;
  const match = /^data:[^,]*?(;base64)?,(.*)$/s.exec(url);
  if (!match) return null;
  const payload = match[2];
  if (payload === undefined) return null;
  if (match[1]) return Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  return new TextEncoder().encode(decodeURIComponent(payload));
}

export function createSdlCursor(path: string, decode: CursorImageDecoder) {
  const library = open(path, definitions);
  const s = library.symbols;
  const system = new Map<number, number>();
  // Image cursors by URL and hotspot, least recently used first; each keeps
  // its pixels and surface alive for as long as the cursor exists.
  const images = new Map<string, { cursor: number; surface: number; pixels: Uint8Array }>();
  const refused = new Set<string>();
  let hidden = false;
  let current: string | null = null;
  let disposed = false;

  const systemCursor = (name: string) => {
    const id = SYSTEM[name] ?? 0;
    let cursor = system.get(id);
    if (cursor === undefined) {
      cursor = s.SDL_CreateSystemCursor(id);
      system.set(id, cursor);
    }
    return cursor;
  };
  const imageCursor = (image: string, x: number, y: number): number => {
    const key = `${String(x)},${String(y)} ${image}`;
    const kept = images.get(key);
    if (kept) {
      images.delete(key);
      images.set(key, kept);
      return kept.cursor;
    }
    if (refused.has(key)) return 0;
    const bytes = dataUrlBytes(image);
    const decoded = bytes && plausibleCursorImage(bytes) ? decode(bytes) : null;
    if (
      !decoded ||
      decoded.width > MAX_CURSOR_SIZE ||
      decoded.height > MAX_CURSOR_SIZE ||
      decoded.data.length !== decoded.width * decoded.height * 4
    ) {
      // Remember the refusal so a guest repeating it costs nothing.
      refused.add(key);
      if (refused.size > IMAGES_KEPT) {
        const oldest = refused.values().next();
        if (!oldest.done) refused.delete(oldest.value);
      }
      return 0;
    }
    const pixels = new Uint8Array(decoded.data);
    const surface = s.SDL_CreateSurfaceFrom(
      decoded.width,
      decoded.height,
      ABGR8888,
      pixels,
      decoded.width * 4,
    );
    if (!surface) return 0;
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(v)));
    const cursor = s.SDL_CreateColorCursor(
      surface,
      clamp(x, decoded.width),
      clamp(y, decoded.height),
    );
    if (!cursor) {
      s.SDL_DestroySurface(surface);
      return 0;
    }
    images.set(key, { cursor, surface, pixels });
    while (images.size > IMAGES_KEPT) {
      const oldest = images.entries().next();
      if (oldest.done) break;
      const [oldKey, old] = oldest.value;
      images.delete(oldKey);
      s.SDL_DestroyCursor(old.cursor);
      s.SDL_DestroySurface(old.surface);
    }
    return cursor;
  };
  const show = (on: boolean) => {
    if (on === !hidden) return;
    hidden = !on;
    if (on) s.SDL_ShowCursor();
    else s.SDL_HideCursor();
  };

  return {
    /** Shows `value` (null: the default arrow). Repeating a value is free. */
    apply(value: Cursor | null): void {
      if (disposed) return;
      const key =
        value == null
          ? "default"
          : typeof value === "string"
            ? value
            : `${String(value.hotspot[0])},${String(value.hotspot[1])} ${value.fallback} ${value.image}`;
      if (key === current) return;
      current = key;
      if (value === "none") {
        show(false);
        return;
      }
      show(true);
      let cursor = 0;
      if (value != null && typeof value !== "string") {
        const [x, y] = value.hotspot;
        if (Number.isFinite(x) && Number.isFinite(y)) cursor = imageCursor(value.image, x, y);
        if (!cursor) cursor = systemCursor(value.fallback);
      } else cursor = systemCursor(value ?? "default");
      if (cursor && !s.SDL_SetCursor(cursor))
        console.warn(`[native-cursor] SDL_SetCursor: ${s.SDL_GetError()}`);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      show(true);
      s.SDL_SetCursor(systemCursor("default"));
      for (const { cursor, surface } of images.values()) {
        s.SDL_DestroyCursor(cursor);
        s.SDL_DestroySurface(surface);
      }
      images.clear();
      for (const cursor of system.values()) s.SDL_DestroyCursor(cursor);
      system.clear();
      library.close();
    },
  };
}
