// Pure sha256 verification for downloaded package bytes. Uses Web Crypto
// (available in the browser and under bun), so this module imports cleanly
// headless.

import type { Sha256WorkerRequest, Sha256WorkerReply } from "./sha256-protocol.ts";
import { workerHost } from "../../../platform/worker-host.ts";

/** Content read a part at a time (openReadSource): a file that is not a Blob
 *  over the disk everywhere. */
export interface PieceSource {
  readonly size: number;
  read(at: number, count: number): Promise<Uint8Array>;
}

/** @param {Uint8Array|ArrayBuffer|Blob} bytes */
export async function sha256Hex(bytes: Uint8Array | ArrayBuffer | Blob) {
  // A Blob may be multi-GB and can't be turned into one ArrayBuffer (exceeds the
  // max length), so stream it. crypto.subtle.digest is fine for in-memory data.
  if (typeof Blob !== "undefined" && bytes instanceof Blob) return sha256HexOfBlob(bytes);
  const bufRaw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBuffer);
  const digest = await crypto.subtle.digest("SHA-256", /** @type {any} */ (bufRaw) as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {Uint8Array|ArrayBuffer|Blob} bytes
 * @param {string} expectedHex
 */
export async function verifyBytes(bytes: Uint8Array | ArrayBuffer | Blob, expectedHex: string) {
  return (await sha256Hex(bytes)) === expectedHex.toLowerCase();
}

// ── Streaming sha256 (for multi-GB blobs) ────────────────────────────────────
// crypto.subtle.digest has NO incremental/streaming API — it needs the whole
// payload as one contiguous BufferSource. A disc package can be several GB,
// which exceeds the engine's max ArrayBuffer length (e.g. the 2.34 GB Atlas '92
// disc → "RangeError: Array buffer allocation failed"). So the install path
// keeps the download as a disk-backed Blob and hashes it slice-by-slice through
// this small pure-JS SHA-256 (FIPS 180-4), never materializing the whole file.

// prettier-ignore
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function at<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined)
    throw new RangeError(`SHA-256 buffer index ${String(index)} is out of range`);
  return value;
}

export class Sha256 {
  h: Uint32Array;
  block: Uint8Array;
  blockLen: number;
  total: number;
  w: Uint32Array;

  constructor() {
    this.h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
      0x5be0cd19,
    ]);
    this.block = new Uint8Array(64); // partial 64-byte block buffer
    this.blockLen = 0;
    this.total = 0; // total bytes hashed (exact as a JS number to 2^53)
    this.w = new Uint32Array(64);
  }

  /** @param {Uint8Array} data */
  update(data: Uint8Array) {
    this.total += data.length;
    let i = 0;
    const n = data.length;
    while (i < n) {
      const take = Math.min(64 - this.blockLen, n - i);
      this.block.set(data.subarray(i, i + take), this.blockLen);
      this.blockLen += take;
      i += take;
      if (this.blockLen === 64) {
        this._compress(this.block);
        this.blockLen = 0;
      }
    }
    return this;
  }

  /** @param {Uint8Array} block 64 bytes */
  _compress(block: Uint8Array) {
    const w = this.w;
    for (let t = 0; t < 16; t++) {
      const o = t * 4;
      w[t] =
        (at(block, o) << 24) |
        (at(block, o + 1) << 16) |
        (at(block, o + 2) << 8) |
        at(block, o + 3);
    }
    for (let t = 16; t < 64; t++) {
      const x = at(w, t - 15),
        y = at(w, t - 2);
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[t] = (at(w, t - 16) + s0 + at(w, t - 7) + s1) | 0;
    }
    let a = at(this.h, 0),
      b = at(this.h, 1),
      c = at(this.h, 2),
      d = at(this.h, 3),
      e = at(this.h, 4),
      f = at(this.h, 5),
      g = at(this.h, 6),
      h = at(this.h, 7);
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + at(K, t) + at(w, t)) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    const H = this.h;
    H[0] = (at(H, 0) + a) | 0;
    H[1] = (at(H, 1) + b) | 0;
    H[2] = (at(H, 2) + c) | 0;
    H[3] = (at(H, 3) + d) | 0;
    H[4] = (at(H, 4) + e) | 0;
    H[5] = (at(H, 5) + f) | 0;
    H[6] = (at(H, 6) + g) | 0;
    H[7] = (at(H, 7) + h) | 0;
  }

  /** Finalize and return the lowercase hex digest. */
  digest() {
    const bitLen = this.total * 8; // exact for files < 2^50 bytes
    // Append 0x80, then zero-pad so the 8-byte length lands at a block boundary.
    const pad = [0x80];
    const padLen = (this.blockLen < 56 ? 56 : 120) - this.blockLen;
    for (let i = 1; i < padLen; i++) pad.push(0);
    // 64-bit big-endian bit length (split to stay within exact integer math).
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    pad.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
    pad.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);
    this.update(new Uint8Array(pad));
    let out = "";
    for (let i = 0; i < 8; i++) out += at(this.h, i).toString(16).padStart(8, "0");
    return out;
  }
}

