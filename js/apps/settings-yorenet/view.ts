// Settings → YoreNet — the merged control panel's window frame: a
// TabbedPane with one tab per service (Status / File Sharing / Web Site /
// Remote Shell) plus the shared StatusBar (the ONLY place the live
// peers/rooms/traffic figures render — see status-view.ts). Each service
// tab's strip label carries a small LED bound to that service's real
// enabled state, so on/off reads from any tab regardless of which one is
// open. Status + File Sharing + Remote Shell are live (./status-view.ts,
// ./sharing-view.ts — folded in from the retired Sharing app); Web Site is
// still a placeholder here, for the Server fold.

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
import { buildSharingTabs } from "./sharing-view.ts";
import { getServingEnabledSync } from "../../net-web/config.ts";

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
  const sharingTabs = buildSharingTabs();

  // Web Site is still a placeholder (the Server fold) — read its enabled
  // state directly off net-web so the tab LED is real from day one, same as
  // File Sharing / Remote Shell were before their fold landed.
  const webOn = signal(false);

  // ── transient status (Saved. / Added … / Removed …) — surfaced briefly
  // in the shared StatusBar, overriding the fabric summary line. ──
  const transientMsg = signal<string | null>(null);
  let transientTimer: ReturnType<typeof setTimeout> | null = null;
  function showTransient(text: string): void {
    transientMsg.set(text);
    if (transientTimer) clearTimeout(transientTimer);
    transientTimer = setTimeout(() => transientMsg.set(null), 2500);
  }
  status.onNotice(showTransient);
  sharingTabs.onNotice(showTransient);

  const statusBarText = computed(() => transientMsg.get() ?? status.statusBarText.get());

  async function refresh(): Promise<void> {
    await status.refresh();
    await sharingTabs.refresh();
    webOn.set(getServingEnabledSync());
  }

  const current = signal("status");

  const webPane = new EmptyState("Coming in the Server fold.").grow();

  const tabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "sharing", label: "File Sharing", trailing: tabLed(sharingTabs.sharingOn) },
      { value: "web", label: "Web Site", trailing: tabLed(webOn) },
      { value: "shell", label: "Remote Shell", trailing: tabLed(sharingTabs.shellOn) },
    ],
    current,
  )
    .flexNone()
    .pane("status", status.widget)
    .pane("sharing", sharingTabs.fileSharingWidget)
    .pane("web", webPane)
    .pane("shell", sharingTabs.remoteShellWidget);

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
        .child(sharingTabs.fileSharingWidget)
        .child(webPane)
        .child(sharingTabs.remoteShellWidget),
    )
    .child(new StatusBar().flexNone().wFull().child(new Span().bindText(statusBarText)));

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx));
  return { refresh, dispose };
}
