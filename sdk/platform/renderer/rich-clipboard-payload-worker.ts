import { buildRichClipboardPayload } from "./rich-clipboard-serialize.ts";
import { singleRichParagraphText } from "./rich-clipboard-payload.ts";
import type { RichClipboardMode } from "./rich-clipboard-payload.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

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
