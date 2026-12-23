import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildSyncView, type SyncView } from "./view.ts";
import { failureText } from "./store.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { parseSyncJoinParams } from "../../sdk/system/sync/invite.ts";
import { joinFromLink } from "../../sdk/system/sync/join-link.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<SyncView>(
    context,
    {
      app: "settings-sync",
      title: "Sync",
      label: "Sync",
      width: 420,
      height: 480,
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: false,
    },
    (window) =>
      buildSyncView(window, {
        requestHide: () => {
          app.hide();
        },
      }),
    {
      onShow: async (view) => {
        await view.refresh();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );

  return {
    ...app,
    async openUrl(url: unknown) {
      const href = typeof url === "string" ? url : url instanceof URL ? url.href : null;
      if (!href) return;
      if (!URL.canParse(href) || !parseSyncJoinParams(new URL(href))) {
        await alertDialog("This link is not an invite to a synced folder.", { title: "Sync" });
        return;
      }
      try {
        if (!(await joinFromLink(href))) return;
        await app.show();
      } catch (e) {
        console.warn("[settings-sync] openUrl failed:", e);
        await alertDialog(failureText("The synced folder could not be joined.", e), {
          title: "Sync",
        });
      }
    },
  };
}
