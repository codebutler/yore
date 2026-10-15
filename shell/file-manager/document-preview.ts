import { safeRichTextDocumentPreview } from "../../sdk/gui/rich-text-preview.ts";
import { decodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";

/** Quick Look's value-only body reader. Null means a Page record was invalid
 * and must never be shown as its raw serialized envelope. */
export function documentPreview(type: string | undefined, body: string): string | null {
  if (type !== "page") return body;
  return safeRichTextDocumentPreview(
    body,
    richTextDocumentPolicy(() => false),
  );
}

/** Version History compares admitted markup so formatting-only edits remain
 * visible when one revision is HTML and the other is a versioned tree. */
export function documentVersionPair(
  type: string | undefined,
  historical: string,
  current: string,
): readonly [string, string] | null {
  if (type !== "page") return [historical, current];
  const policy = richTextDocumentPolicy(() => false);
  try {
    return [
      decodeRichTextDocument(historical, policy).html,
      decodeRichTextDocument(current, policy).html,
    ];
  } catch {
    return null;
  }
}
