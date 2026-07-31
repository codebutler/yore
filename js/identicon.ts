// Deterministic identicon avatars derived from a user's pubkey. Renders
// a 5x5 symmetric grid (jdenticon-style) as inline SVG. The same pubkey
// always produces the same icon — your icon is your identity. Shared helper
// (Buzz buddy/IM/get-info avatars + Chirp's profile/feed avatar fallback);
// callers that want their own class use identiconSvg() and build the <img>.
//
// Algorithm: SHA-256 the pubkey, use first 15 bits to fill the LEFT half
// of a 5-column grid (3 columns × 5 rows), mirror to the right. Use the
// next 24 bits as HSL components for the fill color.

const svgCache = new Map();

async function sha256(bytes: BufferSource) {
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(buf);
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

export async function identiconSvg(pubkeyHex: string, size = 32) {
  const cacheKey = pubkeyHex + ":" + size;
  if (svgCache.has(cacheKey)) return svgCache.get(cacheKey);

  const hash = await sha256(hexToBytes(pubkeyHex));

  // 15 bits for the 3×5 fill pattern (left half + middle column).
  const bits = (hash[0] << 16) | (hash[1] << 8) | hash[2];

  // Color: HSL from later hash bytes. Constrain to vivid but not eye-melting.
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

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">${rects}</svg>`;
  svgCache.set(cacheKey, svg);
  return svg;
}

export function identiconImg(pubkeyHex: string, size = 32, alt = "") {
  // Returns an <img> element with the SVG inlined via data URI. Async
  // because the SVG itself is async.
  const img = document.createElement("img");
  img.className = "yore-buzz-identicon";
  img.width = size;
  img.height = size;
  img.alt = alt;
  identiconSvg(pubkeyHex, size).then((svg) => {
    img.src = "data:image/svg+xml;utf8," + encodeURIComponent(svg);
  });
  return img;
}
