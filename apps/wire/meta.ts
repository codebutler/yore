import { promiseFrom } from "../../sdk/std/promise.ts";
// Metadata extractors for Wire's library indexer. Hand-rolled binary
// parsers for the common container formats. Each parser is bounded —
// it never reads past the input array and tolerates corrupt headers
// (returns null on failure). Every entry-point is wrapped in try/catch
// in extractMeta() so a single malformed file never tanks a whole scan.
//
// v1 covers the formats most likely to land in /Home/Shared:
//   audio:  ID3v2 (mp3) + MPEG frame parse, ID3v1 (mp3 tail), WAV fmt
//           chunk, MIDI MThd identification.
//   image:  PNG IHDR, JPEG SOFn scan, GIF logical screen, WebP VP8X.
//
// Ogg/Vorbis, FLAC, and MP4 ilst atoms are deferred (kind is still
// classified correctly by magic.js; their tag fields just stay empty).

import type { Row } from "./library.ts";

export function extractMeta(row: Row, bytes: Uint8Array) {
  return promiseFrom(() => {
    try {
      switch (row.kind) {
        case "audio":
          return extractAudio(row, bytes);
        case "image":
          return extractImage(row, bytes);
        case "doc":
          return extractDoc(bytes);
        default:
          return null;
      }
    } catch (e) {
      console.warn("[wire/meta] extract failed for", row.path, e);
      return null;
    }
  });
}

// ── Audio dispatcher ───────────────────────────────────────────────

function extractAudio(row: { mime: string | null; ext: string }, bytes: Uint8Array) {
  // MIDI: nothing reliable to extract without walking events.
  if (row.mime === "audio/midi" || row.ext === "mid" || row.ext === "midi") {
    return { format: "midi" };
  }
  // WAV
  if (row.mime === "audio/wav" || row.ext === "wav") {
    return parseWav(bytes);
  }
  // MP3 (ID3v2 + frame parse, or ID3v1 tail)
  if (row.mime === "audio/mpeg" || row.ext === "mp3") {
    return parseMp3(bytes);
  }
  return null;
}

// ── ID3v2 / MP3 ────────────────────────────────────────────────────

interface Id3Fields {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  trackNo?: number;
  year?: number;
  genre?: string;
}

interface Mp3Meta extends Id3Fields {
  bitrateKbps?: number;
  sampleRateHz?: number;
  channels?: number;
  durationSec?: number;
}

function parseMp3(bytes: Uint8Array): Mp3Meta | null {
  let meta: Mp3Meta = {};
  let frameOffset = 0;

  if (bytes.byteLength >= 10 && asciiAt(bytes, 0, 3) === "ID3") {
    const version = byteAt(bytes, 3);
    const flags = byteAt(bytes, 5);
    const tagSize = syncsafe(bytes, 6);
    if (tagSize > 0 && tagSize + 10 < bytes.byteLength) {
      meta = { ...meta, ...parseID3v2(bytes.subarray(10, 10 + tagSize), version) };
      frameOffset = 10 + tagSize;
      // Footer flag adds another 10 bytes.
      if (flags & 0x10) frameOffset += 10;
    }
  }

  // ID3v1 footer fallback for any missing fields.
  if (bytes.byteLength >= 128) {
    const tail = bytes.subarray(bytes.byteLength - 128);
    if (asciiAt(tail, 0, 3) === "TAG") {
      const id3v1 = parseID3v1(tail);
      for (const [k, v] of Object.entries(id3v1) as [keyof Id3Fields, unknown][]) {
        if (v && !meta[k]) (meta as Record<string, unknown>)[k] = v;
      }
    }
  }

  // First MPEG audio frame: bitrate + sample rate + channels + duration.
  const frame = findMpegFrame(bytes, frameOffset);
  if (frame) {
    meta.bitrateKbps = frame.bitrate;
    meta.sampleRateHz = frame.sampleRate;
    meta.channels = frame.channels;
    // VBR header inside the first frame can give exact frame count.
    const xing = findXing(bytes, frame.offset);
    if (xing && xing.frames && xing.samplesPerFrame && frame.sampleRate) {
      meta.durationSec = (xing.frames * xing.samplesPerFrame) / frame.sampleRate;
    } else if (frame.bitrate) {
      // CBR estimate: bytes / (bitrate * 125) — bitrate kbps * 1000 / 8.
      meta.durationSec = (bytes.byteLength - frameOffset) / (frame.bitrate * 125);
    }
  }

  return Object.keys(meta).length ? meta : null;
}

