// Render the browser's vendored cursor SVGs into small PNG data URLs once at
// native startup. SDL's colour-cursor path already accepts encoded images.
import { CURSOR_SET, cursorSvgFile } from "../../renderer/cursor-set.js";
import type { SkiaApi } from "../../renderer/skia-api.ts";
import type { PaintState } from "../../renderer/types.ts";

type Cursor = NonNullable<PaintState["cursor"]>;
type ImageCursor = Extract<Cursor, { image: string }>;
export type NativeCursorArtwork = ReadonlyMap<string, ImageCursor>;

/** The same named cursor and hotspot the browser uses, for an OS scheme. */
export function nativeCursorArtwork(
  artwork: NativeCursorArtwork,
  name: string,
  scheme: "light" | "dark",
): ImageCursor | null {
  return artwork.get(`${name}:${scheme}`) ?? null;
}

/** Rasterize the shared SVG files with the native Skia SVG module. No PNG
 * copies of the cursor art are needed in the checkout. */
export async function loadNativeCursorArtwork(
  kit: SkiaApi,
  readSvg: (file: string) => Promise<Uint8Array>,
): Promise<NativeCursorArtwork> {
  if (!kit.MakeSVG) throw new Error("Native cursor artwork requires Skia SVG support");
  const fonts = kit.TypefaceFontProvider.Make(); // The cursor SVGs contain no text.
  const images = new Map<string, string>();
  const artwork = new Map<string, ImageCursor>();
  try {
    for (const [name, entry] of Object.entries(CURSOR_SET)) {
      for (const scheme of ["light", "dark"] as const) {
        const file = cursorSvgFile(name, scheme);
        let image = images.get(file);
        if (!image) {
          const source = await readSvg(file);
          const document = kit.MakeSVG(fonts, source);
          if (!document) throw new Error(`Invalid cursor SVG: ${file}`);
          try {
            const width = document.width;
            const height = document.height;
            if (
              !width ||
              !height ||
              !Number.isInteger(width) ||
              !Number.isInteger(height) ||
              width > 256 ||
              height > 256
            )
              throw new Error(`Invalid native cursor size: ${file}`);
            const surface = kit.MakeSurface(width, height);
            if (!surface) throw new Error(`Native cursor surface failed: ${file}`);
            try {
              const canvas = surface.getCanvas();
              canvas.clear(kit.TRANSPARENT);
              document.render(canvas, 0, 0, width, height);
              surface.flush();
              const snapshot = surface.makeImageSnapshot();
              try {
                const encoded = snapshot.encodeToBytes();
                if (!encoded) throw new Error(`Native cursor encoding failed: ${file}`);
                image = `data:image/png;base64,${btoa(String.fromCharCode(...encoded))}`;
                images.set(file, image);
              } finally {
                snapshot.delete();
              }
            } finally {
              surface.dispose();
            }
          } finally {
            document.delete();
          }
        }
        artwork.set(`${name}:${scheme}`, {
          image,
          hotspot: entry.hotspot as [number, number],
          fallback: name === "pointer" ? "pointer" : "default",
        });
      }
    }
  } finally {
    fonts.delete();
  }
  return artwork;
}
