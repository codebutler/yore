// linux-window.ts — DOM residue of the Linux app's lifecycle.
// index.ts stays DOM-free (no-DOM gate); pagehide needs `window` so a
// browser reload can persist the state-disk CBHD overlay (Machines pattern).

/** Flush the Linux state disk when the page is being unloaded. */
export function bindPageHide(fn: () => void): () => void {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}
