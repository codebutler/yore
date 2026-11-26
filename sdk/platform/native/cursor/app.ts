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

export function createAppCursor(app: Pick<NativeSkiaApp, "setCursor">, decode: CursorImageDecoder) {
  let current: string | null = null;
  return {
    /** Shows `value` (null: the default arrow). Repeating a value is free. */
    apply(value: Cursor | null): void {
      const key = cursorKey(value);
      if (key === current) return;
      current = key;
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
            rgba: image.data,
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
    },
  };
}
