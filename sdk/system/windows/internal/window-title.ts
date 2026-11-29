import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import type { Rect } from "../../../platform/renderer/types.ts";

type TitlePress = (count: number, rect: Rect) => void;
const listeners = new WeakMap<Window, Set<TitlePress>>();

/** Title interactions use the same retained chrome on every renderer. */
export function onWindowTitlePress(win: Window, handler: TitlePress): () => void {
  let callbacks = listeners.get(win);
  if (!callbacks) {
    callbacks = new Set();
    listeners.set(win, callbacks);
    const find = (node: WidgetNode): WidgetNode | undefined => {
      if (node.kind === "window-title") return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return undefined;
    };
    const title = find(windowFrameNode(win));
    const owned = callbacks;
    if (title)
      widgetKernel(title).onPressEvent((event) => {
        if (readLocalStorage("yore.window.presentationDebug") === "1")
          console.debug("[window-presentation] title press", {
            window: win.name(),
            lifecycle: win.lifecycle,
            count: event.clickCount,
            listeners: owned.size,
          });
        if (win.lifecycle !== "mounted") return;
        for (const callback of Array.from(owned)) {
          if (owned.has(callback)) callback(event.clickCount, event.bounds);
        }
        return { type: "consume" };
      });
    win.own(() => {
      owned.clear();
    });
  }
  callbacks.add(handler);
  return () => {
    callbacks.delete(handler);
  };
}
