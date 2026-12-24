// hub-view.ts — the "Executor" hub window: the Start-menu launch target,
// modelled on Wine's catalog (apps/berrrywine/catalog-view.ts). ONE window with
// three tabs:
//   • Applications — installed and available Mac software in one gallery.
//     Opening an installed row spawns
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

import { computed, effect, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import {
  Box,
  Checkbox,
  Command,
  DataTable,
  FormRow,
  Icon,
  IconGrid,
  SearchField,
  Segmented,
  Select,
  Spacer,
  TabbedPane,
  Toolbar,
  foregroundColor as fg,
  windowColor as bgWindow,
  Text,
  Image,
  Frame,
} from "../../sdk/gui/toolkit.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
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
  /** A picture file, in place of the icon. */
  picture?: string;
  startupApp: string | null;
  source: "Built in" | "Bundled" | "My Mac";
  installed: boolean;
}

export interface ExecutorHubOpts {
  apps: ReadSignal<HubApp[]>;
  onLaunch: (app: HubApp) => void;
  onGet: (app: HubApp) => void;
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
  /** Said under the window mode. */
  modeNote?: string;
  /** The keys of those that run now, where that is known. */
  running?: ReadSignal<ReadonlySet<string>>;
  /** More that can be done here, or with the application that is picked. */
  actions?: (selected: ReadSignal<HubApp | null>) => readonly Command[];
}

const statusOf = (app: HubApp, running: ReadonlySet<string> | undefined): string => {
  if (running?.has(app.key)) return "Running";
  if (app.source === "Built in") return "Built in";
  return app.installed ? "Installed" : "Available";
};

export interface ExecutorHubHandle {
  root: Window;
}

