// The pointer cursor of a native app whose SDL is inside its Skia library
// (`NativeSkiaApp.setCursor`, `ys_app_cursor`): the standalone macOS app,
// whose compiled executable links SDL statically and so has no SDL library
// to open (`sdl.ts`). SDL's cursor is the process's; it shows over whichever
// of the app's windows the pointer is in.
import type { NativeSkiaApp } from "../skia/objects.ts";
import {
  cursorKey,
  decodeCursorImage,
  sdlSystemCursor,
  type Cursor,
  type CursorImageDecoder,
} from "./values.ts";

/** Another's pointer: what is light in the picture is `color`. */
export function tintCursor(data: Uint8Array, color: readonly [number, number, number]): Uint8Array {
  const tinted = data.slice();
  for (let at = 0; at < tinted.length; at += 4) {
    const light = Math.max(data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0) / 255;
    for (const [part, value] of color.entries()) tinted[at + part] = Math.round(value * light);
  }
  return tinted;
}

export function createAppCursor(app: Pick<NativeSkiaApp, "setCursor">, decode: CursorImageDecoder) {
  let current: string | null = null;
  /** Shows `value`; throws when SDL refuses it (`ys_app_cursor` failing). */
  function show(value: Cursor | null, tint?: readonly [number, number, number]): void {
    if (value === "none") {
      app.setCursor({ type: "hidden" });
      return;
    }
    if (value != null && typeof value !== "string") {
      const [x, y] = value.hotspot;
      const image =
        Number.isFinite(x) && Number.isFinite(y) ? decodeCursorImage(value.image, decode) : null;
      if (image) {
        const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(v)));
        app.setCursor({
          type: "image",
          rgba: tint ? tintCursor(image.data, tint) : image.data,
          width: image.width,
          height: image.height,
          hotX: clamp(x, image.width),
          hotY: clamp(y, image.height),
        });
        return;
      }
      app.setCursor({ type: "system", id: sdlSystemCursor(value.fallback) });
      return;
    }
    app.setCursor({ type: "system", id: sdlSystemCursor(value ?? "default") });
  }
  return {
    /** Shows `value` (null: the default arrow). Repeating a value is free. A
     *  cursor SDL refuses is reported and the arrow shows instead: a cursor
     *  never ends the app (this runs inside the window host's pump). With
     *  `tint` it is somebody else's, in that colour. */
    apply(value: Cursor | null, tint?: readonly [number, number, number]): void {
      const key = `${cursorKey(value)} ${tint?.join() ?? ""}`;
      if (key === current) return;
      current = key;
      try {
        show(value, tint);
        return;
      } catch (error) {
        console.warn("[native-cursor] could not show the cursor; showing the arrow", error);
      }
      // Tried again the next time a cursor is asked for.
      current = null;
      try {
        app.setCursor({ type: "system", id: sdlSystemCursor("default") });
      } catch (error) {
        console.warn("[native-cursor] could not show the arrow either", error);
      }
    },
  };
}
