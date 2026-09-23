// Wrench IDE body — the toolkit tree for ONE designer window: an icon toolbar
// and a Format toolbar (no menubar — the window's titlebar document menu is
// Wrench's only menu), a DockLayout with the Toolbox (left), Properties and
// Color Palette (right) panels around a DocumentTabs center holding the
// `Form1 [Design]` tab (a DesignSurface hosting REAL retained control widgets
// under its capture layer, on an Artboard), and a status bar reading out the
// selection's name + geometry. Format and edit commands come from one table
// (format.ts) whether they are reached from a toolbar, the designer's
// right-click menu, or the document menu.
// UI-only: every gesture and grid edit is a value event the store commits to
// form-model; file lifecycle lives in index.ts.

import {
  Artboard,
  Box,
  DesignSurface,
  DockLayout,
  DocumentTabs,
  Label,
  PropertyGrid,
  Segmented,
  Select,
  Spacer,
  SplitView,
  StatusBar,
  Toolbar,
  ToolButton,
  ToolPalette,
  ToolbarSeparator,
  WindowFramePreview,
  ColorPickerPanel,
  COLOR_PICKER_THEME_TOKENS,
  normalizeColorHex,
  resolveThemeColors,
  closePanel,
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
  windowColor as bgWindow,
  type DesignSize,
  type DocumentTab,
  type ReadSignal,
  type Signal,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  FORMAT_COMMANDS,
  FORMAT_GROUP_LABELS,
  type FormatCommand,
  type FormatGroup,
} from "./format.ts";
import { snapStep, type WrenchSettings } from "./settings.ts";
import { HEX_COLOR } from "./controls/appearance.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { FORM_MIN, GRID, controlById } from "./form-model.ts";
import { formFrameLook } from "./form-chrome.ts";
import { wrenchKeyCommand, type WrenchDesignItem, type WrenchStore } from "./store.ts";
import { specsFor } from "./props.ts";

export interface WrenchViewOpts {
  onHelp: () => void;
  /** A property value was refused (a bad name, a bad colour); show why. */
  onRejected: (message: string) => void;
  /** A Path row's "…": open the file picker; null when cancelled. */
  pickPath: (key: string, current: string) => Promise<string | null>;
  /** Tools ▸ Options (the dialog lives in index.ts). */
  onOptions: () => void;
  /** The IDE-wide Options (grid size, show grid, snap). */
  settings: ReadSignal<WrenchSettings>;
  /** Whether the Format toolbar is shown (persisted by index.ts). */
  formatToolbar: Signal<boolean>;
}

export interface WrenchViewHandle {
  root: Window;
  dock: DockLayout;
  surface: DesignSurface;
  tabs: DocumentTabs;
  grid: PropertyGrid;
  /** The Format submenu — shared by the designer's right-click menu and the
   *  titlebar document menu. */
  formatMenuItems(): MenuItem[];
  dispose(): void;
}

/** Toolbox left, Properties right, VB6-style; all closable and back from
 *  View. The Color Palette starts closed, as VB6's does, and opens under
 *  Properties. Output arrives with F4. */
const WRENCH_DEFAULT_LAYOUT = closePanel(
  dockLayout(
    dockSplit(
      "x",
      [
        dockTabs(["toolbox"]),
        dockCenter(),
        dockSplit("y", [dockTabs(["properties"]), dockTabs(["palette"])], [3, 2]),
      ],
      [124, 1, 260],
    ),
  ),
  "palette",
);

const FORMAT_GROUPS: readonly FormatGroup[] = ["align", "size", "hspace", "vspace", "center"];

