// Filer tile drag wiring via HTML5 DnD.
//
// Every tile is a draggable source. Folder tiles whose path is
// writable are also drop targets — the renderer marks them via
// data-folder-drop-path on buildTile.
//
// Source/target wiring is provided by the shared drop-targets module,
// which uses the native DnD API (so the drag image floats above every
// window for free). When the drag starts on a tile that's part of a
// multi-selection, every selected sibling rides along.

import { makeDraggable, makeFolderDropTarget } from '../../drop-targets.js';
import { dropOnFolder } from '../../drop-action.js';
import { extractDropFiles, importDropFilesInto } from '../../external-drop.js';
import { isUserReadOnly } from '../../vfs/index.js';

function gridOf(tile) {
  return tile.closest('.cb-filer-grid');
}

function selectedPathsIn(grid) {
  if (!grid) return [];
  return [...grid.querySelectorAll('.cb-filer-tile.is-selected')]
    .map((t) => t.dataset.path)
    .filter(Boolean);
}

export function wireTileDrag(tileEl, entry) {
  // System-managed paths (under /Home/Library or /Home/Trash) are
  // off-limits to user-initiated drags — the data inside is owned by
  // an app (Mail/Calendar/Cards) or by the trash machinery, and
  // shuffling it via Filer would corrupt that ownership. Drop wiring
  // (folder targets) is gated separately in render.js.
  if (!isUserReadOnly(entry.path)) {
    makeDraggable(tileEl, entry.path, {
      // Multi-drag only when the source is itself selected AND the
      // selection has more than just this tile. Dragging an unselected
      // tile keeps the old single-drag behavior (and doesn't disturb
      // the existing selection).
      getDragPaths: () => {
        if (!tileEl.classList.contains('is-selected')) return [entry.path];
        const paths = selectedPathsIn(gridOf(tileEl));
        return paths.length > 1 ? paths : [entry.path];
      },
      onDragStart: ({ paths }) => {
        if (paths.length <= 1) return;
        const grid = gridOf(tileEl);
        if (!grid) return;
        for (const p of paths) {
          const t = grid.querySelector(`.cb-filer-tile[data-path="${cssEscape(p)}"]`);
          if (t) t.classList.add('dragging');
        }
      },
      onDragEnd: () => {
        const grid = gridOf(tileEl);
        if (!grid) return;
        for (const t of grid.querySelectorAll('.cb-filer-tile.dragging')) {
          t.classList.remove('dragging');
        }
      },
    });
  }
  // Drop targets are folder tiles only; render.js stamps the dataset
  // attribute for those.
  const targetPath = tileEl.dataset.folderDropPath;
  if (targetPath) {
    makeFolderDropTarget(tileEl, async (srcPaths) => {
      for (const sp of srcPaths) await dropOnFolder(sp, targetPath);
    }, {
      // Reject the drop if any source is the target itself (folder
      // dropped onto its own tile). Per-source descendant guards live
      // in dropOnFolder.
      accept: (sps) => sps.every((sp) => sp !== entry.path),
      onExternalDrop: async (dt) => {
        const files = await extractDropFiles(dt);
        if (files.length) await importDropFilesInto(files, targetPath);
      },
    });
  }
}

function cssEscape(s) {
  return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : String(s).replace(/"/g, '\\"');
}
