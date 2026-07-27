// machines-window.ts — the tiny DOM residue of Machines' lifecycle. index.ts
// stays DOM-free (no-DOM gate); all that's left that genuinely needs `window`
// is the pagehide flush so a browser reload persists guest disk overlays
// (and best-effort RAM snapshots) instead of dropping in-worker dirties.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.

/** Flush running VMs when the page is being unloaded (reload, tab close). */
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