/**
 * Streaming sha256 of a Blob — reads it in slices so it never holds the whole
 * (possibly multi-GB) file in memory at once. Returns the lowercase hex digest.
 * @param {Blob} blob
 * @param {{ onProgress?: (done:number, total:number)=>void, sliceBytes?: number }} [opts]
 */
export async function sha256HexOfBlob(
  blob: Blob,
  {
    onProgress,
    sliceBytes = 8 * 1024 * 1024,
  }: { onProgress?: (done: number, total: number) => void; sliceBytes?: number } = {},
) {
  const hasher = new Sha256();
  const total = blob.size;
  for (let off = 0; off < total; off += sliceBytes) {
    const end = Math.min(off + sliceBytes, total);
    hasher.update(new Uint8Array(await blob.slice(off, end).arrayBuffer()));
    onProgress?.(end, total);
  }
  return hasher.digest();
}

/**
 * Streaming sha256 of a Blob, run in a Worker so the tens-of-seconds of pure-JS
 * hashing for a multi-GB disc don't jank the desktop (#397). Each desktop host
 * supplies module workers. Failures reject instead of silently moving expensive
 * computation back onto the calling thread.
 * @param {Blob} blob
 * @param {{ onProgress?: (done:number, total:number)=>void, sliceBytes?: number }} [opts]
 * @returns {Promise<string>}
 */
export async function sha256HexOfBlobOffThread(
  blob: Blob | PieceSource,
  opts: { onProgress?: (done: number, total: number) => void; sliceBytes?: number } = {},
): Promise<string> {
  return sha256HexInWorker(blob, opts);
}

async function sha256HexInWorker(
  content: Blob | PieceSource,
  {
    onProgress,
    sliceBytes = 8 * 1024 * 1024,
  }: { onProgress?: (done: number, total: number) => void; sliceBytes?: number } = {},
): Promise<string> {
  const owned = workerHost().createModuleWorker(new URL("./sha256-worker.ts", import.meta.url));
  const { worker, signal } = owned;
  try {
    return await new Promise((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener(
        "abort",
        () => {
          // AbortSignal reasons are caller-owned values; do not wrap or replace them.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(signal.reason);
        },
        { once: true },
      );
      let sent = 0;
      const sendNext = async (source: PieceSource) => {
        const left = source.size - sent;
        const piece = left > 0 ? await source.read(sent, Math.min(sliceBytes, left)) : null;
        // A file cut short since is not what was asked about.
        if (piece?.length === 0) throw new Error("The file is shorter than it was");
        if (signal.aborted) return;
        if (piece) {
          sent += piece.length;
          onProgress?.(sent, source.size);
        }
        worker.postMessage({ piece } satisfies Sha256WorkerRequest);
      };
      worker.onmessage = (e: MessageEvent<Sha256WorkerReply>) => {
        const msg = e.data;
        switch (msg.type) {
          case "next":
            if (!(content instanceof Blob)) sendNext(content).catch(reject);
            break;
          case "progress":
            onProgress?.(msg.done, msg.total);
            break;
          case "done":
            resolve(msg.hex);
            break;
          case "error":
            reject(new Error(msg.message));
            break;
        }
      };
      worker.onerror = (e) => {
        reject(new Error(e.message || "sha256 worker error"));
      };
      if (content instanceof Blob)
        worker.postMessage({ blob: content, sliceBytes } satisfies Sha256WorkerRequest);
      else sendNext(content).catch(reject);
    });
  } finally {
    await owned.dispose();
  }
}

/**
 * @param {Blob} blob
 * @param {string} expectedHex
 * @param {{ onProgress?: (done:number, total:number)=>void }} [opts]
 */
export async function verifyBlob(
  blob: Blob | PieceSource,
  expectedHex: string,
  opts: { onProgress?: (done: number, total: number) => void } = {},
) {
  return (await sha256HexOfBlobOffThread(blob, opts)) === expectedHex.toLowerCase();
}
