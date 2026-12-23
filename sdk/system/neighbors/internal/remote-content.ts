// What a file read whole from a neighbor holds. One answer carries text, so a
// file's bytes come as a data URL. Whether they are that or words that look
// like it, the host says (`text`); one that predates saying so sent any file
// kept as bytes as a data URL, a note's words included.

import { base64ToBytes } from "../../../std/internal/base64.ts";

/** Kinds whose content is bytes, whatever is in it: a PDF may be all ASCII,
 *  and is a PDF by the type its bytes carry. */
const NO_WORDS = new Set(["file", "image", "movie", "music"]);

/** The words in `bytes`, or null where a file of this type or MIME type has
 *  none, or they are not UTF-8. */
export function wordsIn(bytes: Uint8Array, type: string, mime: string): string | null {
  if (NO_WORDS.has(type) || /^(image|audio|video)\//.test(mime) || bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The bytes and MIME type of `body` when all of it is a base64 data URL. */
function dataUrl(body: string): { bytes: Uint8Array<ArrayBuffer>; mime: string } | null {
  const comma = body.startsWith("data:") ? body.indexOf(",") : -1;
  const head = body.slice(5, Math.max(comma, 5));
  if (comma < 0 || comma > 200 || !head.endsWith(";base64")) return null;
  try {
    return { bytes: base64ToBytes(body.slice(comma + 1)), mime: head.slice(0, -";base64".length) };
  } catch {
    return null;
  }
}

/** A record as a neighbor sent it, with its content where records here have
 *  it: words as `body`, bytes as `blob`. A picture's data URL stays `body`,
 *  as a picture painted here has it. */
export function withContent(record: Record<string, unknown>): Record<string, unknown> {
  const { text, ...rest } = record;
  const { body, type } = rest as { body?: unknown; type?: unknown };
  if (text === true || typeof body !== "string" || type === "image") return rest;
  const held = dataUrl(body);
  if (!held) return rest;
  const words = wordsIn(held.bytes, String(type), held.mime);
  if (words !== null) return { ...rest, body: words };
  return { ...rest, body: null, blob: new Blob([held.bytes], { type: held.mime }) };
}
