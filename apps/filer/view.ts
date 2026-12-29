// Filer view — toolbar, Places / Find / Preview dock panels, folder body
// host, and status bar composed as one semantic toolkit tree. Shared folder and path
// widgets are replaced through the two public Box hosts as navigation changes.

import { hiddenFilesShown, showHiddenFiles } from "../../sdk/system/files/hidden.ts";
import {
  Tree,
  Box,
  Checkbox,
  Command,
  ToolbarItem,
  SearchField,
  StatusBar,
  Spacer,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentTearOffRequest,
  accentColor,
  foregroundColor as fg,
  type TreeNode,
  Text,
  Segmented,
  Slider,
  ListView,
  Icon,
  run,
} from "../../sdk/gui/toolkit.ts";
import {
  computed,
  effect,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  ICON_SIZES,
  iconSizeStep,
  loadIconSize,
  saveIconSize,
  type TreeNodeData,
} from "./store.ts";
import type { FolderViewMode } from "../../shell/file-manager/folder-view.ts";
import type { GlyphSpec } from "../../sdk/system/icons.ts";

// Type-only: erased at runtime, so view.test.ts stays free of folder-view's
// VFS imports.
export type FilerViewMode = FolderViewMode;

/** One match in the Find panel's list. */
export interface FilerFindItem {
  /** The match's path. */
  readonly id: string;
  readonly name: string;
  /** Where in `name` the query matched, as [start, end), or null. */
  readonly match: readonly [number, number] | null;
  /** The folder the match is in, as the row's second line. */
  readonly location: string;
  /** What is in the file around the words, or "". */
  readonly around: string;
  readonly glyph: GlyphSpec | null;
}

export interface FilerViewHandle {
  root: Window;
  pathFieldBox: Box;
  tree: Tree;
  dock: DockLayout;
  documents: DocumentLayout<FilerDocumentTab>;
  viewMode: Signal<FilerViewMode>;
  /** The icon view's picture size, in pixels. */
  iconSize: Signal<number>;
  /** Whether the Find panel is open (docked, floating or auto-hidden). */
  findVisible: ReadSignal<boolean>;
  findQuery: Signal<string>;
  /** The current tab's matches, listed in the panel. */
  findItems: Signal<readonly FilerFindItem[]>;
  /** The match the tab last revealed (its path). */
  findSelected: Signal<string | null>;
  /** The line over the matches: how many, and where they were looked for. */
  findStatusText: Signal<string>;
  /** What the panel says in place of matches (no query yet). */
  findHintText: Signal<string>;
  /** What Find has yet to look into, or "". */
  findNoteText: Signal<string>;
  statusText: Signal<string>;
  findField: SearchField;
}

export interface FilerDocumentTab {
  readonly id: string;
  readonly title: ReadSignal<string>;
  readonly icon: ReadSignal<string>;
  readonly pane: Box;
}

interface FilerViewOptions {
  treeRoots: () => TreeNodeData[];
  treeExpanded: () => Set<string>;
  onTreeSelect: (path: string) => void;
  onTreeToggle: (path: string, expand: boolean) => void;
  onTreeContext: (id: string, x: number, y: number) => void;
  initialPath: string;
  tabs: ReadSignal<readonly FilerDocumentTab[]>;
  activeTab: Signal<string | null>;
  onNewTab: () => unknown;
  onCloseTab: (id: string) => void;
  onAdoptTab: (request: DocumentAdoptRequest) => void;
  windowHost: (request: DocumentTearOffRequest) => void;
  preview: Box;
  /** Navigate the current tab's history; the Back, Forward and Up commands. */
  onBack: () => unknown;
  onForward: () => unknown;
  onUp: () => unknown;
  /** Which of back, forward and up the current tab can do right now. */
  navState: ReadSignal<{ back: boolean; forward: boolean; up: boolean }>;
  /** Whether one file is selected whose name may be changed, and its edit. */
  canRename: ReadSignal<boolean>;
  onRename: () => void;
  /** Asks for a file server and goes to its folder; not there where none can
   *  be connected. */
  onConnectServer?: () => void;
  /** A match was picked in the Find panel: show it in its folder. */
  onFindReveal: (path: string) => void;
  /** A match was double-clicked: open it. */
  onFindOpen: (path: string) => void;
  /** Whether Find looks inside files, too; null where it cannot. */
  lookInside: ReadSignal<boolean> | null;
  /** The user wants it so, or not: whether it is so then. */
  onLookInside: (on: boolean) => Promise<boolean>;
}

function toTreeNode(n: TreeNodeData): TreeNode {
  return {
    id: n.id,
    label: n.label,
    icon: n.icon,
    glyph: n.glyph,
    detail: n.detail,
    children: n.children ? n.children.map(toTreeNode) : undefined,
  };
}

