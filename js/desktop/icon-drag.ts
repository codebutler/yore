// Desktop-icon source-side drag wiring via HTML5 DnD. The browser
// renders the drag image at the OS layer, so the dragged icon naturally
// floats above every window without any z-index gymnastics.
//
// If the drag ends on the bare desktop (no target consumed it), the
// icon's position is updated to follow the cursor — converted to the
// top-right anchor model the desktop uses (x = distance from the right
// edge, y = distance from the top, both snapped to GRID). When the
// drag started on a multi-selection, every selected icon shifts by
// the same delta the source icon moved.
//
// Drop-target wiring (Trash, folder icons/tiles) lives in
// js/drop-targets.js and is applied separately by the renderer.

import { makeDraggable } from "../drop-targets.ts";
import { workingArea } from "../window-manager/index.ts";
import { clampToMain } from "./section-layout.ts";
import { onElementDragDelegated } from "../../sdk/platform/dom.ts";

type DesktopIconEl = HTMLElement & { _persistPosition?: (pos: { x: number; y: number }) => void };

const GRID = 40;
function snap(v: number) {
  return Math.round(v / GRID) * GRID;
}

function desktopOf(iconEl: HTMLElement) {
  return iconEl.parentElement;
}

function selectedIcons(iconEl: HTMLElement): DesktopIconEl[] {
  const desktop = desktopOf(iconEl);
  if (!desktop) return [];
  return [...desktop.querySelectorAll("yore-desktop-icon.is-selected")] as DesktopIconEl[];
}

// Wire a desktop icon as a drag SOURCE.
//   srcPath        VFS path stamped into the DataTransfer for file
//                  drops. Null for built-ins (PC, Home, Trash, Network), which
//                  still need to be draggable for repositioning but
//                  must not be acceptable as a file drop.
//   onReposition({x,y})
//                  Fires when the drag ends without any target consuming
//                  it — i.e. dropped on the empty desktop. The caller
//                  persists the new {x,y} to the VFS or localStorage.
export function wireDesktopIconDrag(
  iconEl: HTMLElement,
  {
    srcPath,
    onReposition,
  }: { srcPath: string | null; onReposition?: (pos: { x: number; y: number }) => void },
) {
  if (!onReposition) return;
  // Stash the persist callback on the element so multi-drag can look
  // it up for every selected sibling without each sibling needing to
  // know about every other. Refreshed on each render.
  (iconEl as DesktopIconEl)._persistPosition = onReposition;
  const item = iconEl;
  // Capture the grab offset + per-icon starting positions at dragstart
  // so dragend can place the icons where the cursor is *relative to the
  // original click point*, applying one delta to the whole selection.
  let grabOffsetX = 0;
  let grabOffsetY = 0;
  let multiStart:
    | {
        el: HTMLElement;
        persist: ((pos: { x: number; y: number }) => void) | undefined;
        startRight: number;
        startTop: number;
      }[]
    | null = null; // null = single drag; otherwise snapshot of selected
  onElementDragDelegated(item, "dragstart", (_target, e) => {
    const r = item.getBoundingClientRect();
    grabOffsetX = e.x - r.left;
    grabOffsetY = e.y - r.top;
    // Multi-reposition only when this icon is part of an active
    // multi-selection. Built-ins ride along too — they don't carry a
    // path but they do reposition.
    multiStart = null;
    if (item.classList.contains("is-selected")) {
      const all = selectedIcons(iconEl);
      if (all.length > 1) {
        multiStart = all.map((raw) => {
          const el = raw;
          return {
            el,
            persist: raw._persistPosition,
            startRight: parseFloat(el.style.getPropertyValue("right")) || 0,
            startTop: parseFloat(el.style.getPropertyValue("top")) || 0,
          };
        });
      }
    }
  });
  makeDraggable(iconEl, srcPath, {
    // Only file-bearing icons (non-builtins) can contribute paths to
    // a multi-drag. Built-ins still trigger multi-reposition via
    // multiStart, but they leave no payload behind for folder/trash
    // drop targets to consume.
    getDragPaths: srcPath
      ? () => {
          if (!item.classList.contains("is-selected")) return [srcPath];
          const paths = selectedIcons(iconEl)
            .map((raw) => raw.dataset["path"])
            .filter((p): p is string => Boolean(p));
          return paths.length > 1 ? paths : [srcPath];
        }
      : null,
    onDragStart: () => {
      if (!multiStart) return;
      // Dim every selected icon so the user sees the whole group is
      // in flight, not just the one the OS renders as the drag image.
      for (const m of multiStart) m.el.classList.add("dragging");
    },
    onDragEnd: ({ uncaught, clientX, clientY }) => {
      const snapshot = multiStart;
      multiStart = null;
      // Always clear the dragging class — we may have added it to
      // siblings that the source's own dragend wouldn't normally touch.
      if (snapshot) {
        for (const m of snapshot) m.el.classList.remove("dragging");
      }
      // A folder or trash consumed the drop — the file moved away.
      if (!uncaught) return;
      // dragend with (0,0) means the OS cancelled the drag (Esc, etc.).
      if (clientX === 0 && clientY === 0) return;
      const r = item.getBoundingClientRect();
      // Anchor against the working area (not the raw viewport) so the
      // top-right model stays correct when the taskbar is docked on the
      // top or right edge and yore-desktop is inset away from those edges.
      const area = workingArea();
      const newRight = Math.max(0, snap(area.right - clientX + grabOffsetX - r.width));
      const newTop = Math.max(0, snap(clientY - grabOffsetY - area.top));
      // Clamp into the main section so an icon can't be dropped into the
      // area owned by the Trash (or off-screen).
      if (snapshot) {
        const deltaRight = newRight - (parseFloat(item.style.getPropertyValue("right")) || 0);
        const deltaTop = newTop - (parseFloat(item.style.getPropertyValue("top")) || 0);
        for (const m of snapshot) {
          const pos = clampToMain({ x: m.startRight + deltaRight, y: m.startTop + deltaTop }, area);
          m.el.style.setProperty("right", pos.x + "px");
          m.el.style.setProperty("top", pos.y + "px");
          if (m.persist) m.persist(pos);
        }
      } else {
        const pos = clampToMain({ x: newRight, y: newTop }, area);
        item.style.setProperty("right", pos.x + "px");
        item.style.setProperty("top", pos.y + "px");
        onReposition(pos);
      }
    },
  });
}
