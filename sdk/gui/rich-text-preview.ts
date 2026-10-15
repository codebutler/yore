import type { RichTextHtmlPolicy } from "../platform/renderer/rich-text-contract.ts";
import { isRichEmbed } from "../platform/renderer/rich-text-embeds.ts";
import { richRenderedText } from "../platform/renderer/rich-rendered-text.ts";
import { decodeRichTextDocument } from "./rich-text-codec.ts";

/** The rendered text of an admitted legacy HTML or versioned tree body.
 * Consumers supply their document policy; malformed records fail explicitly. */
export function richTextDocumentPreview(source: string, policy: RichTextHtmlPolicy): string {
  return richRenderedText(decodeRichTextDocument(source, policy).root, isRichEmbed);
}
