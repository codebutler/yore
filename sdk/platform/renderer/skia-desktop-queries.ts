import type { ControlBounds } from "../display.ts";
import type { DesktopObstacleKind, DesktopObstacleRect } from "../desktop-obstacles.ts";
import type { DesktopKeyboardIngress, DesktopKeySample } from "../desktop-input-routing.ts";
import type { KeyInput } from "../keyboard.ts";
import type { UiKeyboard } from "../ui-keyboard.ts";
import type { SkiaDesktopEnvironment } from "./skia-desktop-environment.ts";

// Host-independent reads of a Skia desktop's retained trees, shared by every
// host that draws the desktop with Skia (the native window, the browser's
// canvas mode). A host supplies only its transport; these answer from the
// scene the renderer already holds, never from a DOM selector or a cache.

/** Exact retained control geometry by element id. */
export function skiaControlBounds(host: SkiaDesktopEnvironment, id: string): ControlBounds | null {
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = host.inputRoots.snapshot();
    for (const root of snapshot.roots) {
      if (!root.current()) continue;
      const tree = host.renderer.tree(root.rootId);
      if (!tree.visible) continue;
      const pending = [tree.scene.rootId];
      while (pending.length) {
        const node = tree.scene.get(pending.pop()!);
        if (node.state.content.elementId === id) {
          const rect = tree.rect(node.id);
          if (root.current() && snapshot.current()) return rect;
          break;
        }
        pending.push(...node.children);
      }
    }
    if (snapshot.current()) return null;
  }
  throw new Error("Skia control geometry did not settle");
}

/** The desktop's obstacles (windows, the taskbar, desktop icons) as rects. */
export function readSkiaDesktopObstacles(
  host: SkiaDesktopEnvironment,
  kinds: readonly DesktopObstacleKind[],
): DesktopObstacleRect[] {
  const result: DesktopObstacleRect[] = [];
  for (const root of host.inputRoots.snapshot().roots) {
    if (!root.current() || !root.measure().visible) continue;
    const tree = host.renderer.tree(root.rootId);
    if (root.role === "window" && kinds.includes("window"))
      result.push({
        id: `window:${root.rootId}`,
        kind: "window",
        // A window's tree is keyed by its frame widget, the root.
        frame: tree.scene.get(root.rootId).kind === "application-window" ? root.rootId : null,
        ...root.measure().rect,
      });
    tree.scene.walk((node) => {
      const kind =
        node.state.paint.recipe === "desktop-icon"
          ? "icon"
          : node.state.content.elementId === "yore-taskbar"
            ? "taskbar"
            : null;
      if (!kind || !kinds.includes(kind)) return;
      const rect = tree.rect(node.id);
      if (rect.width > 0 && rect.height > 0)
        result.push({ id: `${kind}:${node.id}`, kind, frame: null, ...rect });
    });
  }
  return result;
}

/** The key event a host is delivering, so a consumed key can stop the
 *  platform's default. Hosts with no default to stop pass nothing. */
export interface SkiaKeyDelivery {
  preventDefault(): void;
  stopPropagation(): void;
}

/** Keyboard ingress for a DesktopInputRouter over a Skia desktop. A key is
 *  "in text" while a Skia editor holds focus, so plain keymap bindings stand
 *  down while the user types, and "in multi-line text" where Enter types a
 *  new line (a dialog then leaves plain Enter to the field) — the same
 *  context the DOM renderer derives from its focused field. */
export function skiaKeyboardIngress(
  host: SkiaDesktopEnvironment,
  keyboard: Pick<UiKeyboard, "dispatch" | "captureCancellation">,
  delivery: () => SkiaKeyDelivery | null = () => null,
): DesktopKeyboardIngress {
  return {
    captureCancellation: () => keyboard.captureCancellation(),
    dispatch(sample: DesktopKeySample) {
      const event = delivery();
      const editing = host.renderer.editingTarget();
      const input: KeyInput = {
        ...sample,
        ...sample.modifiers,
        inText: editing !== null,
        inMultilineText: editing?.multiline ?? false,
        preventDefault: () => event?.preventDefault(),
        stopPropagation: () => event?.stopPropagation(),
        consume() {
          event?.preventDefault();
          event?.stopPropagation();
        },
      };
      return keyboard.dispatch(input);
    },
  };
}

/** Whether a right click at (x, y) lands on the bare desktop: the desktop
 *  surface, or nothing, rather than a window, the taskbar, a menu or a
 *  desktop icon. The retained counterpart of the DOM's
 *  `isDesktopBackgroundTarget`, for a host whose page target is one canvas. */
export function skiaDesktopBackgroundAt(
  host: SkiaDesktopEnvironment,
  x: number,
  y: number,
): boolean {
  const inside = (rect: { left: number; top: number; right: number; bottom: number }) =>
    x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
  for (const root of host.inputRoots.snapshot().roots) {
    if (!root.current()) continue;
    const { rect, visible } = root.measure();
    if (!visible || !inside(rect)) continue;
    const tree = host.renderer.tree(root.rootId);
    if (tree.scene.get(root.rootId).state.content.elementId !== "yore-desktop") return false;
    let icon = false;
    tree.scene.walk((node) => {
      if (!icon && node.state.paint.recipe === "desktop-icon" && inside(tree.rect(node.id)))
        icon = true;
    });
    return !icon;
  }
  return true;
}
