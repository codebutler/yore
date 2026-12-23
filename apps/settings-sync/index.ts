import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildSyncView, type SyncView } from "./view.ts";
import { folderForJoin, joinWithLink } from "./store.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { parseSyncJoinParams } from "../../sdk/system/sync/invite.ts";

/** Asks whether to join the share an invite opens, its files in `folder`. A
 *  link reaches here from anywhere (a message, a web page), so nothing is
 *  joined unasked. */
async function confirmJoin(href: string, folder: string): Promise<boolean> {
  const invite = parseSyncJoinParams(new URL(href));
  if (!invite) throw new Error("not a sync invite");
  const changes =
    invite.role === "read-only"
      ? "What you change there stays here."
      : "What you add or change there goes to its owner and everyone else in it.";
  return confirmDialog(
    `Join the synced folder of ${invite.hostPubkey.slice(0, 8)}…${invite.hostPubkey.slice(-8)}? ` +
      `Its owner’s files will come to a new folder on this computer, ${folder}. ${changes} ` +
      "Join only if you were expecting this invite.",
    { title: "Join Synced Folder", okLabel: "Join" },
  );
}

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
      try {
        const folder = await folderForJoin();
        if (!(await confirmJoin(href, folder))) return;
        await joinWithLink(href, folder);
        await app.show();
      } catch (e) {
        console.warn("[settings-sync] openUrl failed:", e);
        await alertDialog("The synced folder could not be joined.", { title: "Sync" });
      }
    },
  };
}