function wrenchView(cx: ViewCx, store: WrenchStore, opts: WrenchViewOpts) {
  const window = cx.window;

  // ── Actions (menus, keys and scripting all dispatch these) ───────────────
  cx.action("delete", () => store.deleteSelection());
  cx.action("select-all", () => store.selectAll());
  cx.action("pointer", () => store.pointerTool());
  cx.action("undo", () => void store.history.undo());
  cx.action("redo", () => void store.history.redo());
  cx.action("cut", () => void store.cut());
  cx.action("copy", () => void store.copy());
  cx.action("paste", () => void store.paste());
  cx.action("duplicate", () => void store.duplicate());
  cx.action("bring-front", () => void store.bringToFront());
  cx.action("send-back", () => void store.sendToBack());
  cx.action("options", () => opts.onOptions());
  for (const command of FORMAT_COMMANDS)
    cx.action(`format-${command.id}`, () => void store.format(command.id));

  // ── Toolbox: VB6's 2-up icon grid — the shared ToolPalette (Brush, Burst,
  // Slide). A double-click keeps a control tool armed (the sticky tool). ─────
  const toolValue = computed(() => {
    const tool = store.tool.get();
    return tool.kind === "create" ? tool.token : "pointer";
  });
  const toolbox = new ToolPalette({
    label: "Toolbox",
    groups: [
      [
        { id: "pointer", icon: "cursor", label: "Pointer" },
        ...CONTROL_TYPES.map((kind) => ({ id: kind.type, icon: kind.icon, label: kind.label })),
      ],
    ],
    value: toolValue,
    locked: computed(() => (store.sticky.get() ? toolValue.get() : null)),
    onPick: (id) => (id === "pointer" ? store.pointerTool() : store.armCreate(id)),
    onLock: (id) => {
      if (id !== "pointer") store.lockTool(id);
    },
  })
    .m(6)
    .grow()
    .minH(0);

  // ── Properties: object selector, view toggle, grid, description strip ─────
  const objectSelect = new Select()
    .bindOptions(store.objects)
    .bindValue(store.selectedObject)
    .onChange((value) => store.selectObject(value))
    .flexNone()
    .marginX(6)
    .marginY(6);
  const grid = new PropertyGrid()
    .pickPath((key, current) => opts.pickPath(key, current))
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
    .children([objectSelect, propertiesSplit]);

  // ── Designer: DesignSurface over real, inert control widgets ──────────────
  // While an Artboard handle drags, the form follows it live; the commit is
  // one undo step and a cancel puts the stored size back.
  const resizing = signal<DesignSize | null>(null);
  const formSize = computed(() => resizing.get() ?? store.formSize.get());
  const surface = new DesignSurface()
    .minItemSize(10)
    .bindSize(formSize)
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
  // The form paints the window colour (or its own BackColor).
  effect(() => {
    const color = store.doc.get().form.backColor;
    // A file can carry a colour hexColor refuses. Paint the theme instead of
    // throwing out of this effect, which would leave the artboard blank.
    surface.bg(color && HEX_COLOR.test(color) ? hexColor(color) : bgWindow());
  });

  // The form wears the window frame it will run in — the system's own
  // titlebar, buttons and edges, tracking Caption / BorderStyle / ControlBox /
  // MinButton / MaxButton — as the WinForms designer draws it. Width/Height
  // stay the client area; the frame is drawn around it. A press on its
  // titlebar selects the form.
  const frame = new WindowFramePreview(surface)
    .bindLook(computed(() => formFrameLook(store.doc.get().form)))
    .bindClientSize(formSize)
    .onTitlebarPress(() => store.selectObject(""));

  // The framed form on Brush's sunken client area, a grid cell in from its
  // top-left so the frame never touches the bevel. The right/bottom/corner
  // handles sit on the frame's outer edge and resize the client area. A form
  // paints the window colour, so the backdrop gets a workspace tint.
  const stage = new Artboard()
    .surfaceMargin(GRID)
    .surface(frame)
    .bindSize(formSize)
    .bindSurfaceInsets(frame.insets)
    .onSurfaceResize(({ width, height, phase }) => {
      if (phase === "preview") {
        resizing.set({ width, height });
        return;
      }
      resizing.set(null);
      if (phase === "commit") store.resizeForm(width, height);
    })
    .bg(fg(0.16));
  // Options ▸ grid size / show grid / snap reach both the surface and the
  // form's own resize handles.
  effect(() => {
    const settings = opts.settings.get();
    surface.grid(settings.gridSize).showGrid(settings.showGrid).snap(settings.snapToGrid);
    stage.resizable({ snap: snapStep(settings), min: FORM_MIN });
  });

  // ── Right-click: VB6's designer menu over the same commands ───────────────
  // Popups ride the window's own environment (the owner the menu belongs to).
  const environment = () => window.requireEnvironment();
  surface.onContextMenu((sample) => {
    // A right-click on an unselected control selects it first; on the bare
    // form it leaves the selection alone (Paste lands on the form).
    if (sample.itemId) store.selectOnly(sample.itemId);
    openContextMenu(sample.x, sample.y, designerMenuItems(), environment());
  });

  // ── Color Palette: one docked ColorPickerPanel over the selection's
  // ForeColor or BackColor. The form has no ForeColor, so that choice is
  // offered only when the selection's specs include it. A panel settles after
  // a commit, so it is rebuilt fresh after each pick. A blank value is Theme
  // (the desktop colour that property follows), not black. ───
  type PaletteTarget = "foreColor" | "backColor";
  const paletteTarget = signal<PaletteTarget>("backColor");
  const paletteHost = new Box().flexCol().minH(0);
  const paletteKeys = computed((): readonly PaletteTarget[] => {
    const keys = specsFor(store.doc.get(), store.selection.get())
      .filter(
        (spec) => spec.kind === "color" && (spec.key === "foreColor" || spec.key === "backColor"),
      )
      .map((spec) => spec.key as PaletteTarget);
    return keys.length ? keys : ["backColor"];
  });
  const themeHex = (key: PaletteTarget): string => {
    const token = key === "foreColor" ? "foreground" : "window";
    const colors = resolveThemeColors(environment());
    const index = COLOR_PICKER_THEME_TOKENS.findIndex((entry) => entry.token === token);
    return index >= 0 ? (colors[index] ?? "#000000") : "#000000";
  };
  const currentColor = (): string => {
    const key = paletteTarget.get();
    const value = store.values.get()[key];
    if (typeof value === "string") {
      const hex = normalizeColorHex(value);
      if (hex) return hex;
    }
    return themeHex(key);
  };
  let paletteQueued = false;
  const mountPalette = () => {
    paletteQueued = false;
    const panel = new ColorPickerPanel({
      value: currentColor(),
      environment: environment(),
    }).onChange((change) => {
      const key = paletteTarget.get();
      paletteShown = paletteSignature(key, change.value);
      const message = store.editProperty({
        key,
        value: change.value,
        phase: change.phase,
      });
      if (message) opts.onRejected(message);
      if (change.phase !== "preview") queuePalette();
    });
    paletteHost.replaceChildren([panel]);
  };
  const queuePalette = () => {
    if (paletteQueued) return;
    paletteQueued = true;
    queueMicrotask(mountPalette);
  };
  // The form has no ForeColor. Drop that target before the panel mounts, or
  // a pick would be a no-op and the swatch would snap back.
  effect(() => {
    const keys = paletteKeys.get();
    if (!keys.includes(paletteTarget.get())) paletteTarget.set(keys[0] ?? "backColor");
  });
  // Remount when the committed colour changes from outside (Properties, undo,
  // redo). The panel's own onChange updates this first, so a preview does not
  // rebuild the picker out from under the gesture.
  let paletteShown = "";
  const paletteSignature = (key: PaletteTarget, value: string) =>
    `${store.selectedObject.get()}\0${key}\0${value}`;
  effect(() => {
    const key = paletteTarget.get();
    const raw = store.values.get()[key];
    const value = typeof raw === "string" ? raw : "";
    const next = paletteSignature(key, value);
    if (next === paletteShown) return;
    paletteShown = next;
    queuePalette();
  });
  const paletteChooser = new Box().flexRow().items("center").gap(6);
  const themeButton = new ToolButton()
    .text("Theme")
    .tooltip("Back to the theme colour")
    .onClick(() => {
      store.editProperty({ key: paletteTarget.get(), value: "", phase: "commit" });
      queuePalette();
    });
  effect(() => {
    const options = paletteKeys.get().map((value) => ({
      value,
      label: value === "foreColor" ? "ForeColor" : "BackColor",
    }));
    paletteChooser.replaceChildren([new Segmented(options, paletteTarget), themeButton]);
  });
  const palette = new Box()
    .flexCol()
    .gap(6)
    .p(6)
    .grow()
    .minH(0)
    .scrollY()
    .ariaLabel("Color Palette")
    .children([paletteChooser, paletteHost]);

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
      minWidth: 100,
      content: () => toolbox,
    })
    .panel({
      id: "properties",
      title: "Properties",
      icon: "settings-cog",
      minWidth: 200,
      content: () => properties,
    })
    .panel({
      id: "palette",
      title: "Color Palette",
      icon: "colors-swatch",
      minWidth: 200,
      content: () => palette,
    })
    .center(tabs)
    .grow()
    .minW(0)
    .minH(0);

  // ── Toolbars — direct buttons, no dropdowns. Document verbs (New, Open,
  // Save As, Revert…) live in the titlebar's document menu. ────────────────
  const tool = (icon: string, tip: string, run: () => void) =>
    new ToolButton().icon(icon).tooltip(tip).ariaLabel(tip).onClick(run);
  const noSelection = computed(() => store.selected.get().length === 0);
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
      tool("cut", "Cut", () => cx.dispatch("cut")).bindDisabled(noSelection),
      tool("copy", "Copy", () => cx.dispatch("copy")).bindDisabled(noSelection),
      tool("clipboard", "Paste", () => cx.dispatch("paste")).bindDisabled(
        computed(() => (store.clipboardVersion.get(), !store.canPaste())),
      ),
      tool("section-copy", "Duplicate", () => cx.dispatch("duplicate")).bindDisabled(noSelection),
      tool("delete", "Delete", () => cx.dispatch("delete")).bindDisabled(noSelection),
      new ToolbarSeparator(),
      tool("wrench-bring-front", "Bring to Front", () => cx.dispatch("bring-front")).bindDisabled(
        noSelection,
      ),
      tool("wrench-send-back", "Send to Back", () => cx.dispatch("send-back")).bindDisabled(
        noSelection,
      ),
      new ToolbarSeparator(),
      tool("toolcase", "Toolbox", () => dock.toggle("toolbox")).bindActive(
        dock.isVisible("toolbox"),
      ),
      tool("settings-cog", "Properties", () => dock.toggle("properties")).bindActive(
        dock.isVisible("properties"),
      ),
      tool("colors-swatch", "Color Palette", () => dock.toggle("palette")).bindActive(
        dock.isVisible("palette"),
      ),
      new ToolbarSeparator(),
      tool("gear", "Options", () => cx.dispatch("options")),
      tool("book", "Wrench Help", opts.onHelp),
    ]);

  // The Format toolbar: every Format command, grouped as the menus group them.
  const formatButton = (command: FormatCommand) => {
    const button = tool(command.icon, command.tooltip, () => cx.dispatch(`format-${command.id}`));
    return command.group === "lock"
      ? button.bindActive(computed(() => store.doc.get().form.locked))
      : button.bindDisabled(computed(() => !store.formatEnabled(command.id)));
  };
  const formatToolbar = new Toolbar()
    .flexNone()
    .ariaLabel("Format")
    .bindVisible(opts.formatToolbar)
    .children(
      [...FORMAT_GROUPS, "lock" as const].flatMap((group, index) => [
        ...(index ? [new ToolbarSeparator()] : []),
        ...FORMAT_COMMANDS.filter((c) => c.group === group).map(formatButton),
      ]),
    );

  // ── Menus: the Format submenu (right-click + document menu) and the
  // designer's right-click menu. Built on open, so enablement is current. ──
  function formatMenuItems(): MenuItem[] {
    const row = (command: FormatCommand): MenuItem => ({
      label: command.label,
      iconName: command.icon,
      disabled: !store.formatEnabled(command.id),
      action: () => cx.dispatch(`format-${command.id}`),
    });
    return [
      ...FORMAT_GROUPS.map((group) => ({
        label: FORMAT_GROUP_LABELS[group],
        items: () => FORMAT_COMMANDS.filter((c) => c.group === group).map(row),
      })),
      { separator: true },
      {
        label: FORMAT_GROUP_LABELS.lock,
        iconName: "lock",
        indicator: "check",
        current: store.doc.get().form.locked,
        action: () => cx.dispatch("format-lock"),
      },
    ];
  }
  function designerMenuItems(): MenuItem[] {
    const none = store.selected.get().length === 0;
    const item = (label: string, iconName: string, action: string, disabled: boolean) => ({
      label,
      iconName,
      disabled,
      action: () => cx.dispatch(action),
    });
    return [
      item("Cut", "cut", "cut", none),
      item("Copy", "copy", "copy", none),
      item("Paste", "clipboard", "paste", !store.canPaste()),
      item("Duplicate", "section-copy", "duplicate", none),
      item("Delete", "delete", "delete", none),
      { separator: true },
      item("Bring to Front", "wrench-bring-front", "bring-front", none),
      item("Send to Back", "wrench-send-back", "send-back", none),
      { separator: true },
      { label: "Format", items: formatMenuItems },
      { separator: true },
      {
        label: "Properties",
        iconName: "settings-cog",
        action: () => {
          dock.show("properties").activatePanel("properties");
        },
      },
    ];
  }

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
    if (command.type === "nudge") {
      if (!store.nudge(command)) return;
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
    if (tool.kind !== "create") return store.doc.get().form.locked ? "Controls are locked" : "";
    const label = controlType(tool.token).label;
    return store.sticky.get()
      ? `Placing ${label} controls — Esc to stop`
      : `Click or drag on the form to place a ${label}`;
  });
  const statusbar = new StatusBar()
    .items("center")
    .child(new Label().bindText(store.status).tabularNums().selectable())
    .child(new Spacer())
    .child(new Label().bindText(hint).color(fg(0.6)).ellipsis());

  window.flexCol().fill().bg(bgWindow()).color(fg());
  const root = window.children([toolbar, formatToolbar, dock, statusbar]);
  return { root, dock, surface, tabs, grid, formatMenuItems };
}

export function buildWrenchView(
  window: Window,
  store: WrenchStore,
  opts: WrenchViewOpts,
): WrenchViewHandle {
  return mountView(window, (cx) => wrenchView(cx, store, opts));
}
