// Wrench IDE body — the toolkit tree for ONE designer window: an icon toolbar
// and a Format toolbar (no menubar — the window's titlebar document menu is
// Wrench's only menu), a DockLayout with the Toolbox and Outline (left),
// Properties and Color Palette (right) panels around a DocumentTabs center holding the
// `Form1 [Design]` tab (a DesignSurface hosting REAL retained control widgets
// under its capture layer, on an Artboard), and a status bar reading out the
// selection's name + geometry. F4 adds the `Form1 [Code]` tab (code-view.ts),
// the Output panel (a Console), and Run / End / Restart on the first toolbar
// row; while a Run is live the designer is read-only and says so.
// Format and edit commands come from one table
// (format.ts) whether they are reached from a toolbar, the designer's
// right-click menu, or the document menu.
// UI-only: every gesture and grid edit is a value event the store commits to
// form-model; file lifecycle lives in index.ts.

import {
  Artboard,
  Badge,
  Box,
  Console,
  GhostButton,
  Input,
  ListRow,
  Notice,
  DesignSurface,
  DockLayout,
  DocumentTabs,
  Label,
  PropertyGrid,
  Segmented,
  Select,
  Spacer,
  StatusBar,
  Toolbar,
  PrintHost,
  ToolButton,
  ToolPalette,
  ToolbarSeparator,
  Tree,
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
  each,
  computed,
  effect,
  signal,
  untrack,
  accentColor as accent,
  foregroundColor as fg,
  hexColor,
  windowColor as bgWindow,
  type CodeEditorCompletionSymbol,
  type CodeEditorDiagnostic,
  type DesignSize,
  type DocumentTab,
  type ReadSignal,
  type Signal,
  type TreeNode,
  type PrintOptions,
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
import { FORM_MIN, GRID, controlById, type OutlineEntry } from "./form-model.ts";
import { formFrameLook } from "./form-chrome.ts";
import { wrenchKeyCommand, type WrenchDesignItem, type WrenchStore } from "./store.ts";
import { specsFor } from "./props.ts";
import { buildCodeView, type CodeView } from "./code-view.ts";
import { FORM_OBJECT } from "./code-model.ts";
import type { RunOutput, RunState } from "./runtime.ts";
import { buildObjectBrowser } from "./object-browser.ts";
import type { PrintWhat } from "./print-model.ts";
import { printJob } from "./print-view.ts";
import { tabOrder } from "./form-model.ts";
import type { BrowserLibrary } from "./object-model.ts";

export interface WrenchViewOpts {
  onHelp: () => void;
  /** A property value was refused (a bad name, a bad colour); show why. */
  onRejected: (message: string) => void;
  /** A Path row's "…": open the file picker; null when cancelled. */
  pickPath: (key: string, current: string) => Promise<string | null>;
  /** Tools ▸ Options (the dialog lives in index.ts). */
  onOptions: () => void;
  /** Print… (the dialog lives in index.ts). */
  onPrint: () => void;
  /** The IDE-wide Options (grid size, show grid, snap). */
  settings: ReadSignal<WrenchSettings>;
  /** Whether the Format toolbar is shown (persisted by index.ts). */
  formatToolbar: Signal<boolean>;
  /** This window's Run: "idle" before the first, then the runtime's states. */
  runState: ReadSignal<"idle" | RunState>;
  /** The code the running program runs; null when nothing runs. */
  appliedCode: ReadSignal<string | null>;
  /** Apply Code Changes: Edit and Continue now, not after the typing pause. */
  onApplyCode: () => void;
  onRun: () => void;
  onEnd: () => void;
  onRestart: () => void;
  /** Stdlib + scriptable-app completion symbols, loaded once. */
  libraryScope: ReadSignal<readonly CodeEditorCompletionSymbol[]>;
  /** The Object Browser's libraries (this project, Wrench, Wren, apps). */
  browserLibraries: ReadSignal<readonly BrowserLibrary[]>;
  /** The Immediate window's command line: one line of Wren. */
  onImmediate: (line: string) => void;
  /** Watches changed (added or removed): re-evaluate them. */
  onWatchesChanged: () => void;
  /** Insert File: pick a file and read its text; null when cancelled. */
  pickText: () => Promise<string | null>;
}

export interface WrenchViewHandle {
  root: Window;
  dock: DockLayout;
  surface: DesignSurface;
  tabs: DocumentTabs;
  grid: PropertyGrid;
  code: CodeView;
  /** Output panel: one line (errors carry their clickable source line). */
  output(entry: RunOutput): void;
  clearOutput(): void;
  /** Immediate window: System.print and the results of its own lines. */
  print(entry: RunOutput): void;
  /** Print…: print the chosen sections of the current form. */
  printProject(what: PrintWhat, projectName: string, options: PrintOptions): void;
  /** Watches: the expressions, and their values once evaluated. */
  watchExpressions(): readonly string[];
  setWatchValues(values: readonly string[]): void;
  /** Editor marks (live compile checks, a Run's errors). */
  setDiagnostics(list: readonly CodeEditorDiagnostic[]): void;
  /** Show Code: the Code tab at a line. */
  showCode(line: number): void;
  /** Undo for the titlebar document menu. The Code tab uses the editor's
   *  history; the designer uses the model's. */
  history: {
    canUndo(): boolean;
    canRedo(): boolean;
    undo(): void;
    redo(): void;
  };
  /** The Format submenu — shared by the designer's right-click menu and the
   *  titlebar document menu. */
  formatMenuItems(): MenuItem[];
  dispose(): void;
}

/** Toolbox left with the Outline under it, Properties right, VB6-style; all
 *  closable and back from View. The Color Palette starts closed, as VB6's
 *  does, and opens under Properties. The bottom group — Output, Immediate,
 *  Watches, Object Browser — starts closed under the document well; the
 *  first Run opens Output and Immediate. */
const WRENCH_DEFAULT_LAYOUT = ["palette", "output", "immediate", "watches", "browser"].reduce(
  (layout, panel) => closePanel(layout, panel),
  dockLayout(
    dockSplit(
      "x",
      [
        dockSplit("y", [dockTabs(["toolbox"]), dockTabs(["outline"])], [1, 1]),
        dockSplit(
          "y",
          [dockCenter(), dockTabs(["output", "immediate", "watches", "browser"])],
          // A center split: the center flexes (1) and the bottom group is px.
          [1, 200],
        ),
        dockSplit("y", [dockTabs(["properties"]), dockTabs(["palette"])], [3, 2]),
      ],
      [160, 1, 260],
    ),
  ),
);

/** The Outline's root row: the form. Control ids are `c_…`; this cannot be one. */
const OUTLINE_FORM = "*form";

const FORMAT_GROUPS: readonly FormatGroup[] = ["align", "size", "hspace", "vspace", "center"];

function wrenchView(cx: ViewCx, store: WrenchStore, opts: WrenchViewOpts) {
  const window = cx.window;
  // The document well's active tab: "design" or "code".
  const activeTab = signal<string | null>("design");
  const running = computed(() => {
    const state = opts.runState.get();
    return state === "starting" || state === "running";
  });

  // The designer's Tab Order view (a mode: clicks number the controls).
  const tabOrderMode = signal(false);

  // ── Actions (menus, keys and scripting all dispatch these) ───────────────
  cx.action("delete", () => store.deleteSelection());
  cx.action("select-all", () => store.selectAll());
  cx.action("pointer", () => {
    tabOrderMode.set(false);
    store.pointerTool();
  });
  // Focus decides which undo a command drives: in the Code tab, the code
  // editor's own history; in the designer, the model's. The document menu
  // reads the same object (wired in index.ts); it must not call the model
  // history directly or a Code-tab Undo rewinds a hidden design change.
  const codeActive = () => activeTab.get() === "code";
  let history!: WrenchViewHandle["history"];
  cx.action("undo", () => history.undo());
  cx.action("redo", () => history.redo());
  cx.action("cut", () => void store.cut());
  cx.action("copy", () => void store.copy());
  cx.action("paste", () => void store.paste());
  cx.action("duplicate", () => void store.duplicate());
  cx.action("bring-front", () => void store.bringToFront());
  cx.action("send-back", () => void store.sendToBack());
  cx.action("options", () => opts.onOptions());
  cx.action("print", () => opts.onPrint());
  cx.action("run", () => {
    if (opts.runState.get() === "running") return;
    opts.onRun();
  });
  cx.action("end", () => opts.onEnd());
  cx.action("restart", () => opts.onRestart());
  // Edit and Continue: the editor's code differs from what the program runs.
  const codePending = computed(() => {
    const applied = opts.appliedCode.get();
    return applied !== null && running.get() && store.code.get() !== applied;
  });
  cx.action("apply-code", () => {
    if (codePending.get()) opts.onApplyCode();
  });
  cx.action("view-code", () => openCode());
  cx.action("view-object", () => activeTab.set("design"));
  cx.action("object-browser", () => void dock.show("browser").activatePanel("browser"));
  cx.action("tab-order", () => tabOrderMode.set(!tabOrderMode.get()));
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
    // Grows to the slot, but never below its tools: the panel scrolls.
    .grow()
    .shrink(0);

  // ── Properties: the object list over the grid (which owns its own
  // description pane and column splitter) ────────────────────────────────
  const objectSelect = new Select()
    .bindOptions(store.objects)
    .bindValue(store.selectedObject)
    .onChange((value) => store.selectObject(value))
    .flexNone()
    .marginX(6)
    .marginY(6);
  const grid = new PropertyGrid({ persistKey: "wrench.properties" })
    .pickPath((key, current) => opts.pickPath(key, current))
    .bindSections(store.sections)
    .bindValues(store.values)
    .bindDefaults(store.defaults)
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
  // Read-only while the program runs, like the designer and the code: inert
  // (no focus, no pointer, no edits) and dimmed so it reads as locked.
  const properties = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Properties")
    .bindInert(running)
    .bindOpacity(computed(() => (running.get() ? 0.5 : 1)))
    .children([objectSelect, grid]);

  // ── Outline: the form and its controls as a tree ─────────────────────────
  // Each level lists its controls in stack order — bottom first, the
  // topmost LAST — so a row's position is its z-order, and a drag between
  // rows is `placeInStack` at that index. Selection is the store's, shown
  // here and written back: the tree is multi-select, mirroring the
  // designer's selection both ways (an empty selection is the form row).
  // Dragging a selected row moves the selection as one block — the Tree's
  // `ids` in stack order and its `index` among the rest, which is exactly
  // `placeInStack`. Rename, reorder and the per-row lock/eye all go through
  // store methods that are one undo step each.
  const controlNode = (entry: OutlineEntry): TreeNode => {
    const c = entry.control;
    return {
      id: c.id,
      label: c.name,
      icon: controlType(c.type).icon,
      muted: c.hidden === true,
      toggles: [
        { id: "locked", icon: "lock", offIcon: "unlock", label: "Lock", on: c.locked === true },
        {
          id: "hidden",
          icon: "eye-off",
          offIcon: "eye",
          label: "Hide in designer",
          on: c.hidden === true,
        },
      ],
      ...(entry.children.length ? { children: entry.children.map(controlNode) } : {}),
    };
  };
  const outlineNodes = computed((): TreeNode[] => [
    {
      id: OUTLINE_FORM,
      label: store.formName.get(),
      icon: "window-frame",
      // The form row's lock is Format ▸ Lock Controls (every control).
      toggles: [
        {
          id: "lock-all",
          icon: "lock",
          offIcon: "unlock",
          label: "Lock Controls",
          on: store.doc.get().form.locked,
        },
      ],
      children: store.outline.get().map(controlNode),
    },
  ]);
  // The store names the form "".
  const storeId = (id: string) => (id === OUTLINE_FORM ? "" : id);
  const outlineTree = new Tree()
    .expanded([OUTLINE_FORM])
    .multiSelect()
    .grow()
    .minH(0)
    .ariaLabel("Outline")
    .onSelectionChange(({ values, focus }) =>
      store.selectOutline(values.map(storeId), storeId(focus)),
    )
    .onRename((id, name) => {
      const message = store.renameObject(id === OUTLINE_FORM ? "" : id, name);
      if (message) opts.onRejected(message);
    })
    .onRowToggle((id, toggle, on) => {
      if (toggle === "lock-all") cx.dispatch("format-lock");
      else if (toggle === "locked" || toggle === "hidden") store.setDesignFlag(id, toggle, on);
    })
    // Controls reorder among themselves; nothing lands beside the form.
    .sortable((move) => move.parent === OUTLINE_FORM && !move.ids.includes(OUTLINE_FORM))
    .onReorder((move) => void store.placeInStack(move.ids, move.index))
    // The tree owns its plain keys; Delete here means the selected control.
    .onKeys((key, preventDefault) => {
      if ((key === "Delete" || key === "Backspace") && store.selected.get().length) {
        preventDefault();
        cx.dispatch("delete");
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      if (detail.id === OUTLINE_FORM) store.selectObject("");
      else store.selectOnly(detail.id);
      openContextMenu(
        detail.x,
        detail.y,
        [
          {
            label: "Rename",
            iconName: "pencil",
            action: () => void outlineTree.beginRename(detail.id),
          },
          { separator: true },
          ...designerMenuItems(),
        ],
        environment(),
      );
    });
  outlineTree.own(
    effect(() => {
      const nodes = outlineNodes.get();
      const selection = store.selectionOrder.get();
      untrack(() => outlineTree.nodes(nodes).values(selection.length ? selection : [OUTLINE_FORM]));
    }),
  );
  const outline = new Box().flexCol().grow().minH(0).child(outlineTree);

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
  // ── Tab Order view: every control wears its place in the Tab order; clicking
  // controls in turn numbers them from 0 (each click is one undo step, and
  // VB6's renumbering keeps the rest in order). The overlay takes the
  // pointer, so the form cannot be edited by accident; Esc or the toolbar
  // button leaves the mode. ────────────────────────────────────────────────
  effect(() => {
    const on = tabOrderMode.get() && !running.get();
    untrack(() => {
      if (!on) {
        surface.overlay(null);
        return;
      }
      store.pointerTool();
      store.selection.set([]);
      let next = 0;
      const layer = new Box().cursor("pointer").ariaLabel("Tab order");
      layer.onClick((event) => {
        const bounds = layer.measure();
        const x = event.x - bounds.left;
        const y = event.y - bounds.top;
        const hit = [...store.doc.get().controls]
          .reverse()
          .find((c) => x >= c.x && y >= c.y && x <= c.x + c.width && y <= c.y + c.height);
        if (!hit) return;
        store.setTabIndex(hit.id, next);
        next = Math.min(next + 1, store.doc.get().controls.length - 1);
      });
      layer.own(
        effect(() => {
          const doc = store.doc.get();
          const old = [...layer.childNodes];
          layer.replaceChildren(
            tabOrder(doc).map((c) =>
              new Badge(String(c.tabIndex))
                .absolute()
                .left(c.x)
                .top(c.y)
                .rounded(0)
                .padX(5)
                .padY(1)
                .size(16)
                .lineHeight(1)
                .weight(700)
                .bg(accent())
                .color(bgWindow())
                .noPointer(),
            ),
          );
          for (const node of old) node.dispose();
        }),
      );
      surface.overlay(layer);
    });
  });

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
  const codeTab: DocumentTab = {
    id: "code",
    title: computed(() => `${store.formName.get()} [Code]`),
    icon: "script",
    closable: true,
  };
  const codeOpen = signal(false);
  const tabList = computed<readonly DocumentTab[]>(() =>
    codeOpen.get() ? [designTab, codeTab] : [designTab],
  );
  const code = buildCodeView(store, {
    libraryScope: opts.libraryScope,
    window,
    onShow: () => openCode(),
    pickText: opts.pickText,
  });
  function openCode(): void {
    codeOpen.set(true);
    activeTab.set("code");
  }
  history = {
    canUndo: () => (codeActive() ? code.canUndo() : store.history.canUndo()),
    canRedo: () => (codeActive() ? code.canRedo() : store.history.canRedo()),
    undo: () => (codeActive() ? code.undo() : void store.history.undo()),
    redo: () => (codeActive() ? code.redo() : void store.history.redo()),
  };
  const tabs = new DocumentTabs()
    .grow()
    .minH(0)
    .bindTabs(tabList)
    .bindActive(activeTab)
    .pane((tab) => (tab.id === "code" ? code.pane : stage))
    .onClose((id) => {
      if (id !== "code") return;
      codeOpen.set(false);
      activeTab.set("design");
    });

  // Double-click a control (or the form) → its default event's handler,
  // created when missing (VB6). The form's default event is Load.
  surface.onActivate((id) => {
    if (id === null) {
      code.showHandler(FORM_OBJECT, "Load");
      return;
    }
    const control = controlById(store.doc.get(), id);
    const event = control ? controlType(control.type).events[0] : undefined;
    if (control && event) code.showHandler(control.name, event.name);
  });

  // ── Output: System.print, compile and runtime errors (click → the line) ──
  const output = new Console({ prompt: false })
    .grow()
    .minH(0)
    .onLinkActivate((entry) => {
      const line = Number(entry.link);
      if (line > 0) code.reveal({ line, col: 1 });
    });

  // ── Immediate: System.print, plus a line of Wren run in the running
  // program between events (a bare expression prints its value). ──────────
  const immediate = new Console({
    prompt: { placeholder: "Wren to run in the running program — e.g. Text1.text" },
  })
    .grow()
    .minH(0)
    .onSubmit(({ line }) => opts.onImmediate(line));

  // ── Watches: expressions re-evaluated after each event handler finishes
  // (no debugger needed: the values are read between events). ────────────
  const watches = signal<readonly string[]>([]);
  const watchValues = signal<readonly string[]>([]);
  const watchRows = computed(() =>
    watches.get().map((expr, index) => ({ expr, index, value: watchValues.get()[index] ?? "" })),
  );
  const watchInput = new Input()
    .placeholder("Add a watch: a Wren expression, then Enter")
    .flexNone()
    .m(6)
    .onEnter((value) => {
      const expr = value.trim();
      if (!expr) return;
      watches.set([...watches.get(), expr]);
      watchInput.clearValue();
      opts.onWatchesChanged();
    });
  const watchList = each(watchRows, (row) =>
    new ListRow()
      .child(new Label(row.expr).codeFont().size(13).grow().minW(0).ellipsis())
      .child(new Label(row.value).codeFont().size(13).color(fg(0.7)).ellipsis().maxW(220))
      .child(
        new GhostButton()
          .icon("close")
          .tooltip("Remove this watch")
          .ariaLabel(`Remove watch ${row.expr}`)
          .onClick(() => {
            const next = [...watches.get()];
            next.splice(row.index, 1);
            watches.set(next);
            const values = [...watchValues.get()];
            values.splice(row.index, 1);
            watchValues.set(values);
          }),
      ),
  )
    .flexCol()
    .grow()
    .minH(0)
    .scrollY();
  const watchPanel = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Watches")
    .children([watchInput, watchList]);

  // ── Object Browser ────────────────────────────────────────────────────
  const browser = buildObjectBrowser(opts.browserLibraries, (text) => code.insert(text));

  const dock = new DockLayout({ persistKey: "wrench.dock", defaultLayout: WRENCH_DEFAULT_LAYOUT })
    .panel({
      id: "toolbox",
      title: "Toolbox",
      icon: "toolcase",
      minWidth: 100,
      // Fourteen tools (F5 added Timer and CommonDialog) outgrow a short
      // Toolbox slot; the panel scrolls rather than painting over its
      // neighbour.
      content: () => new Box().flexCol().grow().minH(0).scrollY().child(toolbox),
    })
    .panel({
      id: "outline",
      title: "Outline",
      icon: "bulletlist",
      minWidth: 120,
      content: () => outline,
    })
    .panel({
      id: "properties",
      title: "Properties",
      icon: "settings-cog",
      minWidth: 200,
      content: () => properties,
    })
    .panel({
      id: "output",
      title: "Output",
      icon: "terminal",
      minWidth: 200,
      content: () => output,
    })
    .panel({
      id: "immediate",
      title: "Immediate",
      icon: "enter-key",
      minWidth: 200,
      content: () => immediate,
    })
    .panel({
      id: "watches",
      title: "Watches",
      icon: "eye",
      minWidth: 200,
      content: () => watchPanel,
    })
    .panel({
      id: "browser",
      title: "Object Browser",
      icon: "library",
      minWidth: 280,
      content: () => browser.root.grow().minH(0),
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
  const toolbar = new Toolbar().flexNone().children([
    // Run first (VB6's Standard toolbar puts Start/End/Restart up front).
    tool("play", "Start (F5)", () => cx.dispatch("run")).bindDisabled(running),
    tool("stop", "End", () => cx.dispatch("end")).bindDisabled(computed(() => !running.get())),
    tool("reload", "Restart (Shift+F5)", () => cx.dispatch("restart")).bindDisabled(
      computed(() => !running.get()),
    ),
    tool("zap", "Apply Code Changes", () => cx.dispatch("apply-code")).bindDisabled(
      computed(() => !codePending.get()),
    ),
    new ToolbarSeparator(),
    tool("script", "View Code (F7)", () => cx.dispatch("view-code")).bindActive(
      computed(() => activeTab.get() === "code"),
    ),
    tool("wrench", "View Object (Shift+F7)", () => cx.dispatch("view-object")).bindActive(
      computed(() => activeTab.get() === "design"),
    ),
    tool("numbered-list", "Tab Order", () => cx.dispatch("tab-order"))
      .bindActive(tabOrderMode)
      .bindDisabled(running),
    new ToolbarSeparator(),
    // In the Code tab these drive the code editor's own history.
    tool("undo", "Undo", () => cx.dispatch("undo")).bindDisabled(
      computed(() => (store.doc.get(), !codeActive() && !store.history.canUndo())),
    ),
    tool("redo", "Redo", () => cx.dispatch("redo")).bindDisabled(
      computed(() => (store.doc.get(), !codeActive() && !store.history.canRedo())),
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
    tool("toolcase", "Toolbox", () => dock.toggle("toolbox")).bindActive(dock.isVisible("toolbox")),
    tool("bulletlist", "Outline", () => dock.toggle("outline")).bindActive(
      dock.isVisible("outline"),
    ),
    tool("settings-cog", "Properties", () => dock.toggle("properties")).bindActive(
      dock.isVisible("properties"),
    ),
    tool("colors-swatch", "Color Palette", () => dock.toggle("palette")).bindActive(
      dock.isVisible("palette"),
    ),
    tool("enter-key", "Immediate", () => dock.toggle("immediate")).bindActive(
      dock.isVisible("immediate"),
    ),
    tool("eye", "Watches", () => dock.toggle("watches")).bindActive(dock.isVisible("watches")),
    tool("library", "Object Browser", () => dock.toggle("browser")).bindActive(
      dock.isVisible("browser"),
    ),
    new ToolbarSeparator(),
    tool("printer", "Print… (Ctrl/⌘+P)", () => cx.dispatch("print")),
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
    // The designer's keys belong to the designer; in the Code tab only the
    // IDE-wide ones (Run, views, undo) apply.
    const global = ["run", "restart", "view-code", "view-object", "undo", "redo", "print"];
    if (codeActive() && !global.includes(command.type)) return;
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
    if (tabOrderMode.get())
      return "Tab Order: click controls in the order Tab visits them — Esc when done";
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

  // ── Run lockout: the designer is read-only while the program runs ────────
  const lockout = new Notice()
    .flexNone()
    .padX(10)
    .padY(4)
    .size(13)
    .text(
      "Running — the form is locked until the program ends. Code edits apply to the running program.",
    )
    .bindVisible(running);
  stage.bindInert(running);
  toolbox.bindInert(running);
  outline.bindInert(running);
  const runBadge = new Label()
    .bindText(
      computed(() => {
        const state = opts.runState.get();
        return state === "running" ? "Running" : state === "starting" ? "Starting…" : "Design";
      }),
    )
    .color(fg(0.6))
    .mL(12);

  statusbar.child(runBadge);
  window.flexCol().fill().bg(bgWindow()).color(fg());
  // Print…'s pages are composed here and never show.
  const printHost = new PrintHost();
  const root = window.children([toolbar, formatToolbar, lockout, dock, statusbar, printHost]);
  return {
    root,
    dock,
    surface,
    tabs,
    grid,
    code,
    formatMenuItems,
    output(entry: RunOutput) {
      output.appendEntries({
        kind: entry.kind,
        text: entry.text,
        ...(entry.line !== undefined ? { link: String(entry.line) } : {}),
      });
    },
    clearOutput() {
      output.clear();
    },
    print(entry: RunOutput) {
      immediate.appendEntries({ kind: entry.kind, text: entry.text });
    },
    printProject(what: PrintWhat, projectName: string, options: PrintOptions) {
      // The LIVE code, typed but not yet in the model, is what prints.
      const doc = { ...store.doc.get(), code: store.code.get() };
      printHost.printContent(printJob(doc, what, projectName), options);
    },
    watchExpressions: () => watches.get(),
    setWatchValues(values: readonly string[]) {
      watchValues.set(values);
    },
    setDiagnostics(list: readonly CodeEditorDiagnostic[]) {
      code.setDiagnostics(list);
    },
    showCode(line: number) {
      code.reveal({ line, col: 1 });
    },
    history,
  };
}

export function buildWrenchView(
  window: Window,
  store: WrenchStore,
  opts: WrenchViewOpts,
): WrenchViewHandle {
  return mountView(window, (cx) => wrenchView(cx, store, opts));
}
