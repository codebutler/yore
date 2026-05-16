// Shared icon-tile behaviors. Both the desktop and Filer paint their
// own tile DOM (because the class trees + sizes differ) but the
// interactive contract is identical: click selects, double-click opens,
// right-click selects + opens the context menu.
//
// Selection is single-selection within `container`: clicking a tile
// clears `.selected` on its siblings under that container, then adds
// it to the clicked tile.

export function wireTileBehaviors(tileEl, container, { onOpen, onContextMenu, onPointerDown } = {}) {
  function select() {
    if (!container) return;
    container.querySelectorAll('.selected').forEach((el) => {
      if (el !== tileEl) el.classList.remove('selected');
    });
    tileEl.classList.add('selected');
  }

  tileEl.addEventListener('click', (e) => {
    e.stopPropagation();
    select();
  });
  tileEl.addEventListener('dblclick', (e) => {
    e.preventDefault();
    select();
    onOpen?.(e);
  });
  tileEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    select();
    onContextMenu?.(e);
  });
  if (onPointerDown) {
    tileEl.addEventListener('pointerdown', onPointerDown);
  }
}

// Call once per icon-grid container. Clicks on the empty area of the
// container (not on a tile) clear the selection.
export function wireGridDeselect(container, tileSelector) {
  if (!container) return;
  container.addEventListener('click', (e) => {
    if (e.target.closest(tileSelector)) return;
    container.querySelectorAll('.selected').forEach((el) => el.classList.remove('selected'));
  });
}

// Marquee (rubber-band) drag-selection. Pointerdown on `trigger` starts
// a fixed-position rectangle that follows the cursor; every tile from
// `getTiles()` whose bounding rect intersects the marquee is toggled
// `.selected` accordingly. Plain (non-modifier) drag — replaces any
// previous selection.
//
//   trigger      — element to listen for pointerdown on. Use `document`
//                  for containers that are pointer-events: none (the
//                  desktop), the grid element otherwise.
//   getTiles     — () => Array<Element>. Re-queried on every move so
//                  newly rendered tiles get picked up.
//   shouldStart  — (e) => boolean. Return false to suppress (e.g. when
//                  the pointerdown landed on a tile / window / menu).
//
// The marquee div is appended to document.body and uses position:fixed,
// so it's always at viewport coordinates and works regardless of the
// trigger's positioning. Returns an unwire function.
const DRAG_THRESHOLD_PX = 3;
export function wireMarquee({ trigger, getTiles, shouldStart }) {
  if (!trigger) return () => {};
  function onDown(e) {
    if (e.button !== 0) return;
    if (shouldStart && !shouldStart(e)) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let marquee = null;

    function onMove(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      if (!dragging) {
        dragging = true;
        marquee = document.createElement('div');
        marquee.className = 'cb-marquee';
        document.body.appendChild(marquee);
      }
      const x1 = Math.min(startX, ev.clientX);
      const y1 = Math.min(startY, ev.clientY);
      const w  = Math.abs(ev.clientX - startX);
      const h  = Math.abs(ev.clientY - startY);
      marquee.style.left   = x1 + 'px';
      marquee.style.top    = y1 + 'px';
      marquee.style.width  = w  + 'px';
      marquee.style.height = h  + 'px';
      const x2 = x1 + w, y2 = y1 + h;
      for (const tile of getTiles()) {
        const r = tile.getBoundingClientRect();
        const hit = r.left < x2 && r.right > x1 && r.top < y2 && r.bottom > y1;
        tile.classList.toggle('selected', hit);
      }
    }
    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (marquee) { marquee.remove(); marquee = null; }
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }
  trigger.addEventListener('pointerdown', onDown);
  return () => trigger.removeEventListener('pointerdown', onDown);
}

