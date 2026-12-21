/** The size an SVG document is drawn at as an image: its own, or
 *  Chromium's 300x150 default object fitted to its viewBox's ratio.
 *  Throws for one too large to draw (an image's own size is untrusted). */
export function svgImageSize(
  bytes: Uint8Array,
  documentWidth: number | null,
  documentHeight: number | null,
): { width: number; height: number } {
  const source = new TextDecoder().decode(bytes);
  const box = /\bviewBox\s*=\s*["'][^"']*?([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(
    /<svg\b[^>]*>/.exec(source)?.[0] ?? "",
  );
  const ratio =
    box && Number(box[1]) > 0 && Number(box[2]) > 0 ? Number(box[1]) / Number(box[2]) : 2;
  const width = Math.max(
    1,
    Math.round(documentWidth ?? (documentHeight ? documentHeight * ratio : 300)),
  );
  const height = Math.max(1, Math.round(documentHeight ?? width / ratio));
  if (width > 4096 || height > 4096)
    throw new Error(`SVG image is too large to draw: ${String(width)}x${String(height)}`);
  return { width, height };
}