function parseID3v2(bytes: Uint8Array, version: number): Id3Fields {
  const out: Id3Fields = {};
  const isV2 = version === 2; // 3-char frame ids in v2; 4-char in v3/4
  let i = 0;
  while (i < bytes.byteLength - 10) {
    const idLen = isV2 ? 3 : 4;
    const id = asciiAt(bytes, i, idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break; // ran into padding
    let size;
    if (isV2) {
      size = (byteAt(bytes, i + 3) << 16) | (byteAt(bytes, i + 4) << 8) | byteAt(bytes, i + 5);
      i += 6;
    } else if (version >= 4) {
      size = syncsafe(bytes, i + 4);
      i += 10;
    } else {
      size =
        (byteAt(bytes, i + 4) << 24) |
        (byteAt(bytes, i + 5) << 16) |
        (byteAt(bytes, i + 6) << 8) |
        byteAt(bytes, i + 7);
      i += 10;
    }
    if (size <= 0 || i + size > bytes.byteLength) break;
    const data = bytes.subarray(i, i + size);
    const text = readId3Text(data);
    switch (id) {
      case "TIT2":
      case "TT2":
        out.title = text;
        break;
      case "TPE1":
      case "TP1":
        out.artist = text;
        break;
      case "TPE2":
      case "TP2":
        out.albumArtist = text;
        break;
      case "TALB":
      case "TAL":
        out.album = text;
        break;
      case "TRCK":
      case "TRK":
        out.trackNo = parseInt(text, 10) || undefined;
        break;
      case "TYER":
      case "TDRC":
      case "TYE":
        out.year = parseInt(text, 10) || undefined;
        break;
      case "TCON":
      case "TCO":
        out.genre = text;
        break;
    }
    i += size;
  }
  return out;
}

// Strip trailing NUL (U+0000) padding from a decoded tag string. ID3
// fields are zero-padded to a fixed width; trailing NULs are not part of
// the value. Done by codepoint so the source carries no control char.
function stripTrailingNul(s: string) {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0) end--;
  return s.slice(0, end);
}

function readId3Text(data: Uint8Array) {
  if (!data.byteLength) return "";
  const enc = data[0];
  let buf = data.subarray(1);
  let label;
  if (enc === 0) label = "iso-8859-1";
  else if (enc === 1) {
    // UTF-16 with BOM. Strip leading BOM bytes if present.
    label =
      buf[0] === 0xff && buf[1] === 0xfe
        ? "utf-16le"
        : buf[0] === 0xfe && buf[1] === 0xff
          ? "utf-16be"
          : "utf-16le";
    if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
      buf = buf.subarray(2);
    }
  } else if (enc === 2) label = "utf-16be";
  else if (enc === 3) label = "utf-8";
  else label = "iso-8859-1";
  try {
    return stripTrailingNul(new TextDecoder(label).decode(buf)).trim();
  } catch {
    return "";
  }
}

function parseID3v1(tail: Uint8Array): Id3Fields {
  // 128-byte fixed-offset record. ASCII/Latin-1.
  const dec = new TextDecoder("iso-8859-1");
  const trim = (s: string) => stripTrailingNul(s).trim();
  const title = trim(dec.decode(tail.subarray(3, 33)));
  const artist = trim(dec.decode(tail.subarray(33, 63)));
  const album = trim(dec.decode(tail.subarray(63, 93)));
  const year = trim(dec.decode(tail.subarray(93, 97)));
  return {
    title: title || undefined,
    artist: artist || undefined,
    album: album || undefined,
    year: year ? parseInt(year, 10) || undefined : undefined,
  };
}

// MPEG audio frame parser. Returns { offset, bitrate, sampleRate, channels, samplesPerFrame }
// for the first valid frame at or after `from`, or null.
function findMpegFrame(bytes: Uint8Array, from: number) {
  const max = Math.min(bytes.byteLength - 4, from + 1024 * 64); // give up after 64 KB
  for (let i = from; i < max; i++) {
    if (byteAt(bytes, i) === 0xff && (byteAt(bytes, i + 1) & 0xe0) === 0xe0) {
      const f = parseMpegHeader(bytes, i);
      if (f) return f;
    }
  }
  return null;
}

const BITRATE_TABLE: Record<string, (number | null)[]> = {
  // [version, layer] → kbps[16]
  "1_1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, null],
  "1_2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, null],
  "1_3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, null],
  "2_1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, null],
  "2_2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, null],
  "2_3": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, null],
};
const SAMPLE_RATES: Record<string, (number | null)[]> = {
  "1": [44100, 48000, 32000, null],
  "2": [22050, 24000, 16000, null],
  "2.5": [11025, 12000, 8000, null],
};
const SAMPLES_PER_FRAME: Record<string, number> = {
  "1_1": 384,
  "1_2": 1152,
  "1_3": 1152,
  "2_1": 384,
  "2_2": 1152,
  "2_3": 576,
};

