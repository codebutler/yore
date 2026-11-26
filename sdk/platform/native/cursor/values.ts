// What every native cursor realization shares: the SDL system cursor for
// each toolkit cursor name, the bytes of a `data:` cursor image, and the
// limits a cursor image is held to. No FFI here, so a host that reaches SDL
// through its own library (`app.ts`) and one that opens SDL (`sdl.ts`) agree.
import type { PaintState } from "../../renderer/types.ts";
import type { SkiaApi } from "../../renderer/skia-api.ts";

export type Cursor = PaintState["cursor"];

/** SDL_SystemCursor (SDL 3.4) for each toolkit cursor name. */
export const SDL_SYSTEM_CURSORS: Readonly<Record<string, number>> = {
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

/** The SDL system cursor for a toolkit cursor name (the arrow when SDL has none). */
export function sdlSystemCursor(name: string): number {
  return SDL_SYSTEM_CURSORS[name] ?? 0;
}

/** Cursor images larger than this are refused (an OS cursor is far smaller). */
export const MAX_CURSOR_SIZE = 256;
const MAX_URL_LENGTH = 1 << 20;

/** Whether a PNG's header names a size a cursor may have; other formats pass
 *  (the decoder's own result is checked after). */
export function plausibleCursorImage(bytes: Uint8Array): boolean {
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
export function dataUrlBytes(url: string): Uint8Array | null {
  // A cursor is small; refuse a huge address before decoding any of it.
  if (url.length > MAX_URL_LENGTH) return null;
  const match = /^data:[^,]*?(;base64)?,(.*)$/s.exec(url);
  if (!match) return null;
  const payload = match[2];
  if (payload === undefined) return null;
  // A malformed payload is no image (its fallback stands in), never an
  // exception out of the frame that shows the cursor.
  try {
    if (match[1]) return Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return new TextEncoder().encode(decodeURIComponent(payload));
  } catch {
    return null;
  }
}

/** A cursor image decoded and held to the limits, or null to fall back. */
export function decodeCursorImage(
  image: string,
  decode: CursorImageDecoder,
): { width: number; height: number; data: Uint8Array } | null {
  const bytes = dataUrlBytes(image);
  const decoded = bytes && plausibleCursorImage(bytes) ? decode(bytes) : null;
  if (
    !decoded ||
    decoded.width > MAX_CURSOR_SIZE ||
    decoded.height > MAX_CURSOR_SIZE ||
    decoded.data.length !== decoded.width * decoded.height * 4
  )
    return null;
  return decoded;
}

/** One string per distinct cursor value: repeating a value is free. */
export function cursorKey(value: Cursor | null): string {
  return value == null
    ? "default"
    : typeof value === "string"
      ? value
      : `${String(value.hotspot[0])},${String(value.hotspot[1])} ${value.fallback} ${value.image}`;
}

/** Decodes a cursor image with Skia: straight RGBA, at most 256 x 256. */
export function skiaCursorDecoder(
  kit: Pick<
    SkiaApi,
    | "MakeImageFromEncoded"
    | "MakeSurface"
    | "TRANSPARENT"
    | "ColorType"
    | "AlphaType"
    | "ColorSpace"
  >,
): CursorImageDecoder {
  return (bytes) => {
    const image = kit.MakeImageFromEncoded(bytes);
    if (!image) return null;
    try {
      const width = image.width();
      const height = image.height();
      if (width < 1 || height < 1 || width > MAX_CURSOR_SIZE || height > MAX_CURSOR_SIZE)
        return null;
      const surface = kit.MakeSurface(width, height);
      if (!surface) return null;
      try {
        const canvas = surface.getCanvas();
        canvas.clear(kit.TRANSPARENT);
        canvas.drawImage(image, 0, 0);
        const data = canvas.readPixels(0, 0, {
          width,
          height,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        });
        return data instanceof Uint8Array ? { width, height, data } : null;
      } finally {
        surface.dispose();
      }
    } finally {
      image.delete();
    }
  };
}
