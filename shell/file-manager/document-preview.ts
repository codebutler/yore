import { safeRichTextDocumentPreview } from "../../sdk/gui/rich-text-preview.ts";
import { richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";

/** Quick Look's value-only body reader. Null means a Page record was invalid
 * and must never be shown as its raw serialized envelope. */
export function documentPreview(type: string | undefined, body: string): string | null {
  if (type !== "page") return body;
  return safeRichTextDocumentPreview(
    body,
    richTextDocumentPolicy(() => false),
  );
}

export { documentVersionPair } from "../../sdk/system/documents/internal/version-preview.ts";
