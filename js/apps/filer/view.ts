// Filer view — the outer chrome (toolbar / places sidebar / find bar /
// status bar), built on the toolkit. The actual folder listing (icon grid
// OR list table — marquee select, drag/drop to desktop, inline rename,
// context menus) stays the shared `js/folder-view.js` module: it's
// genuinely DOM-bound machinery shared with the file picker, so dom-host.js
// adopts its element into `bodyMount` via the `hostEl` escape hatch rather
// than reimplementing marquee/DnD/rename on top of a toolkit primitive.
// Same for the breadcrumb/typed-path bar (`js/path-bar.js`, adopted into
// `pathBarMount`). The places sidebar IS toolkit-native (the `Tree`
// widget, driven by store.ts's TreeStoreController) and the find bar IS
// toolkit-native (`SearchField`, driven by store.ts's `walkFind`).

import {
  Window,
  Box,
  Label,
  Button,
  GhostButton,
  Tree,
  SplitView,
  SearchField,
  StatusToggle,
  StatusBar,
  Toolbar,
  Icon,
  signal,
  computed,
  accent,
  fg,
  type Signal,
  type WindowChrome,
  type TreeNode,
} from "../../../sdk/gui/toolkit.ts";
import type { TreeNodeData } from "./store.ts";

export type FilerViewMode = "icons" | "list";

export interface FilerViewHandle {
  root: Window;
  /** Opaque host elements (see `Widget.hostEl`) — dom-host.js appends the
   *  real path-bar.js / folder-view.js elements into these on build. Never
   *  read/cast in .ts app code — pass straight through to dom-host.js. */
  pathBarHost: unknown;
  bodyHost: unknown;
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

function toTreeNode(n: TreeNodeData): TreeNode {
  return {
    id: n.id,
    label: n.label,
    icon: n.icon,
    children: n.children ? n.children.map(toTreeNode) : undefined,
  };
}

export function buildFilerView(
  chrome: WindowChrome,
  opts: {
    treeRoots: () => TreeNodeData[];
    treeExpanded: () => Set<string>;
    onTreeSelect: (path: string) => void;
    onTreeToggle: (path: string, expand: boolean) => void;
    onTreeContext: (id: string, x: number, y: number) => void;
    initialPath: string;
  },
): FilerViewHandle {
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
      if (d.kind !== "empty" && d.id) opts.onTreeContext(d.id, d.x, d.y);
    });
  // Matches the classic cb-filer-sidebar / cb-tree.cb-filer-tree rules
  // (css/filer/style.css, now retired): 168px default width (overridden
  // once a persisted "cb-splitter.filer.sidebar.w" value exists — a prior
  // resize), accent(.03) tint background, 4px vertical padding.
  const treeBox = new Box()
    .flexCol()
    .flex("0 0 168px")
    .minH(0)
    .minW(0)
    .bg(accent(0.03))
    .padY(4)
    .child(tree);

  // View-mode toggle — the classic .cb-view-toggle segmented pair: a
  // bordered/tinted outer frame, 28px-wide flat buttons with a divider
  // between them, accent(.22) wash on the active segment.
  function modeBtn(mode: FilerViewMode, icon: string, label: string): Button {
    return new GhostButton()
      .inlineFlex()
      .justify("center")
      .minW(0)
      .w(28)
      .p(0)
      .rounded(0)
      .border("transparent")
      .color(fg())
      .hover((b) => b.bg(accent(0.12)))
      .tooltip(label)
      .attr("aria-label", label)
      .selected(
        computed(() => viewMode.get() === mode),
        (b) => b.bg(accent(0.22)).color(accent()),
      )
      .child(new Icon(icon).w(16).h(16))
      .onClick(() => viewMode.set(mode));
  }
  const listModeBtn = modeBtn("list", "bulletlist", "List view");
  const iconModeBtn = modeBtn("icons", "grid-2x2", "Icon view").borderLeft(accent(0.35));
  const modeToggle = new Box()
    .flexRow()
    .flexNone()
    .border(accent(0.35))
    .bg(accent(0.06))
    .child(listModeBtn)
    .child(iconModeBtn);

  // Find toggle — matches .cb-filer-find-btn (bordered command-button
  // density, not the chromeless view-toggle segments).
  const findButton = new Button()
    .inlineFlex()
    .justify("center")
    .flexNone()
    .minW(0)
    .padX(6)
    .padY(1)
    .border(accent(0.3))
    .bg("var(--bg-button)")
    .color(fg())
    .hover((b) => b.color(fg(0.85)))
    .tooltip("Find (Ctrl/⌘+F)")
    .attr("aria-label", "Find")
    .child(new Icon("search").w(15).h(15))
    .onClick(() => findVisible.set(!findVisible.get()));

  const pathBarHostBox = new Box().grow().minW(0);
  let pathBarHost: unknown = null;
  pathBarHostBox.hostEl((el) => {
    pathBarHost = el;
  });

  // The standard cb-toolbar band (gap/padding/border/tint come from the
  // widget). items("stretch") is a deliberate override of the toolbar's
  // centered default — the path bar and mode toggle fill the row height
  // (the classic .cb-filer-toolbar was a stretch row).
  const toolbar = new Toolbar()
    .items("stretch")
    .child(pathBarHostBox)
    .child(modeToggle)
    .child(findButton);

  // .cb-filer-find-scope / .cb-filer-find-count.
  const findScope = new Label()
    .size(14)
    .italic()
    .color(fg(0.6))
    .flexNone()
    .nowrap()
    .bindText(findScopeText);
  const findCount = new Label()
    .size(14)
    .color(fg(0.6))
    .tabularNums()
    .flexNone()
    .nowrap()
    .bindText(findCountText);
  const findField = new SearchField(findQuery, { placeholder: "Find" }).grow();
  // The find band is a standard cb-toolbar strip too (padding/border/tint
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
  let bodyHost: unknown = null;
  bodyHostBox.hostEl((el) => {
    bodyHost = el;
  });

  const sidebarToggle = new StatusToggle(sidebarVisible, {
    icon: "sidebar",
    tipOn: "Hide sidebar",
    tipOff: "Show sidebar",
  });
  const statusLabel = new Label().cls("cb-selectable").bindText(statusText);
  const status = new StatusBar().gap(6).child(sidebarToggle).child(statusLabel);

  // The toolbar + find bar span the FULL window width, above both the
  // sidebar and the folder view (the classic root.appendChild(toolbar)
  // order — cb-filer-toolbar/cb-filer-find sit above cb-filer-body, which
  // is the only row split between the tree sidebar and the content). Only
  // the sidebar/content row itself is a SplitView; status is full width too.
  const split = new SplitView(treeBox, bodyHostBox, {
    persistKey: "filer.sidebar.w",
    min: 80,
    max: 400,
  })
    .grow()
    .minH(0);
  split.bindShowA(sidebarVisible);

  const root = new Window(chrome)
    .fill()
    .minH(0)
    .child(toolbar)
    .child(findBar)
    .child(split)
    .child(status);

  // Reflect the tree store's initial data + expansion into the widget;
  // dom-host.js calls `refreshTreeWidget` again on every store change.
  tree.nodes(opts.treeRoots().map(toTreeNode)).expanded(opts.treeExpanded());

  return {
    root,
    pathBarHost,
    bodyHost,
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

// Re-exported so dom-host.js can call it after every tree store change
// without reaching into the handle's closures.
export function refreshTreeWidget(
  tree: Tree,
  roots: TreeNodeData[],
  expanded: Set<string>,
  currentPath: string,
): void {
  tree.nodes(roots.map(toTreeNode)).expanded(expanded).value(currentPath);
}
