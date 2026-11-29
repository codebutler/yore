// The build packs the core fonts and the resources requested by the entry point.
declare function calc_read_font(path: string, destination: Uint8Array): number;

export function readEmbeddedBytes(path: string): Uint8Array<ArrayBuffer> {
  const size = calc_read_font(path, new Uint8Array(0));
  if (size <= 0) throw new Error(`Missing embedded asset: ${path}`);
  const bytes = new Uint8Array(size);
  if (calc_read_font(path, bytes) !== size)
    throw new Error(`Could not copy embedded asset: ${path}`);
  return bytes;
}

export function readEmbeddedAsset(path: string): Promise<ArrayBuffer> {
  return Promise.resolve(readEmbeddedBytes(path).buffer);
}
