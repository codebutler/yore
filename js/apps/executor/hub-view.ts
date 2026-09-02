// hub-view.ts — the "Executor" hub window: the Start-menu launch target,
// modelled on Wine's catalog (js/apps/wine/catalog-view.ts). ONE window with
// three tabs:
//   • Installed Apps — the launchable Mac software: the Browser (always) plus
//     every classic application in /Home/Library/Mac. Clicking a row spawns
//     that app's OWN engine instance with its OWN taskbar entry (the
//     per-instance model, docs/executor-per-instance-plan.md) — the hub is a
//     launcher, not an engine.
//   • Compatibility Database — embeds the ARDI compat view (compat-view.ts).
//   • Settings — upstream Executor CLI shortlist (appearance / system /
//     applzone / refresh / sticky / sound) plus the frameless↔framed window
//     mode. Prefs persist immediately; engines pick them up on next boot.
//
// Pure toolkit UI (no DOM): the app list is a reactive signal and launching
// is a callback, both supplied by index.ts (which owns the manager + VFS).

import { each as retainedEach } from "../../../sdk/gui/each.ts";
import { signal, type ReadSignal } from "../../../sdk/gui/reactive.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { RBox as Box } from "../../../sdk/gui/widgets/box.ts";
import { RCheckbox as Checkbox } from "../../../sdk/gui/widgets/checkbox.ts";
import { RFormRow as FormRow } from "../../../sdk/gui/widgets/form-row.ts";
import { RIcon as Icon } from "../../../sdk/gui/widgets/icon.ts";
import { RImg as Img } from "../../../sdk/gui/widgets/img.ts";
import { RLabel as Label } from "../../../sdk/gui/widgets/label.ts";
import { RListRow as ListRow } from "../../../sdk/gui/widgets/list-row.ts";
import { RPanel as Panel } from "../../../sdk/gui/widgets/panel.ts";
import { RParagraph as Para } from "../../../sdk/gui/widgets/paragraph.ts";
import { RSelect as Select } from "../../../sdk/gui/widgets/select.ts";
import { RStatusBar as StatusBar } from "../../../sdk/gui/widgets/status-bar.ts";
import { RTabbedPane as TabbedPane } from "../../../sdk/gui/widgets/tabbed-pane.ts";
import { rForeground, rWindow } from "../../../sdk/gui/widgets/widget.ts";
import { RWindow as Window } from "../../../sdk/gui/widgets/window.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { buildCompatView } from "./compat-view.ts";
import type { CompatEntry } from "./compat-store.ts";
import {
  APPLZONE_OPTIONS,
  BPP_OPTIONS,
  REFRESH_OPTIONS,
  SYSTEM_OPTIONS,
  type ExecutorAppearance,
  type ExecutorBpp,
  type ExecutorDecorations,
  type ExecutorPrefs,
} from "./settings.ts";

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
  /** Current window-mode + engine prefs (read once at mount; the Settings
   *  tab writes through the callbacks below). */
  decorations: ExecutorDecorations;
  prefs: ExecutorPrefs;
  onPrefs: (patch: Partial<ExecutorPrefs>) => void;
  /** Persist frameless↔framed (and restart running engines). Resolves to the
   *  mode that should show in the Select — equal to the request on success,
   *  or the previous mode if the user cancels a restart confirm. */
  onSwitchMode: (mode: ExecutorDecorations) => Promise<ExecutorDecorations>;
}

export interface ExecutorHubHandle {
  root: Window;
}

function appGlyph(icon: string) {
  return icon.startsWith("data:")
    ? new Img().src(icon).w(24).h(24)
    : new Icon(icon.replace(/^px-/, "")).size(22);
}

function section(icon: string, title: string, body: Box): Panel {
  return new Panel()
    .gap(0)
    .padX(0)
    .padY(0)
    .border(rForeground(0.15))
    .rounded(3)
    .clip()
    .bg(rWindow())
    .headerBand([new Icon(icon).w(16).h(16), new Label().text(title).weight(700)])
    .child(body);
}

