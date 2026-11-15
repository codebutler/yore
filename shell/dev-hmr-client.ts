// Vite-only HMR transport. The custom server plugin classifies file changes
// and sends app updates here; production never includes this module.

import type { AppModule } from "../sdk/system/apps.ts";
import { reloadPage } from "../sdk/platform/lifecycle.ts";

interface HotContext {
  on(
    event: "yore:app-update",
    callback: (data: { id: string; entry: string; revision: number }) => void,
  ): void;
}

const hot = (import.meta as { hot?: HotContext }).hot;

hot?.on("yore:app-update", ({ id, entry, revision }) => {
  // Run after Vite finishes the watcher turn that emitted the event. The
  // unique entry URL builds a fresh app-local graph; vite.config keeps shared
  // shell/toolkit imports stable and revisions only modules under this app.
  setTimeout(() => {
    const entryUrl = `${entry}?yore-hmr-entry=${String(revision)}`;
    // Vite supplies a URL for a typechecked app entry. Its variable URL cannot
    // carry the static AppModule import signature through TypeScript's loader.
    const nextModule = import(/* @vite-ignore */ entryUrl) as Promise<AppModule>;
    void Promise.all([nextModule, import("./dev-hmr.ts")])
      .then(([nextModule, { hotReplaceApp }]) => hotReplaceApp(id, nextModule, entryUrl))
      .catch((error: unknown) => {
        console.error("[hmr] app replacement failed", error);
        reloadPage();
      });
  }, 0);
});
