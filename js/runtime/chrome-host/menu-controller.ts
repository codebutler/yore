// MenuController — the AGNOSTIC menu interaction policy (no DOM). It owns the
// flyout depth-stack, the open/close cascade ordering, and the select→close→fire
// sequencing; it drives a platform MenuSurface (the thin DOM adapter that mounts,
// measures, places, safe-zones, wires row listeners + keyboard, animates, and
// registers the popup). The controller never touches a node — the surface hands
// it opaque panel + row handles and reports row events (hover-open / leaf-select /
// keyboard-close / registry-close) back through hooks. A non-DOM backend supplies
// its own MenuSurface and reuses this exact policy.
import type { MenuEntry, MenuItem } from "/js/ui/widgets/menu.tsx";
import type { PopupKind } from "/js/runtime/boot/popup-registry.ts";

/** A mounted panel, opaque to the controller (the surface owns its nodes). */
export interface MenuPanelHandle {
  /** The popup-registry id (the surface registers/closes by this). */
  readonly id: string;
}

/** A row inside a panel, opaque to the controller (carries the surface's element). */
export interface MenuRowHandle {
  /** The row's MenuItem datum (the controller fires its onSelect on leaf-select). */
  readonly entry: MenuItem;
}

/** Callbacks the surface invokes when a wired row / panel fires an event. */
export interface MenuRowHooks {
  /** A submenu-parent row wants its flyout opened (hover after grace, or click /
   *  ArrowRight). `cursor` is the pointer position (null for keyboard). The
   *  surface reads the submenu items off `parentRow.entry.items` (resolving a
   *  lazy thunk during its async mount). */
  openFlyout(parentRow: MenuRowHandle, cursor: { x: number; y: number } | null): void;
  /** A leaf row was activated (click / Enter) — close the whole menu, then fire. */
  selectLeaf(entry: MenuItem): void;
  /** A leaf row was hovered — close any deeper flyout (sibling switch). */
  hoverLeaf(): void;
  /** Active close of THIS panel + any deeper flyouts (Esc / ArrowLeft in a
   *  flyout). For the root panel (depth 0) this closes the whole menu. */
  closeSelf(): void;
  /** The surface tore this panel down out-of-band (registry click-outside /
   *  focus-loss / owner-window cascade) — drop it from the stack WITHOUT
   *  re-triggering a close (idempotent). */
  notifyClosed(): void;
}

/** The platform surface the controller drives — the only DOM seam. */
export interface MenuSurface {
  /** Mount the ROOT panel of `items` at viewport point (x, y); place + open +
   *  wire rows/keyboard against `hooks(panel)`. Returns the panel handle. */
  mountRoot(
    items: MenuEntry[],
    x: number,
    y: number,
    kind: PopupKind | undefined,
    ownerWindow: string | null,
    hooks: (panel: MenuPanelHandle) => MenuRowHooks,
  ): MenuPanelHandle;
  /** Mount a FLYOUT next to `parentRow` (placed right/left + safe-zone from
   *  `cursor`); the surface reads `parentRow.entry.items` (resolving a lazy thunk
   *  during its async mount), then opens + wires against `hooks(panel)`. Returns
   *  the panel. */
  mountFlyout(
    parentRow: MenuRowHandle,
    cursor: { x: number; y: number } | null,
    ownerWindow: string | null,
    hooks: (panel: MenuPanelHandle) => MenuRowHooks,
  ): MenuPanelHandle;
  /** Close a panel (animated) + clear its parent row's open tint + safe-zone. */
  closePanel(panel: MenuPanelHandle): void;
  /** End the active safe zone (called when the cascade settles). */
  endSafeZone(): void;
}

/** A live menu session rooted at one openMenu call. */
export interface MenuSession {
  /** Close the whole menu (root + every flyout). */
  close(): void;
}

interface StackEntry {
  panel: MenuPanelHandle;
  depth: number;
}

/**
 * Open a menu rooted at (x, y) and return a session handle. `surface` is the
 * platform adapter that does all DOM work; this controller owns only the
 * agnostic ordering policy.
 */
export function openMenu(
  surface: MenuSurface,
  items: MenuEntry[],
  x: number,
  y: number,
  kind: PopupKind | undefined,
  ownerWindow: string | null,
): MenuSession {
  // Depth-indexed flyout stack — root is NOT on the stack (depth 0); flyouts are
  // depth 1+ at stack[depth-1], matching v1's "flyout at depth d lives at index
  // d-1" invariant (so closeFrom(d) is `length >= d`).
  const stack: StackEntry[] = [];
  let root: MenuPanelHandle | null = null;

  // Close flyouts at depth >= fromDepth (inclusive), deepest first.
  const closeFrom = (fromDepth: number): void => {
    while (stack.length >= fromDepth && stack.length > 0) {
      const entry = stack.pop();
      if (!entry) break;
      surface.closePanel(entry.panel);
    }
    surface.endSafeZone();
  };

  // Idempotent removal of a panel the surface closed out-of-band (registry
  // click-outside / focus-loss) — the controller never initiated it, so just
  // drop it from the stack. A no-op if the controller already popped it.
  const dropFromStack = (panel: MenuPanelHandle): void => {
    const i = stack.findIndex((e) => e.panel === panel);
    if (i !== -1) stack.splice(i, 1);
  };

  // The hooks a panel at `depth` reports through. The panel itself is captured
  // (for notifyClosed) from the surface's hooks(panel) call.
  const hooksFor = (depth: number): ((panel: MenuPanelHandle) => MenuRowHooks) =>
    (panel: MenuPanelHandle): MenuRowHooks => ({
      openFlyout: (parentRow, cursor): void => {
        // Close any existing flyout at this depth or deeper, then open the new one.
        closeFrom(depth + 1);
        const p = surface.mountFlyout(parentRow, cursor, ownerWindow, hooksFor(depth + 1));
        stack.push({ panel: p, depth: depth + 1 });
      },
      selectLeaf: (entry): void => {
        // Close the whole menu (root cascades all flyouts), then fire the action —
        // matches v1's order (close first so the action runs over a clean desktop).
        session.close();
        entry.onSelect();
      },
      hoverLeaf: (): void => {
        // Hovering a leaf closes any open sibling flyout (deeper than this depth).
        closeFrom(depth + 1);
      },
      closeSelf: (): void => {
        // Esc / ArrowLeft: a flyout collapses itself (+ deeper); the root closes all.
        if (depth === 0) session.close();
        else closeFrom(depth);
      },
      notifyClosed: (): void => dropFromStack(panel),
    });

  root = surface.mountRoot(items, x, y, kind, ownerWindow, hooksFor(0));

  const session: MenuSession = {
    close: (): void => {
      closeFrom(0);
      if (root) surface.closePanel(root);
      root = null;
    },
  };
  return session;
}
