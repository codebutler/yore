// FastCDC content-defined chunking — the chunker behind the VFS version
// store's chunk dedup (version-pack.ts). Pure and headless: it runs in the
// chunk worker (chunk-worker.ts) and under bun test.
//
// Implemented from Xia et al., "FastCDC: a Fast and Efficient
// Content-Defined Chunking Approach for Data Deduplication" (USENIX ATC '16)
// and its TPDS '20 extension:
//   - a Gear rolling hash: fp = (fp << 1) + GEAR[byte]. With 32-bit
//     arithmetic each fingerprint depends on the last 32 bytes only, so a
//     cut point is decided by local content and edits stay local;
//   - cut-point skipping: no cut is looked for in the first `min` bytes;
//   - normalized chunking (level 2): a harder mask (avg bits + 2) before the
//     average size and an easier one (avg bits − 2) after it, which pulls
//     chunk sizes toward the average;
//   - a hard `max`.
// The gear table is a committed constant (256 values from splitmix32 seeded
// 0x9e3779b9) — changing it would re-chunk every stored version, so it must
// never change.
//
// Sizes default to 4 / 16 / 64 KiB (min / avg / max): small enough that a
// one-line edit to a 5 MB text file re-stores ~16 KiB, large enough that a
// 30 KB .wrench file is two or three chunks and per-chunk overhead (a
// SHA-256 id, an IDB row) stays negligible.

export const CDC_MIN = 4 * 1024;
export const CDC_AVG = 16 * 1024;
export const CDC_MAX = 64 * 1024;

// prettier-ignore
const GEAR = new Uint32Array([
  0x3cd6e3f3, 0x1b147dcc, 0x4c081dbf, 0x487981ab, 0xdb408c9d, 0x78bc1b8f,
  0xd83072e5, 0x65cbdd54, 0x1f4b8cef, 0x91783bb0, 0x0231739b, 0x2aa96dd0,
  0xb42bc0b0, 0x04e90bf5, 0xe2ad51ba, 0x79f70494, 0x010b6880, 0xa4523835,
  0xceeb36b7, 0xd939ff68, 0xb18c6441, 0xdd507b42, 0x5db59265, 0x33469494,
  0xa65d9b7a, 0x57dcb96b, 0x1b486183, 0xe411ddc1, 0x3e2cf241, 0x9e2ea24f,
  0xb7fbe3e5, 0xa452933a, 0x1e712332, 0x52df2e19, 0x336bd315, 0x56d396d2,
  0xf857a331, 0x4fe97da7, 0x9b972a46, 0x9d3e0d8a, 0xa6ece606, 0xc5c7990c,
  0x17d886bf, 0x62ce7c21, 0x827e3843, 0xb9d7427c, 0x17891ea1, 0xd0f0e17a,
  0x5139a741, 0xa3d32f02, 0xdb12a15c, 0x13b3abcf, 0x730c5f25, 0x1db71420,
  0xf9435a88, 0x51ee6af8, 0xaf1ea67f, 0x71d9cb92, 0x3e2c1c4e, 0x1d6722cf,
  0xf9d656f3, 0x2f16c17e, 0xf8262992, 0x8e0ce9df, 0xae71f440, 0x578ec0a1,
  0xff95d72e, 0x09b28281, 0xaf7e56b5, 0x535a0944, 0xb7e2d8d3, 0xf5e7b311,
  0x974b2094, 0xc73099c2, 0xb361d660, 0x171c8432, 0x7263cad3, 0xc661216e,
  0xb1a0ebca, 0x6b48aa35, 0x6ed7a14a, 0xe1fef49f, 0x86a1c4e4, 0xf918b5f7,
  0x8a927e91, 0xcb840f04, 0xeddfc8e4, 0xc6a57eea, 0x52fb3d10, 0xa57c5997,
  0x2b1613bc, 0x8a6d276d, 0x0207f551, 0xe7a5e850, 0x13cea631, 0x1e8c037e,
  0xf2ebe3a2, 0xee6e1ac7, 0x45516e65, 0xf23f1fc4, 0x40f455eb, 0xdc72791b,
  0xfc0df56d, 0xb81049b8, 0x68f4a814, 0x7740174d, 0x8fd60c81, 0x59d7d340,
  0xf20f0d94, 0xb28913b6, 0x5b53b292, 0x85f6b629, 0xf4e7d086, 0x8d4f664d,
  0x5deac120, 0xe12de03b, 0x180e3ac5, 0x53b4b547, 0x95236d9e, 0xd640b398,
  0x121a5de7, 0x00d4705e, 0xf3adade7, 0x394b58d3, 0x0846cd67, 0x263fc0dc,
  0x7740d790, 0xea96dbee, 0xc9475489, 0xd59585de, 0x31a2aaed, 0x27ed7197,
  0x5f277bb1, 0x99eb0bc5, 0xff2aae5c, 0xda5a360c, 0x0aa75661, 0x649cb1b3,
  0x5efdad6b, 0xdd4f68d4, 0x86a72ca7, 0x4201f089, 0xc0cf4c58, 0x4111e2d2,
  0x656db74e, 0x20c923ad, 0x0b1feae4, 0x11fc38af, 0x75c2de95, 0x46511ee8,
  0x1051ab6b, 0x5124132d, 0xa2bcf41c, 0x780a25ca, 0xa77ab8ef, 0x7568dcf2,
  0x0ae6d15b, 0xca78a349, 0xb44bd742, 0x7582df18, 0x5411a023, 0x5a24ec5c,
  0x1b86acb9, 0xe3045cf5, 0xc3fce93e, 0x68e0e9d5, 0xb134a60d, 0x473ec5b6,
  0xc7d4310f, 0x499ce9f2, 0xe4f07dfe, 0x78c0030c, 0xd80e4856, 0x679081d5,
  0x294c18b2, 0xf46a4da8, 0x8d4bfdd5, 0x3ce18773, 0x164651b0, 0x50ecaf39,
  0x7f54d75f, 0xe8fa74c9, 0x55f57765, 0xc1b3d479, 0xd78edfbb, 0xcee185e4,
  0x8d3308c3, 0xdc5e7b20, 0x6f8bb72c, 0x3ba5ecfc, 0xaa3810b3, 0x8fe02fe6,
  0x59ea6896, 0x77a409b3, 0xe4560ba4, 0x1a1ccf8f, 0x113886bf, 0xc60f5761,
  0x91b9b088, 0x953a8f2e, 0xa7322d19, 0xed6b269a, 0x81e8abd6, 0x48ed2806,
  0xfd3ccd9b, 0xbbb44b1f, 0x2c74ec81, 0x5e3a84fd, 0xb16f8d03, 0xdbb4ad77,
  0xb8a3293b, 0x32128d44, 0x7e89cbbb, 0xe974d366, 0xeb40472b, 0x03896f70,
  0x70194b8f, 0x1d26d9ca, 0x25ad6ab3, 0xfe6533b9, 0xd8791a20, 0x178c7126,
  0xb6a76525, 0x70a25af9, 0xfc638b1d, 0xe09c6b34, 0x3ad8cc2f, 0xfebbf8f6,
  0x1ba4ef3c, 0xa53929be, 0xfca7a6a6, 0x0b297e98, 0x1e85ea05, 0x87937090,
  0x241a1419, 0xfc8e41d5, 0x7090c36b, 0xc6fc0abf, 0xecfa7355, 0xbcd89f9e,
  0x41ccf740, 0x5b6ff5e4, 0xe6e7a8c8, 0xaea6365a, 0xc45b4b12, 0x0dc59e78,
  0x46e44e4c, 0x2f04aeac, 0xa6f1d794, 0x8926bc2e, 0xff7450de, 0xed5bcf43,
  0x4c7f81b9, 0x8987eb0e, 0x7970d887, 0xa63799a4,
]);

