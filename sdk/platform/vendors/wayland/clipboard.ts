// Shared Wayland clipboard MIME negotiation, validation, size caps, and wire helpers.
// Used by both Linux Wayland bridges (Greenfield / nix-wasm and wland / unkernel)
// and the desktop window host. Pure and headless-safe.

/** Maximum byte size for a single binary clipboard representation (16 MiB). */
export const MAX_CLIPBOARD_ITEM_BYTES = 16 * 1024 * 1024;

/** Maximum combined byte size across all MIME representations in one snapshot (24 MiB). */
export const MAX_CLIPBOARD_TOTAL_BYTES = 24 * 1024 * 1024;

/** Maximum byte size for a single text/HTML/URI/SVG clipboard representation (4 MiB). */
export const MAX_CLIPBOARD_TEXT_BYTES = 4 * 1024 * 1024;

/** Maximum number of distinct non-text MIME entries accepted in one clipboard snapshot. */
export const MAX_CLIPBOARD_MIMES = 16;

/** Timeout in milliseconds when reading a guest selection over a Wayland pipe. */
export const CLIPBOARD_PIPE_TIMEOUT_MS = 5000;

/** Wayland / X11 MIME aliases offered when advertising host plain text to guests. */
export const TEXT_OFFER_MIMES = [
  "text/plain;charset=utf-8",
  "text/plain",
  "UTF8_STRING",
  "TEXT",
  "STRING",
] as const;

/** Wayland MIME aliases offered when advertising host HTML to guests. */
export const HTML_OFFER_MIMES = ["text/html", "text/html;charset=utf-8"] as const;

/** Supported raster image MIME types in negotiation preference order (lossless first). */
export const RASTER_IMAGE_MIMES = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "image/gif",
  "image/bmp",
] as const;

/** Supported vector image MIME types. */
export const VECTOR_IMAGE_MIMES = ["image/svg+xml"] as const;

/** Additional text-based rich MIME types carried as UTF-8 bytes. */
export const EXTRA_CLIPBOARD_MIMES = ["text/uri-list"] as const;

export const SUPPORTED_BINARY_MIMES = [
  ...RASTER_IMAGE_MIMES,
  ...VECTOR_IMAGE_MIMES,
  ...EXTRA_CLIPBOARD_MIMES,
] as const;

export type WaylandBinaryMime = (typeof SUPPORTED_BINARY_MIMES)[number];

/** Normalized multi-MIME clipboard snapshot exchanged between desktop and Wayland guest. */
export interface WaylandClipboardData {
  /** UTF-8 plain text (`text/plain`). */
  readonly text?: string;
  /** UTF-8 HTML (`text/html`). */
  readonly html?: string;
  /** Binary or extra MIME payloads keyed by canonical lowercase MIME type
   *  (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/bmp`,
   *  `image/svg+xml`, `text/uri-list`). */
  readonly mimes?: Readonly<Record<string, Uint8Array>>;
}

export interface WaylandClipboardLimits {
  readonly maxItemBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxTextBytes?: number;
  readonly maxMimes?: number;
}

export interface NormalizedClipboardMime {
  readonly canonical: "text/plain" | "text/html" | WaylandBinaryMime;
  readonly charset?: string;
}

export interface GuestSelectionPlan {
  readonly text: readonly string[];
  readonly html: readonly string[];
  readonly rasterImages: readonly string[];
  readonly vectorImages: readonly string[];
  readonly extras: readonly string[];
}

const textEncoder = new TextEncoder();
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

const SUPPORTED_BINARY_SET = new Set<string>(SUPPORTED_BINARY_MIMES);
const RASTER_PRIORITY = new Map<string, number>(RASTER_IMAGE_MIMES.map((mime, i) => [mime, i]));

const ALLOWED_TEXT_CHARSETS = new Set([
  "utf-8",
  "utf8",
  "us-ascii",
  "ascii",
  "iso-8859-1",
  "latin1",
  "utf-16",
  "utf-16le",
  "utf-16be",
]);

