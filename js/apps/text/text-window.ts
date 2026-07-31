// text-window.ts — the tiny DOM residue of Text's lifecycle. The port moved
// nearly everything Text used raw DOM for into toolkit widgets (the editor,
// preview split, statusbar chip all live in view.ts) and opaque yore-window
// handles (index.ts drives geometry/title/dataset through `any`-typed wins,
// never naming a DOM type). All that's left that genuinely needs `window` is
// the pagehide flush, so this file exists to own that one global behind a
// plain callback.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.

// Flush pending debounced saves when the page is being unloaded (reload, tab
// close). Returns an unbind function.
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
