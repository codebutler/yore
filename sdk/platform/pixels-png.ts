/** Synchronous RGBA → PNG for tiny platform images such as guest cursors.
 * Stored DEFLATE blocks keep this available in native workers without a DOM,
 * a native codec, or an asynchronous CompressionStream. */
export function pngBytesFromRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Uint8Array {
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

  const be32 = (value: number) => Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value);
  const join = (...parts: Uint8Array[]) => {
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return bytes;
  };
  const crc32 = (bytes: Uint8Array) => {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (name: string, data: Uint8Array) => {
    const body = join(new TextEncoder().encode(name), data);
    return join(be32(data.length), body, be32(crc32(body)));
  };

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
  const ihdr = join(be32(width), be32(height), Uint8Array.of(8, 6, 0, 0, 0));
  const png = join(
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk("IHDR", ihdr),
    chunk("IDAT", join(...blocks)),
    chunk("IEND", new Uint8Array(0)),
  );
  return png;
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
