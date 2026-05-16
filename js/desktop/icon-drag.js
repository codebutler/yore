// Drag a desktop icon to a new position. Icons anchor to the top-right
// of the viewport: x is the distance from the right edge, y is distance
// from the top.
//
// Persistence is up to the caller — VFS-backed icons patch the VFS
// record on drop; built-in icons (PC, Trash) write to localStorage.
// Drag-to-trash: while dragging, if the cursor lands on the trash icon
// the trash highlights as a drop target and the optional `onTrash`
// callback fires instead of `onDrop`.

const GRID = 40;
function snap(v) { return Math.round(v / GRID) * GRID; }

function findTrashUnder(clientX, clientY) {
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

// Single drag wiring used by every desktop icon.
//   onDrop({ x, y })  required — called with snapped coords on a normal drop.
//   onTrash()         optional — called when dropped on the Trash icon. If
//                     null/undefined, the drop falls through to onDrop.
//   isTrashItself     true if this icon IS the trash (suppresses self
//                     hit-testing + highlight).
export function wireDrag(iconEl, { onDrop, onTrash = null, isTrashItself = false }) {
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
      const trash = isTrashItself ? null : findTrashUnder(ev.clientX, ev.clientY);
      clearTrashHover();
      if (trash && onTrash) trash.classList.add('drop-target');
    };
    const onUp = (ev) => {
      iconEl.removeEventListener('pointermove', onMove);
      iconEl.removeEventListener('pointerup', onUp);
      iconEl.removeEventListener('pointercancel', onUp);
      if (!moved) return;
      iconEl.classList.remove('dragging');
      clearTrashHover();
      const trash = isTrashItself ? null : findTrashUnder(ev.clientX, ev.clientY);
      if (trash && onTrash) {
        onTrash();
        return;
      }
      const x = Math.max(0, snap(parseFloat(iconEl.style.right) || 0));
      const y = Math.max(0, snap(parseFloat(iconEl.style.top)   || 0));
      iconEl.style.right = x + 'px';
      iconEl.style.top   = y + 'px';
      onDrop({ x, y });
    };
    iconEl.addEventListener('pointermove', onMove);
    iconEl.addEventListener('pointerup', onUp);
    iconEl.addEventListener('pointercancel', onUp);
  });
}
