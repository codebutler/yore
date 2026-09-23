// Wrench IDE body — the toolkit tree for ONE project window: an icon toolbar
// and a Format toolbar (no menubar — the window's titlebar document menu is
// Wrench's only menu), a DockLayout with the Toolbox and Outline (left), the
// Project Explorer, Properties, Color Palette and Form Layout (right) and the
// Output / Immediate / Watches / Object Browser group (bottom) around a
// DocumentTabs well: a `Form1 [Design]` tab per open form (a DesignSurface
// hosting REAL retained control widgets under its capture layer, framed, on
// an Artboard), a `[Code]` tab per open form or module (code-view.ts), and a
// status bar reading out the selection's name + geometry. The panels act on
// the ACTIVE form (the project store's follow store); every designer and
// code pane is bound to its own form or module. While a Run is live the
// designers are read-only and say so. Format and edit commands come from one
// table (format.ts) whether they are reached from a toolbar, the designer's
// right-click menu, or the document menu.
// The debugger (F18): breakpoints in every Code tab, Break / Step / Run To
// Cursor / Set Next Statement / Quick Watch as toolbar buttons, keys and
// document-menu rows, and the Locals and Call Stack panels, all acting on
// the Run's stop (runtime.ts) through index.ts.
// UI-only: every gesture and grid edit is a value event the stores commit to
// form-model / project-model; file lifecycle lives in index.ts.

