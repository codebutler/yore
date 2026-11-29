// Deterministic identicon avatars derived from a user's pubkey. Renders
// a 5x5 symmetric grid (jdenticon-style) as inline SVG. The same pubkey
// always produces the same icon — your icon is your identity. Shared helper
// (Buzz buddy/IM/get-info avatars + Chirp's profile/feed avatar fallback);
// callers use identiconSvg() as a renderer-owned Image source.
//
// Algorithm: SHA-256 the pubkey, use first 15 bits to fill the LEFT half
// of a 5-column grid (3 columns × 5 rows), mirror to the right. Use the
// next 24 bits as HSL components for the fill color.

const svgCache = new Map<string, string>();

async function sha256(bytes: BufferSource) {
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(buf);
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** `#rrggbb` for an HSL colour. SVG 1.1 colours only: Skia's SVG parser (the
 *  native desktop's) reads no CSS Color 4 `hsl(h s% l%)`, and drew black. */
export function hslHex(hue: number, sat: number, light: number): string {
  const s = sat / 100;
  const l = light / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export async function identiconSvg(pubkeyHex: string, size = 32): Promise<string> {
  const cacheKey = pubkeyHex + ":" + String(size);
  const cached = svgCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const hash = await sha256(hexToBytes(pubkeyHex));

  // 15 bits for the 3×5 fill pattern (left half + middle column).
  const byte0 = hash[0];
  const byte1 = hash[1];
  const byte2 = hash[2];
  const byte3 = hash[3];
  const byte4 = hash[4];
  const byte5 = hash[5];
  if (
    byte0 === undefined ||
    byte1 === undefined ||
    byte2 === undefined ||
    byte3 === undefined ||
    byte4 === undefined ||
    byte5 === undefined
  )
    throw new Error("SHA-256 returned an incomplete digest");
  const bits = (byte0 << 16) | (byte1 << 8) | byte2;

  // Color: HSL from later hash bytes. Constrain to vivid but not eye-melting.
  const hue = ((byte3 * 360) / 256) | 0;
  const sat = 55 + (byte4 % 25); // 55-80%
  const light = 38 + (byte5 % 18); // 38-56%
  const fill = hslHex(hue, sat, light);
  const bg = hslHex(hue, 30, 94);

  const cell = size / 5;
  let rects = `<rect width="${String(size)}" height="${String(size)}" fill="${bg}"/>`;

  let bitIdx = 0;
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 5; row++) {
      const on = (bits >> bitIdx) & 1;
      bitIdx++;
      if (!on) continue;
      const x = col * cell;
      const y = row * cell;
      rects += `<rect x="${String(x)}" y="${String(y)}" width="${String(cell)}" height="${String(cell)}" fill="${fill}"/>`;
      // Mirror to the right half (columns 4 and 3 for left columns 0 and 1).
      if (col < 2) {
        const xm = (4 - col) * cell;
        rects += `<rect x="${String(xm)}" y="${String(y)}" width="${String(cell)}" height="${String(cell)}" fill="${fill}"/>`;
      }
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(size)}" height="${String(size)}" viewBox="0 0 ${String(size)} ${String(size)}" shape-rendering="crispEdges">${rects}</svg>`;
  svgCache.set(cacheKey, svg);
  return svg;
}
