// Publishes an accessibility tree to one macOS window
// (sdk/platform/native/skia/accessibility-tree.mm) and carries VoiceOver's
// actions back. The tree is the shared derivation
// (sdk/platform/renderer/accessible-tree.ts) over the roots the window shows:
// every visible root of the full desktop's one window, or one window of a
// standalone app. It is recomputed at most every 100 ms (about 0.5 ms for a
// desktop with Page open, since frames are measured only when asked) and sent
// only when it changed.
// `yore.a11y.debug` = "1" traces each publication and action (`[native-a11y]`).
import type { NativeSkiaWindow } from "./skia/objects.ts";
import type { AccessibleNode } from "../renderer/accessible-tree.ts";
import type { SkiaAccessibleRoot } from "../renderer/skia-desktop-queries.ts";
import { flagLog } from "../perf-debug.ts";

const dbg = (...values: unknown[]) => {
  flagLog("yore.a11y.debug", "native-a11y", ...values);
};

/** A node as the native bridge reads it (no frame: it asks for one). */
function wire(node: AccessibleNode): unknown {
  const { frame: _frame, children, ...rest } = node;
  return { ...rest, children: children.map(wire) };
}

/** What one window's accessibility tree is made of, in its own points. */
export interface NativeAccessibleSource {
  /** The roots the window shows, topmost first. */
  roots(): readonly SkiaAccessibleRoot[];
  /** A cheap token that changes whenever `roots()` may (scene and focus
   *  revisions). While it is unchanged the tree is not rebuilt at all, so an
   *  idle window does no accessibility work. */
  revision(): string;
  /** Where a root's widget is drawn in the window, or null when it is gone. */
  frame(
    root: number,
    widget: number,
  ): { left: number; top: number; width: number; height: number } | null;
  /** VoiceOver pressed or focused a root's widget. */
  action(root: number, widget: number, action: "press" | "focus"): void;
}

export function createNativeAccessibilityTree(
  source: NativeAccessibleSource,
  window: Pick<NativeSkiaWindow, "accessibilityTree" | "accessibilityTreeFrames">,
  intervalMs = 100,
) {
  // An element's frame is measured when VoiceOver asks for it.
  window.accessibilityTreeFrames((root, widget) => source.frame(root, widget));
  let published = "";
  let publishedRevision: string | null = null;
  let checked = -Infinity;
  let disposed = false;
  return {
    /** Recompute and publish the tree when it is due and has changed. */
    update(now = performance.now()): void {
      if (disposed || now - checked < intervalMs) return;
      checked = now;
      const revision = source.revision();
      if (revision === publishedRevision) return;
      publishedRevision = revision;
      const roots = source.roots().map((root) => ({
        root: root.rootId,
        nodes: root.nodes.map(wire),
      }));
      const json = JSON.stringify(roots);
      if (json === published) return;
      published = json;
      dbg("publish", { roots: roots.length, bytes: json.length, ms: performance.now() - now });
      window.accessibilityTree(json);
    },
    /** A VoiceOver action the bridge queued: 20 press, 21 focus. */
    event(kind: number, root: number, widget: number): void {
      if (disposed) return;
      dbg(kind === 20 ? "press" : "focus", { root, widget });
      source.action(root, widget, kind === 20 ? "press" : "focus");
      checked = -Infinity; // show the result at once
      publishedRevision = null;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.accessibilityTreeFrames(null);
      window.accessibilityTree("");
    },
  };
}
