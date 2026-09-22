// Wrench IDE body — the toolkit tree for ONE designer window: an icon toolbar
// (no menubar — the window's titlebar document menu is Wrench's only menu), a
// DockLayout with the Toolbox (left) and Properties (right) panels
// around a DocumentTabs center holding the `Form1 [Design]` tab (a
// DesignSurface hosting REAL retained control widgets under its capture
// layer), and a status bar reading out the selection's name + geometry.
// UI-only: every gesture and grid edit is a value event the store commits to
// form-model; file lifecycle lives in index.ts.

import {
  Box,
  DesignSurface,
  DockLayout,
  DocumentTabs,
  Icon,
  Label,
  ListRow,
  PropertyGrid,
  Segmented,
  Select,
  Spacer,
  SplitView,
  StatusBar,
  Toolbar,
  ToolButton,
  ToolbarSeparator,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  computed,
  effect,
  signal,
  untrack,
  buttonColor as bgButton,
  foregroundColor as fg,
  hexColor,
  rgbColor,
  windowColor as bgWindow,
  type DocumentTab,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { GRID, controlById } from "./form-model.ts";
import { wrenchKeyCommand, type WrenchDesignItem, type WrenchStore } from "./store.ts";
import type { PropsView } from "./props.ts";

export interface WrenchViewOpts {
  onHelp: () => void;
  /** A property value was refused (a bad name, a bad colour); show why. */
  onRejected: (message: string) => void;
}

export interface WrenchViewHandle {
  root: Window;
  dock: DockLayout;
  surface: DesignSurface;
  tabs: DocumentTabs;
  grid: PropertyGrid;
  dispose(): void;
}

/** Toolbox left, Properties right, VB6-style; both closable and back from
 *  View. Output arrives with F4. */
const WRENCH_DEFAULT_LAYOUT = dockLayout(
  dockSplit("x", [dockTabs(["toolbox"]), dockCenter(), dockTabs(["properties"])], [170, 1, 260]),
);

function wrenchView(cx: ViewCx, store: WrenchStore, opts: WrenchViewOpts) {
  const window = cx.window;

  // ── Actions (menus, keys and scripting all dispatch these) ───────────────
  cx.action("delete", () => store.deleteSelection());
  cx.action("select-all", () => store.selectAll());
  cx.action("pointer", () => store.pointerTool());
  cx.action("undo", () => void store.history.undo());
  cx.action("redo", () => void store.history.redo());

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

  // ── Properties: object selector, view toggle, grid, description strip ─────
  const objectSelect = new Select()
    .bindOptions(store.objects)
    .bindValue(store.selectedObject)
    .onChange((value) => store.selectObject(value))
    .flexNone()
    .marginX(6)
    .mT(6);
  const viewToggle = new Segmented<PropsView>(
    [
      { value: "alphabetic", label: "Alphabetic" },
      { value: "categorized", label: "Categorized" },
    ],
    store.propsView,
  )
    .flexNone()
    .marginX(6)
    .marginY(6);
  const grid = new PropertyGrid()
    .bindSections(store.sections)
    .bindValues(store.values)
    .bindMixed(store.mixed)
    .bindSelectedKey(store.propertyKey)
    .onEdit((edit) => {
      const message = store.editProperty(edit);
      if (message) opts.onRejected(message);
    });
  grid.own(
    effect(() => {
      const epoch = store.editorEpoch.get();
      untrack(() => {
        if (epoch > 0) grid.abandonDraft();
      });
    }),
  );
  const gridScroll = new Box().flexCol().grow().minH(0).scrollY().child(grid);
  const descriptionTitle = new Label()
    .weight(700)
    .size(13)
    .bindText(computed(() => store.propertySpec.get()?.label ?? ""));
  const descriptionBody = new Label()
    .size(12)
    .color(fg(0.75))
    .lineHeight(1.3)
    .bindText(computed(() => store.propertySpec.get()?.description ?? ""));
  const description = new Box()
    .flexCol()
    .gap(2)
    .padX(8)
    .padY(6)
    .minH(0)
    .overflow("auto")
    .bg(bgButton())
    .ariaLabel("Property description")
    .children([descriptionTitle, descriptionBody]);
  const propertiesSplit = new SplitView(gridScroll, description, {
    axis: "y",
    mode: "px",
    fixedPane: "b",
    defaultPx: 72,
    min: 40,
    max: 200,
    persistKey: "wrench.properties.description",
  });
  const properties = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Properties")
    .children([objectSelect, viewToggle, propertiesSplit]);

  // ── Designer: DesignSurface over real, inert control widgets ──────────────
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
      // Push live prop edits (the Properties window) into the retained widget.
      effect(() => {
        const control = controlById(store.doc.get(), item.id);
        if (!control) return;
        for (const [key, value] of Object.entries(control.props)) instance.set(key, value);
      });
      return instance.widget;
    })
    .onChange((change) => store.applyChange(change));

  // The form: a window-colored artboard (or the form's own BackColor) on a
  // padded, dimmed stage (top-left, like VB6's MDI client), scrollable when
  // the form outgrows the tab.
  const formFrame = new Box()
    .relative()
    .shrink(0)
    .border(fg(0.3))
    .shadow(rgbColor(0, 0, 0, 0.2), 0, 4, 12)
    .child(surface);
  effect(() => {
    const color = store.doc.get().form.backColor;
    // A file can carry a colour hexColor refuses. Paint the theme instead of
    // throwing out of this effect, which would leave the artboard blank.
    formFrame.bg(color && HEX_COLOR.test(color) ? hexColor(color) : bgWindow());
  });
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

  // ── Center: the document well (one tab in F1/F2; [Code] arrives with F4) ──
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
    .panel({
      id: "properties",
      title: "Properties",
      icon: "settings-cog",
      minWidth: 200,
      content: () => properties,
    })
    .center(tabs)
    .grow()
    .minW(0)
    .minH(0);

  // ── Toolbar — direct buttons, no dropdowns. Document verbs (New, Open,
  // Save As, Revert…) live in the titlebar's document menu. ────────────────
  const tool = (icon: string, tip: string, run: () => void) =>
    new ToolButton().icon(icon).tooltip(tip).ariaLabel(tip).onClick(run);
  const toolbar = new Toolbar()
    .flexNone()
    .children([
      tool("undo", "Undo", () => cx.dispatch("undo")).bindDisabled(
        computed(() => (store.doc.get(), !store.history.canUndo())),
      ),
      tool("redo", "Redo", () => cx.dispatch("redo")).bindDisabled(
        computed(() => (store.doc.get(), !store.history.canRedo())),
      ),
      new ToolbarSeparator(),
      tool("delete", "Delete", () => cx.dispatch("delete")).bindDisabled(
        computed(() => store.selected.get().length === 0),
      ),
      new ToolbarSeparator(),
      tool("toolcase", "Toolbox", () => dock.toggle("toolbox")).bindActive(
        dock.isVisible("toolbox"),
      ),
      tool("settings-cog", "Properties", () => dock.toggle("properties")).bindActive(
        dock.isVisible("properties"),
      ),
      new ToolbarSeparator(),
      tool("book", "Wrench Help", opts.onHelp),
    ]);

  // ── Keys: one window handler over a pure mapper (typing wins) ─────────────
  window.onKey((event) => {
    const command = wrenchKeyCommand(event);
    if (!command) return;
    if (command.type === "type") {
      if (!store.selected.get().length && store.selectedObject.get() !== "") return;
      const key = store.typeToEditKey();
      if (!key) return;
      // The Properties panel may be closed or behind another tab.
      dock.show("properties").activatePanel("properties");
      if (!grid.focusRow(key, command.text)) return;
      event.preventDefault();
      return true;
    }
    if (!cx.dispatch(command.type)) return;
    event.preventDefault();
    return true;
  });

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
  const root = window.children([toolbar, dock, statusbar]);
  return { root, dock, surface, tabs, grid };
}

export function buildWrenchView(
  window: Window,
  store: WrenchStore,
  opts: WrenchViewOpts,
): WrenchViewHandle {
  return mountView(window, (cx) => wrenchView(cx, store, opts));
}
