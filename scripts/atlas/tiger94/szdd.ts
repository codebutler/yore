// scripts/atlas/tiger94/szdd.ts
// Microsoft's SZDD compression (COMPRESS.EXE / EXPAND.EXE, the files whose
// last extension letter is "_"): a 14-byte header — "SZDD", 88 F0 27 33,
// the mode "A", the replaced extension letter, the expanded length (u32) —
// then LZSS over a 4 KB window that starts filled with spaces, written from
// 4096 − 16. Each flag byte covers eight items, low bit first: 1 is a
// literal byte, 0 a two-byte match (offset = lo | (hi & 0xF0) << 4, length
// = (hi & 0x0F) + 3). ABI's STREETS disc ships GC_CTYST.DB_ this way. Pure.

const MAGIC = [0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33];

/** An SZDD file's expanded bytes and the extension letter its "_" stands for ("" when none). */
export function expandSzdd(file: Uint8Array): { bytes: Uint8Array; lastChar: string } {
  if (file.length < 14 || MAGIC.some((b, i) => file[i] !== b))
    throw new Error("not an SZDD file (no SZDD header)");
  if (file[8] !== 0x41) throw new Error(`SZDD mode ${String(file[8])}, not A`);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const length = view.getUint32(10, true);
  const out = new Uint8Array(length);
  const win = new Uint8Array(4096).fill(0x20);
  let pos = 4096 - 16;
  let o = 0;
  let i = 14;
  const byte = (): number => {
    if (i >= file.length)
      throw new Error(`SZDD data ends after ${String(o)} of ${String(length)} bytes`);
    return file[i++] ?? 0;
  };
  while (o < length) {
    const flags = byte();
    for (let bit = 0; bit < 8 && o < length; bit++) {
      if (flags & (1 << bit)) {
        const c = byte();
        out[o++] = c;
        win[pos] = c;
        pos = (pos + 1) & 4095;
        continue;
      }
      const lo = byte();
      const hi = byte();
      const off = lo | ((hi & 0xf0) << 4);
      const len = (hi & 0x0f) + 3;
      for (let k = 0; k < len && o < length; k++) {
        const c = win[(off + k) & 4095] ?? 0;
        out[o++] = c;
        win[pos] = c;
        pos = (pos + 1) & 4095;
      }
    }
  }
  const last = file[9] ?? 0;
  return { bytes: out, lastChar: last ? String.fromCharCode(last) : "" };
}
