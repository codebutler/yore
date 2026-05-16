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

