// hub-view.ts — the "Executor" hub window: the Start-menu launch target,
// modelled on Wine's catalog (js/apps/wine/catalog-view.ts). ONE window with
// two tabs:
//   • Installed Apps — the launchable Mac software: the Browser (always) plus
//     every classic application in /Home/Library/Mac. Clicking a row spawns
//     that app's OWN engine instance with its OWN taskbar entry (the
//     per-instance model, docs/executor-per-instance-plan.md) — the hub is a
//     launcher, not an engine.
//   • Compatibility Database — embeds the ARDI compat view (compat-view.ts).
//
// Pure toolkit UI (no DOM): the app list is a reactive signal and launching
// is a callback, both supplied by index.ts (which owns the manager + VFS).

import {
  Window,
  Box,
  Label,
  Para,
  Icon,
  Img,
  Button,
  ListRow,
  TabbedPane,
  StatusBar,
  each,
  signal,
  fg,
  type Widget,
  type ReadSignal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { buildCompatView } from "./compat-view.ts";
import type { CompatEntry } from "./compat-store.ts";

// One launchable row. `key` dedups a running instance (the Browser's fixed key
// or the app's VFS path); `startupApp` is the VFS path for a real app, null
// for the Browser.
export interface HubApp {
  key: string;
  name: string;
  icon: string; // "px-*" class or a data: URL
  startupApp: string | null;
}

export interface ExecutorHubOpts {
  apps: ReadSignal<HubApp[]>;
  onLaunch: (app: HubApp) => void;
  compatEntries: CompatEntry[];
  /** Label for the window-mode toggle in the footer + its action. Frameless
   *  ↔ framed is a system-wide Executor preference (restarts the Mac), so it
   *  lives here — not the everyday launch flow. */
  modeToggleLabel: string;
  onSwitchMode: () => void;
}

export interface ExecutorHubHandle {
  root: Window;
}

function appGlyph(icon: string): Widget {
  return icon.startsWith("data:")
    ? new Img().src(icon).w(24).h(24)
    : new Icon(icon.replace(/^px-/, "")).size(22);
}

export function buildExecutorHubView(
  chrome: WindowChrome,
  opts: ExecutorHubOpts,
): ExecutorHubHandle {
  const current = signal("apps");
  const tabs = new TabbedPane(
    [
      { value: "apps", label: "Installed Apps" },
      { value: "compat", label: "Compatibility Database" },
    ],
    current,
  );

  // ── Installed Apps: a scrolling list of launchable Mac software ──
  const list = new Box().flexCol().grow().minW(0).scrollY();
  each(
    opts.apps,
    (app) =>
      new ListRow({
        leading: appGlyph(app.icon),
        borderBottom: true,
        onClick: () => opts.onLaunch(app),
      }).child(new Label().grow().minW(0).text(app.name)),
    list,
  );
  const hint = new Para(
    "Double-click a classic Mac application in your files, or pick one here — each runs on its own.",
  )
    .m(0)
    .padX(10)
    .padY(6)
    .size(12)
    .color(fg(0.55));
  const appsPane = new Box().flexCol().grow().minW(0).child(list).child(hint);

  // ── Compatibility Database: the existing compat view (a placeable Box) ──
  const compatPane = buildCompatView(opts.compatEntries).root.grow();

  tabs.pane("apps", appsPane).pane("compat", compatPane);

  // Footer: the frameless↔framed toggle (a system-wide Executor preference).
  const footer = new StatusBar().child(
    new Button(opts.modeToggleLabel).tint().onClick(() => opts.onSwitchMode()),
  );

  const root = new Window(chrome)
    .fill()
    .minH(0)
    .child(tabs)
    .child(appsPane)
    .child(compatPane)
    .child(footer);
  return { root };
}
