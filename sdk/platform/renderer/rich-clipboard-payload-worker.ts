import { richRenderedText } from "./rich-rendered-text.ts";
import { richInnerHtml, admitRichHtmlTree } from "./rich-text-html.ts";
import { isRichEmbed } from "./rich-text-embeds.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { singleRichParagraphText } from "./rich-clipboard-payload.ts";
import type { RichClipboardMode, RichClipboardPayload } from "./rich-clipboard-payload.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

export function buildRichClipboardPayload(
  root: RichTextTreeNode,
  mode: RichClipboardMode,
): RichClipboardPayload {
  const text = richRenderedText(root, isRichEmbed);
  // Skia's existing native path also admits the copied tree under Page's
  // policy. DOM copies the already-admitted projected source unchanged.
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

if (typeof self !== "undefined" && "postMessage" in self) {
  self.onmessage = ({
    data,
  }: MessageEvent<{ root: RichTextTreeNode; mode: RichClipboardMode }>) => {
    try {
      const payload = buildRichClipboardPayload(data.root, data.mode);
      const resident = singleRichParagraphText(data.root);
      const sourceText = resident !== null && payload.text === resident;
      self.postMessage({
        type: "result",
        payload:
          data.mode === "dom"
            ? {
                text: sourceText ? "" : payload.text,
                html: new Blob([payload.html], { type: "text/html" }),
              }
            : { ...payload, text: sourceText ? "" : payload.text },
        sourceText,
      });
    } catch (error) {
      self.postMessage({ type: "error", message: String(error) });
    }
  };
}
