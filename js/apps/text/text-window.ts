// text-window.ts — the tiny DOM residue of Text's lifecycle. The port moved
// nearly everything Text used raw DOM for into toolkit widgets (the editor,
// preview split, statusbar chip all live in view.ts) and opaque cb-window
// handles (index.ts drives geometry/title/dataset through `any`-typed wins,
// never naming a DOM type — the no-DOM gate still type-checks this file
// transitively from index.ts, same as stickies-window.ts). All that's left
// that genuinely needs `window` is the pagehide flush, so this file exists to
// own that one global behind a plain callback.
//
// Never spell `window` as a bare global (it doesn't exist under the no-DOM
// lib) — reach it off `globalThis` cast to `any`.
const g: any = globalThis;

// Flush pending debounced saves when the page is being unloaded (reload, tab
// close). Returns an unbind function.
export function bindPageHide(fn: () => void): () => void {
  g.addEventListener("pagehide", fn);
  return () => g.removeEventListener("pagehide", fn);
}