function parseMpegHeader(bytes: Uint8Array, off: number) {
  if (off + 4 > bytes.byteLength) return null;
  const b1 = byteAt(bytes, off + 1),
    b2 = byteAt(bytes, off + 2),
    b3 = byteAt(bytes, off + 3);
  const versionBits = (b1 >> 3) & 0x3;
  const layerBits = (b1 >> 1) & 0x3;
  if (versionBits === 1) return null; // reserved
  if (layerBits === 0) return null; // reserved
  const versionKey = versionBits === 3 ? "1" : versionBits === 2 ? "2" : "2.5";
  const layerKey = layerBits === 3 ? "1" : layerBits === 2 ? "2" : "3";
  const tableKey = (versionKey === "2.5" ? "2" : versionKey) + "_" + layerKey;

  const bitrateIdx = (b2 >> 4) & 0xf;
  if (bitrateIdx === 0 || bitrateIdx === 0xf) return null;
  const bitrate = BITRATE_TABLE[tableKey]?.[bitrateIdx];
  if (!bitrate) return null;

  const sampleIdx = (b2 >> 2) & 0x3;
  const sampleRates = SAMPLE_RATES[versionKey];
  if (!sampleRates) return null;
  const sampleRate = sampleRates[sampleIdx];
  if (!sampleRate) return null;

  const channels = ((b3 >> 6) & 0x3) === 3 ? 1 : 2;
  return {
    offset: off,
    bitrate,
    sampleRate,
    channels,
    samplesPerFrame: SAMPLES_PER_FRAME[tableKey] || 1152,
  };
}

// Xing/Info VBR header inside the first frame: find 'Xing' or 'Info'
// after the frame header, then parse the 4 flag bits + frame count.
function findXing(bytes: Uint8Array, frameOff: number) {
  // Xing sits at a fixed offset from the frame header. The exact offset
  // depends on MPEG version + channel mode, so just scan a small window.
  const start = frameOff + 4;
  const end = Math.min(start + 192, bytes.byteLength - 8);
  for (let i = start; i < end; i++) {
    const tag = asciiAt(bytes, i, 4);
    if (tag === "Xing" || tag === "Info") {
      const flags = readU32(bytes, i + 4);
      if (flags & 0x1) {
        const frames = readU32(bytes, i + 8);
        return { frames, samplesPerFrame: 1152 };
      }
    }
  }
  return null;
}

// ── WAV ────────────────────────────────────────────────────────────

function parseWav(bytes: Uint8Array) {
  if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WAVE") return null;
  let i = 12;
  let sampleRate = 0,
    channels = 0,
    byteRate = 0,
    dataSize = 0;
  while (i + 8 <= bytes.byteLength) {
    const id = asciiAt(bytes, i, 4);
    const sz = readU32LE(bytes, i + 4);
    if (id === "fmt ") {
      channels = readU16LE(bytes, i + 10);
      sampleRate = readU32LE(bytes, i + 12);
      byteRate = readU32LE(bytes, i + 16);
    } else if (id === "data") {
      dataSize = sz;
      break;
    }
    i += 8 + sz + (sz & 1); // chunks pad to even
  }
  const out: {
    format: string;
    channels?: number;
    sampleRateHz?: number;
    bitrateKbps?: number;
    durationSec?: number;
  } = { format: "wav" };
  if (channels) out.channels = channels;
  if (sampleRate) out.sampleRateHz = sampleRate;
  if (byteRate) out.bitrateKbps = Math.round((byteRate * 8) / 1000);
  if (dataSize && byteRate) out.durationSec = dataSize / byteRate;
  return out;
}

// ── Image dimensions ───────────────────────────────────────────────

function extractImage(row: { mime: string | null; ext: string }, bytes: Uint8Array) {
  const m = row.mime || "";
  if (m === "image/png" || row.ext === "png") return pngDims(bytes);
  if (m === "image/jpeg" || row.ext === "jpg" || row.ext === "jpeg") return jpegDims(bytes);
  if (m === "image/gif" || row.ext === "gif") return gifDims(bytes);
  if (m === "image/webp" || row.ext === "webp") return webpDims(bytes);
  if (m === "image/bmp" || row.ext === "bmp") return bmpDims(bytes);
  return null;
}

function pngDims(bytes: Uint8Array) {
  if (bytes.byteLength < 24) return null;
  return { width: readU32(bytes, 16), height: readU32(bytes, 20) };
}

