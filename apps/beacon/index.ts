// Beacon — P2P feed reader (sdk/gui toolkit). Lifecycle-only; the reader UI,
// network wiring, and tray badge live in view.ts.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { toggleAppVisibility } from "../../sdk/system/apps.ts";
import { buildBeaconView, type BeaconView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<BeaconView>(
    context,
    { app: "beacon", title: "Beacon", singleton: true, width: 720, height: 520 },
    (window) => buildBeaconView(window, { requestShow: () => toggleAppVisibility("beacon") }),
    {
      onShow: (view) => {
        view.refreshTray();
      },
      onHide: (view) => {
        view.refreshTray();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );

  async function show() {
    await app.show();
    app.active()?.refreshTray();
  }

  async function openUrl(url: string) {
    await show();
    await app.active()?.openUrl(url);
  }

  return { ...app, show, openUrl };
}
