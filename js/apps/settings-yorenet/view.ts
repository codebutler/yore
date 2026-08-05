// Settings → YoreNet — the merged control panel's window frame: a
// TabbedPane with one tab per service (Status / File Sharing / Web Site /
// Remote Shell) plus the shared StatusBar (the ONLY place the live
// peers/rooms/traffic figures render — see status-view.ts). Each service
// tab's strip label carries a small LED bound to that service's real
// enabled state, so on/off reads from any tab regardless of which one is
// open. Status is live (./status-view.ts); File Sharing and Remote Shell
// are placeholders here — filled in by the Sharing fold; Web Site is a
// placeholder for the Server fold.

import {
  Window,
  Box,
  Dot,
  TabbedPane,
  EmptyState,
  StatusBar,
  Span,
  signal,
  computed,
  success,
  fg,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { buildStatusView } from "./status-view.ts";
import { getSharingEnabled } from "../../net-fs/identity.ts";
import { getServingEnabledSync } from "../../net-web/config.ts";
import { getServingEnabledSync as getShellServingSync } from "../../shell-server/config.ts";

export interface YoreNetSettingsView {
  refresh(): Promise<void>;
  dispose(): void;
}

// An LED that lights green when its signal is on, and rests as a hollow dim
// ring when off — the per-tab on/off indicator shared by every service tab
// label (mirrors settings-sharing's `led()` recipe).
function tabLed(on: ReadSignal<boolean>): Dot {
  return new Dot(8).bindColor(computed(() => (on.get() ? success(0.9) : "transparent"))).bindStyle(
    "box-shadow",
    computed(() =>
      on.get()
        ? `0 0 6px ${success(0.6)}, 0 0 0 1px ${success(0.5)}`
        : `inset 0 0 0 1px ${fg(0.3)}`,
    ),
  );
}

function yoreNetSettingsView(cx: ViewCx): { root: Window } & Omit<YoreNetSettingsView, "dispose"> {
  const status = buildStatusView();

  // Service enabled-state, read directly off the shared services (net-fs /
  // net-web / shell-server) so every tab's LED reflects reality even before
  // the Sharing fold gives File Sharing / Remote Shell real tab content.
  const sharingOn = signal(false);
  const webOn = signal(false);
  const shellOn = signal(false);

  async function refresh(): Promise<void> {
    await status.refresh();
    sharingOn.set(await getSharingEnabled());
    webOn.set(getServingEnabledSync());
    shellOn.set(getShellServingSync());
  }

  const current = signal("status");

  const sharingPane = new EmptyState(
    "File Sharing settings live here — coming in the Sharing fold.",
  ).grow();
  const webPane = new EmptyState("Coming in the Server fold.").grow();
  const shellPane = new EmptyState(
    "Remote Shell settings live here — coming in the Sharing fold.",
  ).grow();

  const tabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "sharing", label: "File Sharing", trailing: tabLed(sharingOn) },
      { value: "web", label: "Web Site", trailing: tabLed(webOn) },
      { value: "shell", label: "Remote Shell", trailing: tabLed(shellOn) },
    ],
    current,
  )
    .flexNone()
    .pane("status", status.widget)
    .pane("sharing", sharingPane)
    .pane("web", webPane)
    .pane("shell", shellPane);

  const root = new Window(cx.chrome)
    .fill()
    .clip()
    .size(16)
    .color(fg(0.9))
    .child(tabs)
    .child(
      new Box()
        .grow()
        .minH(0)
        .flexCol()
        .child(status.widget)
        .child(sharingPane)
        .child(webPane)
        .child(shellPane),
    )
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(status.statusBarText)));

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
