import { prepareCopiedText } from "../../clipboard.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import { buildRichTextProjection } from "./rich-text-projection.ts";
import { richTextColorAttribute } from "../rich-text-color-value.ts";
import {
  mapRichClipboardTree,
  prepareRichClipboardPayload,
  richClipboardShouldOffload,
} from "../rich-clipboard-payload.ts";
import { richRenderedText } from "../rich-rendered-text.ts";
import { isRichEmbed } from "../rich-text-embeds.ts";

/** Start the OS request during the gesture; supply its bytes after ordered
 * worker capture. The owner awaits publication before admitting cut deletion. */
export function writeRichClipboard(
  owner: RichEditingHost,
  editor: HTMLElement,
  cut: boolean,
): Promise<void> {
  const clipboard = editor.ownerDocument.defaultView?.navigator.clipboard;
  if (!clipboard?.write || typeof ClipboardItem === "undefined")
    return Promise.reject(new Error("Deferred rich clipboard writes are unavailable"));
  let resolve!: (value: { text: string; html: string | Blob }) => void;
  let reject!: (error: unknown) => void;
  const content = new Promise<{ text: string; html: string | Blob }>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const prepared = content.then((value) => {
    const text = prepareCopiedText(value.text);
    const html =
      text === value.text
        ? value.html
        : new Blob(
            [text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")],
            { type: "text/html" },
          );
    return { text, html };
  });
  const text = prepared.then((value) => new Blob([value.text], { type: "text/plain" }));
  const html = prepared.then((value) =>
    typeof value.html === "string" ? new Blob([value.html], { type: "text/html" }) : value.html,
  );
  void text.catch(() => {});
  void html.catch(() => {});
  let publication: Promise<void>;
  try {
    publication = clipboard.write([new ClipboardItem({ "text/plain": text, "text/html": html })]);
  } catch (error) {
    publication = Promise.reject(error);
  }
  void publication.catch(() => {});
  const write = async (
    fragment: Parameters<Parameters<RichEditingHost["copyInput"]>[0]>[0],
    signal: AbortSignal,
  ) => {
    const projection = await buildRichTextProjection(editor.ownerDocument, fragment.root, {
      signal,
    });
    if (signal.aborted) throw signal.reason;
    const host = editor.parentElement;
    if (!host) throw new Error("Rich clipboard requires a mounted host");
    const clone = editor.cloneNode(false) as HTMLElement;
    clone.removeAttribute("id");
    clone.setAttribute("aria-hidden", "true");
    clone.setAttribute("contenteditable", "false");
    Object.assign(clone.style, {
      position: "fixed",
      opacity: "0",
      pointerEvents: "none",
      width: `${editor.clientWidth}px`,
      height: "auto",
      left: "0",
      top: "0",
    });
    projection.install(clone);
    host.append(clone);
    try {
      for (const element of clone.querySelectorAll<HTMLElement>("[style]")) {
        if (/var\(|light-dark\(/.test(element.style.color))
          element.style.color = getComputedStyle(element).color;
      }
      for (const element of clone.querySelectorAll(`[${richTextColorAttribute}]`))
        element.removeAttribute(richTextColorAttribute);
    } finally {
      clone.remove();
    }
    if (!richClipboardShouldOffload(fragment.offsetText.length)) {
      projection.expandDetachedSource();
      resolve({ text: richRenderedText(fragment.root, isRichEmbed), html: clone.innerHTML });
      await publication;
      return;
    }
    // The bounded clone supplies computed colours. Preserve authored capacity
    // attributes from the source, and send its full text directly to a worker:
    // no ten-megabyte DOM text node or synchronous innerHTML read is needed.
    const source = await mapRichClipboardTree(
      fragment.root,
      (node) => {
        const target = projection.nodeFor(node);
        if (!(target instanceof Element)) throw new Error("Missing rich clipboard element");
        const attributes = { ...node.attributes };
        delete attributes[richTextColorAttribute];
        const style = target.getAttribute("style");
        if (style === null) delete attributes.style;
        else attributes.style = style;
        return attributes;
      },
      signal,
    );
    resolve(await prepareRichClipboardPayload(source, "dom", signal));
    await publication;
  };
  const operation = cut ? owner.cutInput(write) : owner.copyInput(write);
  return operation.then(
    async () => {
      // Collapsed cut intentionally never invokes the writer. Reject its deferred
      // data rather than replacing the clipboard with an empty successful write.
      reject(new Error("Rich clipboard selection is empty"));
      await publication.catch(() => {});
    },
    async (error) => {
      reject(error);
      await publication.catch(() => {});
      throw error;
    },
  );
}
