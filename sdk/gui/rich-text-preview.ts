import type { RichTextHtmlPolicy } from "../platform/renderer/rich-text-contract.ts";
import { isRichEmbed } from "../platform/renderer/rich-text-embeds.ts";
import { richRenderedText } from "../platform/renderer/rich-rendered-text.ts";
import { decodeRichTextDocument } from "./rich-text-codec.ts";

/** The rendered text of an admitted legacy HTML or versioned tree body.
 * Consumers supply their document policy; malformed records fail explicitly. */
export function richTextDocumentPreview(source: string, policy: RichTextHtmlPolicy): string {
  return richRenderedText(decodeRichTextDocument(source, policy).root, isRichEmbed);
}

/** A safe projection for non-editor readers such as Filer. */
export function safeRichTextDocumentPreview(
  source: string,
  policy: RichTextHtmlPolicy,
): string | null {
  try {
    return richTextDocumentPreview(source, policy);
  } catch {
    return null;
  }
}

/** Short safe projection for file-browser rails. */
export function richTextDocumentExcerpt(
  source: string,
  policy: RichTextHtmlPolicy,
  limit = 600,
): string {
  return safeRichTextDocumentPreview(source, policy)?.slice(0, limit) ?? "Preview unavailable";
}
