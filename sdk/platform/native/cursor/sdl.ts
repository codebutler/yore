// The native desktop's pointer cursor through SDL: the toolkit's closed cursor
// value (a name, or an image with a hotspot) realized as an OS cursor. Named
// cursors arrive as the shared Yore SVG artwork rasterized by Skia; SDL's
// system cursors remain the fallback. An image cursor is decoded once and
// made a colour cursor. Called on the thread that pumps SDL's events.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen as runtimeDlopen } from "bun:ffi";
import {
  cursorKey,
  decodeCursorImage,
  sdlSystemCursor,
  type Cursor,
  type CursorImageDecoder,
} from "./values.ts";

export type { CursorImageDecoder } from "./values.ts";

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
const ABGR8888 = 0x16762004; // RGBA bytes in memory on a little-endian host
const IMAGES_KEPT = 8;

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
    const id = sdlSystemCursor(name);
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
    const decoded = decodeCursorImage(image, decode);
    if (!decoded) {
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
      const key = cursorKey(value);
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
