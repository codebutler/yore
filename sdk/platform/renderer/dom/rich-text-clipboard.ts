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
import { publishRichClipboard } from "./rich-clipboard-publication.ts";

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
  const capture = async (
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
      width: `${String(editor.clientWidth)}px`,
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
      return { text: richRenderedText(fragment.root, isRichEmbed), html: clone.innerHTML };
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
        Reflect.deleteProperty(attributes, richTextColorAttribute);
        const style = target.getAttribute("style");
        if (style === null) delete attributes.style;
        else attributes.style = style;
        return attributes;
      },
      signal,
    );
    return prepareRichClipboardPayload(source, "dom", signal);
  };
  return publishRichClipboard(owner, cut, clipboard, ClipboardItem, capture);
}
