import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { buildSyncView, type SyncView } from "./view.ts";
import { joinFromUrl } from "../../sdk/system/sync.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<SyncView>(
    context,
    {
      app: "settings-sync",
      title: "Sync",
      label: "Sync",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
    },
    (window) => buildSyncView(window, { requestHide: () => app.hide() }),
    {
      onShow: async (view) => {
        await view.refresh();
      },
      onQuit: (view) => view.dispose(),
    },
  );

  return {
    ...app,
    async openUrl(url: unknown) {
      if (!(url instanceof URL)) return;
      try {
        const rec = await joinFromUrl(url);
        if (rec) {
          await app.show();
        }
      } catch (e) {
        console.warn("[settings-sync] openUrl failed:", e);
      }
    },
  };
}
