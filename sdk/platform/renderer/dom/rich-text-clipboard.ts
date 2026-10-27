import { prepareCopiedRichText } from "../../clipboard.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import { buildRichTextProjection } from "./rich-text-projection.ts";
import { richTextColorAttribute } from "../rich-text-color-value.ts";
import { richRenderedText } from "../rich-rendered-text.ts";
import { isRichEmbed } from "../rich-text-embeds.ts";
import type { RichTextTreeNode } from "../rich-text-contract.ts";

/** Read clipboard bytes only after the bounded clone is detached and expanded. */
export function buildRichClipboardPayload(
  root: RichTextTreeNode,
  projection: { expandDetachedSource(): void },
  clone: Pick<HTMLElement, "innerHTML">,
): { text: string; html: string } {
  projection.expandDetachedSource();
  return { text: richRenderedText(root, isRichEmbed), html: clone.innerHTML };
}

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
  let resolve!: (value: { text: string; html: string }) => void;
  let reject!: (error: unknown) => void;
  const content = new Promise<{ text: string; html: string }>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const prepared = content.then((value) => prepareCopiedRichText(value.text, value.html));
  const text = prepared.then((value) => new Blob([value.text], { type: "text/plain" }));
  const html = prepared.then((value) => new Blob([value.html], { type: "text/html" }));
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
    // Resolve colours while the bounded clone is mounted, then restore the
    // full source only after detaching it. Never ask browser layout to shape a
    // ten-megabyte clipboard selection. Cut waits for this full payload.
    resolve(buildRichClipboardPayload(fragment.root, projection, clone));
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
