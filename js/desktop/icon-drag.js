// Drag a desktop icon to a new position. Icons anchor to the top-right
// of the viewport: x is the distance from the right edge, y is distance
// from the top. VFS-backed icons persist {x, y} to the VFS record on
// drop; built-in icons (PC, Trash) persist to localStorage instead.
//
// Drag-to-trash: while dragging a VFS icon, if the cursor is over the
// built-in Trash icon (data-builtin="trash"), the trash highlights as
// a drop target and dropping there routes to moveToTrash(path) instead
// of saving a new position.

import { patch, moveToTrash } from '../vfs/index.js';
import { saveBuiltinPosition } from './index.js';

const GRID = 40;
function snap(v) { return Math.round(v / GRID) * GRID; }

function findTrashUnder(clientX, clientY) {
  // elementsFromPoint walks through stacked elements; pick the first
  // matching trash. The dragged icon itself sits above and has
  // pointer-events: none via .dragging so it never hides the trash.
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const icon = el.closest && el.closest('cb-desktop-icon[data-builtin="trash"]');
    if (icon) return icon;
  }
  return null;
}

function clearTrashHover() {
  document.querySelectorAll('cb-desktop-icon[data-builtin="trash"].drop-target')
    .forEach((el) => el.classList.remove('drop-target'));
}

function commonPointerDrag(iconEl, { onDrop }) {
  iconEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRight = parseFloat(iconEl.style.right) || 0;
    const startTop   = parseFloat(iconEl.style.top)   || 0;
    let moved = false;
    iconEl.setPointerCapture?.(e.pointerId);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      moved = true;
      iconEl.classList.add('dragging');
      iconEl.style.right = (startRight - dx) + 'px';
      iconEl.style.top   = (startTop + dy) + 'px';
      // Drop-target hint on the trash icon (only relevant when the
      // dragged item is not the trash itself).
      const trash = iconEl.dataset.builtin === 'trash'
        ? null
        : findTrashUnder(ev.clientX, ev.clientY);
      clearTrashHover();
      if (trash) trash.classList.add('drop-target');
    };
    const onUp = (ev) => {
      iconEl.removeEventListener('pointermove', onMove);
      iconEl.removeEventListener('pointerup', onUp);
      iconEl.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      iconEl.classList.remove('dragging');
      clearTrashHover();
      const trash = iconEl.dataset.builtin === 'trash'
        ? null
        : findTrashUnder(ev.clientX, ev.clientY);
      onDrop({ trash, iconEl });
    };
    iconEl.addEventListener('pointermove', onMove);
    iconEl.addEventListener('pointerup', onUp);
    iconEl.addEventListener('pointercancel', onUp);
  });
}

// VFS-backed icons. On drop:
//   - over Trash → moveToTrash(path), icon snaps back (re-render replaces it)
//   - otherwise   → persist new {x, y} via VFS patch
export function wireDrag(iconEl, vfsPath) {
  commonPointerDrag(iconEl, {
    onDrop: ({ trash }) => {
      if (trash && vfsPath) {
        moveToTrash(vfsPath).catch((err) => {
          console.error('[desktop] moveToTrash failed:', err);
        });
        return;
      }
      const x = Math.max(0, snap(parseFloat(iconEl.style.right) || 0));
      const y = Math.max(0, snap(parseFloat(iconEl.style.top)   || 0));
      iconEl.style.right = x + 'px';
      iconEl.style.top   = y + 'px';
      patch(vfsPath, { x, y }).catch((err) => {
        console.error('[desktop] persist position failed:', err);
      });
    },
  });
}

// Built-in icons (PC, Trash). No VFS record — position persists to
// localStorage. No drag-to-trash routing (can't move a built-in to
// the trash, and trash can't trash itself).
export function wireBuiltinDrag(iconEl, id) {
  commonPointerDrag(iconEl, {
    onDrop: () => {
      const x = Math.max(0, snap(parseFloat(iconEl.style.right) || 0));
      const y = Math.max(0, snap(parseFloat(iconEl.style.top)   || 0));
      iconEl.style.right = x + 'px';
      iconEl.style.top   = y + 'px';
      saveBuiltinPosition(id, { x, y });
    },
  });
}
