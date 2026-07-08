// settings-network (TCP/IP) — lifecycle-only; the UI lives in ./view.ts
// (DOM-free, gate-checked). Singleton fixed-size utility window. onShow
// re-reads vnet config/status so reopening reflects live state.

import { toolkitApp } from "../../gui-app.ts";
import { buildNetworkView, type NetworkView } from "./view.ts";

export function create() {
  const app = toolkitApp<NetworkView>(
    {
      app: "settings-network",
      title: "TCP/IP",
      label: "TCP/IP",
      singleton: true,
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      width: 440,
      height: 500,
    },
    (chrome) => buildNetworkView(chrome, { requestHide: () => app.hide() }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return app;
}
