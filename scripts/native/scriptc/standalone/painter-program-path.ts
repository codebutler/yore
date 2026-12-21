// The one rule the build (painter-workers.ts) and a packaged app's painter
// worker (bun-painter-worker.ts) share for which compiled-in program a URL
// names. Kept apart so the worker does not carry the build's code.

/** The path of a module URL without its query or fragment
 *  (`./x.ts?v=2` names `./x.ts`), as a module loader reads it. */
export function modulePath(url: string): string {
  return url.replace(/[?#].*$/s, "");
}
