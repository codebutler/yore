// The URL a file's bytes are read at by a picture, a player or a page. A
// `blob:` URL belongs to the desktop's own origin, so a page or an SVG opened
// at one would run its scripts as the desktop. Those get a `data:` URL, which
// has an origin of its own and which a browser opens in no window; what is
// neither a page nor a known kind loses its type, so nothing guesses that it
// is a page.
import type { FileContentUrl } from "./file-content.ts";

/** Kinds a browser never runs scripts of. Never add SVG, HTML or XML. */
const PASSIVE =
  /^(?:(?:image|audio|video|font)\/[^;]+|text\/(?:plain|css|csv|markdown)|application\/(?:json|octet-stream|pdf|wasm|zip))$/;
const PAGE = /html|xml|xsl|svg/;

export type UrlKind = "passive" | "page" | "unknown";

/** What a type says of the bytes, parameters and case aside. */
export function urlKind(type: string): UrlKind {
  const essence = (type.split(";", 1)[0] ?? "").trim().toLowerCase();
  if (PAGE.test(essence)) return "page";
  return PASSIVE.test(essence) ? "passive" : "unknown";
}

async function dataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return `data:${blob.type};base64,${btoa(pieces.join(""))}`;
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
 *  returns. Only a page's takes time. */
export function createReadUrl(
  blob: Blob,
  create: (blob: Blob) => FileContentUrl = objectUrl,
): FileContentUrl | Promise<FileContentUrl> {
  const kind = urlKind(blob.type);
  if (kind === "page") return dataUrl(blob).then((url) => ({ url, release() {} }));
  return create(kind === "passive" ? blob : blob.slice(0, blob.size, "application/octet-stream"));
}
