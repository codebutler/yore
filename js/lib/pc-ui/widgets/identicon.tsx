// Identicon widget — a deterministic 5×5 symmetric avatar derived from a pubkey
// hex seed (spec §Widget catalog, group "Content"). Faithful re-creation of v1's
// js/apps/buzz/identicon.js (identiconSvg/identiconImg): SHA-256 the seed bytes,
// take the first 15 bits to fill the LEFT half of a 5-column grid (3 cols × 5
// rows) mirrored to the right, and derive an HSL fill + a pale HSL background
// from the next hash bytes. The same seed always yields the same icon.
//
// PIXEL PARITY: v1 renders the pattern as an inline-SVG <img> with
// `shape-rendering="crispEdges"`. We emit the BYTE-IDENTICAL SVG (same rect
// coordinates, same `hsl(…)` color strings, same data-URI encoding) through the
// Image primitive, so the rasterized pixels match v1 exactly — NOT a Canvas
// (whose fillRect would antialias the 9.6px non-integer cell edges and drift from
// v1's crispEdges SVG).
//
// SES NOTE: the sandbox has no `crypto.subtle` (and the spec builder is sync), so
// the SHA-256 is a small pure-JS implementation (FIPS 180-4) — it produces the
// EXACT same digest as `crypto.subtle.digest("SHA-256", …)`, so the geometry +
// color match v1's async path bit-for-bit.
//
// Pure data builder, no DOM — returns an inert ElementSpec composed from the
// Image primitive. No emotion chrome of its own (the avatar IS the visual); the
// caller boxes/sizes it.
import { Image } from "../primitives.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export interface IdenticonProps {
  // Pubkey hex seed (the identity). Same seed → same icon.
  seed: string;
  // Rendered size in px (square). Default 32, matching v1's identiconSvg default.
  size?: number;
  // Alt text for the <img>.
  alt?: string;
  style?: StyleObject;
  class?: string;
}

// ── pure synchronous SHA-256 (FIPS 180-4) ────────────────────────────────────
// Matches crypto.subtle.digest("SHA-256", …) byte-for-byte. Inputs here are short
// (a pubkey hex → ≤32 bytes), so the 64-bit length field's high word is always 0.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function sha256(bytes: number[]): number[] {
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  const msg = bytes.slice();
  const bitLen = msg.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  for (let i = 7; i >= 0; i--) msg.push(Math.floor(bitLen / 2 ** (i * 8)) & 0xff);

  const w = new Array<number>(64);
  for (let i = 0; i < msg.length; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = ((msg[i + t * 4] << 24) | (msg[i + t * 4 + 1] << 16) | (msg[i + t * 4 + 2] << 8) | msg[i + t * 4 + 3]) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + hh) >>> 0;
  }

  const out: number[] = [];
  for (const h of [h0, h1, h2, h3, h4, h5, h6, h7]) {
    out.push((h >>> 24) & 0xff, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff);
  }
  return out;
}

function hexToBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16) & 0xff);
  return out;
}

// Build v1's exact SVG string for a seed + size (mirrors identiconSvg). The rect
// coordinates, color strings, and attribute order are identical to v1 so the data
// URI encodes byte-for-byte the same payload.
function identiconSvgString(seed: string, size: number): string {
  const hash = sha256(hexToBytes(seed));

  // 15 bits for the 3×5 fill pattern (left half + middle column).
  const bits = (hash[0] << 16) | (hash[1] << 8) | hash[2];

  // Color: HSL from later hash bytes — vivid but not eye-melting (v1's bounds).
  const hue = ((hash[3] * 360) / 256) | 0;
  const sat = 55 + (hash[4] % 25); // 55-80%
  const light = 38 + (hash[5] % 18); // 38-56%
  const fill = `hsl(${hue} ${sat}% ${light}%)`;
  const bg = `hsl(${hue} 30% 94%)`;

  const cell = size / 5;
  let rects = `<rect width="${size}" height="${size}" fill="${bg}"/>`;

  let bitIdx = 0;
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 5; row++) {
      const on = (bits >> bitIdx) & 1;
      bitIdx++;
      if (!on) continue;
      const x = col * cell;
      const y = row * cell;
      rects += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`;
      // Mirror to the right half (columns 4 and 3 for left columns 0 and 1).
      if (col < 2) {
        const xm = (4 - col) * cell;
        rects += `<rect x="${xm}" y="${y}" width="${cell}" height="${cell}" fill="${fill}"/>`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">${rects}</svg>`;
}

export function Identicon(props: IdenticonProps): ElementSpec {
  const size = props.size ?? 32;
  const svg = identiconSvgString(props.seed, size);
  // v1 inlines the SVG via `data:image/svg+xml;utf8,` + encodeURIComponent — same
  // src here, so the <img> rasterizes identical pixels. `image-rendering:
  // pixelated` matches the v1 gallery's render (crisp scaling of the SVG raster).
  const src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  return (
    <Image
      src={src}
      alt={props.alt ?? ""}
      width={size}
      height={size}
      class={props.class}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        imageRendering: "pixelated",
        ...(props.style ?? {}),
      }}
    />
  ) as ElementSpec;
}
