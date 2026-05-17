// Desktop-icon source-side drag wiring via HTML5 DnD. The browser
// renders the drag image at the OS layer, so the dragged icon naturally
// floats above every window without any z-index gymnastics.
//
// If the drag ends on the bare desktop (no target consumed it), the
// icon's position is updated to follow the cursor — converted to the
// top-right anchor model the desktop uses (x = distance from the right
// edge, y = distance from the top, both snapped to GRID).
//
// Drop-target wiring (Trash, folder icons/tiles) lives in
// js/drop-targets.js and is applied separately by the renderer.

import { makeDraggable } from '../drop-targets.js';

const GRID = 40;
function snap(v) { return Math.round(v / GRID) * GRID; }

// Wire a desktop icon as a drag SOURCE.
//   srcPath        VFS path stamped into the DataTransfer for file
//                  drops. Null for built-ins (PC, Trash, Network), which
//                  still need to be draggable for repositioning but
//                  must not be acceptable as a file drop.
//   onReposition({x,y})
//                  Fires when the drag ends without any target consuming
//                  it — i.e. dropped on the empty desktop. The caller
//                  persists the new {x,y} to the VFS or localStorage.
export function wireDesktopIconDrag(iconEl, { srcPath, onReposition }) {
  if (!onReposition) return;
  // Capture the grab offset at dragstart so dragend can place the icon
  // where the cursor is *relative to the original click point*, not
  // snapped to the cursor's top-left corner.
  let grabOffsetX = 0;
  let grabOffsetY = 0;
  iconEl.addEventListener('dragstart', (ev) => {
    const r = iconEl.getBoundingClientRect();
    grabOffsetX = ev.clientX - r.left;
    grabOffsetY = ev.clientY - r.top;
  });
  makeDraggable(iconEl, srcPath, {
    onDragEnd: ({ uncaught, clientX, clientY }) => {
      // A folder or trash consumed the drop — the file moved away.
      if (!uncaught) return;
      // dragend with (0,0) means the OS cancelled the drag (Esc, etc.).
      if (clientX === 0 && clientY === 0) return;
      const r = iconEl.getBoundingClientRect();
      const newRight = Math.max(0, snap(window.innerWidth - clientX + grabOffsetX - r.width));
      const newTop   = Math.max(0, snap(clientY - grabOffsetY));
      iconEl.style.right = newRight + 'px';
      iconEl.style.top   = newTop + 'px';
      onReposition({ x: newRight, y: newTop });
    },
  });
}