import {
  Artboard,
  Badge,
  Box,
  Console,
  GhostButton,
  Input,
  ListRow,
  Notice,
  ShareStatus,
  DesignSurface,
  DockLayout,
  DocumentTabs,
  EmptyState,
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
  type DesignItem,
  type DesignSize,
  type DesignTool,
  type DocumentTab,
  type ReadSignal,
  type Signal,
  type TreeNode,
  type Widget,
  type ShareStatusInfo,
  type PrintOptions,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { onCleanup } from "../../../sdk/gui/reactive.ts";
import { root as reactiveRoot } from "../../../sdk/gui/reactive.ts";
import { openContextMenu, openMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  FORMAT_COMMANDS,
  FORMAT_GROUP_LABELS,
  type FormatCommand,
  type FormatGroup,
} from "./format.ts";
import { snapStep, type WrenchSettings } from "./settings.ts";
import { HEX_COLOR } from "../../wrench-runtime/controls/appearance.ts";
import { CONTROL_TYPES, controlType } from "../../wrench-runtime/controls/registry.ts";
import {
  FORM_MIN,
  GRID,
  controlById,
  type FormDoc,
  type OutlineEntry,
} from "../../wrench-runtime/form-model.ts";
import { formFrameLook } from "../../wrench-runtime/form-chrome.ts";
import { wrenchKeyCommand, type WrenchDesignItem, type WrenchStore } from "./store.ts";
import { NEW_HANDLER, eventOfKey, specsFor } from "./props.ts";
import {
  buildCodeView,
  type CodeCollaboration,
  type CodeHistory,
  type CodeSource,
  type CodeView,
} from "./code-view.ts";
import { FORM_OBJECT, outline as outlineOf } from "../../wrench-runtime/code-model.ts";
import { completionSymbols, preludeForms } from "../../wrench-runtime/prelude.ts";
import { parseTabId, type ProjectStore } from "./project-store.ts";
import type { RunOutput, RunPause, RunState } from "../../wrench-runtime/runtime.ts";
import type {
  WrenDebugAction,
  WrenDebugVariable,
  WrenEvaluation,
  WrenValueRef,
} from "../../wren/index.ts";
import { firstUserFrame, type BreakpointMap, type BreakpointStore } from "./debug-model.ts";
import { buildCallStackPanel, buildLocalsPanel, openQuickWatch } from "./debug-view.ts";
import { buildObjectBrowser } from "./object-browser.ts";
import { buildMenuEditor } from "./menu-editor.ts";
import { menuTree, type MenuNode } from "../../wrench-runtime/menu-model.ts";
import type { PrintWhat } from "../../wrench-runtime/print-model.ts";
import { printJob } from "../../wrench-runtime/print-view.ts";
import { tabOrder } from "../../wrench-runtime/form-model.ts";
import { absoluteRect, hitItem } from "../../../sdk/gui/design-surface-geom.ts";
import type { BrowserLibrary } from "../../wrench-runtime/object-model.ts";

export interface WrenchViewOpts {
  onHelp: () => void;
  /** A property value was refused (a bad name, a bad colour); show why. */
  onRejected: (message: string) => void;
  /** Events ▸ New handler…: the new method's name, or null (Cancel). */
  promptHandlerName: (event: string, suggestion: string) => Promise<string | null>;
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
  /** The code the running program runs, per form or module id; null when
   *  nothing runs. */
  appliedCode: ReadSignal<ReadonlyMap<string, string> | null>;
  /** Apply Code Changes: Edit and Continue now, not after the typing pause. */
  onApplyCode: () => void;
  /** Start. `"step-into"` starts stopped at the first line (F8 in design). */
  onRun: (mode?: "step-into") => void;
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
  /** The project's name, or its file's (the Explorer's root row). */
  projectTitle: ReadSignal<string>;
  /** Project Properties (the sheet lives in index.ts). */
  onProjectProperties: () => void;
  /** Make App (F10; the dialog lives in index.ts). */
  onMakeApp: () => void;
  /** Remove a form or module (index.ts asks first). */
  onRemove: (unit: string) => void;
  /** The desktop's size, for Form Layout's picture of it. */
  screenSize: () => DesignSize;
  /** The History dock panel's content (js/document-history.ts builds it). */
  historyPanel: (window: Window) => Widget;
  /** The History toolbar button (showDocumentHistory). */
  onHistory: () => void;
  /** The window's history changed (a tab switch, a session starting):
   *  index.ts installs it with setWindowHistory. */
  onWindowHistory: (history: CodeHistory) => void;
  /** The YoreLink chip in the status bar was clicked. */
  onShareStatusClick: () => void;
  /** The project window's breakpoints, per form or module (session state). */
  breakpoints: BreakpointStore;
  /** Break mode's stop, or null while running or in design. */
  pause: ReadSignal<RunPause | null>;
  /** The Run's debugger (each is a no-op without a Run). */
  debug: WrenchDebugActions;
}

export interface WrenchDebugActions {
  resume(action: WrenDebugAction): void;
  /** Break (Ctrl+Break): stop at the next line that runs. */
  breakNow(): void;
  runToCursor(unit: string, line: number): void;
  setNextStatement(unit: string, line: number): void;
  evaluate(source: string, frame: number): Promise<WrenEvaluation>;
  children(ref: WrenValueRef): Promise<readonly WrenDebugVariable[]>;
  /** The breakpoints changed (a Run picks them up at once). */
  breakpointsChanged(lines: BreakpointMap): void;
}

export interface WrenchViewHandle {
  root: Window;
  dock: DockLayout;
  /** The active form's designer surface, while its Design tab is built. */
  surface(): DesignSurface | null;
  tabs: DocumentTabs;
  grid: PropertyGrid;
  /** Output panel: one line (errors carry their clickable source line). */
  output(entry: RunOutput): void;
  clearOutput(): void;
  /** Immediate window: System.print and the results of its own lines. */
  print(entry: RunOutput): void;
  /** Print…: print the chosen sections of the current form or module, or
   *  of the whole project. */
  printProject(what: PrintWhat, projectName: string, options: PrintOptions): void;
  /** Watches: the expressions, and their values once evaluated. */
  watchExpressions(): readonly string[];
  setWatchValues(values: readonly string[]): void;
  /** Editor marks per form/module id (live compile checks, a Run's errors). */
  setDiagnostics(byUnit: ReadonlyMap<string, readonly CodeEditorDiagnostic[]>): void;
  /** Show Code: that form's or module's Code tab at a line. */
  showCode(unit: string, line: number): void;
  /** The window's history now: the Code tab's editor history in front, the
   *  active form's model history otherwise (reported via onWindowHistory). */
  history: ReadSignal<CodeHistory>;
  /** A YoreLink session binds every Code tab — open now or opened later —
   *  to its shared text; null unbinds them. */
  setCodeCollaboration(
    provider: ((unit: string) => Promise<CodeCollaboration | null>) | null,
  ): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
  /** A line above the designer (a peer's "Connecting to host…"); null hides it. */
  setBanner(text: string | null): void;
  /** The Format submenu — shared by the designer's right-click menu and the
   *  titlebar document menu. */
  formatMenuItems(): MenuItem[];
  /** The Debug submenu of the titlebar document menu. */
  debugMenuItems(): MenuItem[];
  /** The stack frame Locals, the Immediate window and Watches look at. */
  selectedFrame(): number;
  dispose(): void;
}

/** Toolbox left with the Outline under it; Project Explorer, Properties and
 *  Form Layout down the right, VB6-style; all closable and back from View.
 *  The Color Palette starts closed, as VB6's does, and opens under
 *  Properties. The bottom group — Output, Immediate, Watches, Object
 *  Browser — starts closed under the document well; the first Run opens
 *  Output and Immediate. */
const WRENCH_DEFAULT_LAYOUT = [
  "palette",
  "history",
  "menus",
  "output",
  "immediate",
  "watches",
  "locals",
  "callstack",
  "browser",
].reduce(
  (layout, panel) => closePanel(layout, panel),
  dockLayout(
    dockSplit(
      "x",
      [
        dockSplit("y", [dockTabs(["toolbox"]), dockTabs(["outline"])], [1, 1]),
        dockSplit(
          "y",
          [
            dockCenter(),
            dockTabs(["output", "immediate", "watches", "locals", "callstack", "browser"]),
          ],
          // A center split: the center flexes (1) and the bottom group is px.
          [1, 200],
        ),
        dockSplit(
          "y",
          [
            dockTabs(["explorer"]),
            dockTabs(["properties", "history", "menus"]),
            dockTabs(["palette"]),
            dockTabs(["layout"]),
          ],
          [2, 4, 2, 2],
        ),
      ],
      [160, 1, 260],
    ),
  ),
);

/** The Outline's root row: the form. Control ids are `c_…`; this cannot be one. */
const OUTLINE_FORM = "*form";
/** The Outline's "Menu" branch (the form's titlebar menu), after the controls. */
const OUTLINE_MENUS = "*menus";

const FORMAT_GROUPS: readonly FormatGroup[] = ["align", "size", "hspace", "vspace", "center"];

/** The designer's picture of a form's titlebar menu: every item as the run
 *  will show it (checks, shortcuts, submenus), plus the ones the run hides
 *  or greys — marked, and still clickable, because a pick here opens the
 *  item's handler rather than running it. */
function designMenuRows(nodes: readonly MenuNode[], open: (id: string) => void): MenuItem[] {
  return nodes.map(({ item, children }): MenuItem => {
    if (item.separator) return { separator: true };
    const notes = [item.visible ? "" : "hidden", item.enabled ? "" : "disabled"].filter(Boolean);
    const label = notes.length ? `${item.text}  (${notes.join(", ")})` : item.text;
    if (children.length) return { label, items: () => designMenuRows(children, open) };
    return {
      label,
      ...(item.checked ? { current: true } : {}),
      ...(item.shortcut ? { shortcut: item.shortcut } : {}),
      action: () => open(item.id),
    };
  });
}

function wrenchView(cx: ViewCx, project: ProjectStore, opts: WrenchViewOpts) {
  const window = cx.window;
  // The panels (Toolbox, Properties, Outline, Color Palette, the edit and
  // Format commands) act on the ACTIVE form: this store follows it.
  const store = project.follow;
  const running = computed(() => {
    const state = opts.runState.get();
    return state === "starting" || state === "running";
  });
  // The designer takes no edits while the program runs, nor while this copy
  // is a YoreLink peer with no verified host.
  const locked = computed(() => running.get() || project.readOnly.get());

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
  const codeActive = () => parseTabId(project.activeTab.get() ?? "")?.kind === "code";
  let history!: ReadSignal<CodeHistory>;
  cx.action("undo", () => untrack(() => history.get()).undo());
  cx.action("redo", () => untrack(() => history.get()).redo());
  cx.action("cut", () => void store.cut());
  cx.action("copy", () => void store.copy());
  cx.action("paste", () => void store.paste());
  cx.action("duplicate", () => void store.duplicate());
  cx.action("bring-front", () => void store.bringToFront());
  cx.action("send-back", () => void store.sendToBack());
  cx.action("options", () => opts.onOptions());
  cx.action("print", () => opts.onPrint());
  // In break mode Start is Continue (VB6's F5).
  const paused = computed(() => opts.pause.get() !== null);
  cx.action("run", () => {
    if (paused.get()) {
      opts.debug.resume("continue");
      return;
    }
    if (opts.runState.get() === "running") return;
    opts.onRun();
  });
  cx.action("end", () => opts.onEnd());
  cx.action("restart", () => opts.onRestart());
  // Edit and Continue: some file's code differs from what the program runs.
  const codePending = computed(() => {
    const applied = opts.appliedCode.get();
    if (applied === null || !running.get()) return false;
    const p = project.project.get();
    return (
      p.forms.some((f) => applied.get(f.id) !== f.doc.code) ||
      p.modules.some((m) => applied.get(m.id) !== m.code)
    );
  });
  cx.action("apply-code", () => {
    if (codePending.get()) opts.onApplyCode();
  });
  // F7 / Shift+F7: the code or the designer of what is in front (a module
  // has no designer: its form-less View Object shows the active form's).
  cx.action("view-code", () => {
    const unit = activeUnit() ?? project.activeForm.get();
    if (unit) project.openCode(unit);
  });
  cx.action("view-object", () => project.openDesign(project.activeForm.get()));
  cx.action("add-form", () => void project.addForm());
  cx.action("add-module", () => void project.addModule());
  cx.action("project-explorer", () => void dock.show("explorer").activatePanel("explorer"));
  cx.action("object-browser", () => void dock.show("browser").activatePanel("browser"));
  cx.action("tab-order", () => tabOrderMode.set(!tabOrderMode.get()));

  // ── Debugger (F18) ──────────────────────────────────────────────────────
  const selectedFrame = signal(0);
  /** The Code tab in front: its file and caret line (full-module). */
  const codeCaret = (): { unit: string; line: number; view: CodeView } | null => {
    const unit = codeActive() ? activeUnit() : null;
    const view = unit ? codeViews.get(unit) : undefined;
    return unit && view ? { unit, line: view.caretLine(), view } : null;
  };
  cx.action("debug-break", () => opts.debug.breakNow());
  cx.action("debug-step-into", () => {
    if (paused.get()) opts.debug.resume("stepInto");
    else if (!running.get()) opts.onRun("step-into");
  });
  cx.action("debug-step-over", () => {
    if (paused.get()) opts.debug.resume("stepOver");
  });
  cx.action("debug-step-out", () => {
    if (paused.get()) opts.debug.resume("stepOut");
  });
  cx.action("debug-toggle-breakpoint", () => {
    const at = codeCaret();
    if (at) opts.breakpoints.toggle(at.unit, at.line);
  });
  cx.action("debug-clear-breakpoints", () => opts.breakpoints.clear());
  cx.action("debug-run-to-cursor", () => {
    const at = codeCaret();
    if (at && running.get()) opts.debug.runToCursor(at.unit, at.line);
  });
  cx.action("debug-set-next", () => {
    const at = codeCaret();
    if (at && paused.get()) opts.debug.setNextStatement(at.unit, at.line);
  });
  cx.action("debug-quick-watch", () => {
    if (!paused.get()) return;
    void openQuickWatch({
      parent: window,
      expression: codeCaret()?.view.expression() ?? "",
      evaluate: (source) => opts.debug.evaluate(source, selectedFrame.get()),
      children: (ref) => opts.debug.children(ref),
    }).then((expr) => {
      if (!expr) return;
      watches.set([...watches.get(), expr]);
      dock.show("watches").activatePanel("watches");
      opts.onWatchesChanged();
    });
  });
  // A Run picks up breakpoint edits at once, stopped or running.
  effect(() => opts.debug.breakpointsChanged(opts.breakpoints.lines.get()));
  // Each stop: the innermost frame of the user's code, its line in front,
  // and the panels that describe it.
  effect(() => {
    const pause = opts.pause.get();
    untrack(() => {
      if (!pause) return;
      selectedFrame.set(firstUserFrame(pause));
      // Opened once, the first time the program stops; after that the user's
      // choice of tab stands.
      if (!dock.isVisible("locals").get() && !dock.isVisible("callstack").get()) {
        dock.show("callstack");
        dock.show("locals");
      }
      if (pause.unit) openCode(pause.unit)?.reveal({ line: pause.line, col: 1 });
    });
  });
  function showFrame(index: number): void {
    const frame = opts.pause.get()?.frames.find((f) => f.index === index);
    if (frame?.unit) openCode(frame.unit)?.reveal({ line: frame.line, col: 1 });
    opts.onWatchesChanged();
  }
  function debugMenuItems(): MenuItem[] {
    const stopped = paused.get();
    const inCode = codeCaret() !== null;
    const row = (label: string, action: string, disabled: boolean, iconName?: string) => ({
      label,
      ...(iconName ? { iconName } : {}),
      disabled,
      action: () => void cx.dispatch(action),
    });
    return [
      row(stopped ? "Continue (F5)" : "Start (F5)", "run", running.get() && !stopped, "play"),
      row("Break (Ctrl+Break)", "debug-break", !running.get() || stopped, "pause"),
      { separator: true },
      row("Step Into (F8)", "debug-step-into", running.get() && !stopped, "arrow-bar-down"),
      row("Step Over (Shift+F8)", "debug-step-over", !stopped, "forward"),
      row("Step Out (Ctrl+Shift+F8)", "debug-step-out", !stopped, "arrow-bar-up"),
      row("Run To Cursor (Ctrl+F8)", "debug-run-to-cursor", !running.get() || !inCode),
      row("Set Next Statement (Ctrl+F9)", "debug-set-next", !stopped || !inCode),
      { separator: true },
      row("Toggle Breakpoint (F9)", "debug-toggle-breakpoint", !inCode, "circle"),
      row(
        "Clear All Breakpoints (Ctrl+Shift+F9)",
        "debug-clear-breakpoints",
        opts.breakpoints.lines.get().size === 0,
      ),
      row("Quick Watch… (Shift+F9)", "debug-quick-watch", !stopped, "search"),
    ];
  }
  for (const command of FORMAT_COMMANDS)
    cx.action(`format-${command.id}`, () => void store.format(command.id));

  // ── Toolbox: the shared ToolPalette (Brush, Burst, Slide) with its list/icons
  // views — icon view fills the panel's width. A double-click keeps a control
  // tool armed (the sticky tool). ────────────────────────────────────────────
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
    views: { persistKey: "wrench.toolbox" },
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
      // Events ▸ New handler…: ask for the method's name, hand the event to
      // it, and open its stub.
      const event = eventOfKey(edit.key);
      if (event && edit.value === NEW_HANDLER) {
        store.editProperty({ ...edit, phase: "cancel" });
        if (edit.phase === "commit") void newHandler(event);
        return;
      }
      const message = store.editProperty(edit);
      if (message) opts.onRejected(message);
    });
  const lowerFirst = (name: string) => name.slice(0, 1).toLowerCase() + name.slice(1);
  async function newHandler(event: string): Promise<void> {
    const [first] = store.selected.get();
    const suggestion = first ? `${lowerFirst(first.name)}${event}` : `on${event}`;
    const name = await opts.promptHandlerName(event, suggestion);
    if (!name) return;
    const out = store.newHandler(event, name);
    if ("error" in out) opts.onRejected(out.error);
    else openCode(project.activeForm.get())?.reveal(out.caret);
  }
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
    .bindInert(locked)
    .bindOpacity(computed(() => (locked.get() ? 0.5 : 1)))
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
  const menuNode = ({ item, children }: MenuNode): TreeNode => ({
    id: item.id,
    label: item.separator ? "────" : item.name,
    renamable: !item.separator,
    muted: !item.visible,
    ...(children.length ? { children: children.map(menuNode) } : {}),
  });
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
      children: [
        ...store.outline.get().map(controlNode),
        // The titlebar menu under the form, as the Menu Editor shows it.
        ...(store.menus.get().length
          ? [
              {
                id: OUTLINE_MENUS,
                label: "Menu",
                icon: "menu",
                renamable: false,
                children: menuTree(store.menus.get()).map(menuNode),
              },
            ]
          : []),
      ],
    },
  ]);
  /** Menu ids in the Outline (they rename by name; no drag, no toggles). */
  const outlineMenuIds = computed(() => new Set(store.menus.get().map((m) => m.id)));
  const outlineContainers = computed(
    () =>
      new Set(
        store.doc
          .get()
          .controls.filter((c) => controlType(c.type).container)
          .map((c) => c.id),
      ),
  );
  // The store names the form "".
  const storeId = (id: string) => (id === OUTLINE_FORM ? "" : id);
  // Containers start open; a branch the user closes stays closed.
  const collapsed = new Set<string>();
  const outlineTree = new Tree()
    .expanded([OUTLINE_FORM])
    .onToggle((id, open) => {
      if (open) collapsed.delete(id);
      else collapsed.add(id);
    })
    .multiSelect()
    .grow()
    .minH(0)
    .ariaLabel("Outline")
    .onSelectionChange(({ values, focus }) =>
      store.selectOutline(values.map(storeId), storeId(focus)),
    )
    .onRename((id, name) => {
      const message = outlineMenuIds.get().has(id)
        ? store.setMenuProp(id, "name", name)
        : store.renameObject(id === OUTLINE_FORM ? "" : id, name);
      if (message) opts.onRejected(message);
    })
    .onRowToggle((id, toggle, on) => {
      if (toggle === "lock-all") cx.dispatch("format-lock");
      else if (toggle === "locked" || toggle === "hidden") store.setDesignFlag(id, toggle, on);
    })
    // Controls reorder among themselves, and into or out of a container;
    // nothing lands beside the form or inside a control that holds none.
    .sortable(
      (move) =>
        !move.ids.includes(OUTLINE_FORM) &&
        !move.ids.includes(OUTLINE_MENUS) &&
        !move.ids.some((id) => outlineMenuIds.get().has(id)) &&
        move.parent !== null &&
        (move.parent === OUTLINE_FORM || outlineContainers.get().has(move.parent)),
    )
    .onReorder(
      (move) =>
        void store.placeInStack(
          move.ids,
          move.index,
          move.parent === OUTLINE_FORM || move.parent === null ? "" : move.parent,
        ),
    )
    // The tree owns its plain keys; Delete here means the selected control.
    .onKeys((key, preventDefault) => {
      if ((key === "Delete" || key === "Backspace") && store.selected.get().length) {
        preventDefault();
        cx.dispatch("delete");
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      // The menu rows: their handler, or the Menu Editor.
      if (detail.id === OUTLINE_MENUS || outlineMenuIds.get().has(detail.id)) {
        const item = store.menus.get().find((m) => m.id === detail.id);
        openContextMenu(
          detail.x,
          detail.y,
          [
            ...(item && !item.separator
              ? [
                  {
                    label: "View Code",
                    iconName: "script",
                    action: () => showMenuHandler(project.activeForm.get(), item.id),
                  },
                ]
              : []),
            { label: "Menu Editor", iconName: "menu", action: () => dock.show("menus") },
          ],
          environment(),
        );
        return;
      }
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
      const open = [
        OUTLINE_FORM,
        OUTLINE_MENUS,
        ...outlineContainers.get(),
        ...store.menus.get().map((m) => m.id),
      ].filter((id) => !collapsed.has(id));
      untrack(() =>
        outlineTree
          .nodes(nodes)
          .expanded(open)
          .values(selection.length ? selection : [OUTLINE_FORM]),
      );
    }),
  );
  const outline = new Box().flexCol().grow().minH(0).child(outlineTree);

  // ── Designers: one per open form tab — a DesignSurface over real, inert
  // control widgets, bound to THAT form's store (its selection, tool and
  // items), framed and on an Artboard. Built when its tab first shows and
  // disposed with the tab. While an Artboard handle drags, the form follows
  // it live; the commit is one undo step and a cancel puts the stored size
  // back. ─────────────────────────────────────────────────────────────────
  // Popups ride the window's own environment (the owner the menu belongs to).
  const environment = () => window.requireEnvironment();
  const designers = new Map<string, DesignSurface>();
  function buildDesigner(formId: string, form: WrenchStore): Artboard {
    const resizing = signal<DesignSize | null>(null);
    const formSize = computed(() => resizing.get() ?? form.formSize.get());
    const surface = new DesignSurface()
      .minItemSize(10)
      .bindSize(formSize)
      .bindSelection(form.selection)
      .bindTool(form.tool)
      .bindItems(form.items, (item: WrenchDesignItem) => {
        const kind = controlType(item.control.type);
        const instance = kind.build("design", item.control.props);
        // Push live prop edits (the Properties window) into the retained widget.
        effect(() => {
          const control = controlById(form.doc.get(), item.id);
          if (!control) return;
          for (const [key, value] of Object.entries(control.props)) instance.set(key, value);
        });
        return instance.widget;
      })
      .onChange((change) => form.applyChange(change));
    // ── Tab Order view: every control wears its place in the Tab order; clicking
    // controls in turn numbers them from 0 (each click is one undo step, and
    // VB6's renumbering keeps the rest in order). The overlay takes the
    // pointer, so the form cannot be edited by accident; Esc or the toolbar
    // button leaves the mode. ────────────────────────────────────────────────
    effect(() => {
      // Only the form in front numbers its controls.
      const on = tabOrderMode.get() && !running.get() && project.activeForm.get() === formId;
      untrack(() => {
        if (!on) {
          surface.overlay(null);
          return;
        }
        form.pointerTool();
        form.selection.set([]);
        let next = 0;
        const layer = new Box().cursor("pointer").ariaLabel("Tab order");
        layer.onClick((event) => {
          const bounds = layer.measure();
          const x = event.x - bounds.left;
          const y = event.y - bounds.top;
          // The innermost control under the press (inside its container).
          const hit = hitItem(surface.placed(), x, y, () => true);
          if (!hit) return;
          form.setTabIndex(hit.id, next);
          next = Math.min(next + 1, form.doc.get().controls.length - 1);
        });
        layer.own(
          effect(() => {
            const doc = form.doc.get();
            const placed = surface.placed();
            const old = [...layer.childNodes];
            layer.replaceChildren(
              tabOrder(doc).map((c) => {
                const at = absoluteRect(placed, c.id);
                return new Badge(String(c.tabIndex))
                  .absolute()
                  .left(at?.x ?? c.x)
                  .top(at?.y ?? c.y)
                  .rounded(0)
                  .padX(5)
                  .padY(1)
                  .size(16)
                  .lineHeight(1)
                  .weight(700)
                  .bg(accent())
                  .color(bgWindow())
                  .noPointer();
              }),
            );
            for (const node of old) node.dispose();
          }),
        );
        surface.overlay(layer);
      });
    });

    // The form paints the window colour (or its own BackColor).
    effect(() => {
      const color = form.doc.get().form.backColor;
      // A file can carry a colour hexColor refuses. Paint the theme instead of
      // throwing out of this effect, which would leave the artboard blank.
      surface.bg(color && HEX_COLOR.test(color) ? hexColor(color) : bgWindow());
    });

    // The form wears the window frame it will run in — the system's own
    // titlebar, buttons and edges, tracking Caption / BorderStyle / ControlBox /
    // MinButton / MaxButton — as the WinForms designer draws it. Width/Height
    // stay the client area; the frame is drawn around it. A press on its
    // titlebar selects the form.
    // A form with menu items shows the titlebar menu's chevron; pressing the
    // title opens a picture of that menu, and picking an item opens its
    // Click handler (as double-clicking a control does).
    const frame = new WindowFramePreview(surface)
      .bindLook(computed(() => formFrameLook(form.doc.get().form, form.doc.get().menus.length > 0)))
      .bindClientSize(formSize)
      .onTitlebarPress(() => form.selectObject(""))
      .onTitlePress((sample) =>
        openMenu(
          {
            x: sample.left,
            y: sample.bottom,
            items: () =>
              designMenuRows(menuTree(form.doc.get().menus), (id) => showMenuHandler(formId, id)),
          },
          environment(),
        ),
      );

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
          // Anchored controls follow the edges while the handle drags.
          form.previewFormSize({ width, height });
          return;
        }
        resizing.set(null);
        form.previewFormSize(null);
        if (phase === "commit") form.resizeForm(width, height);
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
    surface.onContextMenu((sample) => {
      // A right-click on an unselected control selects it first; on the bare
      // form it leaves the selection alone (Paste lands on the form).
      if (sample.itemId) form.selectOnly(sample.itemId);
      openContextMenu(sample.x, sample.y, designerMenuItems(), environment());
    });
    // Double-click a control (or the form) → its default event's handler,
    // created when missing (VB6). The form's default event is Load.
    surface.onActivate((id) => {
      if (id === null) {
        showHandler(formId, FORM_OBJECT, "Load");
        return;
      }
      const control = controlById(form.doc.get(), id);
      const event = control ? controlType(control.type).events[0] : undefined;
      if (control && event) showHandler(formId, control.name, event.name);
    });
    // Read-only while the program runs (or a peer has no host).
    stage.bindInert(locked);
    designers.set(formId, surface);
    stage.own(() => {
      if (designers.get(formId) === surface) designers.delete(formId);
    });
    return stage;
  }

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

  // ── Center: the document well — a Design and a Code tab per form, a Code
  // tab per module, as the project store lists them. Each pane is built the
  // first time its tab shows (under its own reactive root: DocumentTabs calls
  // the factory from inside its own effect) and disposed when it closes. ───
  const codeViews = new Map<string, CodeView>();
  /** Bumped when a Code tab is built or disposed (the map is not reactive). */
  const codeViewsChanged = signal(0);
  let collaborate: ((unit: string) => Promise<CodeCollaboration | null>) | null = null;
  /** Each unit's marks (live checks, a Run's errors), kept while its Code
   *  tab is closed so it shows them when it opens. */
  const unitDiagnostics = signal<ReadonlyMap<string, readonly CodeEditorDiagnostic[]>>(new Map());
  const projectForms = computed(() => preludeForms(project.project.get().forms));
  const moduleName = (id: string) =>
    computed(() => project.modules.get().find((m) => m.id === id)?.name ?? "");
  const unitName = (id: string) => project.storeOf(id)?.formName.get() ?? moduleName(id).get();

  function formSource(form: WrenchStore, id: string): CodeSource {
    return {
      code: form.code,
      className: form.formName,
      eventObjects: form.eventObjects,
      running: form.running,
      readOnly: form.readOnly,
      completion: computed(() => {
        const own =
          outlineOf(form.code.get()).classes.find((c) => c.name === form.formName.get())?.members ??
          [];
        return completionSymbols(
          form.doc.get().controls,
          own,
          projectForms.get(),
          form.doc.get().controls,
          form.doc.get().menus,
        );
      }),
      procedureKind: "method",
      setCode: (code) => form.setCode(code),
      ensureHandler: (object, event) => form.ensureHandler(object, event),
      addProcedure: (kind, name, params) => form.addProcedure(kind, name, params),
      debug: codeDebug(id),
    };
  }
  function codeDebug(unit: string): CodeSource["debug"] {
    const bp = opts.breakpoints;
    return {
      breakpoints: computed(() => bp.lines.get().get(unit) ?? []),
      toggle: (line) => bp.toggle(unit, line),
      set: (lines) => bp.set(unit, lines),
      shift: (after, delta) => bp.shift(unit, after, delta),
      executionLine: computed(() => {
        const pause = opts.pause.get();
        return pause && pause.unit === unit ? pause.line : null;
      }),
      paused,
      async tip(expression) {
        if (!paused.get()) return null;
        const r = await opts.debug.evaluate(expression, selectedFrame.get());
        return r.ok ? `${expression} = ${r.value.value}` : null;
      },
    };
  }
  function moduleSource(id: string): CodeSource {
    return {
      code: project.moduleCode(id),
      className: moduleName(id),
      eventObjects: { get: () => [] },
      running: project.running,
      readOnly: project.readOnly,
      completion: computed(() => completionSymbols([], [], projectForms.get(), null)),
      procedureKind: "static",
      setCode: (code) => project.setModuleCode(id, code),
      ensureHandler: () => null,
      addProcedure: (kind, name, params) => project.addModuleProcedure(id, kind, name, params),
      debug: codeDebug(id),
    };
  }
  function buildCode(unit: string): CodeView {
    const form = project.storeOf(unit);
    const code = buildCodeView(form ? formSource(form, unit) : moduleSource(unit), {
      libraryScope: opts.libraryScope,
      window,
      onShow: () => project.openCode(unit),
      pickText: opts.pickText,
    });
    effect(() => code.setDiagnostics(unitDiagnostics.get().get(unit) ?? []));
    codeViews.set(unit, code);
    codeViewsChanged.set(codeViewsChanged.get() + 1);
    code.pane.own(() => {
      if (codeViews.get(unit) === code) codeViews.delete(unit);
      codeViewsChanged.set(codeViewsChanged.get() + 1);
    });
    if (collaborate) void bindShared(unit, code, collaborate);
    return code;
  }
  /** Bind a Code tab to its shared text, unless the session changed (or the
   *  tab closed) while the registration was being built. */
  async function bindShared(
    unit: string,
    code: CodeView,
    provider: (unit: string) => Promise<CodeCollaboration | null>,
  ): Promise<void> {
    const shared = await provider(unit);
    if (shared && collaborate === provider && codeViews.get(unit) === code)
      code.bindCollaboration(shared);
  }
  /** The unit's Code tab, open and in front, with its editor. */
  function openCode(unit: string): CodeView | null {
    project.openCode(unit);
    return codeViews.get(unit) ?? null;
  }
  function showHandler(formId: string, object: string, event: string): void {
    openCode(formId)?.showHandler(object, event);
  }
  /** A menu item's Click handler (its Handler method, or <Name>_Click),
   *  created when missing, shown in its form's Code tab. */
  function showMenuHandler(formId: string, id: string): void {
    const caret = project.storeOf(formId)?.ensureMenuHandler(id);
    if (caret) openCode(formId)?.reveal(caret);
  }
  const activeTabInfo = computed(() => parseTabId(project.activeTab.get() ?? ""));
  /** The unit the well is showing (a form or module id), if any. */
  const activeUnit = () => activeTabInfo.get()?.unit ?? null;
  // The window's history: the Code tab in front has its editor's (named
  // typing steps, or the session's per-peer undo); otherwise the active
  // form's model history. The document menu, the History panel and the
  // toolbar all read this one object — never the model's directly, or a
  // Code-tab Undo would rewind a hidden design change.
  history = computed<CodeHistory>(() => {
    const tab = activeTabInfo.get();
    codeViewsChanged.get();
    const view = tab?.kind === "code" ? codeViews.get(tab.unit) : undefined;
    return view ? view.history.get() : project.active.get().history;
  });
  effect(() => opts.onWindowHistory(history.get()));
  // Undo/Redo enablement follows the history's own change reports.
  const historyTick = signal(0);
  effect(() => {
    const unsubscribe = history.get().subscribe(() => historyTick.set(historyTick.get() + 1));
    onCleanup(unsubscribe);
  });

  // One DocumentTab object per tab id, so the strip retains its rows.
  const tabObjects = new Map<string, DocumentTab>();
  const tabList = computed<readonly DocumentTab[]>(() =>
    project.tabs.get().map((tab) => {
      let entry = tabObjects.get(tab.id);
      if (!entry) {
        const isModule = !project.storeOf(tab.unit);
        entry = {
          id: tab.id,
          title: computed(
            () => `${unitName(tab.unit)} [${tab.kind === "design" ? "Design" : "Code"}]`,
          ),
          icon: tab.kind === "design" ? "wrench" : isModule ? "file-text" : "script",
          closable: true,
        };
        tabObjects.set(tab.id, entry);
      }
      return entry;
    }),
  );
  const tabs = new DocumentTabs()
    .grow()
    .minH(0)
    .bindTabs(tabList)
    .bindActive(project.activeTab)
    .pane((tab) =>
      untrack(() =>
        reactiveRoot((dispose) => {
          const info = parseTabId(tab.id)!;
          const form = project.storeOf(info.unit);
          const pane: Widget =
            info.kind === "design" && form
              ? buildDesigner(info.unit, form)
              : buildCode(info.unit).pane;
          pane.own(dispose);
          return pane;
        }),
      ),
    )
    .emptyState(
      new EmptyState("Open a form or a module from the Project Explorer (double-click it)."),
    )
    .onClose((id) => {
      project.closeTab(id);
      tabObjects.delete(id);
    })
    .onReorder((source, target, after) => {
      const ids = project.tabs.get().map((t) => t.id);
      const from = ids.indexOf(source);
      if (from < 0) return;
      ids.splice(from, 1);
      const to = ids.indexOf(target);
      if (to < 0) return;
      ids.splice(after ? to + 1 : to, 0, source);
      project.reorderTabs(ids);
    });

  // ── Output: System.print, compile and runtime errors (click → the line) ──
  const output = new Console({ prompt: false })
    .grow()
    .minH(0)
    .onLinkActivate((entry) => {
      const link = entry.link ?? "";
      const at = link.lastIndexOf(":");
      const line = Number(link.slice(at + 1));
      if (at > 0 && line > 0) showCodeAt(link.slice(0, at), line);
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

  // ── Project Explorer: the project, its forms and its modules as a Tree
  // (VB6's Project window). A double-click (or Enter) opens a form's designer
  // or a module's code; F2 renames (a form's class, a module's class line
  // follow); the play toggle marks the startup form. Its buttons and
  // right-click menu act on the selected row. ─────────────────────────────
  const EXPLORER_ROOT = "*project";
  const FORMS_FOLDER = "*forms";
  const MODULES_FOLDER = "*modules";
  const explorerNodes = computed((): TreeNode[] => {
    const p = project.project.get();
    return [
      {
        id: EXPLORER_ROOT,
        label: opts.projectTitle.get(),
        icon: "wrench",
        renamable: false,
        children: [
          {
            id: FORMS_FOLDER,
            label: "Forms",
            icon: "folder",
            renamable: false,
            children: p.forms.map((f) => ({
              id: f.id,
              label: f.doc.form.name,
              icon: "window-frame",
              toggles: [
                {
                  id: "startup",
                  icon: "play",
                  label: "Startup form",
                  on: p.project.startup === f.id,
                },
              ],
            })),
          },
          ...(p.modules.length
            ? [
                {
                  id: MODULES_FOLDER,
                  label: "Modules",
                  icon: "folder",
                  renamable: false,
                  children: p.modules.map((m) => ({
                    id: m.id,
                    label: m.name,
                    icon: "file-text",
                  })),
                },
              ]
            : []),
        ],
      },
    ];
  });
  // The row the Explorer's commands act on: a form or a module.
  const explorerPick = signal<string | null>(null);
  const isUnit = (id: string | null): id is string =>
    id !== null && !id.startsWith("*") && !!unitName(id);
  const pickedUnit = (): string | null => {
    const picked = explorerPick.get();
    return isUnit(picked) ? picked : activeUnit();
  };
  const isForm = (id: string | null) => id !== null && !!project.storeOf(id);
  function renameUnit(id: string, name: string): void {
    const form = project.storeOf(id);
    const message = form ? form.renameObject("", name) : project.renameModule(id, name);
    if (message) opts.onRejected(message);
  }
  const explorerTree = new Tree()
    .expanded([EXPLORER_ROOT, FORMS_FOLDER, MODULES_FOLDER])
    .grow()
    .minH(0)
    .ariaLabel("Project Explorer")
    .onSelect((id) => explorerPick.set(id))
    .onActivate((id) => {
      if (isForm(id)) project.openDesign(id);
      else if (isUnit(id)) project.openCode(id);
    })
    .onRename((id, name) => {
      if (isUnit(id)) renameUnit(id, name);
    })
    .onRowToggle((id, toggle, on) => {
      if (toggle === "startup" && on) project.setInfo({ startup: id });
    })
    .onKeys((key, preventDefault) => {
      const unit = explorerPick.get();
      if ((key === "Delete" || key === "Backspace") && isUnit(unit)) {
        preventDefault();
        opts.onRemove(unit);
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      explorerPick.set(detail.id);
      openContextMenu(detail.x, detail.y, explorerMenuItems(detail.id), environment());
    });
  // The row of whatever the well shows, unless the user picked another.
  explorerTree.own(
    effect(() => {
      const nodes = explorerNodes.get();
      const unit = activeUnit();
      untrack(() => {
        explorerTree.nodes(nodes);
        if (unit) {
          explorerPick.set(unit);
          explorerTree.value(unit);
        }
      });
    }),
  );
  function explorerMenuItems(id: string): MenuItem[] {
    const unit = isUnit(id) ? id : null;
    const form = unit !== null && isForm(unit);
    const name = unit ? unitName(unit) : "";
    return [
      ...(unit
        ? [
            {
              label: "View Code",
              iconName: "script",
              action: () => project.openCode(unit),
            },
            ...(form
              ? [
                  {
                    label: "View Object",
                    iconName: "wrench",
                    action: () => project.openDesign(unit),
                  },
                ]
              : []),
            { separator: true },
          ]
        : []),
      {
        label: "Add Form",
        iconName: "window-frame",
        disabled: running.get(),
        action: () => cx.dispatch("add-form"),
      },
      {
        label: "Add Module",
        iconName: "file-text",
        disabled: running.get(),
        action: () => cx.dispatch("add-module"),
      },
      ...(unit
        ? [
            { separator: true },
            {
              label: "Rename",
              iconName: "pencil",
              disabled: running.get(),
              action: () => void explorerTree.beginRename(unit),
            },
            {
              label: `Remove ${name}`,
              iconName: "delete",
              disabled: running.get(),
              action: () => opts.onRemove(unit),
            },
            ...(form
              ? [
                  {
                    label: "Set as Startup",
                    iconName: "play",
                    indicator: "check" as const,
                    current: project.info.get().startup === unit,
                    action: () => project.setInfo({ startup: unit }),
                  },
                ]
              : []),
          ]
        : []),
      { separator: true },
      {
        label: "Project Properties…",
        iconName: "settings-cog",
        disabled: running.get(),
        action: opts.onProjectProperties,
      },
    ];
  }
  const explorerTool = (icon: string, tip: string, run: () => void) =>
    new ToolButton().icon(icon).tooltip(tip).ariaLabel(tip).onClick(run);
  const explorerPanel = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Project")
    .children([
      new Toolbar().flexNone().children([
        explorerTool("script", "View Code", () => {
          const unit = pickedUnit();
          if (unit) project.openCode(unit);
        }).bindDisabled(computed(() => !isUnit(pickedUnit()))),
        explorerTool("wrench", "View Object", () => {
          const unit = pickedUnit();
          if (isForm(unit)) project.openDesign(unit!);
        }).bindDisabled(computed(() => !isForm(pickedUnit()))),
        new ToolbarSeparator(),
        // The project's shape is locked while it runs; its code is not.
        explorerTool("window-frame", "Add Form", () => cx.dispatch("add-form")).bindDisabled(
          running,
        ),
        explorerTool("file-text", "Add Module", () => cx.dispatch("add-module")).bindDisabled(
          running,
        ),
        explorerTool("delete", "Remove", () => {
          const unit = pickedUnit();
          if (unit) opts.onRemove(unit);
        }).bindDisabled(computed(() => running.get() || !isUnit(pickedUnit()))),
      ]),
      explorerTree,
    ]);

  // ── Form Layout: a picture of the desktop with each form's window where it
  // will open (VB6's Form Layout window). A Manual form sits at its Left/Top,
  // a Center Screen form in the middle, and a Windows Default one — placed
  // by the desktop's own cascade, which Wrench cannot know ahead of time — at
  // the top left, dimmed. Dragging a form (on the shared DesignSurface) makes
  // it Manual at that spot: one undo step on that form. Sizes are the forms'
  // client areas, to scale; the window frame is left out. ──────────────────
  const screen = opts.screenSize();
  // The picture is ~220px wide whatever the desktop is.
  const scale = Math.max(1, screen.width / 220);
  interface LayoutItem extends DesignItem {
    formId: string;
  }
  const layoutRetained = new Map<string, LayoutItem>();
  const layoutRect = (f: FormDoc["form"], index: number) => {
    const w = f.width / scale;
    const h = f.height / scale;
    if (f.startPosition === "manual") return { x: f.left / scale, y: f.top / scale, w, h };
    if (f.startPosition === "center")
      return { x: (screen.width / scale - w) / 2, y: (screen.height / scale - h) / 2, w, h };
    return { x: 4 + index * 4, y: 4 + index * 4, w, h };
  };
  const layoutItems = computed<readonly LayoutItem[]>(() => {
    const forms = project.project.get().forms;
    const live = new Set(forms.map((f) => f.id));
    for (const id of layoutRetained.keys()) if (!live.has(id)) layoutRetained.delete(id);
    return forms.map((f, index) => {
      const r = layoutRect(f.doc.form, index);
      let item = layoutRetained.get(f.id);
      if (!item) {
        item = { id: f.id, formId: f.id, x: 0, y: 0, width: 1, height: 1, resizable: false };
        layoutRetained.set(f.id, item);
      }
      item.x = Math.round(r.x);
      item.y = Math.round(r.y);
      item.width = Math.max(4, Math.round(r.w));
      item.height = Math.max(4, Math.round(r.h));
      return item;
    });
  });
  // The picked form is the active one; picking another opens its designer.
  const layoutSelection: Signal<string[]> = {
    get: () => [project.activeForm.get()],
    set(ids) {
      const id = ids[0];
      if (id && id !== project.activeForm.get()) project.openDesign(id);
    },
  };
  const layoutSurface = new DesignSurface()
    .minItemSize(4)
    .grid(1)
    .snap(false)
    .showGrid(false)
    .bindSize(
      signal({
        width: Math.round(screen.width / scale),
        height: Math.round(screen.height / scale),
      }),
    )
    .bindSelection(layoutSelection)
    .bindTool(signal<DesignTool>({ kind: "pointer" }))
    .bindItems(layoutItems, (item: LayoutItem) => {
      const form = project.storeOf(item.formId);
      const caption = computed(() => form?.doc.get().form.caption ?? "");
      return new Box()
        .fill()
        .bg(bgWindow())
        .border(fg(0.5))
        .bindOpacity(computed(() => (form?.doc.get().form.startPosition === "default" ? 0.55 : 1)))
        .clip()
        .child(new Label().bindText(caption).size(10).padX(2).ellipsis().bg(accent(0.25)));
    })
    .onChange((change) => {
      if (change.type !== "move") return;
      for (const id of change.ids) {
        const item = layoutRetained.get(id);
        const form = project.storeOf(id);
        if (!item || !form) continue;
        form.placeForm((item.x + change.dx) * scale, (item.y + change.dy) * scale);
      }
    })
    .bg(accent(0.18));
  const layoutReadout = computed(() => {
    const f = store.doc.get().form;
    const where =
      f.startPosition === "manual"
        ? `Manual at ${f.left}, ${f.top}`
        : f.startPosition === "center"
          ? "Center Screen"
          : "Windows Default";
    return `${f.name}: ${where}`;
  });
  const layoutPanel = new Box()
    .flexCol()
    .gap(6)
    .p(6)
    .grow()
    .minH(0)
    .scrollY()
    .ariaLabel("Form Layout")
    .children([
      new Box().flexNone().border(fg(0.35)).child(layoutSurface),
      new Label().bindText(layoutReadout).size(12).color(fg(0.7)).ellipsis(),
      new Label("Drag a form to where its window should open.").size(12).color(fg(0.55)),
    ]);

  // ── Object Browser ────────────────────────────────────────────────────
  // A double-click types into the code in front (or the active form's).
  const browser = buildObjectBrowser(opts.browserLibraries, (text) => {
    const unit = codeActive() ? activeUnit() : project.activeForm.get();
    if (unit) openCode(unit)?.insert(text);
  });

  // ── Locals + Call Stack. Built here, not in the panels' content factories:
  // DockLayout calls those from inside its own render, which would own (and
  // later dispose) their bindings. ──────────────────────────────────────
  const debugPanelOpts = {
    pause: opts.pause,
    frame: selectedFrame,
    unitName,
    children: (ref: WrenValueRef) => opts.debug.children(ref),
    onFrame: (frame: number) => showFrame(frame),
  };
  const localsPanel = buildLocalsPanel(debugPanelOpts);
  const callStackPanel = buildCallStackPanel(debugPanelOpts);

  const menuEditor = buildMenuEditor(store, {
    viewCode: (id) => showMenuHandler(project.activeForm.get(), id),
    onRejected: (message) => opts.onRejected(message),
    environment,
    locked,
  });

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
      id: "explorer",
      title: "Project",
      icon: "folder",
      minWidth: 160,
      content: () => explorerPanel,
    })
    .panel({
      id: "layout",
      title: "Form Layout",
      icon: "monitor",
      minWidth: 160,
      content: () => layoutPanel,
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
      id: "locals",
      title: "Locals",
      icon: "list-box",
      minWidth: 200,
      content: () => localsPanel,
    })
    .panel({
      id: "callstack",
      title: "Call Stack",
      icon: "blocks",
      minWidth: 200,
      content: () => callStackPanel,
    })
    .panel({
      id: "browser",
      title: "Object Browser",
      icon: "library",
      minWidth: 280,
      content: () => browser.root.grow().minH(0),
    })
    .panel({
      id: "history",
      title: "History",
      icon: "clock",
      minWidth: 200,
      content: () => opts.historyPanel(window),
    })
    .panel({
      id: "menus",
      title: "Menu Editor",
      icon: "menu",
      minWidth: 200,
      content: () => menuEditor,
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
    tool("play", "Start (F5)", () => cx.dispatch("run"))
      .bindTooltip(computed(() => (paused.get() ? "Continue (F5)" : "Start (F5)")))
      .bindDisabled(computed(() => running.get() && !paused.get())),
    tool("stop", "End", () => cx.dispatch("end")).bindDisabled(computed(() => !running.get())),
    tool("reload", "Restart (Shift+F5)", () => cx.dispatch("restart")).bindDisabled(
      computed(() => !running.get()),
    ),
    tool("zap", "Apply Code Changes", () => cx.dispatch("apply-code")).bindDisabled(
      computed(() => !codePending.get()),
    ),
    // Make App (F10): the project becomes a Start-menu app that runs with no IDE.
    tool("app", "Make App…", () => opts.onMakeApp()).bindDisabled(running),
    new ToolbarSeparator(),
    // The debugger: Break, the three steps, a breakpoint on the caret's line
    // and Quick Watch. Continue is the Start button in break mode.
    tool("pause", "Break (Ctrl+Break)", () => cx.dispatch("debug-break")).bindDisabled(
      computed(() => !running.get() || paused.get()),
    ),
    tool("arrow-bar-down", "Step Into (F8)", () => cx.dispatch("debug-step-into")).bindDisabled(
      computed(() => running.get() && !paused.get()),
    ),
    tool("forward", "Step Over (Shift+F8)", () => cx.dispatch("debug-step-over")).bindDisabled(
      computed(() => !paused.get()),
    ),
    tool("arrow-bar-up", "Step Out (Ctrl+Shift+F8)", () =>
      cx.dispatch("debug-step-out"),
    ).bindDisabled(computed(() => !paused.get())),
    tool("circle", "Toggle Breakpoint (F9)", () =>
      cx.dispatch("debug-toggle-breakpoint"),
    ).bindDisabled(computed(() => !codeActive())),
    tool("search", "Quick Watch (Shift+F9)", () => cx.dispatch("debug-quick-watch")).bindDisabled(
      computed(() => !paused.get()),
    ),
    new ToolbarSeparator(),
    tool("script", "View Code (F7)", () => cx.dispatch("view-code")).bindActive(
      computed(() => activeTabInfo.get()?.kind === "code"),
    ),
    tool("wrench", "View Object (Shift+F7)", () => cx.dispatch("view-object")).bindActive(
      computed(() => activeTabInfo.get()?.kind === "design"),
    ),
    tool("numbered-list", "Tab Order", () => cx.dispatch("tab-order"))
      .bindActive(tabOrderMode)
      .bindDisabled(running),
    new ToolbarSeparator(),
    // In the Code tab these drive the code editor's own history.
    tool("undo", "Undo", () => cx.dispatch("undo")).bindDisabled(
      // The Code tab's editor answers only on request (a renderer round
      // trip), so there the buttons stay live, as before.
      computed(
        () => (historyTick.get(), store.doc.get(), !codeActive() && !history.get().canUndo()),
      ),
    ),
    tool("redo", "Redo", () => cx.dispatch("redo")).bindDisabled(
      computed(
        () => (historyTick.get(), store.doc.get(), !codeActive() && !history.get().canRedo()),
      ),
    ),
    tool("clock", "History", () => opts.onHistory()),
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
    tool("folder", "Project Explorer", () => dock.toggle("explorer")).bindActive(
      dock.isVisible("explorer"),
    ),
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
    tool("menu", "Menu Editor", () => dock.toggle("menus")).bindActive(dock.isVisible("menus")),
    tool("monitor", "Form Layout", () => dock.toggle("layout")).bindActive(
      dock.isVisible("layout"),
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
    if (codeActive() && !global.includes(command.type) && !command.type.startsWith("debug-"))
      return;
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
    .bindText(
      computed(() =>
        paused.get()
          ? "Break mode — the program is stopped. Continue (F5) or step (F8); a code edit applies to the stopped program: the stopped call finishes its old code."
          : "Running — the forms are locked until the program ends. Code edits apply to the running program.",
      ),
    )
    .bindVisible(running);
  toolbox.bindInert(locked);
  outline.bindInert(locked);
  layoutPanel.bindInert(locked);
  const runBadge = new Label()
    .bindText(
      computed(() => {
        const state = opts.runState.get();
        if (paused.get()) return "Break";
        return state === "running" ? "Running" : state === "starting" ? "Starting…" : "Design";
      }),
    )
    .color(fg(0.6))
    .mL(12);

  statusbar.child(runBadge);
  const shareStatus = new ShareStatus().mL(10).onClick(() => opts.onShareStatusClick());
  statusbar.child(shareStatus);
  // A YoreLink peer's session line ("Connecting to host…"), as Text shows it.
  const bannerText = signal<string | null>(null);
  const banner = new Notice()
    .flexNone()
    .padX(10)
    .padY(4)
    .size(13)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() === null));
  window.flexCol().fill().bg(bgWindow()).color(fg());
  // Print…'s pages are composed here and never show.
  const printHost = new PrintHost();
  const root = window.children([
    toolbar,
    formatToolbar,
    banner,
    lockout,
    dock,
    statusbar,
    printHost,
  ]);
  function showCodeAt(unit: string, line: number): void {
    openCode(unit)?.reveal({ line, col: 1 });
  }
  return {
    root,
    dock,
    surface: () => designers.get(project.activeForm.get()) ?? null,
    tabs,
    grid,
    formatMenuItems,
    output(entry: RunOutput) {
      output.appendEntries({
        kind: entry.kind,
        text: entry.text,
        ...(entry.line !== undefined && entry.unit ? { link: `${entry.unit}:${entry.line}` } : {}),
      });
    },
    clearOutput() {
      output.clear();
    },
    print(entry: RunOutput) {
      immediate.appendEntries({ kind: entry.kind, text: entry.text });
    },
    printProject(what: PrintWhat, projectName: string, options: PrintOptions) {
      // Range: Project prints every form, then every module; Current Module
      // prints the module in front (a module's Code tab), else the active form.
      const p = project.project.get();
      const unit = activeUnit();
      const mod = unit ? p.modules.find((m) => m.id === unit) : undefined;
      const job =
        what.range === "project"
          ? printJob(
              p.forms.map((f) => f.doc),
              what,
              projectName,
              p.modules,
            )
          : mod
            ? printJob([], what, projectName, [mod])
            : printJob(store.doc.get(), what, projectName);
      printHost.printContent(job, options);
    },
    debugMenuItems,
    selectedFrame: () => selectedFrame.get(),
    watchExpressions: () => watches.get(),
    setWatchValues(values: readonly string[]) {
      watchValues.set(values);
    },
    setDiagnostics(byUnit: ReadonlyMap<string, readonly CodeEditorDiagnostic[]>) {
      unitDiagnostics.set(byUnit);
    },
    showCode: showCodeAt,
    history,
    setCodeCollaboration(provider: ((unit: string) => Promise<CodeCollaboration | null>) | null) {
      collaborate = provider;
      for (const [unit, code] of codeViews) {
        if (provider) void bindShared(unit, code, provider);
        else code.bindCollaboration(null);
      }
    },
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
    setBanner: (text: string | null) => bannerText.set(text),
  };
}

export function buildWrenchView(
  window: Window,
  project: ProjectStore,
  opts: WrenchViewOpts,
): WrenchViewHandle {
  return mountView(window, (cx) => wrenchView(cx, project, opts));
}
