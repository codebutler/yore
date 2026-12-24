// settings-network (TCP/IP) — lifecycle-only; the UI lives in ./view.ts
// (DOM-free, gate-checked). Singleton fixed-size window; it wears the
// STANDARD titlebar (no `utility`) — the panel is a full multi-tab control
// panel, not a short-lived dialog, so the compact 14px bar read as wrong.
// onShow re-reads vnet config/status so reopening reflects live state.
// On a computer whose own network can be set up (Linux) it shows that instead.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { hasConnections } from "../../sdk/system/connections.ts";
import { buildConnectionsView, type ConnectionsView } from "./connections-view.ts";
import { buildNetworkView, type NetworkView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const own = hasConnections();
  const app = toolkitApp<NetworkView | ConnectionsView>(
    context,
    {
      app: "settings-network",
      title: own ? "Network" : "TCP/IP",
      label: own ? "Network" : "TCP/IP",
      singleton: true,
      minimized: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      // 600 (not the classic 480): the YoreNet tab's service table carries a
      // keyed address per row, which a 480px body clipped to uselessness.
      width: 600,
      height: own ? 460 : 640,
    },
    (window) =>
      own
        ? buildConnectionsView(window)
        : buildNetworkView(window, {
            requestHide: () => {
              app.hide();
            },
          }),
    {
      onShow: (view) => {
        view.refresh();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  return app;
}