// A mask with `bits` one-bits spread over the fingerprint's high half
// downward (bit 31, 29, 27, …): the paper's zero-padded masks, which widen
// the window of bytes a cut decision depends on.
function spreadMask(bits: number): number {
  let m = 0;
  for (let i = 0; i < bits; i++) m |= 1 << (31 - 2 * i);
  return m >>> 0;
}

export interface CdcOptions {
  min?: number;
  avg?: number;
  max?: number;
}

/** The length of the first chunk of `src` from `start` (FastCDC). */
function cutPoint(
  src: Uint8Array,
  start: number,
  end: number,
  min: number,
  avg: number,
  max: number,
  maskS: number,
  maskL: number,
): number {
  let n = end - start;
  if (n <= min) return n;
  if (n > max) n = max;
  const normal = Math.min(avg, n);
  let fp = 0;
  let i = min;
  for (; i < normal; i++) {
    const byte = src[start + i];
    const gear = byte === undefined ? undefined : GEAR[byte];
    if (gear === undefined) throw new RangeError("FastCDC source ended unexpectedly");
    fp = ((fp << 1) + gear) >>> 0;
    if ((fp & maskS) === 0) return i + 1;
  }
  for (; i < n; i++) {
    const byte = src[start + i];
    const gear = byte === undefined ? undefined : GEAR[byte];
    if (gear === undefined) throw new RangeError("FastCDC source ended unexpectedly");
    fp = ((fp << 1) + gear) >>> 0;
    if ((fp & maskL) === 0) return i + 1;
  }
  return n;
}

/** The same one chunk at a time, for whoever does other work between. */
export function* fastcdcCuts(src: Uint8Array, opts: CdcOptions = {}): Generator<number, void> {
  const min = opts.min ?? CDC_MIN;
  const avg = opts.avg ?? CDC_AVG;
  const max = opts.max ?? CDC_MAX;
  const bits = Math.round(Math.log2(avg));
  const maskS = spreadMask(Math.min(16, bits + 2));
  const maskL = spreadMask(bits - 2);
  let pos = 0;
  while (pos < src.length) {
    const len = cutPoint(src, pos, src.length, min, avg, max, maskS, maskL);
    yield len;
    pos += len;
  }
}

/**
 * Split `src` into content-defined chunks; returns the chunk lengths (they
 * sum to src.length). Empty input has no chunks.
 */
export function fastcdc(src: Uint8Array, opts: CdcOptions = {}): number[] {
  return [...fastcdcCuts(src, opts)];
}
