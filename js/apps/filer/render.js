// Build the filer body: address bar + icon grid + status footer.
// Async because vfs.list is async.

import { list as vfsList, stat as vfsStat } from '../../vfs/index.js';
import { openIconMenu, openFolderMenu } from '../../icon-menu.js';
import { iconForType } from '../../app-registry.js';
import { paintGlyph } from '../../icon-glyph.js';

export async function renderFiler(path, navigate) {
  const root = document.createElement('div');
  root.className = 'cb-filer';

  // Address bar
  const addr = document.createElement('div');
  addr.className = 'cb-filer-addr';
  const upBtn = document.createElement('button');
  upBtn.textContent = '▲ Up';
  upBtn.disabled = path === '/';
  upBtn.addEventListener('click', () => {
    const parent = parentOf(path);
    navigate(parent);
  });
  addr.appendChild(upBtn);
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
    grid.appendChild(buildTile(entry, navigate));
  }

  // Right-click on empty grid area → folder menu (New Folder / Note,
  // Refresh). Skip if it landed on a tile (tile's own handler runs).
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

function buildTile(entry, navigate) {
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
  name.textContent = entry.label || entry.name;
  tile.appendChild(name);

  tile.addEventListener('click', (e) => {
    e.stopPropagation();
    tile.parentElement?.querySelectorAll('.cb-filer-tile.selected')
      .forEach((el) => el.classList.remove('selected'));
    tile.classList.add('selected');
  });
  tile.addEventListener('dblclick', async (e) => {
    e.preventDefault();
    if (entry.type === 'folder') {
      navigate(entry.path);
      return;
    }
    // Defer to the standard openEntry for non-folders. Lazy import to
    // avoid a circular dependency with the entry-opener.
    const { openEntry } = await import('./index.js');
    openEntry(entry);
  });

  // Right-click → shared icon context menu.
  tile.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const onOpen = async (en) => {
      if (en.type === 'folder') { navigate(en.path); return; }
      const { openEntry } = await import('./index.js');
      openEntry(en);
    };
    openIconMenu(e.clientX, e.clientY, entry, { onOpen });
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