const MIME_ALIASES: Readonly<Record<string, NormalizedClipboardMime["canonical"]>> = {
  "image/jpg": "image/jpeg",
  "image/x-bmp": "image/bmp",
  "image/x-ms-bmp": "image/bmp",
  "image/x-win-bitmap": "image/bmp",
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseCharsetParam(params: readonly string[]): string | undefined {
  for (const raw of params) {
    const eq = raw.indexOf("=");
    if (eq <= 0) continue;
    const key = raw.slice(0, eq).trim().toLowerCase();
    if (key !== "charset") continue;
    const value = raw
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "")
      .toLowerCase();
    return value || undefined;
  }
  return undefined;
}

/**
 * Normalizes a raw Wayland/X11/browser MIME string into a canonical supported type.
 * Returns null for malformed, unsupported, or unknown-charset MIME strings.
 */
export function normalizeClipboardMime(mime: string): NormalizedClipboardMime | null {
  if (typeof mime !== "string" || mime.length === 0 || mime.length > 256) return null;
  if (hasControlChars(mime)) return null;
  const trimmed = mime.trim();
  if (!trimmed) return null;

  // X11 selection atoms passed directly by Xwayland / sommelier.
  if (trimmed === "UTF8_STRING") return { canonical: "text/plain", charset: "utf-8" };
  if (trimmed === "TEXT" || trimmed === "STRING") return { canonical: "text/plain" };

  const parts = trimmed.split(";");
  const base = (parts[0] ?? "").trim().toLowerCase();
  if (!base || /\s/.test(base)) return null;
  const canonical = MIME_ALIASES[base] ?? base;
  const charset = parseCharsetParam(parts.slice(1));

  if (canonical === "text/plain" || canonical === "text/html") {
    if (charset && !ALLOWED_TEXT_CHARSETS.has(charset)) return null;
    return charset ? { canonical, charset } : { canonical };
  }

  if (SUPPORTED_BINARY_SET.has(canonical)) {
    if (
      (canonical === "image/svg+xml" || canonical === "text/uri-list") &&
      charset &&
      !ALLOWED_TEXT_CHARSETS.has(charset)
    )
      return null;
    return charset
      ? { canonical: canonical as WaylandBinaryMime, charset }
      : { canonical: canonical as WaylandBinaryMime };
  }

  return null;
}

export function isSupportedClipboardMime(mime: string): boolean {
  return normalizeClipboardMime(mime) !== null;
}

function stripTrailingZeroBytes(bytes: Uint8Array, unitBytes: 1 | 2): Uint8Array {
  let end = bytes.byteLength;
  if (unitBytes === 2) {
    while (end >= 2 && bytes[end - 1] === 0 && bytes[end - 2] === 0) end -= 2;
  } else {
    while (end >= 1 && bytes[end - 1] === 0) end -= 1;
  }
  return end === bytes.byteLength ? bytes : bytes.subarray(0, end);
}

/**
 * Decodes a UTF-8 / ASCII / Latin-1 / UTF-16 text payload from raw clipboard bytes.
 * Strips trailing NUL terminators (common from X11/Wayland apps) and rejects
 * oversized payloads, invalid encodings, or embedded NUL bytes.
 */
export function decodeTextPayload(
  bytes: Uint8Array,
  charset?: string,
  maxBytes = MAX_CLIPBOARD_TEXT_BYTES,
): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes) return null;
  if (bytes.byteLength === 0) return "";

  const normalizedCharset = charset?.toLowerCase();
  let decoderEncoding: "utf-8" | "iso-8859-1" | "utf-16le" | "utf-16be" = "utf-8";
  let payload = bytes;

  if (
    normalizedCharset === "utf-16le" ||
    (!normalizedCharset && bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (normalizedCharset === "utf-16" &&
      bytes.byteLength >= 2 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xfe)
  ) {
    decoderEncoding = "utf-16le";
  } else if (
    normalizedCharset === "utf-16be" ||
    (!normalizedCharset && bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) ||
    (normalizedCharset === "utf-16" &&
      bytes.byteLength >= 2 &&
      bytes[0] === 0xfe &&
      bytes[1] === 0xff)
  ) {
    decoderEncoding = "utf-16be";
  } else if (normalizedCharset === "utf-16") {
    decoderEncoding = "utf-16le";
  } else if (normalizedCharset === "iso-8859-1" || normalizedCharset === "latin1") {
    decoderEncoding = "iso-8859-1";
  } else if (
    normalizedCharset &&
    normalizedCharset !== "utf-8" &&
    normalizedCharset !== "utf8" &&
    normalizedCharset !== "us-ascii" &&
    normalizedCharset !== "ascii"
  ) {
    return null;
  }

  payload = stripTrailingZeroBytes(
    payload,
    decoderEncoding === "utf-16le" || decoderEncoding === "utf-16be" ? 2 : 1,
  );
  if (payload.byteLength === 0) return "";
  if (
    (decoderEncoding === "utf-16le" || decoderEncoding === "utf-16be") &&
    payload.byteLength % 2 !== 0
  )
    return null;

  let decoded: string;
  try {
    decoded =
      decoderEncoding === "utf-8"
        ? utf8FatalDecoder.decode(payload)
        : new TextDecoder(decoderEncoding, { fatal: true }).decode(payload);
  } catch {
    return null;
  }

  // Strip a leading UTF-8/UTF-16 BOM if present.
  if (decoded.charCodeAt(0) === 0xfeff) decoded = decoded.slice(1);
  // Reject embedded NUL bytes (corrupt binary disguised as text; also rejected by native FFI).
  if (decoded.includes("\0")) return null;
  return decoded;
}

