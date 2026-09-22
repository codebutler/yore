// Wrench IDE body — the toolkit tree for ONE designer window: a MenuButton
// menubar, a DockLayout with the Toolbox panel around a DocumentTabs center
// holding the `Form1 [Design]` tab (a DesignSurface hosting REAL retained
// control widgets under its capture layer), and a status bar reading out the
// selection's name + geometry. UI-only: every gesture is a value event the
// store commits to form-model; file lifecycle lives in index.ts.

import {
  Box,
  DesignSurface,
  DockLayout,
  DocumentTabs,
  Icon,
  Label,
  ListRow,
  MenuButton,
  Spacer,
  StatusBar,
  Toolbar,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  computed,
  effect,
  signal,
  foregroundColor as fg,
  rgbColor,
  windowColor as bgWindow,
  type DocumentTab,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import type { MenuItem } from "../../../sdk/gui/menu.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { CONTROL_TYPES, controlType, type ControlInstance } from "./controls/registry.ts";
import { GRID, controlById } from "./form-model.ts";
import type { WrenchDesignItem, WrenchStore } from "./store.ts";

export interface WrenchViewOpts {
  onNewProject: () => void;
  onSave: () => void;
  onClose: () => void;
  onHelp: () => void;
}

export interface WrenchViewHandle {
  root: Window;
  dock: DockLayout;
  surface: DesignSurface;
  tabs: DocumentTabs;
  dispose(): void;
}

/** Toolbox left of the center, VB6-style; the panel is closable and returns
 *  from View ▸ Toolbox. Properties/Output panels arrive with F2/F4. */
const WRENCH_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["toolbox"]), dockCenter()], [170, 1]),
);

function wrenchView(cx: ViewCx, store: WrenchStore, opts: WrenchViewOpts) {
  const window = cx.window;

  // ── Actions + keymap (one table drives menus, keys, scripting) ───────────
  cx.action("delete", () => store.deleteSelection());
  cx.action("select-all", () => store.selectAll());
  cx.action("pointer", () => store.pointerTool());
  cx.bindKeys({
    delete: "delete",
    backspace: "delete",
    escape: "pointer",
    "mod+a": "select-all",
  });

  // ── Menubar — only menus whose items are real today ───────────────────────
  const fileMenu = (): MenuItem[] => [
    { label: "New Project", action: opts.onNewProject },
    { label: "Save Project", action: opts.onSave },
    { separator: true },
    { label: "Close", action: opts.onClose },
  ];
  const editMenu = (): MenuItem[] => [
    { label: "Select All", action: () => cx.dispatch("select-all") },
    { separator: true },
    {
      label: "Delete",
      disabled: store.selected.get().length === 0,
      action: () => cx.dispatch("delete"),
    },
  ];
  const helpMenu = (): MenuItem[] => [{ label: "Wrench Help", action: opts.onHelp }];
  const menubar = new Toolbar()
    .flexNone()
    .children([
      new MenuButton("File").menu(fileMenu),
      new MenuButton("Edit").menu(editMenu),
      new MenuButton("View").menu(() => dock.viewMenuItems()),
      new MenuButton("Help").menu(helpMenu),
    ]);

  // ── Toolbox: pointer + one row per registry entry ─────────────────────────
  const toolRow = (icon: string, text: string, selected: () => boolean, pick: () => void) =>
    new ListRow({
      leading: new Icon(icon).w(16).h(16).flexNone(),
      selected: computed(selected),
      onClick: pick,
    })
      .padY(4)
      .child(new Label(text).size(13).ellipsis());
  const toolbox = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .scrollY()
    .padY(4)
    .ariaLabel("Toolbox")
    .child(
      toolRow(
        "cursor",
        "Pointer",
        () => store.tool.get().kind === "pointer",
        () => store.pointerTool(),
      ),
    )
    .children(
      CONTROL_TYPES.map((kind) =>
        toolRow(
          kind.icon,
          kind.label,
          () => {
            const tool = store.tool.get();
            return tool.kind === "create" && tool.token === kind.type;
          },
          () => store.armCreate(kind.type),
        ),
      ),
    );

  // ── Designer: DesignSurface over real, inert control widgets ──────────────
  const instances = new Map<string, ControlInstance>();
  const surface = new DesignSurface()
    .grid(GRID)
    .showGrid(true)
    .surfaceResizable(true)
    .minItemSize(10)
    .bindSize(store.formSize)
    .bindSelection(store.selection)
    .bindTool(store.tool)
    .bindItems(store.items, (item: WrenchDesignItem) => {
      const kind = controlType(item.control.type);
      const instance = kind.build("design", item.control.props);
      instances.set(item.id, instance);
      // Push live prop edits (F2's Properties pane) into the retained widget.
      effect(() => {
        const control = controlById(store.doc.get(), item.id);
        if (!control) return;
        for (const [key, value] of Object.entries(control.props)) instance.set(key, value);
      });
      instance.widget.own(() => instances.delete(item.id));
      return instance.widget;
    })
    .onChange((change) => store.applyChange(change));

  // The form: a window-colored artboard on a padded, dimmed stage (top-left,
  // like VB6's MDI client), scrollable when the form outgrows the tab.
  const formFrame = new Box()
    .relative()
    .shrink(0)
    .bg(bgWindow())
    .border(fg(0.3))
    .shadow(rgbColor(0, 0, 0, 0.2), 0, 4, 12)
    .child(surface);
  const stage = new Box()
    .grow()
    .minW(0)
    .minH(0)
    .overflow("auto")
    .flexRow()
    .items("start")
    .bg(fg(0.06))
    .p(20)
    .child(formFrame);

  // ── Center: the document well (one tab in F1; [Code] arrives with F4) ─────
  const designTab: DocumentTab = {
    id: "design",
    title: computed(() => `${store.formName.get()} [Design]`),
    icon: "wrench",
    closable: false,
  };
  const tabList = computed<readonly DocumentTab[]>(() => [designTab]);
  const activeTab = signal<string | null>("design");
  const tabs = new DocumentTabs()
    .grow()
    .minH(0)
    .bindTabs(tabList)
    .bindActive(activeTab)
    .pane(() => stage);

  const dock = new DockLayout({ persistKey: "wrench.dock", defaultLayout: WRENCH_DEFAULT_LAYOUT })
    .panel({
      id: "toolbox",
      title: "Toolbox",
      icon: "toolcase",
      minWidth: 120,
      content: () => toolbox,
    })
    .center(tabs)
    .grow()
    .minW(0)
    .minH(0);

  // ── Status bar: the selection readout + the armed tool's hint ─────────────
  const hint = computed(() => {
    const tool = store.tool.get();
    return tool.kind === "create"
      ? `Click or drag on the form to place a ${controlType(tool.token).label}`
      : "";
  });
  const statusbar = new StatusBar()
    .items("center")
    .child(new Label().bindText(store.status).tabularNums().selectable())
    .child(new Spacer())
    .child(new Label().bindText(hint).color(fg(0.6)).ellipsis());

  window.flexCol().fill().bg(bgWindow()).color(fg());
  const root = window.children([menubar, dock, statusbar]);
  return { root, dock, surface, tabs };
}

export function buildWrenchView(
  window: Window,
  store: WrenchStore,
  opts: WrenchViewOpts,
): WrenchViewHandle {
  return mountView(window, (cx) => wrenchView(cx, store, opts));
}
