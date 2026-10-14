// A load that runs once and is shared, unless it fails: a failed load (a
// CanvasKit or a font that did not arrive) is forgotten, so the next caller
// tries again instead of inheriting the failure for the life of the thread.

/** `load` run on the first call and its promise shared by later calls; once
 *  it rejects, the next call runs `load` again. */
export function loadOnceUntilFailure<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (pending) return pending;
    const started = load();
    pending = started;
    started.catch(() => {
      if (pending === started) pending = null;
    });
    return started;
  };
}
