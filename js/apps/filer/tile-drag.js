// Filer tile drag wiring via HTML5 DnD.
//
// Every tile is a draggable source. Folder tiles whose path is
// writable are also drop targets — the renderer marks them via
// data-folder-drop-path on buildTile.
//
// Source/target wiring is provided by the shared drop-targets module,
// which uses the native DnD API (so the drag image floats above every
// window for free).

import { makeDraggable, makeFolderDropTarget } from '../../drop-targets.js';
import { dropOnFolder } from '../../drop-action.js';

export function wireTileDrag(tileEl, entry) {
  makeDraggable(tileEl, entry.path);
  // Drop targets are folder tiles only; render.js stamps the dataset
  // attribute for those.
  const targetPath = tileEl.dataset.folderDropPath;
  if (targetPath) {
    makeFolderDropTarget(tileEl, (srcPath) => dropOnFolder(srcPath, targetPath), {
      accept: (sp) => sp !== entry.path,
    });
  }
}
