// The New Project dialog's body — widgets only. Four tabs over one icon-grid
// shape: New (templates), Examples (the shipped samples), Existing (the
// system folder view, browsing for a .wrench) and Recent (the document
// window's recents). index.ts opens it in the system dialog and acts on the
// choice (new-project.ts).

import {
  Box,
  Checkbox,
  Icon,
  IconGrid,
  IconGridLabel,
  Label,
  SelectList,
  Span,
  TabbedPane,
  ToolButton,
  computed,
  effect,
  signal,
  foregroundColor as fg,
  type KeyStrokeSample,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { createFolderView } from "../../folder-view.ts";
import type { SampleEntry, TemplateEntry } from "./sample-catalog.ts";
import {
  NEW_PROJECT_TABS,
  existingStartFolder,
  parentFolder,
  type NewProjectChoice,
  type NewProjectTab,
  type RecentRow,
} from "./new-project.ts";

export interface NewProjectBodyOpts {
  readonly templates: readonly TemplateEntry[];
  readonly samples: readonly SampleEntry[];
  readonly recents: readonly RecentRow[];
  readonly showAtStartup: boolean;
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
    const grid = new IconGrid().gridAutoFill(TILE_WIDTH).ariaLabel(`${target} projects`);
    for (const item of items) {
      const id = idOf(item);
      grid.tile(tileContent(iconOf(item), titleOf(item)), {
        id,
        selected: id === selected,
        configure: (tile) => tile.w(TILE_WIDTH),
        onOpen: () => opts.onOpen(),
      });
    }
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
        new Label().h(40).lineHeight(1.25).color(fg(0.8)).bindText(computed(description)),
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

  // ── Existing: the system folder view, .wrench files selectable ────────
  const folder = signal(existingStartFolder(opts.recents));
  const folderView = createFolderView({
    path: folder.get(),
    viewMode: "icons",
    selectableTypes: ["wrench"],
    acceptFolders: false,
    readOnly: true,
    onOpen: (entry) => {
      if (entry.type === "folder") {
        folderView.navigate(entry.path);
        return;
      }
      if (entry.type !== "wrench") return;
      choices.existing.set({ kind: "file", path: entry.path });
      opts.onOpen();
    },
    onSelectionChange: (paths) => {
      const [path] = paths;
      choices.existing.set(path ? { kind: "file", path } : null);
    },
    onListChange: () => {
      folder.set(folderView.currentPath());
      choices.existing.set(null);
    },
  });
  const up = new ToolButton()
    .icon("arrow-up")
    .tooltip("Up one folder")
    .ariaLabel("Up one folder")
    .bindDisabled(computed(() => parentFolder(folder.get()) === null))
    .onClick(() => {
      const parent = parentFolder(folder.get());
      if (parent) folderView.navigate(parent);
    });
  const folderHost = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .onKeyStroke((sample) => {
      if (sample.kind !== "down" || sample.composing) return;
      const handled = folderView.handleArrowKey({
        key: sample.key,
        shiftKey: sample.shift,
        ctrlKey: sample.ctrl,
        altKey: sample.alt,
        metaKey: sample.meta,
      });
      return handled ? ({ type: "consume" } as const) : undefined;
    });
  folderView.mountInto(folderHost);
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
        .children([up, new Label().ellipsis().color(fg(0.8)).bindText(folder)]),
      folderHost,
      new Label()
        .h(40)
        .lineHeight(1.25)
        .color(fg(0.8))
        .text("Double-click a folder to open it, a project to load it."),
    ]);

  // ── Recent: the document window's recents ─────────────────────────────
  const recentId = computed(() => {
    const c = choices.recent.get();
    return c?.kind === "file" ? c.path : null;
  });
  const recentList = new SelectList<string>(
    signal(
      opts.recents.map((row) => ({
        id: row.path,
        label: `${row.name}   —   ${row.folder}`,
        leading: new Icon("wrench").w(16).h(16),
      })),
    ),
    recentId,
    {
      onChange: (path) => choices.recent.set({ kind: "file", path }),
      onDblClick: () => opts.onOpen(),
      empty: "No recent projects yet. Saved projects appear here.",
    },
  )
    .grow()
    .minH(0)
    .scrollY();
  const recentPane = new Box().flexCol().grow().minH(0).child(recentList);

  // ── Tabs, and the startup checkbox under them ─────────────────────────
  // Connected tabs: the panes' frame is the only border around each tab's
  // content, so the grids and lists inside it carry none of their own.
  const tabs = new TabbedPane<NewProjectTab>(NEW_PROJECT_TABS, tab)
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
          : folderHost;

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
      folderView.destroy();
    },
  };
}
