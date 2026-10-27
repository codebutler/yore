import { richRenderedText } from "./rich-rendered-text.ts";
import { richInnerHtml, admitRichHtmlTree } from "./rich-text-html.ts";
import { isRichEmbed } from "./rich-text-embeds.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import type { RichClipboardMode } from "./rich-clipboard-payload.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

/** Shared bytes for worker and hosts without a module worker. */
export function buildRichClipboardPayload(
  root: RichTextTreeNode,
  mode: RichClipboardMode,
): { text: string; html: string } {
  const text = richRenderedText(root, isRichEmbed);
  const html =
    mode === "text"
      ? ""
      : mode === "skia"
        ? admitRichHtmlTree(
            root,
            wordProcessorPolicy(() => true),
          ).html
        : richInnerHtml(root);
  return { text, html };
}
