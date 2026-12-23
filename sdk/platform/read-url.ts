// The URL a file's bytes are read at by a picture, a player or a page. A
// `blob:` URL belongs to the desktop's own origin, so a page or an SVG opened
// at one would run its scripts as the desktop. Those get a `data:` URL, which
// has an origin of its own and which a browser opens in no window; what is
// neither a page nor a known kind loses its type, so nothing guesses that it
// is a page.
import type { FileContentUrl } from "./file-content.ts";

/** A type a browser can read, whole: `kind/name` and parameters. Of any other
 *  it would look at the bytes instead, and could find a page in them. */
const VALID =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:\s*;\s*[\w!#$&^.+-]+=(?:[\w!#$&^.+-]+|"[^"\\]*"))*\s*;?\s*$/;
/** Kinds a browser never runs scripts of. Never add SVG, HTML or XML. */
const PASSIVE =
  /^(?:(?:image|audio|video|font)\/.+|text\/(?:plain|css|csv|markdown)|application\/(?:json|octet-stream|pdf|wasm|zip))$/;
/** Kinds a browser shows as a page; an office document is not one, though its
 *  name has "xml" in it. */
const PAGE = /\/(?:.*[+.])?(?:x?html|xml|xslt?|svg)$/;
const PAGE_LIKE = /html|xml|xsl|svg/;

export type UrlKind = "passive" | "page" | "unknown";

/** What a type says of the bytes, parameters and case aside. */
export function urlKind(type: string): UrlKind {
  const whole = type.trim().toLowerCase();
  if (!VALID.test(whole)) return "unknown";
  const essence = (whole.split(";", 1)[0] ?? "").trim();
  if (PAGE.test(essence)) return "page";
  return PASSIVE.test(essence) && !PAGE_LIKE.test(essence) ? "passive" : "unknown";
}

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  // A comma would end the type.
  const type = blob.type.includes(",") ? blob.type.split(";", 1).join("") : blob.type;
  return `data:${type};base64,${btoa(pieces.join(""))}`;
}

function objectUrl(blob: Blob): FileContentUrl {
  const url = URL.createObjectURL(blob);
  return {
    url,
    release() {
      URL.revokeObjectURL(url);
    },
  };
}

/** A URL for `blob`; `create` makes the ones that are object URLs, before this
 *  returns. Only a page's takes time: a promise is not to be kept for the next
 *  read, since the file may be written meanwhile, and holds nothing to
 *  release. */
export function createReadUrl(
  blob: Blob,
  create: (blob: Blob) => FileContentUrl = objectUrl,
): FileContentUrl | Promise<FileContentUrl> {
  const kind = urlKind(blob.type);
  if (kind === "page") return dataUrl(blob).then((url) => ({ url, release() {} }));
  return create(kind === "passive" ? blob : blob.slice(0, blob.size, "application/octet-stream"));
}
