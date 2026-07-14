// Wine Demos body view — a resizable SplitView: category Sidebar on the left,
// a DataTable of programs + toolbar + statusbar on the right. Selection and
// filtering are view state (signals); install/run/remove actions dispatch to
// index.ts via callbacks.

import {
  Window,
  Box,
  Label,
  Toolbar,
  ToolButton,
  Spacer,
  StatusBar,
  Sidebar,
  SplitView,
  DataTable,
  Progress,
  signal,
  computed,
  effect,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { WineDemo } from "./catalog.ts";

export interface DemoRow {
  demo: WineDemo;
  installed: boolean;
}

export interface DemosViewOpts {
  groups: string[];
  onRun: (demo: WineDemo) => void;
  onRemove: (demo: WineDemo) => void;
}

export interface DemosViewHandle {
  root: Window;
  setRows(rows: DemoRow[]): void;
  setStatus(msg: string): void;
  /** Download progress: 0..100, null hides the bar. */
  setProgress(pct: number | null): void;
  selectedDemo(): WineDemo | null;
}

const ALL = "__all__";

export function buildDemosView(chrome: WindowChrome, opts: DemosViewOpts): DemosViewHandle {
  const rows = signal<DemoRow[]>([]);
  const group = signal<string>(ALL);
  const selectedId = signal<string | null>(null);

  const filtered = computed(() =>
    group.get() === ALL ? rows.get() : rows.get().filter((r) => r.demo.group === group.get()),
  );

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

  const toolbar = new Toolbar().child(runBtn).child(removeBtn).child(new Spacer());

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

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(split)
    .child(statusbar);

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
