// Settings → YoreNet — the merged control panel's window frame: a
// TabbedPane with one tab per service (Status / File Sharing / Web Site /
// Remote Shell) plus the shared StatusBar (the ONLY place the live
// peers/rooms/traffic figures render — see status-view.ts). Each service
// tab's strip label carries a small LED bound to that service's real
// enabled state, so on/off reads from any tab regardless of which one is
// open. All four tabs are live: ./status-view.ts, ./sharing-view.ts (folded
// in from the retired Sharing app), and ./server-view.ts (folded in from the
// retired Server app — the Web Site tab).

import { signal, computed, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RWindow as Window,
  RBox as Box,
  RDot as Dot,
  RTabbedPane as TabbedPane,
  RStatusBar as StatusBar,
  RSpan as Span,
  rSuccess as success,
  rForeground as fg,
  rTransparent as transparent,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../sdk/gui/view.ts";
import { buildStatusView } from "./status-view.ts";
import { buildSharingTabs } from "./sharing-view.ts";
import { buildServerTab } from "./server-view.ts";

export interface YoreNetSettingsView {
  refresh(): Promise<void>;
  dispose(): void;
}

interface Hooks {
  /** Escape hides the window — the app instance wires this to its own hide(). */
  requestHide(): void;
}

// An LED that lights green when its signal is on, and rests as a hollow dim
// ring when off — the per-tab on/off indicator shared by every service tab
// label (mirrors settings-sharing's `led()` recipe).
function tabLed(on: ReadSignal<boolean>): Dot {
  return new Dot(8)
    .bindColor(computed(() => (on.get() ? success(0.9) : transparent())))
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
    transientTimer = setTimeout(() => transientMsg.set(null), 2500);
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

  cx.action("close", () => hooks.requestHide());
  cx.bindKeys({ escape: "close" });

  const tabs = new TabbedPane(
    [
      { value: "status", label: "Status" },
      { value: "sharing", label: "File Sharing", trailing: tabLed(sharingTabs.sharingOn) },
      { value: "web", label: "Web Site", trailing: tabLed(serverTab.webOn) },
      { value: "shell", label: "Remote Shell", trailing: tabLed(sharingTabs.shellOn) },
    ],
    current,
  )
    .flexNone()
    .pane("status", status.widget)
    .pane("sharing", sharingTabs.fileSharingWidget)
    .pane("web", serverTab.widget)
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
        .child(serverTab.widget)
        .child(sharingTabs.remoteShellWidget),
    )
    .child(
      new StatusBar().flexNone().wFull().selectable().child(new Span().bindText(statusBarText)),
    );

  return { root, refresh };
}

export function buildYoreNetSettingsView(chrome: WindowChrome, hooks: Hooks): YoreNetSettingsView {
  const { refresh, dispose } = mountView(chrome, (cx) => yoreNetSettingsView(cx, hooks));
  return { refresh, dispose };
}
