// Wine catalog view: one searchable gallery of installed and available programs.
// Selection, filtering, and view mode live here; actions dispatch to index.ts.

import {
  Box,
  Icon,
  IconGrid,
  Image,
  Menu,
  Segmented,
  SearchField,
  DataTable,
  Progress,
  windowColor as bgWindow,
  Text,
  ToolbarItem,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { signal, computed, effect, untrack, type ReadSignal } from "../../sdk/std/signal.ts";
import { liveMenu, openContextMenu } from "../../sdk/gui/menu.ts";
import type { Widget, Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import type { WineDemo } from "./catalog.ts";

/** What the gallery has to know of a program. */
export interface ListedProgram {
  readonly id: string;
  readonly label: string;
  readonly group: string;
}

export interface DemoRow<P extends ListedProgram = WineDemo> {
  demo: P;
  installed: boolean;
  /** Said in place of “Installed” or “Available”. */
  status?: string;
  /** A picture file, for a program that is not the catalog's; null: none. */
  picture?: string | null;
}

export interface DemosViewOpts<P extends ListedProgram = WineDemo> {
  groups: string[];
  onRun: (demo: P) => unknown;
  onRemove: (demo: P) => unknown;
  /** "Open…" — pick and run a local .exe from the VFS. */
  onOpen: () => unknown;
  /** More that can be done with the program that is selected. */
  actions?: (selected: ReadSignal<DemoRow<P> | null>) => readonly Command[];
}

export type DemosViewHandle<P extends ListedProgram = WineDemo> = MountedView<DemosViewControls<P>>;

interface DemosViewControls<P extends ListedProgram> {
  root: Window;
  setRows(rows: DemoRow<P>[]): void;
  setStatus(msg: string): void;
  /** Download progress: 0..100, null hides the bar. */
  setProgress(pct: number | null): void;
  selectedDemo(): P | null;
}

function demoIcon({ demo, picture }: DemoRow<ListedProgram>, size: number): Widget {
  if (picture === null) return new Icon("wine").size(size);
  const image = new Image().fill().pixelated().w(size).h(size);
  return picture === undefined
    ? image.lazy().source(new URL(`./icons/${demo.id}.png`, import.meta.url).href)
    : image.file(picture);
}

const statusOf = (row: DemoRow<ListedProgram>) =>
  row.status ?? (row.installed ? "Installed" : "Available");

function demosView<P extends ListedProgram>(
  window: Window,
  opts: DemosViewOpts<P>,
): DemosViewControls<P> {
  const rows = signal<DemoRow<P>[]>([]);
  function ownAction(start: () => unknown): void {
    const owner = mountedEnvironmentOf(window);
    const completion = start();
    if (!(completion instanceof Promise)) return;
    if (owner) owner.retirement.own(completion);
    else
      void completion.catch(async (error: unknown) => {
        try {
          await console.error("[Wine] catalog action failed", error);
        } catch {
          /* Headless diagnostics cannot create another failed action. */
        }
      });
  }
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

  // Open, Run and Remove are the catalog's own commands. Run and Remove name
  // the selected program, so their labels follow the selection.
  const openCommand = new Command("berrrywine.open", "Open Windows Program…")
    .icon("folder")
    .group("Program")
    .shortcut("mod+o")
    .onRun(() => {
      ownAction(() => opts.onOpen());
    });
  const runCommand = new Command("berrrywine.run", "Run Program")
    .icon("play")
    .group("Program")
    .bindEnabled(computed(() => selectedRow.get() !== null))
    .onRun(() => {
      const r = selectedRow.get();
      if (r) ownAction(() => opts.onRun(r.demo));
    });
  const removeCommand = new Command("berrrywine.remove", "Remove Program")
    .icon("trash")
    .group("Program")
    .bindEnabled(computed(() => selectedRow.get()?.installed === true))
    .onRun(() => {
      const r = selectedRow.get();
      if (r?.installed) ownAction(() => opts.onRemove(r.demo));
    });
  effect(() => {
    const row = selectedRow.get();
    runCommand.label(row ? `Run ${row.demo.label}` : "Run Program");
    removeCommand
      .label(row ? `Remove ${row.demo.label}` : "Remove Program")
      .tooltip(row ? `Remove ${row.demo.label} (move to Trash)` : "Remove program");
  });

  const categories = [
    { value: "", label: "All categories" },
    ...opts.groups.map((g) => ({ value: g, label: g })),
  ];
  // The category filter is a submenu of radio rows; the command reads as
  // checked while a category (not "All categories") is chosen.
  const categoryCommand = new Command("berrrywine.category", "Category")
    .icon("filter")
    .group("View")
    .bindChecked(computed(() => group.get() !== ""))
    .submenu(
      liveMenu("", () =>
        categories.map((category) =>
          new Menu(category.label)
            .indicator("radio")
            .checked(group.get() === category.value)
            .onClick(() => {
              group.set(category.value);
            }),
        ),
      ),
    );
  effect(() => {
    const label =
      categories.find((category) => category.value === group.get())?.label ?? "All categories";
    categoryCommand.tooltip(`Category: ${label}`);
  });
  const actions = opts.actions?.(selectedRow) ?? [];
  for (const command of [openCommand, runCommand, removeCommand, categoryCommand, ...actions])
    window.addCommand(command);
  window.titleCommands(actions.map((command) => command.id));
  /** The menu of a program, which is selected with it. */
  const showMenu = (id: string, x: number, y: number) => {
    selectedId.set(id);
    const menu = new Menu();
    for (const command of [runCommand, removeCommand, ...actions])
      if (command.isVisible()) menu.add(command.menuItem());
    openContextMenu(x, y, menu, environmentOf(window));
  };

  const search = new SearchField({ placeholder: "Search programs…" })
    .bindValue(query)
    .onInput((value) => {
      query.set(value);
    })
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
    .onChange((value) => {
      viewMode.set(value);
    });

  window.addToolbarItem(
    new ToolbarItem("berrrywine.search", "Search").icon("search").content(search),
  );
  window.addToolbarItem(
    new ToolbarItem("berrrywine.view", "View").icon("grid-2x2").content(viewToggle),
  );
  window.toolbar(
    [
      "berrrywine.open",
      "berrrywine.run",
      "berrrywine.remove",
      "flexible-space",
      "berrrywine.category",
      "berrrywine.search",
      "berrrywine.view",
    ],
    { id: "main" },
  );

  const byId = new Map<string, DemoRow<P>>();
  const table = new DataTable()
    .columns([
      { id: "name", header: "Program", sortable: true },
      { id: "group", header: "Category", sortable: true, width: 170 },
      { id: "status", header: "Status", sortable: true, width: 100 },
    ])
    .persist("wine-demos.table")
    .rowSelection()
    .onRowClick(({ id }) => {
      selectedId.set(id);
    })
    .onRowContextMenu(({ id, x, y }) => {
      showMenu(id, x, y);
    })
    .onRowDblClick((id) => {
      const row = byId.get(id);
      if (!row) return;
      selectedId.set(id);
      ownAction(() => opts.onRun(row.demo));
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
              .child(demoIcon(r, 16))
              .child(new Text(r.demo.label).style("inline").ellipsis()),
            r.demo.group,
            statusOf(r),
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
    .arrowKeys()
    // The icons stay when another is chosen: a double-click is two presses on one.
    .bindValue(computed(() => [selectedId.get()].filter((id) => id !== null)))
    .onSelectionChange((ids) => {
      selectedId.set(ids[0] ?? null);
    })
    .onTileContextMenu(({ id, x, y }) => {
      showMenu(id, x, y);
    })
    .onOpen((id) => {
      const row = filtered.get().find((candidate) => candidate.demo.id === id);
      if (row) ownAction(() => opts.onRun(row.demo));
    })
    .bindHidden(computed(() => viewMode.get() !== "icons"));
  effect(() => {
    const visible = filtered.get();
    const current = untrack(() => selectedId.get());
    grid.clear();
    for (const row of visible) {
      grid.tile(
        new Text()
          .style("inline")
          .flexCol()
          .items("center")
          .gap(4)
          .size(15)
          .child(demoIcon(row, 32))
          .child(new Text(row.demo.label).textAlign("center").wordBreak("break-word").maxW(100)),
        { id: row.demo.id, selected: row.demo.id === current },
      );
      grid.tileWidget(row.demo.id)?.tooltip(`${row.demo.label} · ${statusOf(row)}`);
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
    .bindVisible(
      computed(() => /^(Downloading|Launching|Preparing|Starting)/.test(statusMessage.get())),
    )
    .child(new Text().style("caption").grow().bindText(statusMessage))
    .child(progress);

  const root = window;
  root
    .fill()
    .minH(0)
    .background(bgWindow())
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
    setStatus: (msg) => {
      statusMessage.set(msg);
    },
    setProgress: (pct) => {
      progressPct.set(pct);
    },
    selectedDemo: () => selectedRow.get()?.demo ?? null,
  };
}

export function buildDemosView<P extends ListedProgram = WineDemo>(
  window: Window,
  opts: DemosViewOpts<P>,
): DemosViewHandle<P> {
  return mountView(window, () => demosView(window, opts));
}

// Diagnostic hosts may return an opaque completion, which the headless
// observer adopts without changing member lookup or its console receiver.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
