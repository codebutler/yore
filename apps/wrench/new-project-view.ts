// The New Project dialog's body — widgets only. Four tabs over one icon-grid
// shape: New (templates), Examples (the shipped samples), Existing (the
// browsed folder, a .wrench to pick) and Recent (the document
// window's recents). index.ts opens it in the system dialog and acts on the
// choice (new-project.ts).

import {
  Box,
  Checkbox,
  Icon,
  IconGrid,
  TabbedPane,
  computed,
  dangerColor,
  effect,
  signal,
  foregroundColor as fg,
  type FileTileSync,
  type KeyStrokeSample,
  type Widget,
  Text,
  Button,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { getSyncStatus, subscribeSyncStatus } from "../../sdk/system/sync/watch.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "../../sdk/system/icons.ts";
import { SAMPLE_CATEGORIES } from "./sample-catalog.ts";
import type { SampleCategory, SampleEntry, TemplateEntry } from "./sample-catalog.ts";
import {
  NEW_PROJECT_TABS,
  existingStartFolder,
  existingTiles,
  parentFolder,
  type ExistingEntry,
  type NewProjectChoice,
  type NewProjectTab,
  type RecentRow,
} from "./new-project.ts";

/** A folder listing's entry as the Existing tab draws it: the VFS entry's
 *  own icon fields, and whether it is a shared folder. */
export interface ExistingListEntry extends ExistingEntry {
  readonly icon?: unknown;
  readonly iconImg?: string;
  readonly shared?: boolean;
}

export interface NewProjectBodyOpts {
  readonly templates: readonly TemplateEntry[];
  readonly samples: readonly SampleEntry[];
  readonly recents: readonly RecentRow[];
  readonly showAtStartup: boolean;
  /** The Existing tab's listing of a folder. */
  readonly listFolder: (path: string) => Promise<readonly ExistingListEntry[]>;
  /** A double-click, or Enter on a tile: open the choice now. */
  readonly onOpen: () => void;
  /** The choice Open would act on changed (null: nothing to open). */
  readonly onChoiceChange: (choice: NewProjectChoice | null) => void;
}

export interface NewProjectBody {
  readonly body: Widget;
  /** What the current tab has selected. */
  choice(): NewProjectChoice | null;
  /** The "Show this dialog at startup" box. */
  showAtStartup(): boolean;
  /** The current tab's list, for the dialog to focus on open. */
  readonly focusTarget: Widget;
  dispose(): void;
}

const TILE_WIDTH = 88;

export function newProjectBody(opts: NewProjectBodyOpts): NewProjectBody {
  const tab = signal<NewProjectTab>("new");
  // Each tab keeps its own selection, so switching tabs and back keeps it.
  const choices: Record<NewProjectTab, ReturnType<typeof signal<NewProjectChoice | null>>> = {
    new: signal<NewProjectChoice | null>(
      opts.templates[0] ? { kind: "template", id: opts.templates[0].id } : null,
    ),
    examples: signal<NewProjectChoice | null>(
      opts.samples[0] ? { kind: "sample", file: opts.samples[0].file } : null,
    ),
    existing: signal<NewProjectChoice | null>(null),
    recent: signal<NewProjectChoice | null>(
      opts.recents[0] ? { kind: "file", path: opts.recents[0].path } : null,
    ),
  };
  const current = computed(() => choices[tab.get()].get());

  // ── New / Examples: icon grids with a description under them ──────────
  function iconGrid<T>(
    items: readonly T[],
    idOf: (item: T) => string,
    iconOf: (item: T) => string,
    titleOf: (item: T) => string,
    choiceOf: (id: string) => NewProjectChoice,
    selected: string | null,
    target: NewProjectTab,
  ): IconGrid {
    const grid = new IconGrid().tileWidth(TILE_WIDTH).ariaLabel(`${target} projects`);
    for (const item of items) {
      const id = idOf(item);
      grid.iconTile({ id, icon: iconOf(item), label: titleOf(item), selected: id === selected });
    }
    grid.onOpen(() => opts.onOpen());
    grid.onSelectionChange((ids) => {
      const [id] = ids;
      choices[target].set(id ? choiceOf(id) : null);
    });
    return grid.onKeyStroke((sample) => arrowKeys(grid, sample));
  }
  function arrowKeys(grid: IconGrid, sample: KeyStrokeSample) {
    if (sample.kind !== "down" || sample.composing) return;
    const handled = grid.handleKey({
      key: sample.key,
      shiftKey: sample.shift,
      ctrlKey: sample.ctrl,
      altKey: sample.alt,
      metaKey: sample.meta,
    });
    return handled ? ({ type: "consume" } as const) : undefined;
  }
  function describedPane(grid: IconGrid, description: () => string): Box {
    return new Box()
      .flexCol()
      .grow()
      .minH(0)
      .gap(6)
      .children([
        new Box().flexCol().grow().minH(0).child(grid),
        // Two lines' room, so a longer line wraps instead of being cut.
        new Text().h(40).lineHeight(1.25).foreground(fg(0.8)).bindText(computed(description)),
      ]);
  }

  const firstTemplate = opts.templates[0]?.id ?? null;
  const templateGrid = iconGrid(
    opts.templates,
    (t) => t.id,
    (t) => t.icon,
    (t) => t.title,
    (id) => ({ kind: "template", id }),
    firstTemplate,
    "new",
  );
  const category = signal<SampleCategory>("apps");
  const sampleSelections = new Map<SampleCategory, NewProjectChoice | null>();
  const sampleGrids = new Map<SampleCategory, IconGrid>();
  const categoryTabs = new TabbedPane<SampleCategory>(
    SAMPLE_CATEGORIES.map(({ id, label }) => ({ value: id, label })),
    { variant: "connected" },
  )
    .grow()
    .minH(0)
    .bindValue(category)
    .onChange((value) => {
      category.set(value);
      choices.examples.set(sampleSelections.get(value) ?? null);
    });
  for (const entry of SAMPLE_CATEGORIES) {
    const samples = opts.samples.filter((s) => s.category === entry.id);
    sampleSelections.set(entry.id, samples[0] ? { kind: "sample", file: samples[0].file } : null);
    const grid = iconGrid(
      samples,
      (s) => s.file,
      (s) => s.icon,
      (s) => s.title,
      (file) => ({ kind: "sample", file }),
      samples[0]?.file ?? null,
      "examples",
    );
    grid.ariaLabel(entry.label);
    grid.onSelectionChange((ids) => {
      const choice: NewProjectChoice | null = ids[0] ? { kind: "sample", file: ids[0] } : null;
      sampleSelections.set(entry.id, choice);
      if (category.get() === entry.id) choices.examples.set(choice);
    });
    sampleGrids.set(entry.id, grid);
    categoryTabs.pane(entry.id, grid);
  }
  choices.examples.set(sampleSelections.get(category.get()) ?? null);
  const newPane = describedPane(templateGrid, () => {
    const c = choices.new.get();
    return c?.kind === "template"
      ? (opts.templates.find((t) => t.id === c.id)?.description ?? "")
      : "";
  });
  const examplesPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .gap(6)
    .children([
      categoryTabs,
      new Text()
        .h(40)
        .lineHeight(1.25)
        .foreground(fg(0.8))
        .bindText(
          computed(() => {
            const c = choices.examples.get();
            return c?.kind === "sample"
              ? (opts.samples.find((s) => s.file === c.file)?.description ?? "")
              : "";
          }),
        ),
    ]);

  // ── Existing: an icon grid over the browsed folder, .wrench selectable ─
  // A fresh grid per listing, so each folder opens scrolled to the top.
  const folder = signal(existingStartFolder(opts.recents));
  const folderGridFor = () => new IconGrid().ariaLabel("existing projects");
  let folderGrid = folderGridFor();
  const folderHost = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .child(folderGrid)
    .onKeyStroke((sample) => arrowKeys(folderGrid, sample));
  let folderFocused = false;
  folderHost.onFocusChange((focused) => {
    folderFocused = focused;
  });
  let listing = 0;
  async function browse(path: string): Promise<void> {
    const generation = ++listing;
    let entries: readonly ExistingListEntry[] = [];
    let error: unknown = null;
    try {
      entries = await opts.listFolder(path);
    } catch (e) {
      error = e;
    }
    if (generation !== listing) return;
    const grid = folderGridFor();
    if (error !== null) {
      grid.child(
        new Text()
          .style("inline")
          .p(12)
          .foreground(dangerColor())
          .uiFont()
          .selectable()
          .text(`Cannot list ${path}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    const byPath = new Map<string, ExistingListEntry>();
    for (const tile of existingTiles(entries)) {
      const { entry } = tile;
      byPath.set(entry.path, entry);
      folderTile(grid, entry, tile);
    }
    grid.onOpen((path) => {
      const entry = byPath.get(path);
      if (entry?.type === "folder") {
        void browse(entry.path);
        return;
      }
      if (entry?.type !== "wrench") return;
      choices.existing.set({ kind: "file", path: entry.path });
      opts.onOpen();
    });
    grid.onSelectionChange((ids) => {
      const [id] = ids;
      choices.existing.set(id ? { kind: "file", path: id } : null);
    });
    const refocus = folderFocused;
    const previous = folderGrid;
    folderGrid = grid;
    folderHost.replaceChildren([grid]);
    previous.dispose();
    folder.set(path);
    choices.existing.set(null);
    if (refocus) grid.focus();
  }
  // The file manager's icon-view tile, badges and content-type upgrade
  // included.
  function folderTile(
    grid: IconGrid,
    entry: ExistingListEntry,
    at: { title: string; selectable: boolean; dimmed: boolean },
  ): void {
    const sync = (state: string): FileTileSync =>
      state === "syncing-up" ? "up" : state === "syncing-down" ? "down" : null;
    const tile = grid.fileTile(
      {
        id: entry.path,
        selectable: at.selectable,
        dimmed: at.dimmed,
        title: at.title,
        isAlias: entry.type === "alias" || entry.type === "shortcut",
        isShared: entry.shared === true,
        syncing: sync(getSyncStatus(entry.path)),
      },
      glyphForEntry(entry),
    );
    tile.own(
      subscribeSyncStatus((path, state) => {
        if (path === entry.path) tile.syncing(sync(state));
      }),
    );
    upgradeGlyphSpecWhenDetected(entry, (spec) => tile.spec(spec));
  }
  void browse(folder.get());
  const up = new Button()
    .look("tool")
    .icon("arrow-up")
    .tooltip("Up one folder")
    .ariaLabel("Up one folder")
    .bindEnabled(computed(() => parentFolder(folder.get()) !== null))
    .onClick(() => {
      const parent = parentFolder(folder.get());
      if (parent) void browse(parent);
    });
  const existingPane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .gap(6)
    .children([
      new Box()
        .flexRow()
        .items("center")
        .gap(6)
        .children([up, new Text().ellipsis().foreground(fg(0.8)).bindText(folder)]),
      folderHost,
      new Text()
        .h(40)
        .lineHeight(1.25)
        .foreground(fg(0.8))
        .text("Double-click a folder to open it, a project to load it."),
    ]);

  // ── Recent: the document window's recents ─────────────────────────────
  const recentId = computed(() => {
    const c = choices.recent.get();
    return c?.kind === "file" ? c.path : null;
  });
  const recentList = new ListView<string>()
    .bindRows(
      signal(
        opts.recents.map((row) => ({
          id: row.path,
          label: `${row.name}   —   ${row.folder}`,
          leading: new Icon("wrench").w(16).h(16),
        })),
      ),
    )
    .bindValue(recentId)
    .onChange((path) => choices.recent.set({ kind: "file", path }))
    .onItemDoubleClick(() => opts.onOpen())
    .empty("No recent projects yet. Saved projects appear here.")
    .grow()
    .minH(0)
    .scrollY();
  const recentPane = new Box().flexCol().grow().minH(0).child(recentList);

  // ── Tabs, and the startup checkbox under them ─────────────────────────
  // Connected tabs: the panes' frame is the only border around each tab's
  // content, so the grids and lists inside it carry none of their own.
  const tabs = new TabbedPane<NewProjectTab>(NEW_PROJECT_TABS, { variant: "connected" })
    .bindValue(tab)
    .onChange((value) => tab.set(value))
    .pane("new", newPane)
    .pane("examples", examplesPane)
    .pane("existing", existingPane)
    .pane("recent", recentPane);
  tabs.panes.p(8);
  const focusOf = (value: NewProjectTab): Widget =>
    value === "new"
      ? templateGrid
      : value === "examples"
        ? sampleGrids.get(category.get())!
        : value === "recent"
          ? recentList
          : folderGrid;

  let startup = opts.showAtStartup;
  const startupBox = new Checkbox("Show this dialog at startup", startup);
  startupBox.onChange((checked) => {
    startup = checked;
  });

  const body = new Box().flexCol().grow().minH(0).gap(8).children([tabs, startupBox]);

  const stop = effect(() => opts.onChoiceChange(current.get()));
  let first = true;
  const stopFocus = effect(() => {
    const value = tab.get();
    if (first) {
      first = false;
      return;
    }
    focusOf(value).focus();
  });

  return {
    body,
    choice: () => current.get(),
    showAtStartup: () => startup,
    focusTarget: templateGrid,
    dispose: () => {
      stop();
      stopFocus();
      listing++;
      folderGrid.dispose();
    },
  };
}
