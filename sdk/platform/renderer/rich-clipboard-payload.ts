import { itemAt } from "../../std/array.ts";
import { richClipboardWorkerService } from "./renderer-workers.ts";
import { buildRichClipboardPayload } from "./rich-clipboard-serialize.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

export interface RichClipboardPayload {
  readonly text: string;
  readonly html: string | Blob;
}

export type RichClipboardMode = "dom" | "skia" | "text";

/** Below this, synchronous serialization stayed under a frame in the 1 MB
 * control. Both renderers use the same cutoff for the expensive worker path. */
export const RICH_CLIPBOARD_OFFLOAD_THRESHOLD = 1_048_576;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

export const richClipboardShouldOffload = (textLength: number): boolean =>
  textLength > RICH_CLIPBOARD_OFFLOAD_THRESHOLD;

const debug = (phase: string, ms: number) => {
  try {
    const storage = (globalThis as { localStorage?: { getItem(key: string): string | null } })
      .localStorage;
    if (storage?.getItem("yore.rich.copyDebug") === "1")
      console.debug("[rich-copy]", phase, ms.toFixed(1));
  } catch {
    /* Storage can be unavailable in headless hosts. */
  }
};

/** Reuse resident text when the worker confirms this paragraph renders it
 * unchanged, avoiding a second ten-megabyte transfer to the host. */
export function singleRichParagraphText(root: RichTextTreeNode): string | null {
  if (root.nodeType !== 11 || root.childNodes.length !== 1) return null;
  const paragraph = requiredAt(root.childNodes, 0, "Clipboard paragraph");
  if (paragraph.tagName !== "P" || paragraph.childNodes.length !== 1) return null;
  const child = requiredAt(paragraph.childNodes, 0, "Clipboard paragraph child");
  return child.nodeType === 3 ? (child.data ?? "") : null;
}

/** Copy only structure and renderer-resolved attributes on main. Large text
 * strings retain their source reference until structured-cloned to the worker.
 * Yield for documents with many nodes and honor owner retirement. */
export async function mapRichClipboardTree(
  root: RichTextTreeNode,
  attributesFor: (node: RichTextTreeNode) => Readonly<Record<string, string>>,
  signal?: AbortSignal,
  yieldTask: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<RichTextTreeNode> {
  const check = () => {
    if (signal?.aborted) throw signal.reason;
  };
  check();
  type Draft = RichTextTreeNode & {
    childNodes: RichTextTreeNode[];
    templateContent?: RichTextTreeNode;
  };
  const copy = (source: RichTextTreeNode): Draft => ({
    ...source,
    attributes: source.nodeType === 1 ? attributesFor(source) : source.attributes,
    childNodes: [],
  });
  const result = copy(root);
  const stack: { source: RichTextTreeNode; target: Draft; index: number; template: boolean }[] = [
    { source: root, target: result, index: 0, template: false },
  ];
  let batch = 0;
  let started = performance.now();
  while (stack.length) {
    check();
    const frame = requiredAt(stack, stack.length - 1, "Clipboard traversal frame");
    const child = itemAt(frame.source.childNodes, frame.index++);
    if (child) {
      const target = copy(child);
      frame.target.childNodes.push(target);
      stack.push({ source: child, target, index: 0, template: false });
    } else if (!frame.template && frame.source.templateContent) {
      frame.template = true;
      const source = frame.source.templateContent;
      const target = copy(source);
      frame.target.templateContent = target;
      stack.push({ source, target, index: 0, template: false });
    } else stack.pop();
    if (++batch >= 256 || performance.now() - started >= 8) {
      await yieldTask();
      check();
      batch = 0;
      started = performance.now();
    }
  }
  return result;
}

/** The OS write is initiated by each renderer. This only prepares its bytes. */
export async function prepareRichClipboardPayload(
  root: RichTextTreeNode,
  mode: RichClipboardMode,
  signal?: AbortSignal,
): Promise<RichClipboardPayload> {
  if (signal?.aborted) throw signal.reason;
  // Native Skia hosts may deliberately omit the browser worker factory. Keep
  // copy/cut functional there; the old serializer is the supported fallback.
  if (!richClipboardWorkerService.bound()) return buildRichClipboardPayload(root, mode);
  const owned = richClipboardWorkerService.create();
  const worker = owned.worker;
  try {
    return await new Promise<RichClipboardPayload>((resolve, reject) => {
      const abort = () => {
        // Preserve the original native cancellation or operation failure identity for the owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      worker.onMessage((data) => {
        debug("reply", performance.now() - requested);
        signal?.removeEventListener("abort", abort);
        if (data.type === "result") {
          if (data.sourceText) {
            const text = singleRichParagraphText(root);
            if (text === null) {
              reject(new Error("Rich clipboard worker requested unavailable source text"));
              return;
            }
            resolve({ ...data.payload, text });
          } else resolve(data.payload);
        } else reject(new Error(data.message));
      });
      worker.onError((error) => {
        signal?.removeEventListener("abort", abort);
        // Preserve the exact failure reported by the host worker.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      });
      worker.onExit(() => {
        signal?.removeEventListener("abort", abort);
        reject(new Error("Rich clipboard worker exited"));
      });
      const requested = performance.now();
      try {
        worker.postMessage({ root, mode });
        debug("post", performance.now() - requested);
      } catch (error) {
        signal?.removeEventListener("abort", abort);
        // Preserve the original native cancellation or operation failure identity for the owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      }
    });
  } finally {
    await owned.dispose();
  }
}
