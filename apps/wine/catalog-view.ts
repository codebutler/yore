// Wine catalog view: one searchable gallery of installed and available programs.
// Selection, filtering, and view mode live here; actions dispatch to index.ts.

import {
  Box,
  Toolbar,
  Spacer,
  IconGrid,
  Image,
  Menu,
  Segmented,
  SearchField,
  DataTable,
  Progress,
  windowColor as bgWindow,
  Text,
  Button,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import { liveMenu } from "../../sdk/gui/menu.ts";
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

function demoIcon(demo: WineDemo, size: number): Image {
  return new Image()
    .lazy()
    .fill()
    .pixelated()
    .source(new URL(`./icons/${demo.id}.png`, import.meta.url).href)
    .w(size)
    .h(size);
}

function demosView(window: Window, opts: DemosViewOpts): Omit<DemosViewHandle, "dispose"> {
  const rows = signal<DemoRow[]>([]);
  const group = signal("");
  const query = signal<string>("");
  const selectedId = signal<string | null>(null);
  const viewMode = signal<"list" | "icons">("icons");
  const statusMessage = signal("");
  const progressPct = signal<number | null>(null);

  const filtered = computed(() => {
    const g = group.get();
    const q = query.get().trim().toLowerCase();
    let list = !g ? rows.get() : rows.get().filter((r) => r.demo.group === g);
    if (q)
      list = list.filter(
        (r) => r.demo.label.toLowerCase().includes(q) || r.demo.group.toLowerCase().includes(q),
      );
    return list;
  });

  const selectedRow = computed(
    () => filtered.get().find((r) => r.demo.id === selectedId.get()) ?? null,
  );

  const openBtn = new Button()
    .look("tool")
    .icon("folder")
    .iconSize(18)
    .w(28)
    .h(28)
    .tooltip("Open Windows program…")
    .ariaLabel("Open Windows program…")
    .onClick(opts.onOpen);
  const runBtn = new Button()
    .look("tool")
    .icon("play")
    .iconSize(18)
    .w(28)
    .h(28)
    .bindEnabled(computed(() => selectedRow.get() !== null))
    .onClick(() => {
      const r = selectedRow.get();
      if (r) opts.onRun(r.demo);
    });
  const removeBtn = new Button()
    .look("tool")
    .icon("trash")
    .iconSize(18)
    .w(28)
    .h(28)
    .bindEnabled(computed(() => selectedRow.get()?.installed === true))
    .onClick(() => {
      const r = selectedRow.get();
      if (r?.installed) opts.onRemove(r.demo);
    });
  effect(() => {
    const row = selectedRow.get();
    runBtn.tooltip(row ? `Run ${row.demo.label}` : "Run program").ariaLabel("Run program");
    removeBtn
      .tooltip(row ? `Remove ${row.demo.label} (move to Trash)` : "Remove program")
      .ariaLabel("Remove program");
  });

  const categories = [
    { value: "", label: "All categories" },
    ...opts.groups.map((g) => ({ value: g, label: g })),
  ];
  const categoryBtn = new Button()
    .look("tool")
    .icon("filter")
    .iconSize(18)
    .w(28)
    .h(28)
    .noMenuCaret()
    .menu(
      liveMenu("", () =>
        categories.map((category) =>
          new Menu(category.label)
            .indicator("radio")
            .checked(group.get() === category.value)
            .onClick(() => group.set(category.value)),
        ),
      ),
    )
    .bindPressed(computed(() => group.get() !== ""));
  effect(() => {
    const label =
      categories.find((category) => category.value === group.get())?.label ?? "All categories";
    categoryBtn.tooltip(`Category: ${label}`).ariaLabel(`Category: ${label}`);
  });

  const search = new SearchField({ placeholder: "Search programs…" })
    .bindValue(query)
    .onInput((value) => query.set(value))
    .w(200)
    .h(28)
    .padY(3)
    .background(bgWindow())
    .border(fg(0.28));
  const viewToggle = new Segmented<"list" | "icons">(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
    ],
    { variant: "icons" },
  )
    .h(28)
    .bindValue(viewMode)
    .onChange((value) => viewMode.set(value));

  const toolbar = new Toolbar()
    .items("stretch")
    .child(openBtn)
    .child(runBtn)
    .child(removeBtn)
    .child(new Spacer())
    .child(categoryBtn)
    .child(search)
    .child(viewToggle);

  const byId = new Map<string, DemoRow>();
  const table = new DataTable()
    .columns([
      { id: "name", header: "Program", sortable: true },
      { id: "group", header: "Category", sortable: true, width: 170 },
      { id: "status", header: "Status", sortable: true, width: 100 },
    ])
    .persist("wine-demos.table")
    .rowSelection()
    .onRowClick(({ id }) => selectedId.set(id))
    .onRowDblClick((id) => {
      const row = byId.get(id);
      if (!row) return;
      selectedId.set(id);
      opts.onRun(row.demo);
    })
    .grow()
    .minH(0)
    .bindHidden(computed(() => viewMode.get() !== "list"));

  table.bindData(
    computed(() => {
      const current = selectedId.get();
      byId.clear();
      return filtered.get().map((r) => {
        byId.set(r.demo.id, r);
        return {
          id: r.demo.id,
          cells: [
            new Box()
              .flexRow()
              .items("center")
              .gap(6)
              .child(demoIcon(r.demo, 16))
              .child(new Text(r.demo.label).style("inline").ellipsis()),
            r.demo.group,
            r.installed ? "Installed" : "Available",
          ],
          sortKeys: [r.demo.label, r.demo.group, r.installed ? 0 : 1],
          selected: r.demo.id === current,
        };
      });
    }),
  );

  const grid = new IconGrid()
    .tileWidth(108)
    .gridAutoColumns(108)
    .gap(8)
    .p(10)
    .grow()
    .minH(0)
    .alignContent("start")
    .onSelectionChange((ids) => selectedId.set(ids[0] ?? null))
    .onOpen((id) => {
      const row = filtered.get().find((candidate) => candidate.demo.id === id);
      if (row) opts.onRun(row.demo);
    })
    .bindHidden(computed(() => viewMode.get() !== "icons"));
  effect(() => {
    const visible = filtered.get();
    const current = selectedId.get();
    grid.clear();
    for (const row of visible) {
      grid.tile(
        new Text()
          .style("inline")
          .flexCol()
          .items("center")
          .gap(4)
          .size(15)
          .child(demoIcon(row.demo, 32))
          .child(new Text(row.demo.label).textAlign("center").wordBreak("break-word").maxW(100)),
        { id: row.demo.id, selected: row.demo.id === current },
      );
      grid
        .tileWidget(row.demo.id)
        ?.tooltip(`${row.demo.label} · ${row.installed ? "Installed" : "Available"}`);
    }
  });

  const progress = new Progress().w(140).bindVisible(computed(() => progressPct.get() != null));
  progress.own(
    effect(() => {
      const pct = progressPct.get();
      if (pct != null) progress.value(pct);
    }),
  );
  const activity = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .padX(10)
    .padY(4)
    .borderBottom(fg(0.18))
    .bindVisible(computed(() => /^(Downloading|Launching)/.test(statusMessage.get())))
    .child(new Text().style("caption").grow().bindText(statusMessage))
    .child(progress);

  const root = window;
  root
    .fill()
    .minH(0)
    .background(bgWindow())
    .child(toolbar)
    .child(activity)
    .child(new Box().flexCol().grow().minH(0).child(table).child(grid));

  return {
    root,
    setRows: (next) => {
      rows.set(next);
      if (!next.some((row) => row.demo.id === selectedId.get())) {
        selectedId.set(next[0]?.demo.id ?? null);
      }
    },
    setStatus: (msg) => statusMessage.set(msg),
    setProgress: (pct) => progressPct.set(pct),
    selectedDemo: () => selectedRow.get()?.demo ?? null,
  };
}

export function buildDemosView(window: Window, opts: DemosViewOpts): DemosViewHandle {
  return mountView(window, () => demosView(window, opts));
}
