// Drag a desktop icon to a new position. Snap to a coarse grid, persist
// the new {x, y} to the VFS record. Same pointer-down→move pattern as
// cb-window's titlebar drag, scoped to icons.

import { patch } from '../vfs/index.js';

const GRID = 80; // snap step on the desktop; matches icon cell size

function snap(v) { return Math.round(v / GRID) * GRID; }

export function wireDrag(iconEl, vfsPath) {
  iconEl.addEventListener('pointerdown', (e) => {
    // Skip if the user is initiating a double-click — wait for click vs
    // dblclick to disambiguate.
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startLeft = parseFloat(iconEl.style.left) || 0;
    const startTop = parseFloat(iconEl.style.top) || 0;
    let moved = false;
    iconEl.setPointerCapture?.(e.pointerId);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      moved = true;
      iconEl.classList.add('dragging');
      iconEl.style.left = (startLeft + dx) + 'px';
      iconEl.style.top  = (startTop  + dy) + 'px';
    };
    const onUp = () => {
      iconEl.removeEventListener('pointermove', onMove);
      iconEl.removeEventListener('pointerup', onUp);
      iconEl.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      iconEl.classList.remove('dragging');
      // Snap + persist. Clamp to >= 0 so icons don't drift offscreen.
      const x = Math.max(0, snap(parseFloat(iconEl.style.left) || 0));
      const y = Math.max(0, snap(parseFloat(iconEl.style.top)  || 0));
      iconEl.style.left = x + 'px';
      iconEl.style.top  = y + 'px';
      patch(vfsPath, { x, y }).catch((err) => {
        console.error('[desktop] persist position failed:', err);
      });
    };
    iconEl.addEventListener('pointermove', onMove);
    iconEl.addEventListener('pointerup', onUp);
    iconEl.addEventListener('pointercancel', onUp);
  });
}
