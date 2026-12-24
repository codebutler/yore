import type { ControlBounds } from "../display.ts";
import type { DesktopKeyboardIngress, DesktopKeySample } from "../desktop-input-routing.ts";
import type { KeyInput } from "../keyboard.ts";
import type { UiKeyboard } from "../ui-keyboard.ts";
import type { SkiaDesktopEnvironment } from "./skia-desktop-environment.ts";
import type { SkiaTree } from "./skia-renderer-core.ts";
import { accessibleTree, type AccessibleNode } from "./accessible-tree.ts";
import type { WidgetId } from "./types.ts";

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
        const pendingId = pending.pop();
        if (pendingId === undefined)
          throw new Error("Desktop scene traversal lost its pending node");
        const node = tree.scene.get(pendingId);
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

/** One window or desktop surface, as a screen reader is told about it. */
export interface SkiaAccessibleRoot {
  readonly rootId: number;
  readonly role: "window" | "surface";
  readonly nodes: readonly AccessibleNode[];
}

/** The whole desktop's accessibility tree, topmost root first: every visible
 *  root's retained scene through the shared accessible-tree derivation, with
 *  the desktop's focused widget marked. Frames are measured only when asked
 *  (`frames`): projecting every widget costs far more than the tree, so a
 *  host that polls the tree asks for one frame at a time instead
 *  (`skiaAccessibleFrame`). `only` leaves all roots out but one; null is
 *  none. */
export function skiaAccessibleDesktop(
  host: SkiaDesktopEnvironment,
  options: { readonly frames?: boolean; readonly only?: number | null } = {},
): readonly SkiaAccessibleRoot[] {
  const { only } = options;
  const roots: SkiaAccessibleRoot[] = [];
  for (const root of host.inputRoots.snapshot().roots) {
    if (!root.current() || (only !== undefined && root.rootId !== only)) continue;
    const accessible = skiaAccessibleRoot(host.renderer.tree(root.rootId), root.role, options);
    if (accessible) roots.push(accessible);
  }
  return roots;
}

/** A token that changes whenever `skiaAccessibleRoot(tree, …)` may, or
 *  where its widgets are: the scene's revision (every patch batch), the
 *  focus revision, the scroll revision (a scroll moves widgets without a
 *  patch), and whether the tree shows. Comparing it costs nothing next to
 *  building the tree. */
export function skiaAccessibleRevision(tree: SkiaTree): string {
  return `${String(tree.scene.rootId)}:${String(tree.scene.revision)}:${String(tree.focusRevision)}:${String(tree.scrollRevision)}:${tree.visible ? "v" : "h"}${tree.stopped ? "s" : "l"}`;
}

/** The desktop's token (`skiaAccessibleRevision`), over the roots it shows. */
export function skiaAccessibleDesktopRevision(
  host: SkiaDesktopEnvironment,
  { only }: { readonly only?: number | null } = {},
): string {
  let token = "";
  for (const root of host.inputRoots.snapshot().roots) {
    if (!root.current() || (only !== undefined && root.rootId !== only)) continue;
    token += `${root.role},${skiaAccessibleRevision(host.renderer.tree(root.rootId))};`;
  }
  return token;
}

/** One root's accessibility tree, with its focused editor marked; null when
 *  it is hidden, stopped or has nothing to tell. */
export function skiaAccessibleRoot(
  tree: SkiaTree,
  role: SkiaAccessibleRoot["role"],
  options: { readonly frames?: boolean } = {},
): SkiaAccessibleRoot | null {
  if (!tree.visible || tree.stopped) return null;
  const focus =
    tree.focus !== null && tree.inputs.editingFocused?.(tree.focus) === true ? tree.focus : null;
  const nodes = accessibleTree({
    rootId: tree.scene.rootId,
    get: (id) => (tree.scene.has(id) ? tree.scene.get(id) : null),
    ...(options.frames ? { frame: (id: WidgetId) => tree.visualRect(id) } : {}),
    focus,
  });
  return nodes.length ? { rootId: tree.scene.rootId, role, nodes } : null;
}

/** A root and widget a host names by number (a native accessibility
 *  element's identity), resolved only while that root is live and visible
 *  and still holds the widget. */
function accessibleTarget(host: SkiaDesktopEnvironment, root: number, widget: number) {
  const receipt = host.inputRoots.snapshot().roots.find((candidate) => candidate.rootId === root);
  if (!receipt?.current()) return null;
  const tree = host.renderer.tree(receipt.rootId);
  // A number from the host is this tree's widget only if the scene holds it.
  const id = widget as WidgetId;
  if (!tree.visible || tree.stopped || !tree.scene.has(id)) return null;
  return { tree, rootId: receipt.rootId, id };
}

/** Where a widget of a root is drawn, in desktop coordinates, or null when
 *  that root or widget is gone or hidden. */
export function skiaAccessibleFrame(
  host: SkiaDesktopEnvironment,
  root: number,
  widget: number,
): { left: number; top: number; width: number; height: number } | null {
  const target = accessibleTarget(host, root, widget);
  return target ? target.tree.visualRect(target.id) : null;
}

/** An assistive technology's press or focus on a widget a host names by
 *  number; ignored when the widget is gone. */
export function skiaAccessibleAction(
  host: SkiaDesktopEnvironment,
  root: number,
  widget: number,
  action: "press" | "focus",
): void {
  const target = accessibleTarget(host, root, widget);
  if (target) host.renderer.assistiveAction(target.rootId, target.id, action);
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
  keyboard: Pick<UiKeyboard, "dispatch" | "captureCancellation" | "admitsText">,
  delivery: () => SkiaKeyDelivery | null = () => null,
): DesktopKeyboardIngress {
  return {
    captureCancellation: (source) => keyboard.captureCancellation(source),
    admitsText: (source) =>
      keyboard.admitsText(host.renderer.editingTarget()?.sendsBoth ?? false, source),
    dispatch(sample: DesktopKeySample, source) {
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
      return keyboard.dispatch(input, undefined, source);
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
    // Wallpaper and effect surfaces can cover the desktop visually while
    // passing input through. Use the same retained hit test as the router.
    if (!host.renderer.pointerHit(tree, x, y)) continue;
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

/** `DesktopProbe.at` over a Skia desktop's roots, topmost first. */
export function skiaDesktopProbe(
  host: SkiaDesktopEnvironment,
  x: number,
  y: number,
  skip: ReadonlySet<WidgetId> = new Set(),
): { readonly root: WidgetId; readonly path: readonly WidgetId[] } | null {
  for (const root of host.inputRoots.snapshot().roots) {
    if (skip.has(root.rootId) || !root.current()) continue;
    const { rect, visible } = root.measure();
    if (!visible || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
    const path = host.renderer.pointerPath(host.renderer.tree(root.rootId), x, y);
    if (path.length) return { root: root.rootId, path };
  }
  return null;
}

/** The cursor the topmost root under (x, y) asks for, or null for the host's
 *  own default. Every Skia host realizes it its own way (CSS on the browser's
 *  canvas, an OS cursor on the native window). */
export function skiaPointerCursorAt(
  host: SkiaDesktopEnvironment,
  x: number,
  y: number,
): ReturnType<SkiaDesktopEnvironment["renderer"]["pointerCursor"]> {
  for (const root of host.inputRoots.snapshot().roots) {
    if (!root.current()) continue;
    const measurement = root.measure();
    const { rect, visible } = measurement;
    if (!visible || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
    // Match input routing: a full-screen surface may draw without taking the pointer.
    if (!measurement.hit(x, y)) continue;
    return host.renderer.pointerCursor(host.renderer.tree(root.rootId));
  }
  return null;
}
