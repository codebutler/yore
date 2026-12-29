// What is taken from what a neighbor sends of a file: the fields a record from
// there may have, each of its own kind, and of a file read whole what it holds.
// Nothing else a neighbor sends is passed on (a record here may name a file of
// this site to read, or an app to open). One answer carries text, so a
// file's bytes come as a data URL. Whether they are that or words that look
// like it, the host says (`text`); one that predates saying so sent any file
// kept as bytes as a data URL, a note's words included.

import { base64ToBytes } from "../../../std/internal/base64.ts";
import { HOME } from "../../files/internal/vfs-folders.ts";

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

export const isInside = (path: string, folders: readonly string[]) =>
  folders.some((folder) => path === folder || path.startsWith(folder + "/"));

/** The longest web address taken from a neighbor. */
const MAX_ADDRESS = 8192;

/** Whether a web address carries another one for Yore to open, as the links it
 *  makes to share an app's address do (`#link=`). One encoded more than eight
 *  times over counts as carrying one: it is not looked at any further. */
function carriesLink(href: string): boolean {
  let text = href;
  for (let times = 0; times <= 8; times++) {
    if (/#link=/i.test(text)) return true;
    const plain = text.replace(/%([0-7][\da-f])/gi, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    if (plain === text) return false;
    text = plain;
  }
  return true;
}

/** The page a shortcut points at, or null: only the web's own addresses. An
 *  app's may do something here. */
export function webAddress(type: unknown, target: unknown): string | null {
  if (type !== "shortcut" || !isText(target) || target.length > MAX_ADDRESS) return null;
  if (!URL.canParse(target)) return null;
  const { protocol, href } = new URL(target);
  if (protocol !== "https:" && protocol !== "http:") return null;
  return carriesLink(href) ? null : href;
}

/** Where on its own computer an alias from a neighbor leads, or null when that
 *  is in none of the folders it shares. An older host says it with the path of
 *  its Home. */
export function sharedTarget(sent: Fields, shared: readonly string[]): string | null {
  const { type, target } = sent as { type?: unknown; target?: unknown };
  if ((type !== "alias" && type !== "shortcut") || !isPath(target)) return null;
  if (isInside(target, shared)) return target;
  const inHome = target.startsWith(HOME + "/") ? target.slice(HOME.length) : null;
  return inHome !== null && isInside(inHome, shared) ? inHome : null;
}

function iconIn(icon: unknown): string | { base: string; inside?: string } | null {
  if (isIconName(icon)) return icon;
  if (!icon || typeof icon !== "object" || !("base" in icon) || !isIconName(icon.base)) return null;
  const inside = "inside" in icon && isIconName(icon.inside) ? icon.inside : null;
  return { base: icon.base, ...(inside === null ? {} : { inside }) };
}

/** What a neighbor says a file is, of all it sent. One whose name cannot be
 *  one has none; what it points at is not among these. */
export function knownFields(sent: Fields): Fields {
  const out: Fields = {};
  if (isName(sent["name"])) out["name"] = sent["name"];
  for (const key of ["type", "creator"] as const) if (isText(sent[key])) out[key] = sent[key];
  for (const key of ["modifiedAt", "size"] as const)
    if (Number.isFinite(sent[key]) && Number(sent[key]) >= 0) out[key] = sent[key];
  if (isPath(sent["path"])) out["path"] = sent["path"];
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

/** Whether a file of this type may hold words. */
export const holdsWords = (type: string) => !NO_WORDS.has(type);

/** The bytes and MIME type of `body` when all of it is a base64 data URL. */
export function dataUrl(body: string): { bytes: Uint8Array<ArrayBuffer>; mime: string } | null {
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

/** What is no file: a neighbor may leave none of these. */
export const NOT_FILES = new Set<unknown>([
  "folder",
  "alias",
  "shortcut",
  "app",
  "game",
  "wallpaper",
  "saver",
  "screensaver",
]);