function sanitizeTextString(value: unknown, maxBytes: number): string | null {
  if (typeof value !== "string") return null;
  let trimmed = value;
  while (trimmed.endsWith("\0")) trimmed = trimmed.slice(0, -1);
  if (trimmed.includes("\0")) return null;
  if (textEncoder.encode(trimmed).byteLength > maxBytes) return null;
  return trimmed;
}

function matchesBytes(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.byteLength < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

/**
 * Validates raw bytes against magic headers / format constraints for a canonical
 * binary or extra clipboard MIME type.
 */
export function validateBinaryPayload(
  canonicalMime: string,
  bytes: Uint8Array,
  maxBytes = MAX_CLIPBOARD_ITEM_BYTES,
  maxTextBytes = MAX_CLIPBOARD_TEXT_BYTES,
): boolean {
  if (!(bytes instanceof Uint8Array)) return false;
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return false;

  switch (canonicalMime) {
    case "image/png":
      return matchesBytes(bytes, 0, PNG_MAGIC);
    case "image/jpeg":
      return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/gif":
      // GIF87a or GIF89a
      return (
        matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
        matchesBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
      );
    case "image/webp":
      return (
        bytes.byteLength >= 12 &&
        matchesBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
        matchesBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])
      );
    case "image/bmp":
      return bytes.byteLength >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d;
    case "image/svg+xml": {
      const text = decodeTextPayload(bytes, "utf-8", Math.min(maxBytes, maxTextBytes));
      if (!text) return false;
      return /<svg[\s>/]/i.test(text);
    }
    case "text/uri-list": {
      const text = decodeTextPayload(bytes, "utf-8", Math.min(maxBytes, maxTextBytes));
      if (!text) return false;
      return text.split(/\r?\n/).some((line) => {
        const entry = line.trim();
        return entry.length > 0 && !entry.startsWith("#");
      });
    }
    default:
      return false;
  }
}

/**
 * Validates, normalizes, and caps a `WaylandClipboardData` snapshot.
 * Drops unsupported, invalid, or oversized entries and returns null if nothing
 * valid remains.
 */
