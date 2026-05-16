// Drag a desktop icon to a new position. Icons anchor to the top-right
// of the viewport: x is the distance from the right edge, y is distance
// from the top. Persists the new {x, y} to the VFS record on drop.

import { patch } from '../vfs/index.js';

const GRID = 80; // snap step on the desktop; matches icon cell size

function snap(v) { return Math.round(v / GRID) * GRID; }

export function wireDrag(iconEl, vfsPath) {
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
      // dx positive (rightward drag) → smaller right offset.
      iconEl.style.right = (startRight - dx) + 'px';
      iconEl.style.top   = (startTop + dy) + 'px';
    };
    const onUp = () => {
      iconEl.removeEventListener('pointermove', onMove);
      iconEl.removeEventListener('pointerup', onUp);
      iconEl.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      iconEl.classList.remove('dragging');
      const x = Math.max(0, snap(parseFloat(iconEl.style.right) || 0));
      const y = Math.max(0, snap(parseFloat(iconEl.style.top)   || 0));
      iconEl.style.right = x + 'px';
      iconEl.style.top   = y + 'px';
      patch(vfsPath, { x, y }).catch((err) => {
        console.error('[desktop] persist position failed:', err);
      });
    };
    iconEl.addEventListener('pointermove', onMove);
    iconEl.addEventListener('pointerup', onUp);
    iconEl.addEventListener('pointercancel', onUp);
  });
}
