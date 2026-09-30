// The New Project dialog's body — widgets only. Four tabs over one icon-grid
// shape: New (templates), Examples (the shipped samples), Existing (the
// browsed folder, a .wrench to pick) and Recent (the document
// window's recents). index.ts opens it in the system dialog and acts on the
// choice (new-project.ts).

import {
  Box,
  Checkbox,
  FileTile,
  Icon,
  IconGrid,
  IconGridLabel,
  Label,
  SelectList,
  Span,
  TabbedPane,
  ToolButton,
  computed,
  dangerColor,
  effect,
  signal,
  foregroundColor as fg,
  type FileTileSync,
  type KeyStrokeSample,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { getSyncStatus, subscribeSyncStatus } from "../../sdk/system/sync/watch.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "../../sdk/system/icons.ts";
import type { SampleEntry, TemplateEntry } from "./sample-catalog.ts";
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
  function tileContent(icon: string, title: string): Widget {
    return new Span()
      .flexCol()
      .items("center")
      .gap(4)
      .size(15)
      .child(new Icon(icon).w(32).h(32))
      .child(
        new IconGridLabel(title)
          .maxW(TILE_WIDTH - 8)
          .lineHeight(1.1)
          .textAlign("center")
          .wordBreak("break-word"),
      );
  }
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
      grid.tile(tileContent(iconOf(item), titleOf(item)), { id, selected: id === selected });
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
        new Label().h(40).lineHeight(1.25).foreground(fg(0.8)).bindText(computed(description)),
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
  const sampleGrid = iconGrid(
    opts.samples,
    (s) => s.file,
    (s) => s.icon,
    (s) => s.title,
    (file) => ({ kind: "sample", file }),
    opts.samples[0]?.file ?? null,
    "examples",
  );
  const newPane = describedPane(templateGrid, () => {
    const c = choices.new.get();
    return c?.kind === "template"
      ? (opts.templates.find((t) => t.id === c.id)?.description ?? "")
      : "";
  });
  const examplesPane = describedPane(sampleGrid, () => {
    const c = choices.examples.get();
    return c?.kind === "sample"
      ? (opts.samples.find((s) => s.file === c.file)?.description ?? "")
      : "";
  });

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
        new Span()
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
      grid.tile(folderTile(entry, tile.title), {
        id: entry.path,
        selectable: tile.selectable,
        dimmed: tile.dimmed,
      });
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
  function folderTile(entry: ExistingListEntry, title: string): Widget {
    const sync = (state: string): FileTileSync =>
      state === "syncing-up" ? "up" : state === "syncing-down" ? "down" : null;
    const tile = new FileTile(title, glyphForEntry(entry), {
      isAlias: entry.type === "alias" || entry.type === "shortcut",
      isShared: entry.shared === true,
      syncing: sync(getSyncStatus(entry.path)),
    });
    tile.own(
      subscribeSyncStatus((path, state) => {
        if (path === entry.path) tile.syncing(sync(state));
      }),
    );
    upgradeGlyphSpecWhenDetected(entry, (spec) => tile.spec(spec));
    return tile;
  }
  void browse(folder.get());
  const up = new ToolButton()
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
        .children([up, new Label().ellipsis().foreground(fg(0.8)).bindText(folder)]),
      folderHost,
      new Label()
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
  const recentList = new SelectList<string>()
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
        ? sampleGrid
        : value === "recent"
          ? recentList
          : folderGrid;

  let startup = opts.showAtStartup;
  const startupBox = new Checkbox("Show this dialog at startup", startup);
  startupBox.onChange((checked) => {
    startup = checked;
  });

  // The strip and its panes touch (a gap would open the join); the gap is
  // only above the checkbox.
  const sheet = new Box().flexCol().grow().minH(0).children([tabs, tabs.panes]);
  const body = new Box().flexCol().grow().minH(0).gap(8).children([sheet, startupBox]);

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
