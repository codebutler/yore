// What is taken from what a neighbor sends of a file: the fields a record from
// there may have, each of its own kind, and of a file read whole what it holds.
// Nothing else a neighbor sends is passed on (a record here may name a file of
// this site to read, or an app to open). One answer carries text, so a
// file's bytes come as a data URL. Whether they are that or words that look
// like it, the host says (`text`); one that predates saying so sent any file
// kept as bytes as a data URL, a note's words included.

import { base64ToBytes } from "../../../std/internal/base64.ts";

type Fields = Record<string, unknown>;

const isText = (value: unknown): value is string => typeof value === "string";
const isIconName = (value: unknown): value is string =>
  isText(value) && /^[\w-]{1,64}$/.test(value);

/** A path that names one place: from the top, and not by way of others. */
function isPath(value: unknown): value is string {
  return (
    isText(value) &&
    value.startsWith("/") &&
    !value.includes("\0") &&
    !value.split("/").some((part) => part === "." || part === "..")
  );
}

const isName = (value: unknown): value is string =>
  isText(value) && value !== "" && !value.includes("/") && isPath(`/${value}`);

/** What an alias or a shortcut may point at: a path, or for a shortcut the
 *  address of a page or an app. */
function isTarget(value: unknown, type: unknown): value is string {
  if (isPath(value)) return type === "alias" || type === "shortcut";
  if (type !== "shortcut" || !isText(value)) return false;
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value)?.[1]?.toLowerCase();
  return !!scheme && !["javascript", "data", "blob", "file"].includes(scheme);
}

function iconIn(icon: unknown): string | { base: string; inside?: string } | null {
  if (isIconName(icon)) return icon;
  if (!icon || typeof icon !== "object" || !("base" in icon) || !isIconName(icon.base)) return null;
  const inside = "inside" in icon && isIconName(icon.inside) ? icon.inside : null;
  return { base: icon.base, ...(inside === null ? {} : { inside }) };
}

/** What a neighbor says a file is, of all it sent. One whose name cannot be
 *  one has none. */
export function knownFields(sent: Fields): Fields {
  const out: Fields = {};
  if (isName(sent["name"])) out["name"] = sent["name"];
  for (const key of ["type", "creator"] as const) if (isText(sent[key])) out[key] = sent[key];
  for (const key of ["modifiedAt", "size"] as const)
    if (Number.isFinite(sent[key]) && Number(sent[key]) >= 0) out[key] = sent[key];
  if (isPath(sent["path"])) out["path"] = sent["path"];
  if (isTarget(sent["target"], sent["type"])) out["target"] = sent["target"];
  const icon = iconIn(sent["icon"]);
  if (icon) out["icon"] = icon;
  return out;
}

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

/** `knownFields`, and the content where records here have it: words as `body`,
 *  bytes as `blob`. A picture's data URL stays `body`, as a picture painted
 *  here has it. */
export function withContent(sent: Fields): Fields {
  const known = knownFields(sent);
  const { body, type, text } = sent as { body?: unknown; type?: unknown; text?: unknown };
  if (!isText(body)) return { ...known, body: null };
  if (text === true || type === "image") return { ...known, body };
  const held = dataUrl(body);
  if (!held) return { ...known, body };
  const words = wordsIn(held.bytes, String(type), held.mime);
  if (words !== null) return { ...known, body: words };
  return { ...known, body: null, blob: new Blob([held.bytes], { type: held.mime }) };
}
