// Publishes an accessibility tree to one macOS window
// (sdk/platform/native/skia/accessibility-tree.mm) and carries VoiceOver's
// actions back. The tree is the shared derivation
// (sdk/platform/renderer/accessible-tree.ts) over the roots the window shows:
// every visible root of the full desktop's one window, or one window of a
// standalone app. It is recomputed once it has stopped changing for 100 ms,
// or once a second while it keeps changing, and sent only when it changed:
// building and sending a window of a few thousand nodes takes 4 to 8 ms, and
// a scroll through a windowed grid changes the tree on every frame.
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
  quietMs = 100,
  longestWaitMs = 1000,
) {
  // An element's frame is measured when VoiceOver asks for it.
  window.accessibilityTreeFrames((root, widget) => source.frame(root, widget));
  let published = "";
  let publishedRevision: string | null = null;
  /** The newest revision seen and not published, when it was first seen,
   *  and since when some revision has been waiting. */
  let seen: string | null = null;
  let seenAt = 0;
  let waitingSince = 0;
  let disposed = false;
  return {
    /** Recompute and publish the tree when it has changed and has been still
     *  for `quietMs`, or has been changing for `longestWaitMs`. The first
     *  tree, and the one after a VoiceOver action, go out at once. */
    update(now = performance.now()): void {
      if (disposed) return;
      const revision = source.revision();
      if (revision === publishedRevision) {
        seen = null;
        return;
      }
      if (publishedRevision !== null) {
        if (seen === null) waitingSince = now;
        if (seen !== revision) {
          seen = revision;
          seenAt = now;
        }
        if (now - seenAt < quietMs && now - waitingSince < longestWaitMs) return;
      }
      seen = null;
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
      publishedRevision = null; // show the result at once
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.accessibilityTreeFrames(null);
      window.accessibilityTree("");
    },
  };
}