function filerView(window: Window, opts: FilerViewOptions): FilerViewHandle {
  const mobile = isMobile();
  const viewMode = signal<FilerViewMode>("icons");
  const iconSize = signal(loadIconSize());
  const findQuery = signal("");
  const findItems = signal<readonly FilerFindItem[]>([]);
  const findSelected = signal<string | null>(null);
  const findStatusText = signal("");
  const findNoteText = signal("");
  const findHintText = signal("");
  const statusText = signal("");

  const tree = new Tree()
    .grow()
    .minH(0)
    .value(opts.initialPath)
    .onSelect((id) => {
      opts.onTreeSelect(id);
      if (mobile) dock.close("places");
    })
    .onToggle((id, expanded) => {
      opts.onTreeToggle(id, expanded);
    })
    .onContext((d) => {
      if (d.kind !== "root" && d.id) opts.onTreeContext(d.id, d.x, d.y);
    });
  // The Places tree is a dock panel; its content stays alive when the panel
  // floats, auto-hides, or moves to another edge.
  const treeBox = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .minW(0)
    .background(accentColor(0.03))
    .child(tree);

  // View-mode toggle — the shared Segmented icons toggle (shell-migration epic
  // #420, picker-family PR-A4: promoted off this hand-rolled recipe once
  // the file picker became a second consumer).
  const modeToggle = new Segmented<FilerViewMode>(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
      { value: "columns", icon: "view-columns", label: "Column view" },
    ],
    { variant: "icons" },
  )
    .bindValue(viewMode)
    .onChange((value) => {
      viewMode.set(value);
    });

  const pathFieldBox = new Box().grow().minW(0);

  // ── commands ──
  // Back, Forward and Up are toolbar buttons beside the path field. Alt+arrow is not used: Alt chords pass through text fields, where
  // Alt+Left/Right move by word (the Path field, the find field).
  const nav = opts.navState;
  window.addCommand(
    new Command("filer.back", "Back")
      .icon("arrow-left")
      .group("Navigate")
      .shortcut("mod+[")
      .bindEnabled(computed(() => nav.get().back))
      .onRun(() => opts.onBack()),
  );
  window.addCommand(
    new Command("filer.forward", "Forward")
      .icon("arrow-right")
      .group("Navigate")
      .shortcut("mod+]")
      .bindEnabled(computed(() => nav.get().forward))
      .onRun(() => opts.onForward()),
  );
  window.addCommand(
    new Command("filer.up", "Enclosing Folder")
      .icon("arrow-up")
      .group("Navigate")
      .shortcut("mod+arrowup")
      .bindEnabled(computed(() => nav.get().up))
      .onRun(() => opts.onUp()),
  );
  // With nothing to rename the key is the desktop's: Run.
  window.addCommand(
    new Command("filer.rename", "Rename")
      .group("Edit")
      .shortcut("f2")
      .bindEnabled(opts.canRename)
      .onRun(opts.onRename),
  );
  const findCommand = new Command("filer.find", "Find…")
    .icon("search")
    .group("Edit")
    .shortcut("mod+f")
    // Find opens the Find panel (or slides it out) and focuses its field;
    // it never closes the panel, so ⌘F never ends a search in progress.
    // The panel's own View command (`view.panel.find`) toggles it.
    .onRun(() => {
      dock.show("find");
      findField.focus();
    });
  window.addCommand(findCommand);

  const newTab = new Command("filer.new-tab", "New Tab")
    .icon("plus")
    .group("Tabs")
    .shortcut("mod+t")
    .onRun(() => opts.onNewTab());
  window.addCommand(newTab);
  window.addCommand(
    new Command("filer.close-tab", "Close Tab")
      .group("Tabs")
      .shortcut("mod+w")
      .bindEnabled(computed(() => opts.activeTab.get() !== null))
      .onRun(() => {
        const id = opts.activeTab.get();
        if (id) opts.onCloseTab(id);
      }),
  );
  // The tab order is the focused group's, which the layout owns.
  const stepTab = (delta: number) => () => {
    const ids = documents.focusedTabs();
    const index = ids.indexOf(opts.activeTab.get() ?? "");
    if (ids.length > 1 && index >= 0) {
      const next = ids[(index + delta + ids.length) % ids.length];
      if (next === undefined) throw new Error("Filer tab cycle has no next tab");
      opts.activeTab.set(next);
    }
  };
  window.addCommand(
    new Command("filer.next-tab", "Next Tab").group("Tabs").shortcut("ctrl+tab").onRun(stepTab(1)),
  );
  window.addCommand(
    new Command("filer.previous-tab", "Previous Tab")
      .group("Tabs")
      .shortcut("ctrl+shift+tab")
      .onRun(stepTab(-1)),
  );
  if (opts.onConnectServer)
    window.addCommand(
      new Command("filer.connect-server", "Connect to File Server…")
        .icon("server")
        .group("Navigate")
        .onRun(opts.onConnectServer),
    );
  const viewCommands: Array<[FilerViewMode, string, string]> = [
    ["list", "as List", "bulletlist"],
    ["icons", "as Icons", "grid-2x2"],
    ["columns", "as Columns", "view-columns"],
  ];
  for (const [mode, label, icon] of viewCommands)
    window.addCommand(
      new Command(`filer.view-${mode}`, label)
        .icon(icon)
        .group("View")
        .indicator("radio")
        .bindChecked(computed(() => viewMode.get() === mode))
        .onRun(() => {
          viewMode.set(mode);
        }),
    );
  window.addCommand(
    new Command("filer.show-hidden", "Show Hidden Files")
      .icon("eye")
      .group("View")
      .shortcut("mod+shift+.")
      .bindChecked(hiddenFilesShown())
      .onRun(() => {
        showHiddenFiles(!untrack(() => hiddenFilesShown().get()));
      }),
  );
  window.titleCommands([]);

  // Back/Forward/Up and Find are commands; the path field and the view
  // switch are toolbar items. The path field fills the row.
  window.addToolbarItem(new ToolbarItem("filer.path", "Path").icon("folder").content(pathFieldBox));
  window.addToolbarItem(new ToolbarItem("filer.view", "View").icon("grid-2x2").content(modeToggle));
  window.toolbar(
    ["filer.back", "filer.forward", "filer.up", "filer.path", "filer.view", "filer.find"],
    { id: "main" },
  );

  // The Find panel: the query field as the panel's top row, edge to edge,
  // then a line saying how many matches and where they were looked for,
  // then the matches, one line each. A match is a place to go: picking one
  // shows it in its folder in the current tab, which keeps showing folders
  // the whole time. The panel's header carries the magnifier, as every
  // panel's carries its icon, so the field shows none of its own.
  const findField = new SearchField({ placeholder: "Find by name", magnifier: false })
    .bindValue(findQuery)
    .onInput((value) => {
      findQuery.set(value);
    })
    .flexNone()
    .borderBottom(accentColor(0.15));
  const findStatus = new Text()
    .flexNone()
    .padX(10)
    .padY(4)
    .size(13)
    .foreground(fg(0.6))
    .tabularNums()
    .nowrap()
    .ellipsis()
    .borderBottom(accentColor(0.4))
    .bindText(findStatusText)
    .bindVisible(computed(() => findStatusText.get() !== ""));
  // While not every file was read, on lines of its own: it is a sentence.
  const insideNote = new Text()
    .flexNone()
    .padX(10)
    .padY(4)
    .size(13)
    .foreground(fg(0.6))
    .borderBottom(accentColor(0.15))
    .bindText(findNoteText)
    .bindVisible(computed(() => findNoteText.get() !== ""));
  const { lookInside } = opts;
  const insideCheck = new Checkbox("Look inside files, too")
    .checked(lookInside?.get() ?? false)
    .onChange((on) => {
      void opts.onLookInside(on).then((is) => insideCheck.checked(is));
    });
  if (lookInside) effect(() => insideCheck.checked(lookInside.get()));
  const insideRow = new Box()
    .flexNone()
    .padX(10)
    .padY(4)
    .borderBottom(accentColor(0.15))
    .visible(lookInside !== null)
    .child(insideCheck);
  const findList = new ListView<string>()
    .noBorder()
    .bindValue(findSelected)
    .onChange((path) => {
      if (typeof path !== "string") return;
      opts.onFindReveal(path);
    })
    .onItemDoubleClick((path) => {
      if (typeof path !== "string") return;
      opts.onFindOpen(path);
    })
    .onRowNeeded(({ index, row }) => {
      const item = findItems.get()[index];
      if (!item) return;
      const [from, to] = item.match ?? [0, 0];
      row
        .padY(3)
        .leading(new Icon(item.glyph, { box: 14, icon: 14, inside: 14 }).flexNone())
        .nowrap();
      const name = new Text(
        item.name.slice(0, from),
        run(item.name.slice(from, to)).bold(),
        item.name.slice(to),
      )
        .style("inline")
        .grow()
        .minW(0)
        .nowrap()
        .ellipsis();
      const where = new Text(item.location)
        .style("inline")
        .size(13)
        .foreground(fg(0.5))
        .maxW("50%")
        .nowrap()
        .ellipsis();
      if (!item.around) {
        row.child(name).trailing(where);
        return;
      }
      // What is in it goes under both, over the row's width.
      row.child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .child(new Box().flexRow().gap(8).minW(0).child(name).child(where))
          .child(
            new Text(item.around)
              .size(13)
              .foreground(fg(0.6))
              .nowrap()
              .ellipsis()
              .tooltip(item.around),
          ),
      );
    })
    .bindRows(
      computed(() =>
        findItems.get().map((item) => ({
          id: item.id,
          label: item.name,
          detail: item.around ? `${item.location} · ${item.around}` : item.location,
          marks: item.match ? [item.match[0], item.match[1]] : undefined,
        })),
      ),
    )
    .bindEmpty(findHintText)
    .grow()
    .minH(0);
  const findBox = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .minW(0)
    .background(accentColor(0.03))
    .child(findField)
    .child(insideRow)
    .child(findStatus)
    .child(insideNote)
    .child(findList);
  // Escape in the field closes the panel and ends the search.
  findField.onEscape(() => {
    dock.close("find");
    findQuery.set("");
  });

  const documents = new DocumentLayout<FilerDocumentTab>({ key: "filer" })
    .bindTabs(opts.tabs)
    .bindActiveTab(opts.activeTab)
    .onClose(opts.onCloseTab)
    .onAdopt(opts.onAdoptTab)
    .onTearOff(opts.windowHost)
    .trailing(newTab.toolButton())
    .grow()
    .minW(0)
    .minH(0);
  documents.onPaneNeeded((id) => {
    const tab = opts.tabs.get().find((t) => t.id === id);
    if (tab) documents.paneContent(id, tab.pane);
  });

  const baseDockLayout = closePanel(
    dockLayout(
      dockSplit(
        "x",
        [dockTabs(["places", "find"]), dockCenter(), dockTabs(["preview"])],
        [190, 1, 210],
      ),
    ),
    "find",
  );
  const defaultLayout = mobile
    ? closePanel(closePanel(baseDockLayout, "places"), "preview")
    : baseDockLayout;

  const dock = new DockLayout({
    persistKey: mobile ? "filer.dock.mobile" : "filer.dock",
    // Find is a tab beside Places that starts closed: Find or its View
    // command opens it there. On mobile, Places and Preview also start closed
    // so Filer opens straight to a full-width folder view.
    defaultLayout,
  })
    .panel({ id: "places", title: "Places", icon: "folder", minWidth: 140, content: treeBox })
    .panel({ id: "find", title: "Find", icon: "search", minWidth: 140, content: findBox })
    .panel({
      id: "preview",
      title: "Preview",
      icon: "image",
      minWidth: 170,
      content: opts.preview,
    })
    .floating()
    .center(documents)
    .grow()
    .minW(0)
    .minH(0);
  const statusLabel = new Text().selectable().bindText(statusText);
  // Icon size: small glyphs to large thumbnails. Only icon view has one.
  const iconSizeSlider = new Slider({ min: 0, max: ICON_SIZES.length - 1, step: 1 })
    .bindValue(computed(() => iconSizeStep(iconSize.get())))
    .onInput((step) => {
      const px = ICON_SIZES[Math.round(step)] ?? ICON_SIZES[0];
      iconSize.set(px);
      saveIconSize(px);
    })
    .w(96)
    .tooltip("Icon size")
    .ariaLabel("Icon size")
    .bindVisible(computed(() => viewMode.get() === "icons"));
  const statusBar = new StatusBar()
    .gap(6)
    .child(statusLabel)
    .child(new Spacer())
    .child(iconSizeSlider)
    .child(dock.panelsButton());
  const status = new Box().child(statusBar);

  const root = window;
  root.fill().minH(0).child(dock).child(status);

  const findVisible = computed(() => dock.isPanelVisible("find"));

  // Reflect the tree store's initial data + expansion into the widget;
  // filer-window.ts calls `refreshTreeWidget` again on every store change.
  tree.nodes(opts.treeRoots().map(toTreeNode)).expanded([...opts.treeExpanded()]);

  return {
    root,
    pathFieldBox,
    tree,
    dock,
    documents,
    viewMode,
    iconSize,
    findVisible,
    findQuery,
    findItems,
    findSelected,
    findStatusText,
    findNoteText,
    findHintText,
    statusText,
    findField,
  };
}

export function buildFilerView(window: Window, opts: FilerViewOptions) {
  return mountView(window, () => filerView(window, opts));
}

// Re-exported so filer-window.ts can call it after every tree store change
// without reaching into the handle's closures.
export function refreshTreeWidget(
  tree: Tree,
  roots: TreeNodeData[],
  expanded: Set<string>,
  currentPath: string,
): void {
  tree
    .nodes(roots.map(toTreeNode))
    .expanded([...expanded])
    .value(currentPath);
}
