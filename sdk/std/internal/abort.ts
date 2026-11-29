// Watch an AbortSignal: run `fn` once when it aborts (at once, if it has),
// and get back the undo. The toolkit reaches a lifetime through this, so no
// native listener sits in sdk/gui.

/** Run `fn` once when `signal` aborts; the returned function stops watching. */
export function onAbort(signal: AbortSignal, fn: () => void): () => void {
  if (signal.aborted) {
    fn();
    return () => {};
  }
  signal.addEventListener("abort", fn, { once: true });
  return () => {
    signal.removeEventListener("abort", fn);
  };
}