function buildSettingsPane(opts: ExecutorHubOpts): Box {
  const LABEL_W = 130;
  const prefs = { ...opts.prefs };
  const modeSig = signal<ExecutorDecorations>(opts.decorations);

  const modeSelect = new Select([
    { value: "frameless", label: "Frameless (Platinum windows)" },
    { value: "framed", label: "Single window (640×480)" },
  ])
    .grow()
    .bindValue(modeSig)
    .onChange((v) => {
      void opts.onSwitchMode(v as ExecutorDecorations).then((applied) => modeSig.set(applied));
    });

  const appearanceSelect = new Select([
    { value: "mac", label: "Mac (System 7)" },
    { value: "windows", label: "Windows (blue title bars)" },
    { value: "platinum", label: "Platinum (Mac OS 8/9)" },
  ])
    .grow()
    .value(prefs.appearance)
    .onChange((v) => {
      prefs.appearance = v as ExecutorAppearance;
      opts.onPrefs({ appearance: prefs.appearance });
    });

  const bppSelect = new Select(BPP_OPTIONS)
    .grow()
    .value(prefs.bpp)
    .onChange((v) => {
      prefs.bpp = v as ExecutorBpp;
      opts.onPrefs({ bpp: prefs.bpp });
    });

  const systemSelect = new Select(SYSTEM_OPTIONS)
    .grow()
    .value(prefs.system)
    .onChange((v) => {
      prefs.system = v;
      opts.onPrefs({ system: v });
    });

  const applzoneSelect = new Select(APPLZONE_OPTIONS)
    .grow()
    .value(prefs.applzone ?? "")
    .onChange((v) => {
      prefs.applzone = v || null;
      opts.onPrefs({ applzone: prefs.applzone });
    });

  const refreshSelect = new Select(REFRESH_OPTIONS)
    .grow()
    .value(prefs.refresh != null ? String(prefs.refresh) : "")
    .onChange((v) => {
      prefs.refresh = v ? Number(v) : null;
      opts.onPrefs({ refresh: prefs.refresh });
    });

  const stickyCheck = new Checkbox("Sticky menus").checked(prefs.stickyMenus).onChange((on) => {
    prefs.stickyMenus = on;
    opts.onPrefs({ stickyMenus: on });
  });

  const soundCheck = new Checkbox("Sound").checked(prefs.sound).onChange((on) => {
    prefs.sound = on;
    opts.onPrefs({ sound: on });
  });

  const desktopBody = new Box()
    .flexCol()
    .gap(8)
    .padX(10)
    .padY(8)
    .child(new FormRow("Window mode", modeSelect, { labelWidth: LABEL_W }))
    .child(
      new Para("Switching window mode restarts any running Mac.")
        .m(0)
        .size(12)
        .color(rForeground(0.55)),
    );

  const engineBody = new Box()
    .flexCol()
    .gap(8)
    .padX(10)
    .padY(8)
    .child(new FormRow("Appearance", appearanceSelect, { labelWidth: LABEL_W }))
    .child(new FormRow("Screen depth", bppSelect, { labelWidth: LABEL_W }))
    .child(new FormRow("System version", systemSelect, { labelWidth: LABEL_W }))
    .child(new FormRow("App memory", applzoneSelect, { labelWidth: LABEL_W }))
    .child(new FormRow("Screen refresh", refreshSelect, { labelWidth: LABEL_W }))
    .child(new FormRow("", stickyCheck, { labelWidth: LABEL_W }))
    .child(new FormRow("", soundCheck, { labelWidth: LABEL_W }));

  return new Box()
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .scrollY()
    .gap(10)
    .p(10)
    .child(section("monitor", "Desktop", desktopBody))
    .child(section("cpu", "Engine", engineBody))
    .child(
      new Para(
        "Engine settings apply the next time you launch a Mac app from Installed Apps (or double-click one in your files).",
      )
        .m(0)
        .size(12)
        .color(rForeground(0.55)),
    );
}

function executorHubView(chrome: WindowChrome, opts: ExecutorHubOpts): ExecutorHubHandle {
  const current = signal("apps");
  const tabs = new TabbedPane(
    [
      { value: "apps", label: "Installed Apps" },
      { value: "compat", label: "Compatibility Database" },
      { value: "settings", label: "Settings" },
    ],
    current,
  );

  // ── Installed Apps: a scrolling list of launchable Mac software ──
  const list = new Box().flexCol().grow().minW(0).scrollY();
  retainedEach(
    opts.apps,
    (app) =>
      new ListRow({
        leading: appGlyph(app.icon),
        borderBottom: true,
        onClick: () => opts.onLaunch(app),
      }).children([new Label().grow().minW(0).text(app.name)]),
    list,
  );
  const hint = new Para(
    "Double-click a classic Mac application in your files, or pick one here — each runs on its own.",
  )
    .m(0)
    .padX(10)
    .padY(6)
    .size(12)
    .color(rForeground(0.55));
  const appsPane = new Box().flexCol().grow().minW(0).child(list).child(hint);

  // ── Compatibility Database: the existing compat view (a placeable Box) ──
  const compatPane = buildCompatView(opts.compatEntries).root.grow();

  // ── Settings: upstream CLI shortlist + window mode ──
  const settingsPane = buildSettingsPane(opts).grow();

  tabs.pane("apps", appsPane).pane("compat", compatPane).pane("settings", settingsPane);

  const footer = new StatusBar().child(
    new Label().text("Settings apply on next Mac launch").size(12).color(rForeground(0.55)),
  );

  const root = new Window(chrome)
    .fill()
    .minH(0)
    .child(tabs)
    .child(appsPane)
    .child(compatPane)
    .child(settingsPane)
    .child(footer);
  return { root };
}

export function buildExecutorHubView(
  chrome: WindowChrome,
  opts: ExecutorHubOpts,
): ExecutorHubHandle {
  return mountView(chrome, () => executorHubView(chrome, opts));
}
