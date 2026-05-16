// Renderers that turn data (js/data/*.js) into DOM inside the empty window
// shells declared in index.html.
//
// As of the Work/Projects/Contact migration to VFS folders, there are no
// data-driven shell windows left — the file is empty. Keeping it (and
// the renderAll() no-op) so main.js's import + call site doesn't need
// to change.

export function renderAll() {
  // No-op: all data-driven shells have been replaced by VFS folders.
}