export function sanitizeClipboardData(
  data: WaylandClipboardData | null | undefined,
  limits: WaylandClipboardLimits = {},
): WaylandClipboardData | null {
  if (!data || typeof data !== "object") return null;
  const maxItemBytes = limits.maxItemBytes ?? MAX_CLIPBOARD_ITEM_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_CLIPBOARD_TOTAL_BYTES;
  const maxTextBytes = limits.maxTextBytes ?? MAX_CLIPBOARD_TEXT_BYTES;
  const maxMimes = limits.maxMimes ?? MAX_CLIPBOARD_MIMES;

  let remaining = maxTotalBytes;
  let text: string | undefined;
  let html: string | undefined;
  const mimes: Record<string, Uint8Array> = {};
  let mimeCount = 0;

  if (data.text !== undefined) {
    const clean = sanitizeTextString(data.text, Math.min(maxTextBytes, remaining));
    if (clean !== null && clean.length > 0) {
      text = clean;
      remaining -= textEncoder.encode(clean).byteLength;
    }
  }

  if (data.html !== undefined) {
    const clean = sanitizeTextString(data.html, Math.min(maxTextBytes, remaining));
    if (clean !== null && clean.length > 0) {
      html = clean;
      remaining -= textEncoder.encode(clean).byteLength;
    }
  }

  if (data.mimes && typeof data.mimes === "object") {
    for (const [rawMime, rawBytes] of Object.entries(data.mimes)) {
      if (!(rawBytes instanceof Uint8Array)) continue;
      const norm = normalizeClipboardMime(rawMime);
      if (!norm) continue;

      if (norm.canonical === "text/plain") {
        if (text === undefined) {
          const decoded = decodeTextPayload(
            rawBytes,
            norm.charset,
            Math.min(maxTextBytes, remaining),
          );
          if (decoded !== null && decoded.length > 0) {
            text = decoded;
            remaining -= textEncoder.encode(decoded).byteLength;
          }
        }
        continue;
      }

      if (norm.canonical === "text/html") {
        if (html === undefined) {
          const decoded = decodeTextPayload(
            rawBytes,
            norm.charset,
            Math.min(maxTextBytes, remaining),
          );
          if (decoded !== null && decoded.length > 0) {
            html = decoded;
            remaining -= textEncoder.encode(decoded).byteLength;
          }
        }
        continue;
      }

      if (mimeCount >= maxMimes) continue;
      if (Object.hasOwn(mimes, norm.canonical)) continue;
      const itemCap = Math.min(maxItemBytes, remaining);
      if (!validateBinaryPayload(norm.canonical, rawBytes, itemCap, maxTextBytes)) continue;
      mimes[norm.canonical] = rawBytes;
      mimeCount++;
      remaining -= rawBytes.byteLength;
    }
  }

  if (text === undefined && html === undefined && mimeCount === 0) return null;
  return {
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(mimeCount > 0 ? { mimes } : {}),
  };
}

function textCandidateRank(raw: string, charset?: string): number {
  const lower = raw.trim().toLowerCase();
  if (lower === "text/plain;charset=utf-8" || charset === "utf-8" || charset === "utf8") return 0;
  if (raw.trim() === "UTF8_STRING") return 1;
  if (lower === "text/plain") return 2;
  if (raw.trim() === "TEXT") return 3;
  if (raw.trim() === "STRING") return 4;
  if (charset === "us-ascii" || charset === "ascii") return 5;
  return 6;
}

function htmlCandidateRank(raw: string, charset?: string): number {
  const lower = raw.trim().toLowerCase();
  if (lower === "text/html;charset=utf-8" || charset === "utf-8" || charset === "utf8") return 0;
  if (lower === "text/html") return 1;
  if (charset === "us-ascii" || charset === "ascii") return 2;
  return 3;
}

/**
 * Orders a guest's offered Wayland MIME list into prioritized per-category
 * candidate lists for negotiation and fallback.
 */
export function negotiateGuestSelectionPlan(offeredMimes: readonly string[]): GuestSelectionPlan {
  const seen = new Set<string>();
  const textCandidates: { raw: string; rank: number; order: number }[] = [];
  const htmlCandidates: { raw: string; rank: number; order: number }[] = [];
  const rasterCandidates: { raw: string; rank: number; order: number }[] = [];
  const vectorImages: string[] = [];
  const extras: string[] = [];

  for (let i = 0; i < offeredMimes.length; i++) {
    const raw = offeredMimes[i];
    if (typeof raw !== "string" || seen.has(raw)) continue;
    seen.add(raw);
    const norm = normalizeClipboardMime(raw);
    if (!norm) continue;
    if (norm.canonical === "text/plain") {
      textCandidates.push({ raw, rank: textCandidateRank(raw, norm.charset), order: i });
    } else if (norm.canonical === "text/html") {
      htmlCandidates.push({ raw, rank: htmlCandidateRank(raw, norm.charset), order: i });
    } else if (RASTER_PRIORITY.has(norm.canonical)) {
      rasterCandidates.push({
        raw,
        rank: RASTER_PRIORITY.get(norm.canonical) ?? 99,
        order: i,
      });
    } else if (norm.canonical === "image/svg+xml") {
      vectorImages.push(raw);
    } else {
      extras.push(raw);
    }
  }

  const byRank = (a: { rank: number; order: number }, b: { rank: number; order: number }) =>
    a.rank - b.rank || a.order - b.order;

  textCandidates.sort(byRank);
  htmlCandidates.sort(byRank);
  rasterCandidates.sort(byRank);

  return {
    text: textCandidates.map((c) => c.raw),
    html: htmlCandidates.map((c) => c.raw),
    rasterImages: rasterCandidates.map((c) => c.raw),
    vectorImages,
    extras,
  };
}

