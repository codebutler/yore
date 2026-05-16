// Build the filer body: address bar + icon grid + status footer.
// Async because vfs.list is async.

import { list as vfsList, stat as vfsStat } from '../../vfs/index.js';
import { openIconMenu, openFolderMenu } from '../../icon-menu.js';
import { iconForType } from '../../app-registry.js';
import { paintGlyph } from '../../icon-glyph.js';
import { wireTileBehaviors, wireGridDeselect, wireMarquee } from '../../icon-tile.js';

export async function renderFiler(path, navigate) {
  const root = document.createElement('div');
  root.className = 'cb-filer';

  // Toolbar: icon-only Back / Forward / Up | Search. Buttons disabled
  // when the matching nav action isn't valid. The path label moved
  // down to the address bar below for breathing room.
  const toolbar = document.createElement('div');
  toolbar.className = 'cb-filer-toolbar';

  toolbar.appendChild(iconBtn('px-arrow-left',  'Back',    navigate.goBack,    !navigate.canGoBack?.()));
  toolbar.appendChild(iconBtn('px-arrow-right', 'Forward', navigate.goForward, !navigate.canGoForward?.()));
  toolbar.appendChild(iconBtn('px-arrow-up',    'Up',      navigate.goUp,      !navigate.canGoUp?.()));

  const sep = document.createElement('div');
  sep.className = 'cb-filer-toolbar-sep';
  toolbar.appendChild(sep);

  // Search: clicking toggles an inline filter input that live-filters
  // the tiles in this folder by name. Escape clears + closes it.
  const searchBtn = iconBtn('px-search', 'Search', () => toggleSearch(root, grid), false);
  toolbar.appendChild(searchBtn);

  root.appendChild(toolbar);

  // Address bar (path label only — nav moved into the toolbar above).
  const addr = document.createElement('div');
  addr.className = 'cb-filer-addr';
  const addrLabel = document.createElement('span');
  addrLabel.className = 'cb-filer-path';
  addrLabel.textContent = path;
  addr.appendChild(addrLabel);
  root.appendChild(addr);

  // Body grid
  const grid = document.createElement('div');
  grid.className = 'cb-filer-grid';
  root.appendChild(grid);

  let entries = [];
  try {
    entries = await vfsList(path);
  } catch (e) {
    const err = document.createElement('div');
    err.className = 'cb-filer-error';
    err.textContent = 'Cannot list ' + path + ': ' + e.message;
    grid.appendChild(err);
  }

  // Sort: folders first, then by name.
  entries.sort((a, b) => {
    const af = a.type === 'folder';
    const bf = b.type === 'folder';
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });

  for (const entry of entries) {
    grid.appendChild(buildTile(entry, navigate, grid));
  }

  // Click on bare grid area deselects any selected tile (matches the
  // desktop behavior).
  wireGridDeselect(grid, '.cb-filer-tile');

  // Drag-to-select on the grid. Skip when the pointerdown landed on a
  // tile (tile owns it) — the marquee starts only on the empty area.
  wireMarquee({
    trigger: grid,
    getTiles: () => [...grid.querySelectorAll('.cb-filer-tile:not(.cb-filer-hide)')],
    shouldStart: (e) => !(e.target.closest && e.target.closest('.cb-filer-tile')),
  });

  // Right-click on empty grid area → folder menu (New, Refresh).
  // Skip if it landed on a tile (tile's own handler runs).
  grid.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.cb-filer-tile')) return;
    e.preventDefault();
    openFolderMenu(e.clientX, e.clientY, path, {
      onRefresh: () => navigate(path, { replace: true }),
    });
  });

  // Status footer
  const status = document.createElement('div');
  status.className = 'cb-filer-status';
  status.textContent = entries.length + ' item' + (entries.length === 1 ? '' : 's');
  root.appendChild(status);

  return root;
}

function buildTile(entry, navigate, grid) {
  const tile = document.createElement('div');
  tile.className = 'cb-filer-tile';
  tile.dataset.path = entry.path;
  if (entry.type === 'alias' || entry.type === 'shortcut') {
    tile.classList.add('is-shortcut');
  }

  const glyph = document.createElement('div');
  glyph.className = 'cb-filer-glyph';
  // Image-URL icon (e.g. company logos in /Work) wins over class glyph.
  if (entry.iconImg) {
    const img = document.createElement('img');
    img.className = 'cb-filer-img';
    img.src = entry.iconImg;
    img.alt = '';
    glyph.appendChild(img);
  } else if (!paintGlyph(glyph, pickGlyph(entry))) {
    const mini = document.createElement('div');
    mini.className = 'cb-filer-mini';
    glyph.appendChild(mini);
  }
  tile.appendChild(glyph);

  const name = document.createElement('div');
  name.className = 'cb-filer-name';
  name.dataset.role = 'name';
  name.textContent = entry.label || entry.name;
  tile.appendChild(name);

  const openThisEntry = async () => {
    if (entry.type === 'folder') {
      navigate(entry.path);
      return;
    }
    // Lazy import to avoid the openEntry → render circular dep.
    const { openEntry } = await import('./index.js');
    openEntry(entry);
  };
  // Shared selection + dblclick-open + contextmenu wiring. Container
  // is the grid we'll be appended to.
  wireTileBehaviors(tile, grid, {
    onOpen:        openThisEntry,
    onContextMenu: (e) => openIconMenu(e.clientX, e.clientY, entry, {
      onOpen: async (en) => {
        if (en.type === 'folder') { navigate(en.path); return; }
        const { openEntry } = await import('./index.js');
        openEntry(en);
      },
    }),
  });

  return tile;
}

// Glyph spec for an entry. Explicit entry.icon wins; otherwise the
// registry's type→fileIcon mapping handles the default (and emits a
// composed { base, overlay } spec when the owning app didn't set
// fileIcon).
function pickGlyph(entry) {
  if (entry.icon) return entry.icon;
  return iconForType(entry.type);
}

function parentOf(path) {
  if (path === '/') return '/';
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
}

function iconBtn(iconClass, title, onClick, disabled) {
  const b = document.createElement('button');
  b.className = 'cb-filer-tool-btn';
  b.type = 'button';
  b.title = title;
  b.setAttribute('aria-label', title);
  if (disabled) b.disabled = true;
  const icon = document.createElement('span');
  icon.className = 'px-icon ' + iconClass;
  b.appendChild(icon);
  if (!disabled && onClick) b.addEventListener('click', onClick);
  return b;
}

// Inline search input — toggled by the toolbar Search button. Filters
// the visible tiles by name as the user types; Escape clears + closes.
function toggleSearch(root, grid) {
  const existing = root.querySelector('.cb-filer-search');
  if (existing) {
    existing.remove();
    grid.querySelectorAll('.cb-filer-tile').forEach((t) => t.classList.remove('cb-filer-hide'));
    return;
  }
  const bar = document.createElement('div');
  bar.className = 'cb-filer-search';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Search…';
  input.className = 'cb-filer-search-input';
  bar.appendChild(input);
  // Insert just above the grid.
  root.insertBefore(bar, grid);
  input.focus();

  function applyFilter() {
    const q = input.value.trim().toLowerCase();
    for (const tile of grid.querySelectorAll('.cb-filer-tile')) {
      const name = (tile.querySelector('.cb-filer-name')?.textContent || '').toLowerCase();
      tile.classList.toggle('cb-filer-hide', q !== '' && !name.includes(q));
    }
  }
  input.addEventListener('input', applyFilter);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      input.value = '';
      applyFilter();
      bar.remove();
    }
  });
}
