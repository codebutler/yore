// Development-only Vite HMR bridge. shell/dev-hmr-client.ts re-imports an app's
// index.ts under a fresh entry URL after the Vite plugin revisions the edited
// module (and its app-local importers) and lands the module here; production
// never imports this file.

import { replaceAppModuleForDevelopment, type AppModule } from "../sdk/system/apps.ts";
import { reloadPage } from "../sdk/platform/lifecycle.ts";

const queues = new Map<string, Promise<void>>();

export function hotReplaceApp(
  id: string,
  nextModule: AppModule,
  workerEntry?: string,
): Promise<void> {
  const previous = queues.get(id) ?? Promise.resolve();
  const update = previous
    .catch(() => {
      // A newer save should still get a chance after an earlier update failed.
    })
    .then(async () => {
      const replaced = await replaceAppModuleForDevelopment(id, nextModule, workerEntry);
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