/**
 * Reads a negotiated multi-MIME clipboard snapshot from a guest Wayland selection.
 * Within each category (raster image, SVG, HTML, plain text, URI list), tries
 * offered MIME candidates in priority order and falls back if a transfer fails,
 * times out, is invalid, or exceeds size limits.
 */
export async function readNegotiatedSelection(
  offeredMimes: readonly string[],
  readMime: (mime: string, maxBytes: number) => Promise<Uint8Array | null>,
  limits: WaylandClipboardLimits = {},
): Promise<WaylandClipboardData | null> {
  const plan = negotiateGuestSelectionPlan(offeredMimes);
  if (
    !plan.rasterImages.length &&
    !plan.vectorImages.length &&
    !plan.html.length &&
    !plan.text.length &&
    !plan.extras.length
  ) {
    return null;
  }

  const maxItemBytes = limits.maxItemBytes ?? MAX_CLIPBOARD_ITEM_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_CLIPBOARD_TOTAL_BYTES;
  const maxTextBytes = limits.maxTextBytes ?? MAX_CLIPBOARD_TEXT_BYTES;
  const maxMimes = limits.maxMimes ?? MAX_CLIPBOARD_MIMES;

  let remaining = maxTotalBytes;
  let text: string | undefined;
  let html: string | undefined;
  const mimes: Record<string, Uint8Array> = {};
  let mimeCount = 0;

  const safeRead = async (mime: string, cap: number): Promise<Uint8Array | null> => {
    if (cap <= 0) return null;
    try {
      return await readMime(mime, cap);
    } catch {
      return null;
    }
  };

  // 1. Preferred raster image (falls back across offered formats on failure/invalid/oversize).
  for (const rawMime of plan.rasterImages) {
    if (mimeCount >= maxMimes) break;
    const norm = normalizeClipboardMime(rawMime);
    if (!norm) continue;
    const cap = Math.min(maxItemBytes, remaining);
    const bytes = await safeRead(rawMime, cap);
    if (!bytes || !validateBinaryPayload(norm.canonical, bytes, cap, maxTextBytes)) continue;
    mimes[norm.canonical] = bytes;
    mimeCount++;
    remaining -= bytes.byteLength;
    break;
  }

  // 2. Vector SVG image if offered and within budget.
  for (const rawMime of plan.vectorImages) {
    if (mimeCount >= maxMimes) break;
    const cap = Math.min(maxItemBytes, maxTextBytes, remaining);
    const bytes = await safeRead(rawMime, cap);
    if (!bytes || !validateBinaryPayload("image/svg+xml", bytes, cap, maxTextBytes)) continue;
    mimes["image/svg+xml"] = bytes;
    mimeCount++;
    remaining -= bytes.byteLength;
    break;
  }

  // 3. Rich HTML representation.
  for (const rawMime of plan.html) {
    const norm = normalizeClipboardMime(rawMime);
    if (!norm) continue;
    const cap = Math.min(maxTextBytes, remaining);
    const bytes = await safeRead(rawMime, cap);
    if (!bytes) continue;
    const decoded = decodeTextPayload(bytes, norm.charset, cap);
    if (decoded === null || decoded.length === 0) continue;
    html = decoded;
    remaining -= textEncoder.encode(decoded).byteLength;
    break;
  }

  // 4. Plain text representation.
  for (const rawMime of plan.text) {
    const norm = normalizeClipboardMime(rawMime);
    if (!norm) continue;
    const cap = Math.min(maxTextBytes, remaining);
    const bytes = await safeRead(rawMime, cap);
    if (!bytes) continue;
    const decoded = decodeTextPayload(bytes, norm.charset, cap);
    if (decoded === null || decoded.length === 0) continue;
    text = decoded;
    remaining -= textEncoder.encode(decoded).byteLength;
    break;
  }

  // 5. Extra supported MIME types (e.g. text/uri-list).
  for (const rawMime of plan.extras) {
    if (mimeCount >= maxMimes) break;
    const norm = normalizeClipboardMime(rawMime);
    if (!norm || Object.hasOwn(mimes, norm.canonical)) continue;
    const cap = Math.min(maxItemBytes, maxTextBytes, remaining);
    const bytes = await safeRead(rawMime, cap);
    if (!bytes || !validateBinaryPayload(norm.canonical, bytes, cap, maxTextBytes)) continue;
    mimes[norm.canonical] = bytes;
    mimeCount++;
    remaining -= bytes.byteLength;
  }

  if (text === undefined && html === undefined && mimeCount === 0) return null;
  return {
    ...(text !== undefined ? { text } : {}),
    ...(html !== undefined ? { html } : {}),
    ...(mimeCount > 0 ? { mimes } : {}),
  };
}

