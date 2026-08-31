// Wine catalog view — the app's main window: a resizable SplitView with a
// category Sidebar on the left and a DataTable of the demo programs + toolbar
// + statusbar on the right. The toolbar's "Open…" runs a local .exe (the
// merged file-open half of the app); Run/Remove act on the selected demo.
// Selection and filtering are view state (signals); actions dispatch to
// index.ts via callbacks.

import {
  RWindow as Window,
  RBox as Box,
  RLabel as Label,
  RToolbar as Toolbar,
  RToolButton as ToolButton,
  RSpacer as Spacer,
  RStatusBar as StatusBar,
  RSidebar as Sidebar,
  RSplitView as SplitView,
  RSearchField as SearchField,
  RDataTable as DataTable,
  RProgress as Progress,
  RSelect as Select,
  rWindow as bgWindow,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import type { WineDemo } from "./catalog.ts";
import { boxedPackageForDemo } from "./engines/boxed/packages.ts";
import { WINE_ENGINE_OPTIONS, type WineEngine, wineEngine } from "./settings.ts";

export interface DemoRow {
  demo: WineDemo;
  installed: boolean;
}

/** Catalog "Engine" badge — both engines can launch any catalog PE. */
function engineBadge(demo: WineDemo): string {
  // Packaged BoxedWine zips skip the download/install step.
  return boxedPackageForDemo(demo.id) ? "Assembly · BoxedWine ★" : "Assembly · BoxedWine";
}

export interface DemosViewOpts {
  groups: string[];
  onRun: (demo: WineDemo) => void;
  onRemove: (demo: WineDemo) => void;
  /** "Open…" — pick and run a local .exe from the VFS. */
  onOpen: () => void;
  /** Persist engine preference (Assembly vs BoxedWine). */
  onEngine: (engine: WineEngine) => void;
}

export interface DemosViewHandle {
  root: Window;
  setRows(rows: DemoRow[]): void;
  setStatus(msg: string): void;
  /** Download progress: 0..100, null hides the bar. */
  setProgress(pct: number | null): void;
  selectedDemo(): WineDemo | null;
  dispose(): void;
}

const ALL = "__all__";

function demosView(chrome: WindowChrome, opts: DemosViewOpts): Omit<DemosViewHandle, "dispose"> {
  const rows = signal<DemoRow[]>([]);
  const group = signal<string>(ALL);
  const query = signal<string>("");
  const selectedId = signal<string | null>(null);

  const filtered = computed(() => {
    const g = group.get();
    const q = query.get().trim().toLowerCase();
    let list = g === ALL ? rows.get() : rows.get().filter((r) => r.demo.group === g);
    if (q)
      list = list.filter(
        (r) => r.demo.label.toLowerCase().includes(q) || r.demo.group.toLowerCase().includes(q),
      );
    return list;
  });

  const selectedRow = computed(
    () => filtered.get().find((r) => r.demo.id === selectedId.get()) ?? null,
  );

  const sidebar = new Sidebar(
    [
      { items: [{ id: ALL, label: "All Programs" }] },
      {
        header: "Categories",
        items: opts.groups.map((g) => ({ id: g, label: g })),
      },
    ],
    group,
  );

  const openBtn = new ToolButton("Open…")
    .tooltip("Run a Windows program (.exe or .scr) from your files")
    .onClick(() => opts.onOpen());
  const runBtn = new ToolButton("Run")
    .tooltip("Download (first run) and launch the selected program")
    .onClick(() => {
      const r = selectedRow.get();
      if (r) opts.onRun(r.demo);
    });
  const removeBtn = new ToolButton("Remove")
    .tooltip("Move the downloaded program to the Trash")
    .onClick(() => {
      const r = selectedRow.get();
      if (r?.installed) opts.onRemove(r.demo);
    });

  const search = new SearchField(query, { placeholder: "Search programs" }).w(200);

  const engineSel = new Select([...WINE_ENGINE_OPTIONS])
    .value(wineEngine())
    .minW(120)
    .tooltip("Which engine runs .exe launches from this window")
    .onChange((v) => opts.onEngine(v === "boxed" ? "boxed" : "assembly"));

  const toolbar = new Toolbar()
    .child(openBtn)
    .child(runBtn)
    .child(removeBtn)
    .child(new Spacer())
    .child(new Label().text("Engine").opacity(0.7))
    .child(engineSel)
    .child(search);

  const table = new DataTable<DemoRow>()
    .columns([
      {
        id: "name",
        header: "Program",
        accessor: (r: DemoRow) => r.demo.label,
        sortable: true,
      },
      {
        id: "group",
        header: "Category",
        accessor: (r: DemoRow) => r.demo.group,
        sortable: true,
        width: 170,
      },
      {
        id: "status",
        header: "Status",
        accessor: (r: DemoRow) => (r.installed ? "Installed" : ""),
        sortable: true,
        width: 90,
      },
      {
        id: "engine",
        header: "Engine",
        accessor: (r: DemoRow) => engineBadge(r.demo),
        sortable: true,
        width: 150,
      },
    ])
    .persist("wine-demos.table")
    .rowClass((r: DemoRow) => (r.demo.id === selectedId.get() ? "is-selected" : null))
    .onRowClick((r: DemoRow) => selectedId.set(r.demo.id))
    .onRowDblClick((r: DemoRow) => {
      selectedId.set(r.demo.id);
      opts.onRun(r.demo);
    });

  const status = new Label().text(`${opts.groups.length} categories`);
  const progressPct = signal<number | null>(null);
  const progress = new Progress().w(140).bindVisible(computed(() => progressPct.get() != null));
  progress.own(
    effect(() => {
      const pct = progressPct.get();
      if (pct != null) progress.value(pct);
    }),
  );
  const statusbar = new StatusBar().child(status).child(new Spacer()).child(progress);

  const right = new Box().flexCol().grow().minW(0).child(toolbar).child(table);

  const split = new SplitView(sidebar, right, {
    persistKey: "wine-demos.split",
    defaultPx: 180,
    min: 120,
  }).grow();

  const root = new Window(chrome).fill().bg(bgWindow()).child(split).child(statusbar);

  // The one data feed (replaces bindData): repaint on filter/rows change AND
  // on selection change, since rowClass is only read at render time.
  table.own(
    effect(() => {
      selectedId.get();
      table.data(filtered.get());
    }),
  );

  return {
    root,
    setRows: (r) => rows.set(r),
    setStatus: (msg) => status.text(msg),
    setProgress: (pct) => progressPct.set(pct),
    selectedDemo: () => selectedRow.get()?.demo ?? null,
  };
}

export function buildDemosView(chrome: WindowChrome, opts: DemosViewOpts): DemosViewHandle {
  return mountView(chrome, () => demosView(chrome, opts));
}
