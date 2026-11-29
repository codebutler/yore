// Settings → YoreNet — the merged control panel's window frame: a
// TabbedPane with one tab per service (Status / File Sharing / Web Site /
// Remote Shell) plus the shared StatusBar (the ONLY place the live
// peers/rooms/traffic figures render — see status-view.ts). Each service
// tab's strip label carries a small LED bound to that service's real
// enabled state, so on/off reads from any tab regardless of which one is
// open. All four tabs are live: ./status-view.ts, ./sharing-view.ts (folded
// in from the retired Sharing app), and ./server-view.ts (folded in from the
// retired Server app — the Web Site tab).

import { signal, computed, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  TabbedPane,
  StatusBar,
  successColor as success,
  foregroundColor as fg,
  transparentColor as transparent,
  Text,
  Badge,
} from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { buildStatusView } from "./status-view.ts";
import { buildSharingTabs } from "./sharing-view.ts";
import { buildServerTab } from "./server-view.ts";

export interface YoreNetSettingsView {
  refresh(): Promise<void>;
  /** Shows one tab: status, sharing, web, shell or remote. */
  selectTab(tab: string): void;
  dispose(): void;
}

const TABS = ["status", "sharing", "web", "shell", "remote"] as const;

interface Hooks {
  /** Escape hides the window — the app instance wires this to its own hide(). */
  requestHide(): void;
}

// An LED that lights green when its signal is on, and rests as a hollow dim
// ring when off — the per-tab on/off indicator shared by every service tab
// label (mirrors settings-sharing's `led()` recipe).
function tabLed(on: ReadSignal<boolean>): Badge {
  return new Badge()
    .dot(8)
    .bindLight(computed(() => (on.get() ? success(0.9) : transparent())))
    .bindShadows(
      computed(() =>
        on.get()
          ? [
              { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: success(0.6) },
              { offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: success(0.5) },
            ]
          : [{ offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: fg(0.3), inset: true }],
      ),
    );
}

function yoreNetSettingsView(
  cx: ViewCx,
  hooks: Hooks,
): { root: Window } & Omit<YoreNetSettingsView, "dispose"> {
  const current = signal("status");

  const status = buildStatusView();
  const sharingTabs = buildSharingTabs();
  const serverTab = buildServerTab(cx, { isActive: () => current.get() === "web" });

  // ── transient status (Saved. / Added … / Removed …) — surfaced briefly
  // in the shared StatusBar, overriding the fabric summary line. ──
  const transientMsg = signal<string | null>(null);
  let transientTimer: ReturnType<typeof setTimeout> | null = null;
  function showTransient(text: string): void {
    transientMsg.set(text);
    if (transientTimer) clearTimeout(transientTimer);
    transientTimer = setTimeout(() => {
      transientMsg.set(null);
    }, 2500);
  }
  onCleanup(() => {
    if (transientTimer) clearTimeout(transientTimer);
  });
  status.onNotice(showTransient);
  sharingTabs.onNotice(showTransient);
  serverTab.onNotice(showTransient);

  const statusBarText = computed(() => transientMsg.get() ?? status.statusBarText.get());

  // Each panel's refresh is independently failure-contained — one panel's IDB
  // hiccup must not blank the others or escape as an unhandledrejection (BSOD).
  async function refresh(): Promise<void> {
    const results = await Promise.allSettled([
      status.refresh(),
      sharingTabs.refresh(),
      serverTab.refresh(),
    ]);
    for (const r of results) {
      if (r.status === "rejected") console.warn("[settings-yorenet]", r.reason);
    }
  }

  cx.action("close", () => {
    hooks.requestHide();
  });
  cx.bindKeys({ escape: "close" });

  const tabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "sharing", label: "File Sharing", trailing: tabLed(sharingTabs.sharingOn) },
      { value: "web", label: "Web Site", trailing: tabLed(serverTab.webOn) },
      { value: "shell", label: "Remote Shell", trailing: tabLed(sharingTabs.shellOn) },
      { value: "remote", label: "Remote Desktop", trailing: tabLed(sharingTabs.remoteOn) },
    ],
    { variant: "connected" },
  )
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    })
    .pane("status", status.widget)
    .pane("sharing", sharingTabs.fileSharingWidget)
    .pane("web", serverTab.widget)
    .pane("shell", sharingTabs.remoteShellWidget)
    .pane("remote", sharingTabs.remoteDesktopWidget);

  const root = cx.window;
  root.fill().clip().size(16).foreground(fg(0.9));
  root
    // Inset from the window edge, so the tab frame does not double the
    // window's own border (a classic property sheet).
    .child(new Box().flexCol().grow().minH(0).p(8).child(tabs))
    .child(
      new StatusBar()
        .flexNone()
        .wFull()
        .selectable()
        .child(new Text().style("inline").bindText(statusBarText)),
    );

  function selectTab(tab: string): void {
    if ((TABS as readonly string[]).includes(tab)) current.set(tab);
  }

  return { root, refresh, selectTab };
}

export function buildYoreNetSettingsView(window: Window, hooks: Hooks): YoreNetSettingsView {
  const {
    handle: { refresh, selectTab },
    dispose,
  } = mountView(window, (cx) => yoreNetSettingsView(cx, hooks));
  return { refresh, selectTab, dispose };
}
