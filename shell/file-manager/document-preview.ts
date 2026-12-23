import { pageLines } from "../../sdk/platform/page-text.ts";
import { boundFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { safeRichTextDocumentPreview } from "../../sdk/gui/rich-text-preview.ts";
import { richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";

/** Normalize classic Mac (`\r`) and Windows (`\r\n`) line endings to `\n`. */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

// Trim a partial trailing UTF-8 sequence (at most 3 bytes) when a preview slice
// cut through a multi-byte character, so valid UTF-8 files longer than the
// preview cap do not falsely fail strict UTF-8 validation.
function trimTrailingIncompleteUtf8(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  for (let back = 1; back <= 3 && back <= len; back++) {
    const b = bytes[len - back];
    if (b === undefined) break;
    if ((b & 0xc0) === 0x80) continue; // continuation byte
    const need = (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 1;
    return back < need ? bytes.subarray(0, len - back) : bytes;
  }
  return bytes;
}

/** Decode a Quick Look text preview slice and normalize line endings.
 *  Classic Mac files try strict UTF-8 first (so modern UTF-8 files stored on a
 *  Mac stay UTF-8) and fall back to MacRoman when invalid UTF-8 bytes appear. */
export function decodeTextPreview(
  bytes: Uint8Array,
  opts: { classicMac?: boolean; truncated?: boolean } = {},
): string {
  let decoded: string;
  if (opts.classicMac) {
    const candidate = opts.truncated ? trimTrailingIncompleteUtf8(bytes) : bytes;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(candidate);
    } catch {
      decoded = new TextDecoder("macintosh").decode(bytes);
    }
  } else {
    decoded = new TextDecoder("utf-8").decode(bytes);
  }
  return normalizeLineEndings(decoded);
}

/** Quick Look's value-only body reader. Null means a Page record was invalid
 * and must never be shown as its raw serialized envelope. */
export function documentPreview(type: string | undefined, body: string): string | null {
  if (type !== "page") return body;
  return safeRichTextDocumentPreview(
    body,
    richTextDocumentPolicy(() => false),
  );
}

/** What a file elsewhere is asked for to show how it begins. */
const OPENING_BYTES = 8 * 1024;

/** How a note or page on another computer begins, of which only that much is
 *  fetched; null for any other, or when it is no text. */
export async function openingFromElsewhere(entry: {
  readonly path?: string | null;
  readonly type?: string;
}): Promise<string | null> {
  const { path, type } = entry;
  if (!path || (type !== "note" && type !== "page")) return null;
  const head = await boundFileSystem().readHead?.(path, OPENING_BYTES);
  if (!head || head.includes(0)) return null;
  let text: string;
  try {
    // What it cuts in two at the end is no error.
    text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
  } catch {
    return null;
  }
  return type === "page" ? pageLines(text, 40).join("\n") : normalizeLineEndings(text);
}

export { documentVersionPair } from "../../sdk/system/documents/internal/version-preview.ts";