function jpegDims(bytes: Uint8Array) {
  if (byteAt(bytes, 0) !== 0xff || byteAt(bytes, 1) !== 0xd8) return null;
  let i = 2;
  while (i < bytes.byteLength - 8) {
    if (byteAt(bytes, i) !== 0xff) return null;
    const marker = byteAt(bytes, i + 1);
    if (marker === 0x00 || marker === 0xff) {
      i++;
      continue;
    }
    if (marker >= 0xd0 && marker <= 0xd9) {
      i += 2;
      continue;
    } // RSTn / SOI / EOI
    const size = (byteAt(bytes, i + 2) << 8) | byteAt(bytes, i + 3);
    // SOFn = 0xC0..0xCF except 0xC4, 0xC8, 0xCC
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (byteAt(bytes, i + 5) << 8) | byteAt(bytes, i + 6);
      const width = (byteAt(bytes, i + 7) << 8) | byteAt(bytes, i + 8);
      return { width, height };
    }
    i += 2 + size;
  }
  return null;
}

function gifDims(bytes: Uint8Array) {
  if (bytes.byteLength < 10) return null;
  return { width: readU16LE(bytes, 6), height: readU16LE(bytes, 8) };
}

function webpDims(bytes: Uint8Array) {
  // RIFF....WEBPVP8X (extended), VP8 (lossy), VP8L (lossless).
  if (asciiAt(bytes, 0, 4) !== "RIFF" || asciiAt(bytes, 8, 4) !== "WEBP") return null;
  const tag = asciiAt(bytes, 12, 4);
  if (tag === "VP8X") {
    // 24-bit canvas width-1 / height-1 at offsets 24 / 27.
    const w = byteAt(bytes, 24) | (byteAt(bytes, 25) << 8) | (byteAt(bytes, 26) << 16);
    const h = byteAt(bytes, 27) | (byteAt(bytes, 28) << 8) | (byteAt(bytes, 29) << 16);
    return { width: w + 1, height: h + 1 };
  }
  if (tag === "VP8 ") {
    // Lossy: dimensions after frame tag.
    if (bytes.byteLength < 30) return null;
    const w = (byteAt(bytes, 26) | (byteAt(bytes, 27) << 8)) & 0x3fff;
    const h = (byteAt(bytes, 28) | (byteAt(bytes, 29) << 8)) & 0x3fff;
    return { width: w, height: h };
  }
  if (tag === "VP8L") {
    if (bytes.byteLength < 25) return null;
    const w = ((byteAt(bytes, 21) | (byteAt(bytes, 22) << 8)) & 0x3fff) + 1;
    const h =
      (((byteAt(bytes, 22) >> 6) | (byteAt(bytes, 23) << 2) | (byteAt(bytes, 24) << 10)) & 0x3fff) +
      1;
    return { width: w, height: h };
  }
  return null;
}

function bmpDims(bytes: Uint8Array) {
  if (bytes.byteLength < 26) return null;
  return { width: readI32LE(bytes, 18), height: Math.abs(readI32LE(bytes, 22)) };
}

// ── Doc (line count for text-like) ────────────────────────────────

function extractDoc(bytes: Uint8Array) {
  let lines = 0;
  const n = Math.min(bytes.byteLength, 256 * 1024); // cap at 256 KB
  for (let i = 0; i < n; i++) if (byteAt(bytes, i) === 0x0a) lines++;
  return { lineCount: lines };
}

// ── Small byte-stream helpers ──────────────────────────────────────

function byteAt(bytes: Uint8Array, offset: number): number {
  const value = bytes[offset];
  if (value === undefined)
    throw new RangeError(`Metadata byte offset ${String(offset)} is out of range`);
  return value;
}

function syncsafe(bytes: Uint8Array, off: number) {
  return (
    ((byteAt(bytes, off) & 0x7f) << 21) |
    ((byteAt(bytes, off + 1) & 0x7f) << 14) |
    ((byteAt(bytes, off + 2) & 0x7f) << 7) |
    (byteAt(bytes, off + 3) & 0x7f)
  );
}
function readU32(bytes: Uint8Array, off: number) {
  return (
    ((byteAt(bytes, off) << 24) >>> 0) |
    (byteAt(bytes, off + 1) << 16) |
    (byteAt(bytes, off + 2) << 8) |
    byteAt(bytes, off + 3)
  );
}
function readU32LE(bytes: Uint8Array, off: number) {
  return (
    byteAt(bytes, off) |
    (byteAt(bytes, off + 1) << 8) |
    (byteAt(bytes, off + 2) << 16) |
    (byteAt(bytes, off + 3) * 0x1000000)
  );
}
function readI32LE(bytes: Uint8Array, off: number) {
  const v = readU32LE(bytes, off);
  return v >= 0x80000000 ? v - 0x100000000 : v;
}
function readU16LE(bytes: Uint8Array, off: number) {
  return byteAt(bytes, off) | (byteAt(bytes, off + 1) << 8);
}
function asciiAt(bytes: Uint8Array, off: number, len: number) {
  if (bytes.byteLength < off + len) return "";
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(byteAt(bytes, off + i));
  return s;
}
