// The static font object is generated from coreFontFilePaths at build time.
declare function calc_read_font(path: string, destination: Uint8Array): number;

export function readEmbeddedFont(path: string): Promise<ArrayBuffer> {
  const size = calc_read_font(path, new Uint8Array(0));
  if (size <= 0) throw new Error(`Missing embedded font: ${path}`);
  const bytes = new Uint8Array(size);
  if (calc_read_font(path, bytes) !== size)
    throw new Error(`Could not copy embedded font: ${path}`);
  return Promise.resolve(bytes.buffer);
}
