// Magic-byte sniffer. Given the first ~32 bytes of a file, return
// { kind, mime } when a known signature matches, or null. Authoritative
// over file extension — a .mp3 with PNG bytes is an image.
//
// Used by the indexing pass in library.js. Falls back to extension when
// the signature is ambiguous or the file is too small to inspect.

const A = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

const SIG_ID3 = A("ID3");
const SIG_FLAC = A("fLaC");
const SIG_MTHD = A("MThd");
const SIG_OGG = A("OggS");
const SIG_RIFF = A("RIFF");
const SIG_WAVE = A("WAVE");
const SIG_WEBP = A("WEBP");
const SIG_FTYP = A("ftyp");
const SIG_EBML = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
const SIG_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SIG_JPEG = new Uint8Array([0xff, 0xd8, 0xff]);
const SIG_GIF87 = A("GIF87a");
const SIG_GIF89 = A("GIF89a");
const SIG_BMP = A("BM");
const SIG_PDF = A("%PDF");
const SIG_ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

// ISO-BMFF brands. Audio-only brands shipped first; everything else
// defaults to video.
const AUDIO_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "M4R "]);
const VIDEO_BRANDS = new Set(["mp42", "mp41", "isom", "avc1", "qt  ", "M4V ", "iso2"]);

function startsWith(bytes, sig, off = 0) {
  if (bytes.byteLength < off + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[off + i] !== sig[i]) return false;
  return true;
}

function asciiAt(bytes, off, len) {
  if (bytes.byteLength < off + len) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[off + i]);
  return s;
}

// UTF-8 heuristic for the text fallback: high ratio of printable ASCII
// or valid multi-byte sequences in the first 1 KB, no NULs.
function looksLikeText(bytes) {
  const n = Math.min(bytes.byteLength, 1024);
  if (!n) return false;
  let printable = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b === 9 || b === 10 || b === 13) {
      printable++;
      continue;
    }
    if (b >= 32 && b < 127) {
      printable++;
      continue;
    }
    if (b >= 0xc2 && b <= 0xf4) {
      printable++;
      continue;
    } // start of UTF-8 multi
    if (b >= 0x80 && b <= 0xbf) {
      printable++;
      continue;
    } // UTF-8 continuation
  }
  return printable / n >= 0.95;
}

export function sniffMagic(bytes) {
  if (!bytes || bytes.byteLength < 4) return null;

  // ── Audio ──
  if (startsWith(bytes, SIG_ID3)) return { kind: "audio", mime: "audio/mpeg" };
  // MPEG frame sync (no ID3 tag): 0xFF Ex/Fx
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    return { kind: "audio", mime: "audio/mpeg" };
  }
  if (startsWith(bytes, SIG_FLAC)) return { kind: "audio", mime: "audio/flac" };
  if (startsWith(bytes, SIG_MTHD)) return { kind: "audio", mime: "audio/midi" };
  if (startsWith(bytes, SIG_OGG)) {
    // Peek into the first page to distinguish Opus from Vorbis.
    if (asciiAt(bytes, 28, 5) === "OpusH") return { kind: "audio", mime: "audio/opus" };
    return { kind: "audio", mime: "audio/ogg" };
  }

  // RIFF: WAV (audio) or WEBP (image)
  if (startsWith(bytes, SIG_RIFF)) {
    if (startsWith(bytes, SIG_WEBP, 8)) return { kind: "image", mime: "image/webp" };
    if (startsWith(bytes, SIG_WAVE, 8)) return { kind: "audio", mime: "audio/wav" };
  }

  // ISO-BMFF (mp4/m4a/mov): bytes 4..8 are 'ftyp', then 4-byte brand.
  if (startsWith(bytes, SIG_FTYP, 4)) {
    const brand = asciiAt(bytes, 8, 4);
    if (AUDIO_BRANDS.has(brand)) return { kind: "audio", mime: "audio/mp4" };
    if (brand === "qt  " || brand === "qt") return { kind: "video", mime: "video/quicktime" };
    // Default unknown brand → video (most isom files are video).
    return { kind: "video", mime: VIDEO_BRANDS.has(brand) ? "video/mp4" : "video/mp4" };
  }

  // ── Image ──
  if (startsWith(bytes, SIG_PNG)) return { kind: "image", mime: "image/png" };
  if (startsWith(bytes, SIG_JPEG)) return { kind: "image", mime: "image/jpeg" };
  if (startsWith(bytes, SIG_GIF87) || startsWith(bytes, SIG_GIF89)) {
    return { kind: "image", mime: "image/gif" };
  }
  if (startsWith(bytes, SIG_BMP)) return { kind: "image", mime: "image/bmp" };

  // ── Video (non-ISO) ──
  if (startsWith(bytes, SIG_EBML)) return { kind: "video", mime: "video/webm" };

  // ── Doc / archive ──
  if (startsWith(bytes, SIG_PDF)) return { kind: "doc", mime: "application/pdf" };
  if (startsWith(bytes, SIG_ZIP)) return { kind: "archive", mime: "application/zip" };

  // ── SVG / XML / generic text ──
  // SVG can start with '<?xml' or directly '<svg'; check the first ~2 KB
  // for an `<svg` tag (case-insensitive).
  const headAscii = asciiAt(bytes, 0, Math.min(bytes.byteLength, 256));
  if (/^<\?xml/i.test(headAscii) || /^<svg/i.test(headAscii)) {
    if (/<svg/i.test(headAscii)) return { kind: "image", mime: "image/svg+xml" };
  }
  if (looksLikeText(bytes)) return { kind: "doc", mime: "text/plain" };

  return null;
}
