// RGBA → PNG data URL for plugin-extracted file icons (classic Mac
// ICN#/icl8 families, PE .ico entries). Uses OffscreenCanvas so it
// works from any context; returns null where no canvas exists (bun
// tests import the pure decoders directly and never call this).
//
// Deliberately main-thread: every caller feeds a bounded decode
// (≤ 48×48×4 bytes for Mac families, ≤ 256×256 for ICO) — microseconds
// of CPU, well under the workers rule's ~50ms carve-out. If a future
// plugin feeds unbounded pixels, move this behind a module worker
// (macintalk pattern) rather than growing the budget.

export async function rgbaToDataUrl(
  rgba: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
): Promise<string | null> {
  if (typeof OffscreenCanvas === "undefined") return null;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i++) {
      const byte = buf[i];
      if (byte === undefined) throw new RangeError("Invalid PNG byte index");
      bin += String.fromCharCode(byte);
    }
    return "data:image/png;base64," + btoa(bin);
  } catch {
    return null;
  }
}
