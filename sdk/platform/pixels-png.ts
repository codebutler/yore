/** Portable RGBA → PNG for native and browser workers. Stored DEFLATE blocks
 * keep tiny cursors synchronous; the compressed variant keeps desktop
 * keyframes off the host thread and within the transport budget. */
function scanlinesFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Uint8Array<ArrayBuffer> {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height * 4 !== rgba.length
  )
    throw new Error("Invalid RGBA image");
  const rowBytes = width * 4;
  const scanlines = new Uint8Array(height * (rowBytes + 1));
  for (let y = 0; y < height; y++)
    scanlines.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), y * (rowBytes + 1) + 1);
  return scanlines;
}

function be32(value: number): Uint8Array {
  return Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value);
}

function join(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(name: string, data: Uint8Array): Uint8Array {
  const body = join(new TextEncoder().encode(name), data);
  return join(be32(data.length), body, be32(crc32(body)));
}

function pngWithDeflate(width: number, height: number, deflate: Uint8Array): Uint8Array {
  const ihdr = join(be32(width), be32(height), Uint8Array.of(8, 6, 0, 0, 0));
  return join(
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflate),
    chunk("IEND", new Uint8Array(0)),
  );
}

export function pngBytesFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Uint8Array {
  const scanlines = scanlinesFromRgba(width, height, rgba);
  const blocks: Uint8Array[] = [Uint8Array.of(0x78, 0x01)];
  for (let offset = 0; offset < scanlines.length; ) {
    const length = Math.min(65535, scanlines.length - offset);
    const final = offset + length === scanlines.length;
    blocks.push(
      Uint8Array.of(final ? 1 : 0, length & 255, length >>> 8, ~length & 255, ~length >>> 8),
      scanlines.subarray(offset, offset + length),
    );
    offset += length;
  }
  let a = 1;
  let b = 0;
  for (const byte of scanlines) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  blocks.push(be32((b << 16) | a));
  return pngWithDeflate(width, height, join(...blocks));
}

/** A lossless desktop keyframe; call from a worker because scanning and
 * compression can be expensive at full native resolution. */
export async function compressedPngBytesFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Promise<Uint8Array> {
  const scanlines = scanlinesFromRgba(width, height, rgba);
  const compressor = new CompressionStream("deflate");
  const compressed = new Response(compressor.readable).arrayBuffer();
  const writer = compressor.writable.getWriter();
  await writer.write(scanlines);
  await writer.close();
  return pngWithDeflate(width, height, new Uint8Array(await compressed));
}

export function pngDataUrlFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): string {
  const png = pngBytesFromRgba(width, height, rgba);
  let binary = "";
  for (let offset = 0; offset < png.length; offset += 8192)
    binary += String.fromCharCode(...png.subarray(offset, offset + 8192));
  return `data:image/png;base64,${btoa(binary)}`;
}
