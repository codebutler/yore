// How the app worker (app-worker.ts) loads its app's entry module and any
// other module the page names by URL for it. The default imports the URL, as
// the browser and a JIT desktop can. A packaged executable runs no code from
// disk: its build compiles every app entry into the app worker's bundle and
// binds a loader that answers from that table (scripts/native/scriptc/
// standalone/bun-app-worker.ts), so an entry it does not carry fails by name.

/** Loads the module `url` names. */
export type AppEntryLoader = (url: string) => Promise<unknown>;

const importUrl: AppEntryLoader = (url) => import(/* @vite-ignore */ url);

let loader: AppEntryLoader = importUrl;

/** Installs this worker realm's loader; the returned function puts the
 *  default back. One per realm. */
export function bindAppEntryLoader(next: AppEntryLoader): () => void {
  if (loader !== importUrl) throw new Error("app entry loader is already bound");
  loader = next;
  return () => {
    if (loader === next) loader = importUrl;
  };
}

/** The module `url` names, through this realm's loader. */
export function loadAppEntry(url: string): Promise<unknown> {
  return loader(url);
}
