// Draws the desktop's pointer into a headless frame. The SDL host shows its
// cursor as an OS cursor, which no frame contains; a recording has to paint
// one. Named cursors are Yore's own pixelarticons set
// (sdk/platform/renderer/cursor-set.js, shared with the DOM cursor sheet);
// an image cursor (a guest program's) is its data: URL,
// PNG or SVG.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CURSOR_SET, cursorImageUrl } from "../../sdk/platform/renderer/cursor-set.js";
import type { SkiaApi, SkiaCanvas, SkiaSvgDocument } from "../../sdk/platform/renderer/skia-api.ts";

/** The toolkit's cursor value, as the desktop applies it. */
export type HeadlessCursor =
  | string
  | {
      readonly image: string;
      readonly hotspot: readonly [number, number];
      readonly fallback: string;
    }
  | null;

type Drawable =
  | { kind: "svg"; svg: SkiaSvgDocument; width: number; height: number; x: number; y: number }
  | { kind: "image"; image: ReturnType<SkiaApi["MakeImageFromEncoded"]>; x: number; y: number };

export function createCursorPainter(options: {
  readonly kit: SkiaApi;
  readonly makeSvg: (bytes: Uint8Array) => SkiaSvgDocument;
}) {
  const { kit, makeSvg } = options;
  const cache = new Map<string, Drawable | null>();
  const svgDrawable = (bytes: Uint8Array, x: number, y: number): Drawable => {
    const svg = makeSvg(bytes);
    return { kind: "svg", svg, width: svg.width ?? 24, height: svg.height ?? 24, x, y };
  };
  const drawableFor = (cursor: HeadlessCursor): Drawable | null => {
    const key =
      typeof cursor === "string" || cursor === null
        ? `name:${cursor ?? "default"}`
        : `${String(cursor.hotspot)} ${cursor.image}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let drawable: Drawable | null = null;
    try {
      if (cursor !== null && typeof cursor === "object") {
        const match = /^data:([^,;]*)[^,]*?(;base64)?,(.*)$/s.exec(cursor.image);
        if (match) {
          const bytes = match[2]
            ? Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0))
            : new TextEncoder().encode(decodeURIComponent(match[3]));
          const [x, y] = cursor.hotspot;
          if (match[1].includes("svg")) drawable = svgDrawable(bytes, x, y);
          else {
            const image = kit.MakeImageFromEncoded(bytes);
            if (image) drawable = { kind: "image", image, x, y };
          }
        }
        if (!drawable) drawable = drawableFor(cursor.fallback);
      } else {
        const name = cursor && cursor in CURSOR_SET ? cursor : "default";
        const entry = CURSOR_SET[name as keyof typeof CURSOR_SET];
        drawable = svgDrawable(
          new Uint8Array(readFileSync(fileURLToPath(cursorImageUrl(name, "light")))),
          entry.hotspot[0],
          entry.hotspot[1],
        );
      }
    } catch (error) {
      console.warn("[headless-cursor] cannot draw", key.slice(0, 80), error);
    }
    cache.set(key, drawable);
    return drawable;
  };

  /** Paints `cursor` with its hotspot at (x, y); "none" paints nothing. */
  return (canvas: SkiaCanvas, cursor: HeadlessCursor, x: number, y: number): void => {
    if (cursor === "none") return;
    const drawable = drawableFor(cursor);
    if (!drawable) return;
    if (drawable.kind === "svg")
      drawable.svg.render(canvas, x - drawable.x, y - drawable.y, drawable.width, drawable.height);
    else if (drawable.image) canvas.drawImage(drawable.image, x - drawable.x, y - drawable.y);
  };
}