function appGlyph({ icon, picture }: HubApp, size: number) {
  if (picture !== undefined)
    return new Image().lazy().fill().pixelated().file(picture).w(size).h(size);
  return icon.startsWith("px-")
    ? new Icon(icon.slice(3)).size(size)
    : new Image().lazy().fill().pixelated().source(icon).w(size).h(size);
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
      void opts.onSwitchMode(v as ExecutorDecorations).then((applied) => {
        modeSig.set(applied);
      });
    });

  const appearanceSelect = new Select([
    { value: "platinum", label: "Platinum (Mac OS 8/9, default)" },
    { value: "mac", label: "Mac (System 7)" },
    { value: "windows", label: "Windows (blue title bars)" },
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
      new Text(opts.modeNote ?? "Switching window mode restarts any running Mac.")
        .m(0)
        .size(12)
        .foreground(fg(0.55)),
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
    .child(new Frame().look("panel").section("monitor", "Desktop").child(desktopBody))
    .child(new Frame().look("panel").section("cpu", "Engine").child(engineBody))
    .child(
      new Text(
        "Engine settings apply the next time you launch a Mac app from Applications (or double-click one in your files).",
      )
        .m(0)
        .size(12)
        .foreground(fg(0.55)),
    );
}

function executorHubView(window: Window, opts: ExecutorHubOpts): ExecutorHubHandle {
  const current = signal("apps");
  const tabs = new TabbedPane(
    [
      { value: "apps", label: "Applications" },
      { value: "compat", label: "Compatibility Database" },
      { value: "settings", label: "Settings" },
    ],
    { variant: "connected" },
  )
    .bindValue(current)
    .onChange((value) => {
      current.set(value);
    });

  const query = signal("");
  const selectedId = signal<string | null>(opts.apps.get()[0]?.key ?? null);
  const viewMode = signal<"list" | "icons">("icons");
  const filtered = computed(() => {
    const q = query.get().trim().toLowerCase();
    return opts.apps
      .get()
      .filter(
        (app) =>
          !q ||
          `${app.name} ${app.source} ${app.installed ? "Installed" : "Available"}`
            .toLowerCase()
            .includes(q),
      );
  });
  const selected = computed(
    () => filtered.get().find((app) => app.key === selectedId.get()) ?? null,
  );
  const openOrGet = (app: HubApp) => {
    if (app.installed) opts.onLaunch(app);
    else opts.onGet(app);
  };

  // The Open/Get button is a window command in the toolbar slot (the
  // Applications tab keeps only its search and view switch). Its label, icon
  // and tooltip follow the selected row: Open for an installed app, Get for
  // an available one.
  const openSelected = new Command("executor.open-selected", "Open")
    .icon("folder")
    .group("Executor")
    .bindEnabled(computed(() => current.get() === "apps" && selected.get() !== null))
    .onRun(() => {
      const app = selected.get();
      if (current.get() === "apps" && app) openOrGet(app);
    });
  effect(() => {
    const app = selected.get();
    const verb = app?.installed === false ? "Get" : "Open";
    const label = app ? `${verb} ${app.name}` : verb;
    openSelected
      .icon(verb === "Get" ? "download" : "folder")
      .label(label)
      .tooltip(label);
  });
  window.addCommand(openSelected);
  const actions = opts.actions?.(selected) ?? [];
  for (const action of actions) window.addCommand(action);
  window.titleCommands(actions.map(({ id }) => id));
  window.toolbar(["executor.open-selected", ...actions.map(({ id }) => id)], { id: "main" });
  const search = new SearchField({ placeholder: "Search applications…" })
    .w(200)
    .h(28)
    .padY(3)
    .background(bgWindow())
    .border(fg(0.28))
    .bindValue(query)
    .onInput((value) => {
      query.set(value);
    });
  const viewToggle = new Segmented<"list" | "icons">(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
    ],
    { variant: "icons" },
  )
    .h(28)
    .bindValue(viewMode)
    .onChange((value) => {
      viewMode.set(value);
    });
  const toolbar = new Toolbar()
    .items("stretch")
    .child(new Spacer())
    .child(search)
    .child(viewToggle);

  const byKey = new Map<string, HubApp>();
  const table = new DataTable()
    .columns([
      { id: "application", header: "Application", sortable: true },
      { id: "source", header: "Source", sortable: true, width: 170 },
      { id: "status", header: "Status", sortable: true, width: 105 },
    ])
    .rowSelection()
    .bindData(
      computed(() => {
        const currentId = selectedId.get();
        const running = opts.running?.get();
        byKey.clear();
        return filtered.get().map((app) => {
          byKey.set(app.key, app);
          const status = statusOf(app, running);
          return {
            id: app.key,
            cells: [
              new Box()
                .flexRow()
                .items("center")
                .gap(6)
                .child(appGlyph(app, 16))
                .child(new Text(app.name).style("inline").ellipsis()),
              app.source,
              status,
            ],
            sortKeys: [app.name, app.source, status],
            selected: app.key === currentId,
          };
        });
      }),
    )
    .onRowClick(({ id }) => {
      selectedId.set(id);
    })
    .onRowDblClick((id) => {
      const app = byKey.get(id);
      if (!app) return;
      selectedId.set(id);
      openOrGet(app);
    })
    .grow()
    .minH(0)
    .bindHidden(computed(() => viewMode.get() !== "list"));

  const grid = new IconGrid()
    .tileWidth(108)
    .gridAutoColumns(108)
    .gap(8)
    .p(10)
    .grow()
    .minH(0)
    .alignContent("start")
    .arrowKeys()
    // The icons stay when another is chosen: a double-click is two presses on one.
    .bindValue(computed(() => [selectedId.get()].filter((id) => id !== null)))
    .onSelectionChange((ids) => {
      selectedId.set(ids[0] ?? null);
    })
    .onOpen((id) => {
      const app = filtered.get().find((candidate) => candidate.key === id);
      if (app) openOrGet(app);
    })
    .bindHidden(computed(() => viewMode.get() !== "icons"));
  effect(() => {
    const visible = filtered.get();
    const currentId = untrack(() => selectedId.get());
    const running = opts.running?.get();
    grid.clear();
    for (const app of visible) {
      grid.tile(
        new Text()
          .style("inline")
          .flexCol()
          .items("center")
          .gap(4)
          .size(15)
          .child(appGlyph(app, 32))
          .child(new Text(app.name).textAlign("center").wordBreak("break-word").maxW(100)),
        { id: app.key, selected: app.key === currentId },
      );
      grid.tileWidget(app.key)?.tooltip(`${app.name} · ${statusOf(app, running)}`);
    }
  });
  const appsPane = new Box()
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .child(toolbar)
    .child(new Box().flexCol().grow().minH(0).child(table).child(grid));

  // ── Compatibility Database: the existing compat view (a placeable Box) ──
  const compatPane = buildCompatView(opts.compatEntries).root.grow();

  // ── Settings: upstream CLI shortlist + window mode ──
  const settingsPane = buildSettingsPane(opts).grow();

  tabs.pane("apps", appsPane).pane("compat", compatPane).pane("settings", settingsPane);

  const root = window;
  // Inset from the window edge, so the tab frame does not double the
  // window's own border.
  const sheet = new Box().flexCol().grow().minH(0).p(8).child(tabs);
  root.fill().minH(0).background(bgWindow()).child(sheet);
  return { root };
}

export function buildExecutorHubView(window: Window, opts: ExecutorHubOpts): ExecutorHubHandle {
  return mountView(window, () => executorHubView(window, opts)).handle;
}
