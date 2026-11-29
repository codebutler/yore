// scripts/atlas/businesses/blast.ts — the PKWARE Data Compression Library
// "implode" decompressor (the format InstallShield 3 uses inside its `.Z`
// archives), after Mark Adler's public-domain blast.c in zlib's contrib.
//
// The stream: a literal-coding byte (0 = literals uncoded, 1 = Huffman), a
// dictionary-size byte (4, 5 or 6: 1, 2 or 4 KiB), then LSB-first bits. A 0
// bit is a literal; a 1 bit a length/distance pair, with the length code 519
// ending the stream. The three Huffman tables are fixed and given here as
// run-length code lengths, exactly as blast.c gives them. Headless.

interface Huffman {
  count: Int16Array;
  symbol: Int16Array;
}

const MAXBITS = 13;

/** A canonical decoding table from compact run-length code lengths. */
function construct(rep: readonly number[], n: number): Huffman {
  const length: number[] = [];
  for (const r of rep) {
    let left = (r >> 4) + 1;
    const len = r & 15;
    while (left-- > 0) length.push(len);
  }
  if (length.length !== n) throw new Error("blast: bad table");
  const count = new Int16Array(MAXBITS + 1);
  for (const l of length) count[l] = (count[l] ?? 0) + 1;
  const offs = new Int16Array(MAXBITS + 1);
  for (let len = 1; len < MAXBITS; len++) offs[len + 1] = (offs[len] ?? 0) + (count[len] ?? 0);
  const symbol = new Int16Array(n);
  for (let s = 0; s < n; s++) {
    const l = length[s] ?? 0;
    if (l !== 0) {
      const o = offs[l] ?? 0;
      symbol[o] = s;
      offs[l] = o + 1;
    }
  }
  return { count, symbol };
}

const LITLEN = [
  11, 124, 8, 7, 28, 7, 188, 13, 76, 4, 10, 8, 12, 10, 12, 10, 8, 23, 8, 9, 7, 6, 7, 8, 7, 6, 55, 8,
  23, 24, 12, 11, 7, 9, 11, 12, 6, 7, 22, 5, 7, 24, 6, 11, 9, 6, 7, 22, 7, 11, 38, 7, 9, 8, 25, 11,
  8, 11, 9, 12, 8, 12, 5, 38, 5, 38, 5, 11, 7, 5, 6, 21, 6, 10, 53, 8, 7, 24, 10, 27, 44, 253, 253,
  253, 252, 252, 252, 13, 12, 45, 12, 45, 12, 61, 12, 45, 44, 173,
];
const LENLEN = [2, 35, 36, 53, 38, 23];
const DISTLEN = [2, 20, 53, 230, 247, 151, 248];
const BASE = [3, 2, 4, 5, 6, 7, 8, 9, 10, 12, 16, 24, 40, 72, 136, 264];
const EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];

const LITCODE = construct(LITLEN, 256);
const LENCODE = construct(LENLEN, 16);
const DISTCODE = construct(DISTLEN, 64);

/** Decompresses one DCL-imploded stream. Throws on a malformed stream. */
export function blast(input: Uint8Array): Uint8Array {
  let pos = 0;
  let bitbuf = 0;
  let bitcnt = 0;
  const out: number[] = [];

  const bits = (need: number): number => {
    let val = bitbuf;
    while (bitcnt < need) {
      if (pos >= input.length) throw new Error("blast: input ran out");
      val |= (input[pos++] ?? 0) << bitcnt;
      bitcnt += 8;
    }
    bitbuf = val >>> need;
    bitcnt -= need;
    return val & ((1 << need) - 1);
  };

  // Huffman codes are stored bit-reversed: read one bit at a time.
  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= MAXBITS; len++) {
      code |= bits(1) ^ 1;
      const count = h.count[len] ?? 0;
      if (code < first + count) return h.symbol[index + (code - first)] ?? 0;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error("blast: ran out of codes");
  };

  const lit = bits(8);
  if (lit > 1) throw new Error("blast: bad literal flag");
  const dict = bits(8);
  if (dict < 4 || dict > 6) throw new Error("blast: bad dictionary size");

  for (;;) {
    if (bits(1)) {
      const symbol = decode(LENCODE);
      const len = (BASE[symbol] ?? 0) + bits(EXTRA[symbol] ?? 0);
      if (len === 519) break;
      const dbits = len === 2 ? 2 : dict;
      const dist = (decode(DISTCODE) << dbits) + bits(dbits) + 1;
      if (dist > out.length) throw new Error("blast: distance too far back");
      for (let i = 0; i < len; i++) out.push(out[out.length - dist] ?? 0);
    } else {
      out.push(lit ? decode(LITCODE) : bits(8));
    }
  }
  return Uint8Array.from(out);
}