// Returns a key handler that maps Arrow{Left,Right,Up,Down} to a
// spatial-nearest-neighbor selection move. The distance metric favors
// tiles in the same row (for horizontal arrows) or column (for
// vertical) so navigation reads as "move one tile" in the user's
// intuitive direction, even when the grid layout isn't perfectly
// rectilinear (e.g. desktop icons placed at arbitrary x/y).
//
//   getTiles — () => Array<Element>. Queried each invocation so the
//              latest tile DOM is what's navigated.
//
// Returns true (consumed) when the key was handled, false otherwise —
// matches the pushHandler / setKeyHandler contract.
export function arrowKeyTileNav({ getTiles }) {
  return function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    const dir = ARROW_DIRS[e.key];
    if (!dir) return false;
    const tiles = getTiles();
    if (!tiles.length) return false;
    const current = tiles.find((t) => t.classList.contains('selected'));
    let next;
    if (!current) {
      next = tiles[0];
    } else {
      next = nearestInDirection(current, tiles, dir);
    }
    if (!next) return true; // consumed but nothing to move to
    for (const t of tiles) t.classList.toggle('selected', t === next);
    if (typeof next.scrollIntoView === 'function') {
      next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return true;
  };
}

const ARROW_DIRS = {
  ArrowLeft:  'left',
  ArrowRight: 'right',
  ArrowUp:    'up',
  ArrowDown:  'down',
};

function centerOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function nearestInDirection(current, tiles, dir) {
  const cur = centerOf(current);
  let best = null;
  let bestScore = Infinity;
  for (const t of tiles) {
    if (t === current) continue;
    const c = centerOf(t);
    const dx = c.x - cur.x;
    const dy = c.y - cur.y;
    let score;
    // Score: distance along the primary axis + 3× the perpendicular
    // offset. The 3× weight keeps "next row" / "next column" picks in
    // the same lane even when a stray tile is geometrically closer.
    if (dir === 'right' && dx > 0)      score =  dx + 3 * Math.abs(dy);
    else if (dir === 'left'  && dx < 0) score = -dx + 3 * Math.abs(dy);
    else if (dir === 'down'  && dy > 0) score =  dy + 3 * Math.abs(dx);
    else if (dir === 'up'    && dy < 0) score = -dy + 3 * Math.abs(dx);
    else continue;
    if (score < bestScore) { bestScore = score; best = t; }
  }
  return best;
}

// Inline rename. Replaces the tile's name label with a text input;
// committing fires `onCommit(newName)`, Escape reverts. Lookup is by
// data-path on the tile root; each tile renderer also tags its label
// element with data-role="name" so this helper finds it regardless of
// surface-specific class names (.cb-desktop-name vs .cb-filer-name).
export function startInlineRename(entryPath, { onCommit } = {}) {
  const tile = document.querySelector(`[data-path="${cssEscape(entryPath)}"]`);
  if (!tile) return;
  const label = tile.querySelector('[data-role="name"]');
  if (!label) return;
  const original = label.textContent;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'cb-tile-rename';
  // Match the label class so the input inherits the same font/size/
  // wrap behavior as the label it replaces.
  input.classList.add(...label.classList);
  input.value = original;
  // Lock the input's box so text doesn't shift when the label flips
  // to edit mode. Height = label's measured rect; width = the label's
  // max-width (labels shrink to text width inside flex column tiles,
  // so using rect.width directly would give a tiny strip). Falls back
  // to the parent tile's content width when no max-width is set.
  const rect = label.getBoundingClientRect();
  const computed = getComputedStyle(label);
  const maxW = parseFloat(computed.maxWidth);
  const w = Number.isFinite(maxW)
    ? maxW
    : (label.parentElement?.clientWidth || rect.width);
  input.style.width      = w + 'px';
  input.style.height     = rect.height + 'px';
  input.style.lineHeight = rect.height + 'px';
  label.replaceWith(input);
  // Defer focus a tick — pointerdown that opened the menu may still
  // be settling and could blur the input.
  setTimeout(() => { input.focus(); input.select(); }, 0);

  let done = false;
  function finish(commit) {
    if (done) return;
    done = true;
    const next = (input.value || '').trim();
    label.textContent = commit && next ? next : original;
    input.replaceWith(label);
    if (commit && next && next !== original) {
      try { onCommit?.(next); } catch (err) { console.error('[icon-tile] rename commit:', err); }
    }
  }
  input.addEventListener('blur',    () => finish(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter')       { e.preventDefault(); finish(true);  }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
}

function cssEscape(s) {
  return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
}