/**
 * Expands a `WaylandClipboardData` snapshot into the Wayland MIME→bytes map
 * advertised to guest clients. Alias MIMEs share the same `Uint8Array` instance
 * so engines like wland deduplicate them automatically.
 */
export function buildWaylandSelectionMap(data: WaylandClipboardData): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  if (data.mimes) {
    for (const [mime, bytes] of Object.entries(data.mimes)) {
      const norm = normalizeClipboardMime(mime);
      if (!norm || norm.canonical === "text/plain" || norm.canonical === "text/html") continue;
      out[norm.canonical] = bytes;
    }
  }
  if (data.html !== undefined && data.html.length > 0) {
    const htmlBytes = textEncoder.encode(data.html);
    for (const mime of HTML_OFFER_MIMES) out[mime] = htmlBytes;
  }
  if (data.text !== undefined && data.text.length > 0) {
    const textBytes = textEncoder.encode(data.text);
    for (const mime of TEXT_OFFER_MIMES) out[mime] = textBytes;
  }
  return out;
}

/** Returns the preferred raster image entry from a clipboard snapshot, or null. */
export function preferredRasterImage(
  data: WaylandClipboardData,
): { readonly mime: (typeof RASTER_IMAGE_MIMES)[number]; readonly bytes: Uint8Array } | null {
  if (!data.mimes) return null;
  for (const mime of RASTER_IMAGE_MIMES) {
    const bytes = data.mimes[mime];
    if (bytes && bytes.byteLength > 0) return { mime, bytes };
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Exact structural & byte-level equality check for two clipboard snapshots. */
export function clipboardDataEquals(
  a: WaylandClipboardData | null,
  b: WaylandClipboardData | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if ((a.text ?? "") !== (b.text ?? "")) return false;
  if ((a.html ?? "") !== (b.html ?? "")) return false;
  const aMimes = a.mimes ? Object.keys(a.mimes).sort() : [];
  const bMimes = b.mimes ? Object.keys(b.mimes).sort() : [];
  if (aMimes.length !== bMimes.length) return false;
  for (let i = 0; i < aMimes.length; i++) {
    const key = aMimes[i] ?? "";
    if (key !== bMimes[i]) return false;
    const av = a.mimes?.[key];
    const bv = b.mimes?.[key];
    if (!av || !bv || !bytesEqual(av, bv)) return false;
  }
  return true;
}

/**
 * Clones binary slices into standalone `ArrayBuffer`-backed views and returns
 * them alongside the transferable buffer list for worker `postMessage`.
 */
export function clipboardDataTransferables(data: WaylandClipboardData): {
  readonly payload: WaylandClipboardData;
  readonly transfer: ArrayBuffer[];
} {
  if (!data.mimes) return { payload: data, transfer: [] };
  const transfer: ArrayBuffer[] = [];
  const mimes: Record<string, Uint8Array> = {};
  for (const [mime, bytes] of Object.entries(data.mimes)) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    mimes[mime] = copy;
    transfer.push(copy.buffer);
  }
  return {
    payload: {
      ...(data.text !== undefined ? { text: data.text } : {}),
      ...(data.html !== undefined ? { html: data.html } : {}),
      mimes,
    },
    transfer,
  };
}
