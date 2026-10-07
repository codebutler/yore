// Wine catalog view — the app's main window: a resizable SplitView with a
// category Sidebar on the left and a DataTable of the demo programs + toolbar
// + statusbar on the right. The toolbar's "Open…" runs a local .exe (the
// merged file-open half of the app); Run/Remove act on the selected demo.
// Selection and filtering are view state (signals); actions dispatch to
// index.ts via callbacks.

import {
  Box,
  Toolbar,
  Spacer,
  StatusBar,
  Sidebar,
  SplitView,
  SearchField,
  DataTable,
  Progress,
  windowColor as bgWindow,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import type { WineDemo } from "./catalog.ts";

export interface DemoRow {
  demo: WineDemo;
  installed: boolean;
}

export interface DemosViewOpts {
  groups: string[];
  onRun: (demo: WineDemo) => void;
  onRemove: (demo: WineDemo) => void;
  /** "Open…" — pick and run a local .exe from the VFS. */
  onOpen: () => void;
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

function demosView(window: Window, opts: DemosViewOpts): Omit<DemosViewHandle, "dispose"> {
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

  const sidebar = new Sidebar([
    { items: [{ id: ALL, label: "All Programs" }] },
    {
      header: "Categories",
      items: opts.groups.map((g) => ({ id: g, label: g })),
    },
  ])
    .bindValue(group)
    .onChange((value) => group.set(value));

  const openBtn = new Button("Open…")
    .look("tool")
    .tooltip("Run a Windows program (.exe or .scr) from your files")
    .onClick(() => opts.onOpen());
  const runBtn = new Button("Run")
    .look("tool")
    .tooltip("Download (first run) and launch the selected program")
    .onClick(() => {
      const r = selectedRow.get();
      if (r) opts.onRun(r.demo);
    });
  const removeBtn = new Button("Remove")
    .look("tool")
    .tooltip("Move the downloaded program to the Trash")
    .onClick(() => {
      const r = selectedRow.get();
      if (r?.installed) opts.onRemove(r.demo);
    });

  const search = new SearchField({ placeholder: "Search programs" })
    .bindValue(query)
    .onInput((value) => query.set(value))
    .w(200);

  const toolbar = new Toolbar()
    .child(openBtn)
    .child(runBtn)
    .child(removeBtn)
    .child(new Spacer())
    .child(search);

  const byId = new Map<string, DemoRow>();
  const table = new DataTable()
    .columns([
      { id: "name", header: "Program", sortable: true },
      { id: "group", header: "Category", sortable: true, width: 170 },
      { id: "status", header: "Status", sortable: true, width: 90 },
    ])
    .persist("wine-demos.table")
    .rowSelection()
    .onRowClick(({ id }) => selectedId.set(id))
    .onRowDblClick((id) => {
      const row = byId.get(id);
      if (!row) return;
      selectedId.set(id);
      opts.onRun(row.demo);
    });

  const status = new Text().text(`${opts.groups.length} categories`);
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
  });

  const root = window;
  root.fill().background(bgWindow()).child(split).child(statusbar);

  table.bindData(
    computed(() => {
      const current = selectedId.get();
      byId.clear();
      return filtered.get().map((r) => {
        byId.set(r.demo.id, r);
        return {
          id: r.demo.id,
          cells: [r.demo.label, r.demo.group, r.installed ? "Installed" : ""],
          selected: r.demo.id === current,
        };
      });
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

export function buildDemosView(window: Window, opts: DemosViewOpts): DemosViewHandle {
  return mountView(window, () => demosView(window, opts));
}
