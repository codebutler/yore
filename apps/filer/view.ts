// Filer view — toolbar, places sidebar, folder body host, find bar, and
// status bar composed as one semantic toolkit tree. Shared folder and path
// widgets are replaced through the two public Box hosts as navigation changes.

import {
  Tree,
  StatusToggle,
  Toolbar,
  Box,
  Button,
  Icon,
  SearchField,
  StatusBar,
  SplitView,
  buttonColor as bgButton,
  accentColor,
  foregroundColor as fg,
  type TreeNode,
  Style,
  Text,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { signal, type Signal } from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { TreeNodeData } from "./store.ts";
import type { FolderViewMode } from "../../shell/file-manager/folder-view.ts";

// Type-only: erased at runtime, so view.test.ts stays free of folder-view's
// VFS imports.
export type FilerViewMode = FolderViewMode;

export interface FilerViewHandle {
  root: Window;
  pathBarBox: Box;
  bodyHost: Box;
  tree: Tree;
  viewMode: Signal<FilerViewMode>;
  sidebarVisible: Signal<boolean>;
  findVisible: Signal<boolean>;
  findQuery: Signal<string>;
  findCountText: Signal<string>;
  findScopeText: Signal<string>;
  statusText: Signal<string>;
  findButton: Button;
  findField: SearchField;
}

interface FilerViewOptions {
  treeRoots: () => TreeNodeData[];
  treeExpanded: () => Set<string>;
  onTreeSelect: (path: string) => void;
  onTreeToggle: (path: string, expand: boolean) => void;
  onTreeContext: (id: string, x: number, y: number) => void;
  initialPath: string;
}

function toTreeNode(n: TreeNodeData): TreeNode {
  return {
    id: n.id,
    label: n.label,
    icon: n.icon,
    children: n.children ? n.children.map(toTreeNode) : undefined,
  };
}

function filerView(window: Window, opts: FilerViewOptions): FilerViewHandle {
  const viewMode = signal<FilerViewMode>("icons");
  const sidebarVisible = signal(true);
  const findVisible = signal(false);
  const findQuery = signal("");
  const findCountText = signal("");
  const findScopeText = signal("");
  const statusText = signal("");

  const tree = new Tree()
    .grow()
    .minH(0)
    .value(opts.initialPath)
    .onSelect((id) => opts.onTreeSelect(id))
    .onToggle((id, expanded) => opts.onTreeToggle(id, expanded))
    .onContext((d) => {
      if (d.kind !== "root" && d.id) opts.onTreeContext(d.id, d.x, d.y);
    });
  // The sidebar wrapper owns width and tint only. The tree itself runs flush
  // from the toolbar divider to the status bar, so its scrollbar and rows do
  // not start or stop inside an artificial padded gutter.
  const treeBox = new Box()
    .flexCol()
    .flex("0 0 168px")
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
    .onChange((value) => viewMode.set(value));

  // Find toggle — matches .yore-filer-find-btn (bordered command-button
  // density, not the chromeless view-toggle segments).
  const findButton = new Button()
    .inlineFlex()
    .justify("center")
    .flexNone()
    .minW(0)
    .padX(6)
    .padY(1)
    .border(accentColor(0.3))
    .background(bgButton())
    .foreground(fg())
    .hover(new Style().foreground(fg(0.85)))
    .tooltip("Find (Ctrl/⌘+F)")
    .ariaLabel("Find")
    .child(new Icon("search").w(15).h(15))
    .onClick(() => findVisible.set(!findVisible.get()));

  const pathBarBox = new Box().grow().minW(0);

  // The standard yore-toolbar band (gap/padding/border/tint come from the
  // widget). items("stretch") is a deliberate override of the toolbar's
  // centered default — the path bar and mode toggle fill the row height
  // (the classic .yore-filer-toolbar was a stretch row).
  const toolbar = new Toolbar()
    .items("stretch")
    .child(pathBarBox)
    .child(modeToggle)
    .child(findButton);

  // .yore-filer-find-scope / .yore-filer-find-count.
  const findScope = new Text()
    .size(14)
    .italic()
    .foreground(fg(0.6))
    .flexNone()
    .nowrap()
    .bindText(findScopeText);
  const findCount = new Text()
    .size(14)
    .foreground(fg(0.6))
    .tabularNums()
    .flexNone()
    .nowrap()
    .bindText(findCountText);
  const findField = new SearchField({ placeholder: "Find" })
    .bindValue(findQuery)
    .onInput((value) => findQuery.set(value))
    .grow();
  // The find band is a standard yore-toolbar strip too (padding/border/tint
  // from the widget), toggled by findVisible.
  const findBar = new Toolbar()
    .bindVisible(findVisible)
    .child(findField)
    .child(findScope)
    .child(findCount);
  findField.onEscape(() => {
    findVisible.set(false);
    findQuery.set("");
  });

  const bodyHostBox = new Box().flexCol().grow().minW(0).minH(0);

  const sidebarToggle = new StatusToggle({
    icon: "sidebar",
    tipOn: "Hide sidebar",
    tipOff: "Show sidebar",
  })
    .bindPressed(sidebarVisible)
    .onToggle((on) => sidebarVisible.set(on));
  const statusLabel = new Text().selectable().bindText(statusText);
  const statusBar = new StatusBar().gap(6).child(sidebarToggle).child(statusLabel);
  const status = new Box().child(statusBar);

  // The toolbar + find bar span the FULL window width, above both the
  // sidebar and the folder view (the classic root.appendChild(toolbar)
  // order — yore-filer-toolbar/yore-filer-find sit above yore-filer-body, which
  // is the only row split between the tree sidebar and the content). Only
  // the sidebar/content row itself is a SplitView; status is full width too.
  const split = new SplitView(treeBox, bodyHostBox, {
    persistKey: "filer.sidebar.w",
    min: 80,
    max: 400,
    persistShown: true,
  });
  sidebarVisible.set(split.storedShown("a") ?? sidebarVisible.get());
  split.bindShowA(sidebarVisible);

  const root = window;
  root.fill().minH(0).child(toolbar).child(findBar).child(split).child(status);

  // Reflect the tree store's initial data + expansion into the widget;
  // filer-window.ts calls `refreshTreeWidget` again on every store change.
  tree.nodes(opts.treeRoots().map(toTreeNode)).expanded([...opts.treeExpanded()]);

  return {
    root,
    pathBarBox,
    bodyHost: bodyHostBox,
    tree,
    viewMode,
    sidebarVisible,
    findVisible,
    findQuery,
    findCountText,
    findScopeText,
    statusText,
    findButton,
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
