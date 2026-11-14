// Vite-only HMR transport. The custom server plugin classifies file changes
// and sends app updates here; production never includes this module.

import { reloadPage } from "../sdk/platform/lifecycle.ts";

interface HotContext {
  on(
    event: "yore:app-update",
    callback: (data: { id: string; entry: string; revision: number }) => void,
  ): void;
}

const hot = (import.meta as ImportMeta & { hot?: HotContext }).hot;

hot?.on("yore:app-update", ({ id, entry, revision }) => {
  // Run after Vite finishes the watcher turn that emitted the event. The
  // unique entry URL builds a fresh app-local graph; vite.config keeps shared
  // shell/toolkit imports stable and revisions only modules under this app.
  setTimeout(() => {
    const entryUrl = `${entry}?yore-hmr-entry=${String(revision)}`;
    void Promise.all([import(/* @vite-ignore */ entryUrl), import("./dev-hmr.ts")])
      .then(([nextModule, { hotReplaceApp }]) => hotReplaceApp(id, nextModule, entryUrl))
      .catch((error: unknown) => {
        console.error("[hmr] app replacement failed", error);
        reloadPage();
      });
  }, 0);
});
