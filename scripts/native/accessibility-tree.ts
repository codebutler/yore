// Publishes the native desktop's accessibility tree to macOS
// (sdk/platform/native/skia/accessibility-tree.mm) and carries VoiceOver's
// actions back to the shared renderer. The tree is the shared derivation
// (sdk/platform/renderer/accessible-tree.ts) over every visible root; it is
// recomputed at most every 100 ms (about 0.5 ms for a desktop with Page open,
// since frames are measured only when asked) and sent only when it changed.
// `yore.a11y.debug` = "1" traces each publication and action (`[native-a11y]`).
import type { NativeSkiaWindow } from "../../sdk/platform/native/skia/objects.ts";
import type { AccessibleNode } from "../../sdk/platform/renderer/accessible-tree.ts";
import type { SkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import {
  skiaAccessibleAction,
  skiaAccessibleDesktop,
  skiaAccessibleFrame,
} from "../../sdk/platform/renderer/skia-desktop-queries.ts";
import { flagLog } from "../../sdk/platform/perf-debug.ts";

const dbg = (...values: unknown[]) => {
  flagLog("yore.a11y.debug", "native-a11y", ...values);
};

/** A node as the native bridge reads it (no frame: it asks for one). */
function wire(node: AccessibleNode): unknown {
  const { frame: _frame, children, ...rest } = node;
  return { ...rest, children: children.map(wire) };
}

export function createNativeAccessibilityTree(
  host: SkiaDesktopEnvironment,
  window: Pick<NativeSkiaWindow, "accessibilityTree" | "accessibilityTreeFrames">,
  intervalMs = 100,
) {
  // An element's frame is measured when VoiceOver asks for it.
  window.accessibilityTreeFrames((root, widget) => skiaAccessibleFrame(host, root, widget));
  let published = "";
  let checked = -Infinity;
  let disposed = false;
  return {
    /** Recompute and publish the tree when it is due and has changed. */
    update(now = performance.now()): void {
      if (disposed || now - checked < intervalMs) return;
      checked = now;
      const roots = skiaAccessibleDesktop(host).map((root) => ({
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
      skiaAccessibleAction(host, root, widget, kind === 20 ? "press" : "focus");
      checked = -Infinity; // show the result at once
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      window.accessibilityTreeFrames(null);
      window.accessibilityTree("");
    },
  };
}
