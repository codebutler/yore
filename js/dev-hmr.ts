// Development-only Vite HMR bridge. vite.config.ts injects a self-accepting
// boundary into each top-level app index; production never imports this file.

import { replaceAppModuleForDevelopment, type AppModule } from "./app-registry.ts";
import { reloadPage } from "../sdk/platform/lifecycle.ts";

const queues = new Map<string, Promise<void>>();

export function hotReplaceApp(id: string, nextModule: AppModule): Promise<void> {
  const previous = queues.get(id) ?? Promise.resolve();
  const update = previous
    .catch(() => {
      // A newer save should still get a chance after an earlier update failed.
    })
    .then(async () => {
      const replaced = await replaceAppModuleForDevelopment(id, nextModule);
      if (!replaced) {
        console.info(`[hmr] ${id} needs a full reload`);
        reloadPage();
        return;
      }
      console.info(`[hmr] replaced ${id}`);
    });
  queues.set(id, update);
  return update;
}
