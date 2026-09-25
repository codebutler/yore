import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";
import { buildSyncView, type SyncView } from "./view.ts";
import { joinFromUrl } from "../../../sdk/system/sync.ts";

export function create() {
  const app = toolkitApp<SyncView>(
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
