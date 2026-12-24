import { itemAt } from "../../sdk/std/array.ts";
import { MeshView } from "../../sdk/gui/mesh.ts";
// Wrench IDE body — the toolkit tree for ONE project window: a main toolbar
// (Run, Project Preferences, Make App and a search field that is
// also the command palette; no menubar — the title palette holds every
// command), a DockLayout with the Toolbox and Outline (left), the
// Project Explorer and Properties (right) and the
// Output / Immediate / Watches / Locals / Call Stack group (bottom) around a
// DocumentLayout well: a `Form1 [Design]` tab per open form (a DesignSurface
// hosting REAL retained control widgets under its capture layer, framed, on
// an Artboard), a `[Code]` tab per open form or module (code-view.ts), and a
// status bar reading out the selection's name + geometry. The panels act on
// the ACTIVE form (the project store's follow store); every designer and
// code pane is bound to its own form or module. While a Run is live the
// designers are read-only and say so. Format and edit commands come from one
// table (format.ts) whether they are reached from a toolbar, the designer's
// right-click menu, or the title palette.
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
  Button,
  CodeEditor,
  MarkdownView,
  Console,
  Notice,
  ShareStatus,
  type DesignSurface,
  DockLayout,
  EmptyState,
  FormRow,
  Icon,
  Input,
  dangerColor,
  PropertyGrid,
  SearchField,
  Select,
  Spacer,
  SplitView,
  Canvas,
  StatusBar,
  Toolbar,
  ToolPalette,
  ToolbarItem,
  ToolbarSeparator,
  Tree,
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
  dangerColor as danger,
  foregroundColor as fg,
  warningColor,
  inputColor,
  transparentColor,
  windowColor as bgWindow,
  type CodeEditorDiagnostic,
  type DesignSize,
  type ReadSignal,
  type RightClickSample,
  type TreeNode,
  type Widget,
  type ShareStatusInfo,
  type PrintOptions,
  type Popover,
  type PropertyFormulaRequest,
  type Window,
  type EditOperation,
  Command,
  openPopover,
  Menu,
  Style,
  Text,
  ListView,
} from "../../sdk/gui/toolkit.ts";
import { recordView } from "./record-view.ts";

import { onCleanup, root as reactiveRoot } from "../../sdk/std/signal.ts";
import { DocumentLayout, type DocumentLayoutTab } from "../../sdk/gui/document-layout.ts";
import type { ControlPacks, LibraryWatch } from "./library-watch.ts";
import { createLinkedSteps, lastStepId } from "../../sdk/lib/history/linked.ts";
import { notify } from "../../sdk/system/notify.ts";
import { createReferencesView } from "../../sdk/wren/language/refactor-view.ts";
import {
  createProblemsView,
  problemsSummary,
  sortProblems,
  type Problem,
} from "../../sdk/wren/language/problems-view.ts";
import { createWrenchRefactor } from "./refactor.ts";
import { liveMenu, openContextMenu, openMenu } from "../../sdk/gui/menu.ts";
import { formatShortcut, mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import { standardChord } from "../../sdk/gui/shortcuts.ts";
import { FORMAT_COMMANDS, FORMAT_GROUP_LABELS, type FormatGroup } from "./format.ts";
import { snapStep, type WrenchSettings } from "./settings.ts";
import { colorOf } from "../../sdk/wren/runtime/controls/appearance.ts";
import { projectPropertiesBody } from "./project-properties-view.ts";
import {
  builtinControlType,
  controlShape,
  type AnyControlInstance,
} from "../../sdk/wren/runtime/controls/registry.ts";
import {
  FORM_MIN,
  GRID,
  USER_CONTROL_MIN,
  controlById,
  isLocked,
  flowOfControl,
  slotNames,
  trayItemById,
  withMobileOverrides,
  type ControlSpec,
  type OutlineEntry,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  TRAY_KINDS_ALL,
  trayKind,
  trayRowValue,
  trayRowWith,
  type TrayItemSpec,
} from "../../sdk/wren/runtime/tray-model.ts";
import { bindingMenuEntries, buildBindingEditor } from "./binding-editor.ts";
import { bindingSources, type BindingContext } from "./binding-selector.ts";
import { isCell, rowExpectation, type BindingExpectation } from "./binding-fit.ts";
import { trayConnectMembers, trayFormulaRow, traySelectionMember } from "./tray-type.ts";
import { buildBindingsPanel } from "./bindings-view.ts";
import { bindingCycles, formulaUnitId } from "./formula-units.ts";
import { printType } from "../../sdk/wren/language/types.ts";
import type { PropValue } from "../../sdk/wren/runtime/controls/registry.ts";
import { formFrameLook } from "../../sdk/wren/runtime/form-chrome.ts";
import { controlPreview, paintControlPreview } from "../../sdk/wren/runtime/control-preview.ts";
import {
  projectResource,
  serializeProject,
  type ProjectDoc,
  testById,
  userControlsPlacing,
  validateModuleName,
} from "../../sdk/wren/runtime/project-model.ts";
import type { TestFilter } from "../../sdk/wren/runtime/testing/protocol.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";
import { testMarks, type TestsModel } from "./tests-model.ts";
import { groupResources } from "./snapshot-review.ts";
import { createTestsView, testCommandItems } from "./tests-view.ts";
import { alertDialog, customDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { planMakeUserControl } from "./make-usercontrol.ts";
import { specEditor, trayEditor, type SpecEditor } from "./designer-editors.ts";
import { DOCK_PANELS_KEY, editDockLayout, panelIdsOf } from "./dock-layout-editor.ts";
import {
  wrenchChords,
  wrenchKeyCommand,
  wrenchShortcut,
  mobilePreviewItems,
  offSurface,
  type WrenchDesignItem,
  type WrenchStore,
} from "./store.ts";
import {
  NEW_HANDLER,
  basePropertyKey,
  canOverrideOnMobile,
  eventOfKey,
  parseStatePropertyKey,
  specsFor,
  unsetDerivedValues,
} from "./props.ts";
import {
  STATE_LABELS,
  STATE_NAMES,
  stateDebug,
  stateField,
  type StateName,
} from "../../sdk/wren/runtime/state-looks.ts";
import {
  buildCodeView,
  type CodeCollaboration,
  type CodeHistory,
  type CodeSource,
  type CodeView,
} from "./code-view.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { TypingLevel } from "../../sdk/wren/language/types.ts";
import { symbolSearch, wireCodeLanguage } from "../../sdk/wren/language/editor.ts";
import {
  buildDeclarationView,
  declarationCaret,
  type DeclarationView,
} from "../../sdk/wren/language/declaration-view.ts";
import type { WrenLibrary } from "../../sdk/wren/language/library.ts";
import type {
  CodeActionCommand,
  Definition,
  HelpRef,
  LangGlobal,
} from "../../sdk/wren/language/types.ts";
import {
  controlRef,
  libraryUnitId,
  parseControlRef,
  parseLibraryUnit,
  wrenchLanguageProvider,
  rowType,
} from "./language-provider.ts";
import { NEW_HANDLER_COMMAND } from "../../sdk/wren/language/actions.ts";
import { FORM_OBJECT, suggestedHandlerName } from "../../sdk/wren/runtime/code-model.ts";
import { createNavHistory, navDebug, type CodePosition, type CodeTarget } from "./code-nav.ts";
import { codeOutlineTree as codeOutlineTreeOf } from "../../sdk/wren/code-outline-view.ts";
import {
  MAIN_WINDOW,
  designTabId,
  parseTabId,
  type ProjectStore,
  type ProjectTab,
} from "./project-store.ts";
import type { ResolvedLibraries } from "../../sdk/wren/runtime/libraries.ts";
import {
  createLivePreview,
  hasCode,
  NOT_AGREED,
  previewNeeded,
  samePreview,
  staleBindings,
  type LivePreviewOptions,
  type PreviewAnswer,
  type PreviewFailures,
} from "./live-preview.ts";
import { editorWindowTearOff } from "../../sdk/system/windows/toolkit-app.ts";
import { customizeToolbar } from "../../sdk/system/windows/toolbar.ts";
import type { RunOutput, RunPause, RunState, WatchValue } from "../../sdk/wren/runtime/runtime.ts";
import type {
  WrenDebugAction,
  WrenDebugVariable,
  WrenEvaluation,
  WrenValueRef,
} from "../../sdk/wren/index.ts";
import {
  firstUserFrame,
  programClassName,
  typedValue,
  type BreakpointMap,
  type BreakpointStore,
} from "./debug-model.ts";
import { buildCallStackPanel, buildLocalsPanel, openQuickWatch } from "./debug-view.ts";
import { buildCommandsEditor } from "./commands-editor.ts";
import { formToolbarModel, previewToolbar } from "./form-toolbar.ts";
import { commandTree, type CommandNode } from "../../sdk/wren/runtime/command-model.ts";
import type { PrintWhat } from "../../sdk/wren/runtime/print-model.ts";
import { printJob } from "../../sdk/wren/runtime/print-view.ts";
import { stateLooksOf, tabOrder, userControlIcon } from "../../sdk/wren/runtime/form-model.ts";
import { specsOf, type DesignJson, type DesignSpec } from "../../sdk/wren/runtime/spec-model.ts";
import {
  REPEATER_GHOST_ROWS,
  REPEATER_ITEMS_KEY,
  REPEATER_ROWS_KEY,
  cellTemplate,
  templateColumns,
  templateControls,
  templateExtent,
  rowsRunAcross,
  templateOf,
} from "../../sdk/wren/runtime/repeater-model.ts";
import { absoluteRect, hitItem } from "../../sdk/gui/design-surface-geom.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import {
  anchorsOf,
  catenary,
  CORD_CAP,
  cordsFor,
  cordTooltip,
  defaultRowLabel,
  labelPoint,
  staleCords,
  type CordEnd,
  type CordSpec,
  type Point,
  type Rect,
} from "./cords.ts";
import type { CordInput, CordsCommand, CordState } from "./cords-worker.ts";
import {
  CANDIDATE_CAP,
  connectCandidates,
  type ConnectCandidate,
  type ConnectMember,
  type ConnectRow,
} from "./connect.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { environmentOf, mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import type { LangClass, LangMember } from "../../sdk/wren/language/types.ts";

/** No preview has failed a row of this form. */
const NO_PREVIEW_FAILURES: PreviewFailures = new Map();

/** A key stroke as a window's keymap sees it. */
type WindowKeySample = Parameters<NonNullable<Parameters<Window["onKey"]>[0]>>[0];

export interface WrenchViewOpts {
  /** The document grid's drag key: one per project window, so its tabs move
   *  between that project's windows (main and editor windows) only. */
  dragKey: string;
  /** Persist the document grid (tabs, splits, editor windows) under this key,
   *  and reopen what it stored. Omit for a window with no file (a peer). */
  layoutKey?: string;
  /** Help at a class's page (a code hover's Open in Help). */
  onHelpClass: (help: HelpRef) => void;
  /** A property value was refused (a bad name, a bad colour); show why. */
  onRejected: (message: string) => unknown;
  onAddResource: () => unknown;
  onRemoveResource: (name: string) => unknown;
  /** Events ▸ New handler…: the new method's name, or null (Cancel). */
  promptHandlerName: (event: string, suggestion: string) => Promise<string | null>;
  /** A Path row's "…": open the file picker; null when cancelled. */
  pickPath: (key: string, current: string) => Promise<string | null>;
  /** Tools ▸ Options (the dialog lives in index.ts). */
  onOptions: () => unknown;
  /** Print… (the dialog lives in index.ts). */
  onPrint: () => unknown;
  /** Ctrl+S: save the project now (after Format on Save, when it is on). */
  onSave: () => unknown;
  /** The IDE-wide Options (grid size, show grid, snap). */
  settings: ReadSignal<WrenchSettings>;
  /** Store the Options (View ▸ Show Bindings flips one of them). */
  saveSettings: (next: WrenchSettings) => unknown;
  /** This window's Run: "idle" before the first, then the runtime's states. */
  runState: ReadSignal<"idle" | RunState>;
  /** The code the running program runs; null when nothing runs. */
  /** The code the running program runs, per form or module id; null when
   *  nothing runs. */
  appliedCode: ReadSignal<ReadonlyMap<string, string> | null>;
  /** Apply Code Changes: Edit and Continue now, not after the typing pause. */
  onApplyCode: () => unknown;
  /** Start the selected target, or the project's startup object. */
  onRun: (mode?: "step-into", targetId?: string | null) => unknown;
  /** Preview one shipped project entry with its desktop or window startup. */
  onRunEntry: (id: string | null) => void;
  onEnd: () => unknown;
  onRestart: () => unknown;
  /** Run ▸ Run Tests (⌘/Ctrl+;): every test file, or the tests the filter
   *  (or any of a list of filters) selects; results go to the Tests panel
   *  and Output. */
  onRunTests: (filter?: TestFilter | readonly TestFilter[]) => unknown;
  /** Debug Test: the tests the filter selects, under the debugger (a ▶'s
   *  or a Tests row's Debug). Breakpoints in the test file stop; a failure
   *  stops at its line. */
  onDebugTest: (filter: TestFilter) => unknown;
  /** The Tests panel's Run tests on save: remember the choice for this project. */
  onTestsOnSave: (on: boolean) => unknown;
  /** The Tests panel's Stop: end the running test run. */
  onStopTests: () => unknown;
  /** The Tests panel's review: keep the picture test row `rowId` drew as
   *  snapshot `name` (Accept, or a new one's Keep). */
  onAcceptSnapshot: (rowId: string, name: string) => unknown;
  /** The Tests panel's review: throw that picture away (Reject). */
  onRejectSnapshot: (rowId: string, name: string) => unknown;
  /** The Tests panel's Accept All: every snapshot waiting for review. */
  onAcceptAllSnapshots: () => unknown;
  /** This window's test results (the Tests panel and the ▶ marks). */
  tests: TestsModel;
  /** The Wren library (core, desktop, app classes) the language service
   *  reads; null until it has loaded. */
  library: ReadSignal<WrenLibrary | null>;
  /** Follow the projects this one imports (F12): called once, under the
   *  view's owner; the view disposes it with itself. */
  watchLibraries: () => LibraryWatch;
  /** The Controls folder's packs (F15.5), followed until disposed. */
  watchControlPacks: () => ControlPacks;
  /** Open an imported project in Wrench — at a module's line when given
   *  (Go to Definition into a library). */
  onOpenLibrary: (path: string, at?: { moduleId: string; line: number; col: number }) => void;
  /** The Immediate window's command line: one line of Wren. */
  onImmediate: (line: string) => unknown;
  /** Watches changed (added or removed): re-evaluate them. */
  onWatchesChanged: () => void;
  /** Insert File: pick a file and read its text; null when cancelled. */
  pickText: () => Promise<string | null>;
  /** The project's name, or its file's (the Explorer's root row). */
  projectTitle: ReadSignal<string>;
  /** A YoreLink peer's window (no Make App: the project is the host's). */
  isPeer: boolean;
  /** The headless preview of a form's bound values (the designer paints
   *  them in place of the formulas; sdk/wren/runtime/design-preview.ts). */
  previewBoundValues: NonNullable<LivePreviewOptions["preview"]>;
  /** What a design preview may run now. It never asks: a preview nobody said
   *  yes to is off, and Output says why. */
  mayPreview: () => PreviewAnswer | Promise<PreviewAnswer>;
  /** Changes when a preview that was off should look again. */
  previewAgain: ReadSignal<number>;
  /** The project file's path, for resolving its libraries in a preview. */
  projectPath?: ReadSignal<string>;
  /** The preview's debounce timer (default: setTimeout); a seam for tests. */
  previewTimers?: LivePreviewOptions["timers"];
  /** Make App (the sheet lives in index.ts). */
  onMakeApp: () => unknown;
  /** Remove a form or module (index.ts asks first). */
  onRemove: (unit: string) => unknown;
  /** The History dock panel's content (sdk/system/documents/internal/document-history.ts builds it). */
  historyPanel: (window: Window) => Widget;
  /** The window's history changed (a tab switch, a session starting):
   *  index.ts installs it with setWindowHistory. */
  onWindowHistory: (history: CodeHistory) => unknown;
  /** The YoreLink chip in the status bar was clicked. */
  onShareStatusClick: () => unknown;
  /** YoreLink…: start sharing the project, or stop (Stop YoreLink). */
  onShare: () => unknown;
  /** Whether the project is being shared now (the YoreLink command's label). */
  sharing: ReadSignal<boolean>;
  /** Print Setup… (the dialog lives in index.ts). */
  onPrintSetup: () => unknown;
  /** Wrench Help. */
  onHelp: () => unknown;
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
  selectedRunTarget(): string | null;
  dock: DockLayout;
  /** The active form's designer surface, while its Design tab is built. */
  surface(): DesignSurface<WrenchDesignItem> | null;
  tabs: DocumentLayout;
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
  setWatchValues(values: readonly WatchValue[]): void;
  /** Editor marks per form/module id (live compile checks, a Run's errors). */
  setDiagnostics(byUnit: ReadonlyMap<string, readonly CodeEditorDiagnostic[]>): void;
  /** Show Code: that form's or module's Code tab at a line. */
  showCode(unit: string, line: number): void;
  /** A run's bound row pushed to its control (F16 § 8.1): the cord pulses. */
  bindingPushed(formId: string, controlId: string, key: string): void;
  /** A run's bound row failed (§ 8.1): the cord turns amber until the next run. */
  bindingFailed(formId: string, label: string): void;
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
  /** The designer's right-click menu rows (Edit, Wrap, Order, Format,
   *  Tab Order…), made fresh from the window's commands. */
  designerMenuItems(): Menu[];
  /** The Project explorer's right-click rows for the row `id` (a unit, a
   *  library or a resource); Add and Project Preferences are the window's
   *  commands' own rows. */
  explorerMenuItems(id: string): Menu[];
  /** The stack frame Locals, the Immediate window and Watches look at. */
  selectedFrame(): number;
}

/** Toolbox left with the Outline under it; Project Explorer and Properties
 *  down the right, VB6-style; all closable and back from View. The bottom
 *  group — Output, Immediate, Watches, Object
 *  Browser — starts closed under the document well; the first Run opens
 *  Output and Immediate. */
const WRENCH_DEFAULT_LAYOUT = [
  "history",
  "commands",
  "references",
  "bindings",
  "problems",
  "tests",
  "output",
  "immediate",
  "watches",
  "locals",
  "callstack",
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
            dockTabs([
              "output",
              "immediate",
              "watches",
              "locals",
              "callstack",
              "references",
              "bindings",
              "problems",
              "tests",
            ]),
          ],
          // A center split: the center flexes (1) and the bottom group is px.
          [1, 200],
        ),
        dockSplit(
          "y",
          [dockTabs(["explorer"]), dockTabs(["properties", "history", "commands"])],
          [1, 2],
        ),
      ],
      [160, 1, 260],
    ),
  ),
);

const WRENCH_MOBILE_LAYOUT = ["toolbox", "outline", "explorer", "properties"].reduce(
  (layout, panel) => closePanel(layout, panel),
  WRENCH_DEFAULT_LAYOUT,
);

/** How long the project must be still before every file's problems are
 *  asked again (the tab being typed in asks about itself sooner). */
const PROBLEMS_DELAY_MS = 600;
/** The tallest the component tray grows before it scrolls: about three
 *  lines of chips. */
const TRAY_MAX_HEIGHT = 96;
/** The language service's id for the Immediate window's prompt. */
const IMMEDIATE_UNIT = "*immediate";
/** The Watches panel's expression line, and Quick Watch's: scratch units
 *  like Immediate's, on the same language service. */
const WATCH_UNIT = "*watch";
const QUICK_WATCH_UNIT = "*quickwatch";

/** The Outline's root row: the form. Control ids are `c_…`; this cannot be one. */
const OUTLINE_FORM = "*form";
/** The Outline's "Commands" branch (the form's commands), after the controls. */
const OUTLINE_COMMANDS = "*commands";
/** The Outline's "Popup Menus" branch, after the commands. */
const OUTLINE_POPUPS = "*popups";

const FORMAT_GROUPS: readonly FormatGroup[] = ["align", "size", "hspace", "vspace", "center"];
const RUN_MODE_LABELS = {
  app: "Window",
  terminal: "Terminal",
  wallpaper: "Wallpaper",
  saver: "Screensaver",
} as const;

/** The Toolbox tool a drag carries (its `{"tool": id}` data), or null. */
function toolOf(data: JsonValue): string | null {
  const tool = data && typeof data === "object" && "tool" in data ? data.tool : null;
  return typeof tool === "string" ? tool : null;
}

function wrenchView(cx: ViewCx, project: ProjectStore, opts: WrenchViewOpts) {
  /** The control types the project can use (F15): the Toolbox, the
   *  designer's builds, Properties and Events rows. */
  const types = project.controls;
  const window = cx.window;
  // The panels (Toolbox, Properties, Outline, the edit and
  // Format commands) act on the ACTIVE form: this store follows it.
  const store = project.follow;

  // A project with no forms (its windows built in code from Main.run()):
  // the form panels say so, and offer a form, instead of showing one.
  const noForms = computed(() => !project.hasForms.get());
  const addFormNote = (text: string) =>
    new Box()
      .flexCol()
      .items("center")
      .justify("center")
      .gap(10)
      .p(16)
      .grow()
      .child(new Text(text).italic().textAlign("center").foreground(fg(0.6)).size(13))
      .child(new Button("Add Window").onClick(() => void cx.dispatch("add-form")));
  const formPanel = (content: Widget, empty: Widget) =>
    new Box()
      .flexCol()
      .grow()
      .minH(0)
      .child(new Box().flexCol().grow().minH(0).child(content).bindVisible(project.hasForms))
      .child(empty.bindVisible(noForms));

  const running = computed(() => {
    const state = opts.runState.get();
    return state === "starting" || state === "running";
  });
  // The designer takes no edits while the program runs, nor while this copy
  // is a YoreLink peer with no verified host.
  const locked = computed(() => running.get() || project.readOnly.get());

  // The designer's Tab Order view (a mode: clicks number the controls).
  const tabOrderMode = signal(false);
  /** The designer's appearance preview: the forms painted as in light or dark
   *  mode (theme colours and light/dark pairs with them), or null for the
   *  desktop's own mode. Design-time only: a run follows the desktop. */
  const designScheme = signal<"light" | "dark" | null>(null);
  const mobilePreview = signal(false);
  /** The state the designer shows the selected controls in (null: Normal):
   *  their state look for it paints on the canvas, as if each were hovered,
   *  pressed, selected or focused. Design-time only, and per Design tab: a
   *  different form starts at Normal. */
  const designState = signal<StateName | null>(null);
  const setDesignState = (state: StateName | null) => {
    if (designState.get() === state) return;
    stateDebug(`picker: ${designState.get() ?? "normal"} -> ${state ?? "normal"}`);
    designState.set(state);
  };
  window.own(
    effect(() => {
      project.activeForm.get();
      untrack(() => {
        setDesignState(null);
      });
    }),
  );

  // ── Actions (menus, keys and scripting all dispatch these) ───────────────
  // Delete with a cord's label selected unbinds it (F16 § 8.1).
  cx.action("delete", () => {
    if (!cordsLayers.get(project.activeForm.get())?.unbindSelected()) store.deleteSelection();
  });
  cx.action("select-all", () => {
    store.selectAll();
  });
  cx.action("pointer", () => {
    tabOrderMode.set(false);
    store.pointerTool();
  });
  // Focus decides which undo a command drives: in the Code tab, the code
  // editor's own history; in the designer, the model's. The window's Undo
  // and Redo read the same object (wired in index.ts); it must not call the model
  // history directly or a Code-tab Undo rewinds a hidden design change.
  const codeActive = () => parseTabId(project.activeTab.get() ?? "")?.kind === "code";
  let history!: ReadSignal<CodeHistory>;
  cx.action("undo", () => untrack(() => history.get()).undo());
  cx.action("redo", () => untrack(() => history.get()).redo());
  cx.action("cut", () => void store.cut());
  cx.action("copy", () => void store.copy());
  cx.action("paste", () => void store.paste());
  cx.action("duplicate", () => void store.duplicate());
  /** Whether a tab is the shown one of some group in some window: a Design |
   *  Code split keeps the Design tab shown while the Code tab has the focus
   *  (`project.activeTab` is the focused group's only). Reads the layouts'
   *  groups, so a computed over it follows splits and tab switches; the
   *  window in front is a dependency so a new window's layout is picked up. */
  const layoutsChanged = signal(0);
  const tabShown = (id: string): boolean => {
    layoutsChanged.get();
    project.frontWindow.get();
    project.activeTab.get();
    for (const layout of layouts.values())
      for (const group of layout.groups()) if (group.active === id) return true;
    return false;
  };
  cx.action("wrap-horizontal", () => void store.wrapSelection("row"));
  cx.action("wrap-vertical", () => void store.wrapSelection("column"));
  cx.action("bring-front", () => void store.bringToFront());
  // Split Right acts in the window in front — an editor window's layout
  // when the keys came from one.
  const frontLayout = () => layouts.get(project.frontWindow.get()) ?? tabs;
  cx.action("split-right", () => {
    const id = project.activeTab.get();
    if (id) untrack(frontLayout).splitTab(id, "right");
  });
  cx.action("send-back", () => void store.sendToBack());
  cx.action("options", () => opts.onOptions());
  cx.action("print", () => opts.onPrint());
  // In break mode Start is Continue (VB6's F5).
  const paused = computed(() => opts.pause.get() !== null);
  const hasRunTargets = computed(() => project.project.get().project.app.entries.length > 0);
  const runTarget = signal("");
  const runTargetEntries = computed(() => [
    { value: "", label: hasRunTargets.get() ? "Default" : "No run targets" },
    ...project.project.get().project.app.entries.map((entry) => ({
      value: entry.id,
      label: `${entry.label} (${RUN_MODE_LABELS[entry.kind]})`,
    })),
  ]);
  effect(() => {
    const selected = runTarget.get();
    if (selected && !runTargetEntries.get().some((entry) => entry.value === selected))
      runTarget.set("");
  });
  const startSelected = (mode?: "step-into") => opts.onRun(mode, runTarget.get() || null);
  cx.action("run", () => {
    // A stopped test (Debug Test) continues even in a project with no run
    // target.
    if (paused.get()) {
      opts.debug.resume("continue");
      return;
    }
    if (!hasRunTargets.get()) return;
    if (opts.runState.get() === "running") return;
    return startSelected();
  });
  cx.action("end", () => opts.onEnd());
  cx.action("restart", () => opts.onRestart());
  cx.action("run-tests", () => opts.onRunTests());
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
    if (codePending.get()) return opts.onApplyCode();
    return;
  });
  // F7 / Shift+F7: the code or the designer of what is in front (a module
  // has no designer: its form-less View Object shows the active form's).
  cx.action("view-code", () => {
    const unit = activeUnit() ?? project.activeForm.get();
    if (unit) project.openCode(unit);
  });
  cx.action("view-object", () => {
    // A project with no forms has no designer to show.
    const form = project.activeForm.get();
    if (form) project.openDesign(form);
  });
  cx.action("add-form", () => void project.addForm());
  cx.action("add-resource", opts.onAddResource);
  cx.action("add-module", () => void project.addModule());
  cx.action("add-test", () => void project.addTest());
  cx.action("add-usercontrol", () => void project.addUserControl());
  cx.action("add-record", () => {
    const id = project.addRecord();
    if (id) project.openRecord(id);
  });
  cx.action("make-app", () => {
    if (hasRunTargets.get() && !running.get() && !opts.isPeer) return opts.onMakeApp();
    return;
  });
  /** Make UserControl… (F15.4): the selection becomes a new UserControl
   *  placed where it was, as ONE undo step — the form's change in its
   *  history, linked to the UserControl's existence (as setStartup links
   *  the startup object). Refusals are shown with their reasons. */
  async function makeUserControl(): Promise<void> {
    const formId = untrack(() => project.activeForm.get());
    const store = project.storeOf(formId);
    const ids = untrack(() => store?.selection.get() ?? []);
    if (!store || !ids.length || untrack(() => running.get() || project.readOnly.get())) return;
    const p0 = untrack(() => project.project.get());
    let n = 1;
    while (validateModuleName(p0, "", `UserControl${String(n)}`)) n++;
    const name = await promptDialog("Name the new UserControl (its class):", {
      title: "Make UserControl",
      defaultValue: `UserControl${String(n)}`,
      okLabel: "Next",
      parent: window,
    });
    if (name === null) return;
    const p = untrack(() => project.project.get());
    const result = planMakeUserControl(
      untrack(() => types.get()),
      p,
      formId,
      ids,
      name.trim(),
    );
    if (!result.ok) {
      await alertDialog(`It cannot be made:\n\n${result.reasons.map((r) => `• ${r}`).join("\n")}`, {
        title: "Make UserControl",
        parent: window,
      });
      return;
    }
    const formName = p.forms.find((f) => f.id === formId)?.doc.form.name ?? "The form";
    const lines = [
      `${result.plan.name} gets ${result.plan.controls.join(", ")}.`,
      result.plan.handlers.length
        ? `Its handlers, and what only they use, move with them: ${result.plan.handlers.join(", ")}.`
        : "",
      result.plan.forwarded.length
        ? `${formName}'s code goes through ${result.plan.instanceName}, by these properties (rename any of them):`
        : "",
    ].filter(Boolean);
    // Each forwarded property's name is a field: the plan is made again as
    // it is typed, so a name the class cannot have says why and Make waits.
    let plan = result.plan;
    const names: Record<string, string> = {};
    const problem = signal("");
    const replan = () => {
      const next = planMakeUserControl(
        untrack(() => types.get()),
        p,
        formId,
        ids,
        name.trim(),
        names,
      );
      if (next.ok) plan = next.plan;
      problem.set(next.ok ? "" : (next.reasons[0] ?? "The selection cannot become a UserControl."));
      dialog.setPrimaryEnabled(next.ok);
    };
    const fields = plan.forwarded.map(
      (f) =>
        new FormRow(
          `${f.target} →`,
          new Input()
            .value(f.name)
            .ariaLabel(`Property for ${f.target}`)
            .onInput((value) => {
              names[f.key] = value;
              replan();
            })
            .grow(),
          { labelWidth: 140 },
        ),
    );
    const dialog = customDialog({
      title: "Make UserControl",
      body: new Box()
        .flexCol()
        .gap(8)
        .children([
          ...lines.map((line) => new Text(line).minW(0)),
          ...fields,
          new Text("")
            .bindText(problem)
            .bindVisible(computed(() => problem.get() !== ""))
            .foreground(dangerColor()),
        ]),
      okLabel: "Make",
      parent: window,
    });
    if ((await dialog.result()) !== true) return;
    const label = `Make UserControl ${plan.name}`;
    const codeBefore = untrack(() => store.doc.get().code);
    const madeForm = plan.project.forms.find((f) => f.id === formId);
    if (!madeForm) throw new Error("Make UserControl plan lost its source form");
    const codeAfter = madeForm.doc.code;
    const was = lastStepId(store.history);
    const refused = project.applyMadeUserControl(plan.project, formId, plan.unitId, label);
    if (refused) {
      opts.onRejected(refused);
      return;
    }
    const step = lastStepId(store.history);
    const madeUnit = plan.project.userControls.find((u) => u.id === plan.unitId);
    if (!madeUnit) throw new Error("Make UserControl plan lost its new unit");
    const unitDoc = madeUnit.doc;
    linked.link(label, [
      {
        value: {
          get: () =>
            untrack(() => project.userControls.get()).some((u) => u.id === plan.unitId) ? "1" : "",
          set: (value) => {
            if (value) project.putUserControl(plan.unitId, unitDoc);
            else project.removeUserControl(plan.unitId);
          },
        },
        before: "",
        after: "1",
        label: plan.name,
        order: 0,
      },
      // The form's code is not in its model history (a Code tab keeps its
      // own), so it joins by value, as a rename's closed files do.
      {
        value: {
          get: () => untrack(() => store.doc.get().code),
          set: (code) => {
            store.setCode(code);
          },
        },
        before: codeBefore,
        after: codeAfter,
        label: "Code",
        order: 0,
      },
      ...(step !== null && step !== was
        ? [{ history: store.history, stepId: step, order: 1 }]
        : []),
    ]);
    store.selection.set([plan.instanceId]);
  }
  cx.action("make-usercontrol", () => void makeUserControl());
  cx.action("project-explorer", () => void dock.show("explorer").activatePanel("explorer"));
  // Shift+F12 / F2 in a declaration tab ask about the member on the caret's
  // line (references in the program; a rename is refused unless it is one
  // of the program's own declarations).
  cx.action("find-references", () => {
    const tab = activeTabInfo.get();
    if (tab?.kind === "decl") void declViews.get(tab.unit)?.findReferences();
    else void codeCaret()?.view.findReferences();
  });
  // Alt+F8 / Alt+Shift+F8: the next / previous problem in the Code tab in
  // front; with none there (or no Code tab), the program's first or last.
  const goToProblem = (forward: boolean) => {
    if (codeCaret()?.view.goToProblem(forward)) return;
    const list = problemList.get();
    const target = itemAt(list, forward ? 0 : list.length - 1);
    if (target) revealProblem(target, true);
  };
  cx.action("next-problem", () => {
    goToProblem(true);
  });
  cx.action("previous-problem", () => {
    goToProblem(false);
  });
  cx.action("problems", () => void dock.show("problems").activatePanel("problems"));
  cx.action("rename-symbol", () => {
    const tab = activeTabInfo.get();
    if (tab?.kind === "decl") declViews.get(tab.unit)?.renameSymbol();
    else codeCaret()?.view.renameSymbol();
  });
  // F12: the member or class the caret is on, in the project's own code.
  cx.action("go-to-definition", () => {
    const tab = activeTabInfo.get();
    if (tab?.kind === "decl") void declViews.get(tab.unit)?.goToDefinition();
    else void codeCaret()?.view.goToDefinition();
  });
  // Ctrl+Shift+F2: return to the previous code position (VB6's Last Position).
  cx.action("last-position", () => {
    goToLastPosition();
  });
  cx.action("tab-order", () => {
    tabOrderMode.set(!tabOrderMode.get());
  });
  // View ▸ Show Bindings (F16 § 8.1): every cord, not only the selection's.
  const showBindings = computed(() => opts.settings.get().showBindings);
  cx.action("show-bindings", () =>
    opts.saveSettings({ ...opts.settings.get(), showBindings: !showBindings.get() }),
  );
  // Alt held shows every cord for the moment (decision 6); released, or the
  // window deactivated, hides them again.
  const altHeld = signal(false);
  cx.window.onKeyStroke((sample) => {
    if (sample.key === "Alt") altHeld.set(sample.kind === "down");
    // Escape mid connect drag: the rope recoils (F16 § 8.4).
    if (sample.key === "Escape" && sample.kind === "down")
      if (cordsLayers.get(project.activeForm.get())?.cancelDrag()) return { type: "consume" };
    return undefined;
  });
  // A new run: no binding has failed yet (the amber cords clear).
  effect(() => {
    if (opts.runState.get() === "starting") for (const layer of cordsLayers.values()) layer.reset();
  });
  cx.window.onActiveChange((active) => {
    if (!active) altHeld.set(false);
  });
  // Slice 5's code actions (Ctrl+.), formatting (Shift+Alt+F; Format on
  // Save formats every open Code tab before Ctrl+S saves) and Go to Symbol
  // are every Wren editor's `code.*` window commands
  // (sdk/wren/language/editor.ts), run on the Code tab in front. Ctrl+T and
  // the toolbar's search open the Command Palette on the project's symbols
  // (symbolSearch, below), the commands behind `>`; ⌘/Ctrl+Shift+P opens it
  // on the commands.
  /** What was typed into the toolbar's field before the palette opened. */
  let typedAhead = "";
  function openSearch(query: string): void {
    query = typedAhead || query;
    typedAhead = "";
    searchText.set("");
    window.openCommandPalette({ query });
  }

  // ── Toolbar buttons and menu rows over the actions above; their key
  // hints come from the one shortcut table the key mapper is tested against.
  const keyHint = (command: string): string | null => {
    const chord = wrenchShortcut(command);
    return chord ? formatShortcut(chord) : null;
  };
  // Ctrl+S (after Format on Save): the wrench.save command.
  cx.action("save", () => {
    for (const view of codeViews.values()) view.formatForSave();
    return opts.onSave();
  });
  const commandButton = (icon: string, tip: string, command?: string) =>
    new Button()
      .look("tool")
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .shortcut(command ? keyHint(command) : null)
      .onClick(() => void (command && cx.dispatch(command)));
  // ── Debugger (F18) ──────────────────────────────────────────────────────
  const selectedFrame = signal(0);
  /** The Code tab in front: its file and caret line (full-module). */
  const codeCaret = (): { unit: string; line: number; view: CodeView } | null => {
    const unit = codeActive() ? activeUnit() : null;
    const view = unit ? codeViews.get(unit) : undefined;
    return unit && view ? { unit, line: view.caretLine(), view } : null;
  };
  cx.action("debug-break", () => {
    opts.debug.breakNow();
  });
  cx.action("debug-step-into", () => {
    if (paused.get()) opts.debug.resume("stepInto");
    else if (!running.get() && hasRunTargets.get()) startSelected("step-into");
  });
  // From design, Step Over starts stopped at the first line too (VB6's
  // Shift+F8): there is no call yet to step over. Step Out needs a frame.
  cx.action("debug-step-over", () => {
    if (paused.get()) opts.debug.resume("stepOver");
    else if (!running.get() && hasRunTargets.get()) startSelected("step-into");
  });
  cx.action("debug-step-out", () => {
    if (paused.get()) opts.debug.resume("stepOut");
  });
  cx.action("debug-toggle-breakpoint", () => {
    const at = codeCaret();
    if (at) opts.breakpoints.toggle(at.unit, at.line);
  });
  cx.action("debug-clear-breakpoints", () => {
    opts.breakpoints.clear();
  });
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
      wire: (editor) => {
        quickWatchSource = editor.getValue();
        editor.onChange((text) => (quickWatchSource = text));
        scratchLanguage(editor, QUICK_WATCH_UNIT);
      },
    }).then((expr) => {
      if (!expr) return;
      watches.set([...watches.get(), expr]);
      dock.show("watches").activatePanel("watches");
      opts.onWatchesChanged();
    });
  });
  // A Run picks up breakpoint edits at once, stopped or running.
  effect(() => {
    opts.debug.breakpointsChanged(opts.breakpoints.lines.get());
  });
  // Each stop: the innermost frame of the user's code, its line in front,
  // and the panels that describe it.
  effect(() => {
    const pause = opts.pause.get();
    untrack(() => {
      if (!pause) return;
      selectedFrame.set(firstUserFrame(pause));
      // Opened once, the first time the program stops; after that the user's
      // choice of tab stands.
      if (!dock.isPanelVisible("locals") && !dock.isPanelVisible("callstack")) {
        dock.show("callstack");
        dock.show("locals");
      }
      if (pause.unit) openCode(pause.unit)?.reveal({ line: pause.line, col: 1 });
    });
  });
  function showFrame(index: number): void {
    const frame = opts.pause.get()?.frames.find((f) => f.index === index);
    if (frame?.unit) openCode(frame.unit)?.reveal({ line: frame.line, col: 1 });
    else if (frame?.imported)
      opts.onOpenLibrary(frame.imported.path, {
        moduleId: frame.imported.moduleId,
        line: frame.line,
        col: 1,
      });
    opts.onWatchesChanged();
  }
  for (const command of FORMAT_COMMANDS)
    cx.action(`format-${command.id}`, () => void store.format(command.id));

  // ── Toolbox: the shared ToolPalette (Brush, Burst, Slide) with its list/icons
  // views, chosen from the panel's ⋯ menu — icon view fills the panel's width.
  // A double-click keeps a control tool armed (the sticky tool). ─────────────
  const toolValue = computed(() => {
    const tool = store.tool.get();
    return tool.kind === "create" ? tool.token : "pointer";
  });
  // The project's UserControls follow the Toolbox's own controls, a rule
  // apart. None that places the surface being designed is offered on it: it
  // would be inside itself.
  // Each library's and Controls pack's (F15.5) follow under its title.
  const toolboxKinds = computed(() => {
    const p = project.project.get();
    const active = project.activeForm.get();
    const placing = p.userControls.some((u) => u.id === active)
      ? userControlsPlacing(p, active)
      : new Set<string>();
    const all = types.get().all();
    const own = all.filter((kind) => builtinControlType(kind.type));
    const made = all.filter(
      (kind) =>
        !builtinControlType(kind.type) &&
        !p.userControls.some((u) => u.doc.form.name === kind.type && placing.has(u.id)),
    );
    const libraries = project.placeable.get();
    const packs: { label: string; kinds: typeof made }[] = [
      { label: p.project.name || "This Project", kinds: [] },
    ];
    const firstPack = packs[0];
    if (firstPack === undefined) throw new Error("Make App pack list is empty");
    for (const kind of made) {
      const own = p.userControls.some((u) => u.doc.form.name === kind.type);
      const from = own
        ? null
        : libraries.find((l) => l.controls.some((u) => u.doc.form.name === kind.type));
      const label = from ? from.title : firstPack.label;
      let pack = packs.find((x) => x.label === label);
      if (!pack) packs.push((pack = { label, kinds: [] }));
      pack.kinds.push(kind);
    }
    return {
      own,
      packs: packs.filter((x) => x.kinds.length),
      key: packs.map((x) => `${x.label}:${x.kinds.map((k) => k.type).join(",")}`).join("\n"),
    };
  });
  const toolboxKey = computed(() => toolboxKinds.get().key);
  const toolbox = new ToolPalette({ label: "Toolbox", views: { persistKey: "wrench.toolbox" } })
    .bindValue(toolValue)
    .bindLocked(computed(() => (store.sticky.get() ? toolValue.get() : null)))
    .onPick((id) => {
      if (id === "pointer") store.pointerTool();
      else store.armCreate(id);
    })
    // A tool drags onto the active form's designer, which allows the drop
    // (designerSurface's onDrop) while the form can be edited.
    .dragTools()
    .onLock((id) => {
      if (id !== "pointer") store.lockTool(id);
    })
    // Components (F16 § 4) never land on the surface: a click adds one to
    // the form's tray, selected, and the pointer tool stays.
    .onAction((id) => {
      if (store.addTrayItem(id) === null)
        opts.onRejected("The program is running. End it to edit the form.");
    })
    // Grows to the slot, but never below its tools: the panel scrolls.
    .grow()
    .shrink(0);
  const toolItems = (kinds: readonly { type: string; icon: string; label: string }[]) =>
    kinds.map((kind) => ({ id: kind.type, icon: kind.icon, label: kind.label }));
  toolbox.own(
    effect(() => {
      toolboxKey.get();
      const { own, packs } = untrack(() => toolboxKinds.get());
      toolbox.groups([
        {
          items: [
            { id: "pointer", icon: "cursor", label: "Pointer", drags: false },
            ...toolItems(own),
          ],
        },
        ...packs.map((pack) => ({ label: pack.label, items: toolItems(pack.kinds) })),
        {
          id: "components",
          label: "Components",
          items: TRAY_KINDS_ALL.map((kind) => ({
            id: kind.kind,
            icon: kind.icon,
            label: kind.label,
            kind: "action" as const,
          })),
        },
      ]);
    }),
  );

  // ── Properties: the object list over the grid (which owns its own
  // description pane and column splitter) ────────────────────────────────
  const objectSelect = new Select()
    .bindEntries(store.objects)
    .bindValue(store.selectedObject)
    .onChange((value) => {
      store.selectObject(value);
    })
    .flexNone()
    .border(transparentColor())
    .borderBottom(fg(0.22))
    .rounded(0);
  /** Per form, the bound rows its last design preview could not read. */
  const previewFailures = signal<ReadonlyMap<string, PreviewFailures>>(new Map());
  const grid = new PropertyGrid({ persistKey: "wrench.properties" })
    .onPickPath(({ key, current }) => {
      void opts.pickPath(key, current).then((path) => {
        if (path !== null) grid.pathPicked(key, path);
      });
    })
    // A DockLayout's Default Layout is arranged in a live copy of the
    // layout, over the panels its own Panels row names.
    .onEditValue(({ key, current }) => {
      const control = untrack(() => store.selected.get()).at(0);
      if (!control) return;
      const panels = panelIdsOf(String(control.props[DOCK_PANELS_KEY] ?? ""));
      void editDockLayout(control.name, panels, current, window).then((text) => {
        if (text !== null) grid.valueEdited(key, text);
      });
    })
    .bindSections(store.sections)
    .bindValues(store.values)
    .bindDefaults(store.defaults)
    .bindMixed(store.mixed)
    .bindBound(
      computed(() =>
        staleBindings(
          store.bound.get(),
          store.selected.get(),
          previewFailures.get().get(project.activeForm.get()),
        ),
      ),
    )
    .onEditFormula((request) => {
      openFormulaPopover(request);
    })
    .onRowContext((key, x, y) => {
      const stateRow = parseStatePropertyKey(key);
      if (stateRow) {
        // A state look's row: put the field back to the control's own, or
        // take the whole look away (its section has no header buttons).
        if (store.readOnly.get() || store.running.get() || store.selectedTray.get() !== null)
          return;
        const label = STATE_LABELS[stateRow.state];
        const items = [
          new Menu(`Reset ${stateField(stateRow.field)?.label ?? stateRow.field}`).onClick(() => {
            const message = store.editProperty({ key, value: "", phase: "commit" });
            if (message) opts.onRejected(message);
          }),
          new Menu(`Remove ${label} Look`).onClick(() => {
            const message = store.setStateLook(stateRow.state, false);
            if (message) opts.onRejected(message);
          }),
        ];
        openContextMenu(x, y, new Menu().replaceItems(items), environment());
        return;
      }
      if (
        store.readOnly.get() ||
        store.running.get() ||
        store.selected.get().length > 1 ||
        store.selectedTray.get() !== null
      )
        return;
      const mobileRow = basePropertyKey(key);
      const baseKey = mobileRow ?? key;
      const spec = specsFor(
        types.get(),
        store.doc.get(),
        store.selected.get().map((c) => c.id),
      ).find((candidate) => candidate.key === baseKey);
      if (!spec || spec.kind === "readonly" || baseKey === "name" || eventOfKey(baseKey) !== null)
        return;
      const bound = store.bound.get().some((binding) => binding.key === baseKey);
      const items: Menu[] = [];
      if (!mobileRow && store.selected.get().length === 1)
        for (const entry of bindingMenuEntries(bound))
          items.push(
            new Menu(entry.label)
              .icon(entry.icon)
              .onClick(() => grid.editFormula(baseKey, undefined, entry.preferCustom)),
          );
      if (canOverrideOnMobile(spec) && !bound) {
        const enabled = store.hasMobileOverride(baseKey);
        items.push(
          new Menu(enabled ? "Remove Mobile Override" : "Add Mobile Override").onClick(() => {
            const message = store.setMobileOverride(baseKey, !enabled);
            if (message) opts.onRejected(message);
          }),
        );
      }
      if (!items.length) return;
      openContextMenu(x, y, new Menu().replaceItems(items), environment());
    })
    .bindSelectedKey(store.propertyKey)
    .onSelect((key) => {
      store.propertyKey.set(key);
    })
    .onEdit((edit) => {
      // Editing a state look's row shows that state on the canvas.
      const stateRow = parseStatePropertyKey(edit.key);
      if (stateRow && edit.phase !== "cancel") setDesignState(stateRow.state);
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
  async function newHandler(event: string): Promise<void> {
    const first = store.selected.get().at(0);
    const suggestion = suggestedHandlerName(first ? first.name : FORM_OBJECT, event);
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
  // ── The formula popover (F16 § 5.2): anchored to the row, a one-line Wren
  // command line wired to the formula's unit (completion, hover, F12 and
  // the formula rules inline), a ↔ toggle for a cell on a row with a change
  // event, the formula's type or its first problem as a status line, OK
  // (Enter) and Cancel (Escape); Unbind when the row is bound. ───────────
  let formulaPopover: Popover | null = null;
  /** What the formula popover edits: one bound row of a control or a command. */
  interface FormulaTarget {
    readonly request: PropertyFormulaRequest;
    /** The formula's language-service unit. */
    readonly unit: string;
    /** `status.Text`, shown in bold at the top. */
    readonly title: string;
    readonly was: { readonly formula: string; readonly twoWay?: boolean } | null;
    /** The row can link a cell two ways. */
    readonly linkable: boolean;
    /** What the row takes, so the picker offers what fits first. */
    readonly expected?: BindingExpectation | null;
    /** Store the formula; the message to show when it is refused. */
    commit(formula: string, twoWay: boolean): string | null;
    unbind(): string | null;
  }
  function openFormulaPopover(request: PropertyFormulaRequest): void {
    formulaPopover?.close();
    const selected = store.selected.get();
    const control = selected.at(0);
    const more = selected.slice(1);
    const formId = project.activeForm.get();
    if (!control || more.length || !formId) return;
    const { key } = request;
    const spec = store.sections
      .get()
      .flatMap((s) => s.specs ?? [])
      .find((p) => p.key === key);
    if (!spec) return;
    const was = store.bound.get().find((b) => b.key === key) ?? null;
    const unit = formulaUnitId({ formId, objectId: control.id, key });
    const stem = key.charAt(0).toUpperCase() + key.slice(1);
    const className = controlShape(control.type).label;
    // A widget row links when its class has link<Stem>; a formula-only row
    // (a Repeater's Selected) says so itself.
    let linkable = spec.kind === "formula" && spec.linkable === true;
    if (spec.kind !== "formula") {
      const library = opts.library.get();
      for (let name: string | null = className; name; ) {
        const cls: LangClass | undefined = library?.classes.get(name);
        if (!cls) break;
        if (cls.members.some((m) => m.name === `link${stem}`)) {
          linkable = true;
          break;
        }
        name = cls.superclass;
      }
    }
    // What the row takes: a formula row's spec says (a list, a cell of the
    // item its list row holds); any other row its declared type.
    const props = types.get().has(control.type) ? types.get().type(control.type).props : [];
    const listKey = props.find((p) => p.kind === "formula" && p.expects === "list")?.key;
    const items =
      listKey && listKey !== key && control.binds?.[listKey]
        ? language.expressionType(formulaUnitId({ formId, objectId: control.id, key: listKey }))
        : null;
    const expected = rowExpectation(
      props.find((p) => p.key === key),
      rowType(types.get(), control, key),
      items,
    );
    openFormulaEditor({
      request,
      unit,
      title: `${control.name}.${spec.label}`,
      was,
      linkable,
      expected,
      commit: (formula, twoWay) => store.bindFormula(key, formula, twoWay),
      unbind: () => store.unbind(key),
    });
  }
  /** A command's Enabled, Checked, Text or Icon (one way: a command has no
   *  cell to write back to). */
  function openCommandFormula(id: string, request: PropertyFormulaRequest): void {
    const formId = project.activeForm.get();
    const command = store.commands.get().find((c) => c.id === id);
    if (!formId || !command) return;
    const { key } = request;
    openFormulaEditor({
      request,
      unit: formulaUnitId({ formId, objectId: id, key }),
      title: `${command.name}.${key.charAt(0).toUpperCase()}${key.slice(1)}`,
      was: command.binds?.[key] ?? null,
      linkable: false,
      commit: (formula) => store.setCommandBind(id, key, formula),
      unbind: () => store.setCommandBind(id, key, null),
    });
  }
  function openFormulaEditor(target: FormulaTarget): void {
    formulaPopover?.close();
    const { request, unit, was, linkable } = target;
    const draft = signal(request.typed === "=" ? "" : (request.typed ?? was?.formula ?? ""));
    const setDraft = (text: string) => {
      formulaDraft = { id: unit, source: text };
      draft.set(text);
    };
    setDraft(draft.get());
    const typeOf = computed(() => {
      draft.get();
      return untrack(() => language.expressionType(unit));
    });
    const problem = computed(() => {
      draft.get();
      return untrack(() => language.diagnostics(unit).at(0) ?? null);
    });
    const editor = new CodeEditor()
      .language("wren")
      .commandLine()
      .doc(draft.get())
      .placeholder(`A Wren expression in ${store.formName.get()}'s scope`)
      .flexNone()
      .minH(28)
      .minW(0)
      .onSubmit(() => {
        commit();
      });
    scratchLanguage(editor, unit);
    const context: BindingContext = {
      doc: store.doc.get(),
      scope: language.completionScope(unit),
      typeOf: (expression) => language.resolve(unit, expression, { line: 1, col: 1 })?.type ?? null,
      expected: target.expected ?? null,
      records: new Set(project.records.get().map((r) => r.name)),
      link: linkable,
    };
    const sources = bindingSources(context);
    // localStorage["yore.wrench.pickerDebug"]="1": what the binding picker
    // was given and offers ([wrench-picker]).
    if (storage.get("yore.wrench.pickerDebug") === "1") {
      const self = context.scope.symbols.find((s) => s.name === "this");
      console.debug("[wrench-picker]", unit, {
        expected: context.expected,
        self: self?.type ?? null,
        selfMembers: (context.scope.types ?? []).find((t) => t.name === self?.type)?.members.length,
        symbols: context.scope.symbols.length,
        sources: sources.map((s) => `${s.expression}${s.fits ? "" : " (dim)"}`),
      });
    }
    const bindingEditor = buildBindingEditor({
      initial: draft.get(),
      preferCustom: request.preferCustom,
      sources,
      context,
      customEditor: editor,
      linkable,
      // A new binding of a row that writes back starts linked.
      twoWay: was ? was.twoWay === true : target.expected?.kind === "cell",
      cell: computed(() => {
        return isCell(typeOf.get() ?? null);
      }),
      onFormula: setDraft,
      submit: () => {
        commit();
      },
    });
    editor.onKeyStroke((k) => {
      if (k.kind === "down" && k.key === "Escape" && !k.composing) {
        close();
        return { type: "consume" };
      }
      return undefined;
    });
    const close = () => {
      formulaDraft = null;
      formulaPopover?.close();
      formulaPopover = null;
    };
    const commit = () => {
      if (!bindingEditor.ready.get()) return;
      const refusal = target.commit(draft.get(), bindingEditor.twoWay.get());
      if (refusal) {
        opts.onRejected(refusal);
        return;
      }
      close();
    };
    const heading = new Text(target.title).weight("bold").ellipsis().minW(0);
    const status = new Text()
      .size(12)
      .ellipsis()
      .minW(0)
      .flexNone()
      .bindText(
        computed(() => {
          const p = problem.get();
          if (p) return p.message;
          const t = typeOf.get();
          return t ? printType(t) : "";
        }),
      )
      .bindForeground(computed(() => (problem.get() ? dangerColor() : fg(0.6))));
    const buttons = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .children([
        ...(was
          ? [
              new Button("Unbind").onClick(() => {
                const refusal = target.unbind();
                if (refusal) opts.onRejected(refusal);
                close();
              }),
            ]
          : []),
        new Spacer(),
        new Button("Cancel").onClick(() => {
          close();
        }),
        new Button("OK").bindEnabled(bindingEditor.ready).onClick(() => {
          commit();
        }),
      ]);
    const body = new Box()
      .flexCol()
      .gap(6)
      .p(8)
      .w(420)
      .flexNone()
      .boxBorder()
      .border(accent(0.55))
      .shadow(accent(0.2), 2, 2, 0)
      .background(bgWindow())
      .children([heading, bindingEditor.root, status, buttons]);
    formulaPopover = openPopover(
      { anchor: request.bounds, content: body, matchWidth: false },
      environment(),
    ).onDismiss(() => {
      formulaDraft = null;
      formulaPopover = null;
    });
    bindingEditor.focus();
  }
  /** The selected control's structured design properties that a
   *  registered designer editor edits (`@wren-spec` + `@wren-editor`): one
   *  Properties button each, never chosen by the control's type. */
  const specEditors = (): { spec: DesignSpec; editor: SpecEditor }[] => {
    const selected = store.selected.get();
    const only = selected.length === 1 ? selected[0] : undefined;
    if (!only) return [];
    return specsOf(only.type).flatMap((spec) => {
      const editor = specEditor(spec.editor);
      return editor && only.specs?.[spec.key] !== undefined ? [{ spec, editor }] : [];
    });
  };
  // Keys are text, so each() keeps a key's button across edits.
  const specEditorKeys = computed(() => specEditors().map((e) => e.spec.key));
  /** The spec whose editor lays it out from a Record's fields: Connect
   *  Store… binds Items and Selected and lays the spec out at once. */
  const storeSpec = computed(
    () => specEditors().find((e) => e.editor.fromRecord)?.spec.key ?? null,
  );
  /** The selected tray item's editor, when its kind declares one. */
  const selectedTrayEditor = computed(() => {
    const id = store.selectedTray.get();
    const item = id === null ? undefined : trayItemById(store.doc.get(), id);
    return item ? trayEditor(trayKind(item.kind)?.editor) : null;
  });
  /** The tray item the selected control's Items follow when its kind has an
   *  editor (a Store's default data), for its Edit… button. */
  const itemsStore = computed(() => {
    if (storeSpec.get() === null) return null;
    const source = store.selected.get()[0]?.binds?.[REPEATER_ITEMS_KEY]?.formula.trim();
    const item = store.doc.get().tray?.find((t) => t.name === source);
    const editor = item ? trayEditor(trayKind(item.kind)?.editor) : null;
    return item && editor ? { item, editor } : null;
  });
  /** The tray items a control's rows can connect to (Connect Store…): a
   *  kind whose rows are a member (#items) of the Record its record row
   *  names, with the cell that holds the picked one (a Store's
   *  `selection`: the getter of its class that is a Signal of its type
   *  argument, read from the language service's class model). */
  const rowSources = (): { item: TrayItemSpec; record: string; selection: string | null }[] =>
    (store.doc.get().tray ?? []).flatMap((item) => {
      const kind = trayKind(item.kind);
      const row = trayRowWith(kind, "record");
      if (!kind?.items || !row) return [];
      const selection = traySelectionMember(item, opts.library.get()?.classes ?? null);
      return [{ item, record: String(trayRowValue(item, row.key) ?? ""), selection }];
    });
  const editSpec = (key: string) => {
    const [control] = untrack(() => store.selected.get());
    const entry = untrack(specEditors).find((e) => e.spec.key === key);
    const value = control?.specs?.[key];
    if (!control || !entry || value === undefined) return;
    void entry.editor.edit(control.name, value, window).then((next: DesignJson | null) => {
      if (next === null) return;
      const refusal = store.setSpec(key, next);
      if (refusal) opts.onRejected(refusal);
    });
  };
  const connectToStore = async () => {
    const key = untrack(() => storeSpec.get());
    const [control] = untrack(() => store.selected.get());
    const entry = untrack(specEditors).find((e) => e.spec.key === key);
    const fromRecord = entry?.editor.fromRecord;
    if (key === null || !control || !fromRecord) return;
    const choices = rowSources().flatMap(({ item, record: name, selection }) => {
      const record = project.records.get().find((entry) => entry.name === name);
      return record?.fields.length ? [{ item, record, selection }] : [];
    });
    if (!choices.length) {
      opts.onRejected("Add a Record with fields and a component that keeps its records first.");
      return;
    }
    // The dialog names what it offers: the kind's label when every choice
    // is of one kind (a Store), else "Component".
    const labels = new Set(choices.map(({ item }) => trayKind(item.kind)?.label ?? item.kind));
    const noun = labels.size === 1 ? ([...labels][0] ?? "Component") : "Component";
    const firstChoice = choices[0];
    if (firstChoice === undefined) return;
    let chosen = firstChoice.item.id;
    const picker = new Select()
      .entries(
        choices.map(({ item, record }) => ({
          value: item.id,
          label: `${item.name} (${record.name})`,
        })),
      )
      .value(chosen)
      .w(260)
      .ariaLabel(noun)
      .onChange((value) => {
        chosen = value;
      });
    const dialog = customDialog({
      title: `Connect ${control.name} to ${noun}`,
      body: new Box()
        .flexCol()
        .gap(8)
        .w(360)
        .children([
          new Text(noun),
          picker,
          new Text(
            `${entry.spec.label} follow the Record fields. Items and Selected are bound to the ${noun}.`,
          ).size(12),
        ]),
      okLabel: "Connect",
      parent: window,
    });
    if ((await dialog.result()) !== true) return;
    const choice = choices.find(({ item }) => item.id === chosen);
    // Selected links to the cell of the item's class that holds the picked
    // row, read from the language library: until it has loaded (or for a
    // class with none) the binding is refused, not half made.
    if (choice && choice.selection === null) {
      opts.onRejected(
        opts.library.get()
          ? `${choice.item.name} has no cell for the picked row to link Selected to.`
          : "The Wren library is still loading: try Connect again in a moment.",
      );
      return;
    }
    const now = untrack(() => store.selected.get());
    if (!choice || now.length !== 1 || now[0]?.id !== control.id) return;
    const previous = now[0].specs?.[key];
    if (previous === undefined) return;
    const preserve = control.binds?.[REPEATER_ITEMS_KEY]?.formula.trim() === choice.item.name;
    const refusal = store.connectToStore(
      key,
      fromRecord(choice.record.fields, previous, preserve),
      choice.item.name,
      choice.selection,
    );
    if (refusal) opts.onRejected(refusal);
  };
  // Read-only while the program runs, like the designer and the code: inert
  // (no focus, no pointer, no edits) and dimmed so it reads as locked.
  const properties = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Properties")
    .bindInert(locked)
    .bindOpacity(computed(() => (locked.get() ? 0.5 : 1)))
    .children([
      objectSelect,
      // The selected tray item's editor, when its kind declares one
      // (#trayEditor: a Store's Edit Default Data…).
      new Button("")
        .flexNone()
        .marginX(6)
        .marginY(2)
        .bindText(computed(() => selectedTrayEditor.get()?.label ?? ""))
        .bindVisible(computed(() => selectedTrayEditor.get() !== null))
        .onClick(() => {
          const id = store.selectedTray.get();
          if (id) project.openTrayEditor(project.activeForm.get(), id);
        }),
      each(specEditorKeys, (key) =>
        new Button(untrack(specEditors).find((e) => e.spec.key === key)?.editor.label ?? key)
          .marginX(6)
          .flexNone()
          .onClick(() => {
            editSpec(key);
          }),
      ).flexCol(),
      new Button("Connect Store…")
        .marginX(6)
        .flexNone()
        .bindVisible(computed(() => storeSpec.get() !== null))
        .onClick(() => {
          void connectToStore();
        }),
      new Button("")
        .marginX(6)
        .flexNone()
        .bindText(
          computed(() => {
            const at = itemsStore.get();
            return at?.editor.label ?? "";
          }),
        )
        .bindVisible(computed(() => itemsStore.get() !== null))
        .onClick(() => {
          const at = itemsStore.get();
          if (at) project.openTrayEditor(project.activeForm.get(), at.item.id);
        }),
      grid,
    ]);
  const propertiesActive = computed(
    () => parseTabId(project.activeTab.get() ?? "")?.kind === "design" && project.hasForms.get(),
  );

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
  const commandNode = ({ item, children }: CommandNode): TreeNode => ({
    id: item.id,
    label: item.name,
    renamable: true,
    // Command rows are the Commands editor's to arrange, not the Outline's.
    fixed: true,
    holds: false,
    ...(children.length ? { children: children.map(commandNode) } : {}),
  });
  const controlNode = (entry: OutlineEntry): TreeNode => {
    const c = entry.control;
    return {
      id: c.id,
      label: c.name,
      icon: types.get().type(c.type).icon,
      muted: offSurface(c),
      holds: controlShape(c.type).container,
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
      icon: store.doc.get().form.userControl
        ? userControlIcon(store.doc.get().form)
        : "window-frame",
      fixed: true,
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
        // The commands and popup menus under the form, as the Commands editor
        // shows them.
        ...(store.commands.get().length
          ? [
              {
                id: OUTLINE_COMMANDS,
                label: "Commands",
                icon: "menu",
                renamable: false,
                fixed: true,
                holds: false,
                children: commandTree(store.commands.get()).map(commandNode),
              },
            ]
          : []),
        ...(store.popups.get().length
          ? [
              {
                id: OUTLINE_POPUPS,
                label: "Popup Menus",
                icon: "list-box",
                renamable: false,
                fixed: true,
                holds: false,
                children: store.popups.get().map(
                  (p): TreeNode => ({
                    id: p.id,
                    label: p.name,
                    renamable: true,
                    fixed: true,
                    holds: false,
                  }),
                ),
              },
            ]
          : []),
      ],
    },
  ]);
  /** Command ids in the Outline (they rename by name; no drag, no toggles). */
  const outlineCommandIds = computed(() => new Set(store.commands.get().map((m) => m.id)));
  /** Popup ids in the Outline (they rename by name too). */
  const outlinePopupIds = computed(() => new Set(store.popups.get().map((p) => p.id)));
  const outlineContainers = computed(
    () =>
      new Set(
        store.doc
          .get()
          .controls.filter((c) => controlShape(c.type).container)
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
    .onSelectionChange(({ values, focus }) => {
      store.selectOutline(values.map(storeId), storeId(focus));
    })
    .onRename((id, name) => {
      const message = outlineCommandIds.get().has(id)
        ? store.setCommandProp(id, "name", name)
        : outlinePopupIds.get().has(id)
          ? store.renamePopup(id, name)
          : store.renameObject(id === OUTLINE_FORM ? "" : id, name);
      if (message) opts.onRejected(message);
    })
    .onRowToggle((id, toggle, on) => {
      if (toggle === "lock-all") cx.dispatch("format-lock");
      else if (toggle === "locked" || toggle === "hidden") store.setDesignFlag(id, toggle, on);
    })
    // Controls reorder among themselves, and into or out of a container;
    // nothing lands beside the form or inside a control that holds none.
    .sortable({ topLevel: false })
    .onReorder(
      (move) =>
        void store.placeInStack(
          move.ids,
          move.index,
          move.parent === OUTLINE_FORM || move.parent === null ? "" : move.parent,
        ),
    )
    // The tree owns its plain keys; Delete here means the selected control.
    .onKeys(({ key, preventDefault }) => {
      if ((key === "Delete" || key === "Backspace") && store.selected.get().length) {
        preventDefault();
        cx.dispatch("delete");
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      // The command and popup rows: a command's handler, or the Commands editor.
      if (
        detail.id === OUTLINE_COMMANDS ||
        detail.id === OUTLINE_POPUPS ||
        outlineCommandIds.get().has(detail.id) ||
        outlinePopupIds.get().has(detail.id)
      ) {
        const item = store.commands.get().find((m) => m.id === detail.id);
        openContextMenu(
          detail.x,
          detail.y,
          new Menu().replaceItems([
            ...(item
              ? [
                  new Menu("View Code").icon("script").onClick(() => {
                    showCommandHandler(project.activeForm.get(), item.id);
                  }),
                ]
              : []),
            command("commands-editor").menuItem(),
          ]),
          environment(),
        );
        return;
      }
      if (detail.id === OUTLINE_FORM) store.selectObject("");
      else store.selectOnly(detail.id);
      openContextMenu(
        detail.x,
        detail.y,
        new Menu().replaceItems([
          new Menu("Rename").icon("pencil").onClick(() => void outlineTree.beginRename(detail.id)),
          new Menu().separator(),
          ...designerMenuItems(),
        ]),
        environment(),
      );
    });
  outlineTree.own(
    effect(() => {
      const nodes = outlineNodes.get();
      const selection = store.selectionOrder.get();
      const open = [
        OUTLINE_FORM,
        OUTLINE_COMMANDS,
        OUTLINE_POPUPS,
        ...outlineContainers.get(),
        ...store.commands.get().map((m) => m.id),
      ].filter((id) => !collapsed.has(id));
      untrack(() =>
        outlineTree
          .nodes(nodes)
          .expanded(open)
          .values(selection.length ? selection : [OUTLINE_FORM]),
      );
    }),
  );

  // ── Designers: one per open form tab — a DesignSurface over real, inert
  // control widgets, bound to THAT form's store (its selection, tool and
  // items), framed and on an Artboard. Built when its tab first shows and
  // disposed with the tab. While an Artboard handle drags, the form follows
  // it live; the commit is one undo step and a cancel puts the stored size
  // back. ─────────────────────────────────────────────────────────────────
  // Popups ride the window's own environment (the owner the menu belongs to).
  const environment = () => environmentOf(window);
  const designers = new Map<string, DesignSurface<WrenchDesignItem>>();
  /** A design surface has the focus; anything in the window has it. */
  const designerFocused = signal(false);
  const contentFocused = signal(false);
  window.onFocusChange((focused) => {
    contentFocused.set(focused);
  });
  /** The Outline has the focus: it shows the designer's selection, so the
   *  selection's commands (its right-click Delete, Duplicate) act there too. */
  const outlineFocused = signal(false);
  outlineTree.onFocusChange((focused) => {
    outlineFocused.set(focused);
  });
  // A preview error goes to the Output console like a UserControl preview's,
  // but without raising the panel (a half-typed project errors at every other
  // keystroke). Shared by every designer of this view: one line per distinct
  // message, not one per form. (A Console only appends, so a new message adds
  // a line rather than replacing the last.)
  let lastPreviewError: string | null = null;
  function reportPreviewError(message: string): void {
    if (message === lastPreviewError) return;
    lastPreviewError = message;
    output.appendEntries({ kind: "error", text: `Design preview: ${message}` });
  }
  // ── What a preview may run ───────────────────────────────────────────
  /** Previews that were off build again when this changes. */
  const previewTurn = signal(0);
  let previewsOff = false;
  let saidOff = false;
  /** Which look a preview's answer belongs to. */
  const previewLook = () => untrack(() => opts.previewAgain.get());
  const lookAgain = () => {
    if (!previewsOff) return;
    previewsOff = false;
    previewTurn.set(untrack(() => previewTurn.get()) + 1);
  };
  effect(() => {
    opts.previewAgain.get();
    untrack(lookAgain);
  });
  /** What a preview may boot, or null while previews are off. */
  function previewAnswer(look: number, answer: PreviewAnswer) {
    if (typeof answer !== "string") {
      saidOff = false;
      return answer;
    }
    previewsOff = true;
    // Something was said while the answer was on its way.
    if (look !== previewLook()) lookAgain();
    else if (answer === "no" && !saidOff) {
      saidOff = true;
      output.appendEntries({ kind: "info", text: `// Design previews are off. ${NOT_AGREED}` });
    }
    return null;
  }
  const mayPaintPreview = async (code: readonly string[]): Promise<boolean> => {
    const look = previewLook();
    const may = previewAnswer(look, await untrack(() => opts.mayPreview()));
    // A control of a pack or of a library's older file is not in the answer:
    // it is painted once it is.
    return may !== null && hasCode(may, code);
  };
  const boundPreview: WrenchViewOpts["previewBoundValues"] = (_project, formName, options) => {
    const look = previewLook();
    const boot = (answer: PreviewAnswer) => {
      const may = previewAnswer(look, answer);
      if (!may) return Promise.resolve({ values: new Map() });
      return opts.previewBoundValues(may.project, formName, {
        ...options,
        ...(may.libraries ? { libraries: may.libraries } : {}),
      });
    };
    const answer = opts.mayPreview();
    return answer instanceof Promise ? answer.then(boot) : boot(answer);
  };
  function buildDesigner(formId: string, form: WrenchStore): Box {
    const resizing = signal<DesignSize | null>(null);
    // ── The live preview (headless; sdk/wren/runtime/design-preview.ts): the
    // form's bound rows as a boot of the project reads them. Only the form
    // whose Design tab is in front is previewed, and not while a Run is live
    // (its VM is the one that matters; two must not boot at once). A UserControl's
    // surface is not a form the preview can boot, so it keeps the formulas.
    const previewable = untrack(() => project.forms.get().some((entry) => entry.id === formId));
    const previewed = signal<ReadonlyMap<string, Readonly<Record<string, PropValue>>>>(new Map());
    /** The bound rows whose formula failed in the last preview: they keep
     *  their last good value, and their Properties row and cord's label are
     *  marked stale. */
    const previewFailed = computed(
      (): PreviewFailures => previewFailures.get().get(formId) ?? NO_PREVIEW_FAILURES,
    );
    const livePreview = createLivePreview({
      project: () => project.project.get(),
      form: () =>
        previewable
          ? (project.project.get().forms.find((f) => f.id === formId)?.doc.form.name ?? null)
          : null,
      options: () => {
        const resolved = libraries.get();
        const path = opts.projectPath?.get();
        return {
          ...(path ? { file: path } : {}),
          ...(resolved
            ? {
                libraries: new Map(
                  [...resolved.libraries].map(([at, lib]) => [at, serializeProject(lib.project)]),
                ),
              }
            : {}),
        };
      },
      onValues: (values, failed) => {
        if (!failed.size) lastPreviewError = null;
        if (failed.size || previewFailed.get().size)
          previewFailures.set(new Map([...previewFailures.get(), [formId, failed]]));
        // The same values again repaint nothing: leave the canvas alone.
        if (!samePreview(previewed.get(), values)) previewed.set(values);
      },
      onError: reportPreviewError,
      preview: boundPreview,
      ...(opts.previewTimers ? { timers: opts.previewTimers } : {}),
    });
    // A form with nothing bound has nothing to read: it never boots.
    const hasBinds = computed(() =>
      form.doc.get().controls.some((c) => c.binds !== undefined && Object.keys(c.binds).length > 0),
    );
    const previewWanted = computed(
      () => previewable && hasBinds.get() && tabShown(designTabId(formId)) && !running.get(),
    );
    let askedDoc: ProjectDoc | null = null;
    let askedLibraries: ResolvedLibraries | null = null;
    let askedTurn = 0;
    effect(() => {
      // Any change to the project (the document, a module's or the form's
      // code) or to its libraries asks again; leaving the tab, or a Run
      // starting, stops asking until it is back, and coming back asks only
      // if the project changed meanwhile or an answer is still owed.
      const doc = project.project.get();
      const resolved = libraries.get();
      const wanted = previewWanted.get();
      const turn = previewTurn.get();
      untrack(() => {
        if (!wanted) {
          livePreview.cancel();
          return;
        }
        if (turn !== askedTurn) askedDoc = null;
        askedTurn = turn;
        if (doc === askedDoc && resolved === askedLibraries && !livePreview.stale()) return;
        // Moving or resizing a control cannot change what the preview reads
        // (unless code reads geometry): keep the values, skip the ~0.5 s boot.
        const needed =
          resolved !== askedLibraries || livePreview.stale() || previewNeeded(askedDoc, doc);
        askedDoc = doc;
        askedLibraries = resolved;
        if (needed) livePreview.request();
      });
    });
    /** A control's props as the design surface paints them (F16 § 5.5): a
     *  bound row the preview read shows that value; before it lands (or when
     *  it failed on a row), a bound text-shaped row shows its formula
     *  (`= left.value`; not a formatted one, an icon's name) and every
     *  other bound row paints its default, which
     *  the bind already stored. The document is never written. */
    function designProps(control: ControlSpec): Readonly<Record<string, PropValue>> {
      const binds = Object.entries(control.binds ?? {});
      if (!binds.length) return control.props;
      const rows = types.get().has(control.type) ? types.get().type(control.type).props : [];
      const read = previewed.get().get(control.id);
      const out: Record<string, PropValue> = { ...control.props };
      for (const [key, bind] of binds) {
        const value = read?.[key];
        if (value !== undefined) {
          out[key] = value;
          continue;
        }
        // Text that says what it is (an icon's name, a grid's tracks) is
        // never a formula's text: the row paints its default.
        const row = rows.find((p) => p.key === key);
        if ((row?.kind === "text" && !row.format) || row?.kind === "multiline")
          out[key] = `= ${bind.formula}`;
      }
      return out;
    }
    const visibleDoc = computed(() =>
      mobilePreview.get() ? withMobileOverrides(form.doc.get()) : form.doc.get(),
    );
    const formSize = computed(() => {
      const size = visibleDoc.get().form;
      return resizing.get() ?? { width: size.width, height: size.height };
    });
    const visibleItems = computed((): readonly WrenchDesignItem[] => {
      const items = form.items.get();
      return mobilePreview.get() ? mobilePreviewItems(items, visibleDoc.get()) : items;
    });
    /** A control's widget shows the picker's state while the control is
     *  selected (a design item's own scope ends the effect with the item). */
    const showPreviewState = (id: string, instance: AnyControlInstance) => {
      effect(() => {
        const state = designState.get();
        instance.previewState(state !== null && form.selection.get().includes(id) ? state : null);
      });
    };
    /** A placed UserControl's design image (F15): its surface's controls,
     *  built again whenever the project's UserControls change (each build
     *  handed to `place`), its forwarded properties previewed as Properties
     *  edits them (F15.3). Runs in the item's own reactive scope. */
    const placedImage = (
      id: string,
      type: string,
      place: (image: Widget, instance: AnyControlInstance) => void,
    ): void => {
      effect(() => {
        const props = untrack(() => controlById(visibleDoc.get(), id)?.props ?? {});
        const instance = types.get().type(type).build("design", props);
        const image = new Box()
          .relative()
          .clip()
          .inert(true)
          .widthSizing("fill")
          .heightSizing("fill")
          .child(instance.widget);
        previewTurn.get();
        libraries.get();
        const preview = instance.preview?.(
          untrack(() => project.project.get()),
          (message) => {
            output.appendEntries({ kind: "error", text: message });
            dock.show("output").activatePanel("output");
          },
          mayPaintPreview,
        );
        if (preview) {
          const stopScheme = effect(() => {
            preview.colorScheme(designScheme.get());
          });
          onCleanup(() => {
            stopScheme();
            preview.stop();
          });
        }
        untrack(() => {
          place(image, instance);
        });
        let stored: ReadonlySet<string> = new Set();
        effect(() => {
          const control = controlById(visibleDoc.get(), id);
          if (!control) return;
          for (const [key, value] of Object.entries(designProps(control))) instance.set(key, value);
          for (const [key, value] of Object.entries(
            unsetDerivedValues(types.get(), control, stored),
          ))
            instance.set(key, value);
          stored = new Set(Object.keys(control.props));
          preview?.update(designProps(control));
          instance.setStates(stateLooksOf(control));
        });
        showPreviewState(id, instance);
      });
    };
    /** A list's design-time rows, inside its widget (above): the template's
     *  rows, or with no template the list's own default rows (when its
     *  widget declares one), as many as its Rows row says. */
    const ghostRows = (id: string, instance: AnyControlInstance) => {
      let ghosts: Widget[] = [];
      effect(() => {
        const doc = visibleDoc.get();
        const control = controlById(doc, id);
        if (!control) return;
        // A preview that lands redraws the rows (their templates' bound rows).
        previewed.get();
        untrack(() => {
          const templates = templateControls(doc.controls, control.id);
          const count = Math.max(
            1,
            Number(control.props[REPEATER_ROWS_KEY] ?? REPEATER_GHOST_ROWS),
          );
          // A list with no template draws its own default rows (each item's
          // text once it runs): sketched with placeholder labels.
          if (!templates.length && templateOf(control.type)?.default !== undefined) {
            for (const ghost of ghosts) ghost.dispose();
            ghosts = [];
            instance.designRows?.({
              kind: "default",
              labels: Array.from({ length: count }, (_, i) => `Item ${String(i + 1)}`),
            });
            return;
          }
          for (const ghost of ghosts) ghost.dispose();
          const extent = templateExtent(doc.controls, control);
          const across = rowsRunAcross(control);
          const size = across
            ? { width: extent.width, height: control.height }
            : { width: control.width, height: extent.height };
          const row = () => new Box().relative().flexNone().w(size.width).h(size.height).clip();
          // The template's own slot: the surface draws the real controls over it.
          ghosts = [row()];
          for (let i = 1; i < count; i++) {
            const ghost = row().opacity(0.35).inert(true);
            const built = new Map<string, Widget>();
            for (const c of templates) {
              const made = types.get().type(c.type).build("design", designProps(c));
              made.widget.absolute().move(c.x, c.y, c.width, c.height);
              built.set(c.id, made.widget);
            }
            for (const c of templates) {
              const child = built.get(c.id);
              if (!child) throw new Error(`Missing repeater ghost ${c.id}`);
              ((c.parent !== undefined ? built.get(c.parent) : undefined) ?? ghost).child(child);
            }
            ghosts.push(ghost);
          }
          instance.designRows?.({ kind: "template", rows: ghosts });
        });
      });
    };
    /** A table's designed cells, inside its widget (above): each template
     *  column's first sketched cell holds the column's slot (the surface
     *  draws the template's controls there), and the rows after it faded,
     *  inert copies of the template. Rebuilt on every change to the form. */
    const cellGhosts = (id: string, instance: AnyControlInstance) => {
      let ghosts: Widget[] = [];
      onCleanup(() => {
        instance.designCells?.(null);
        for (const ghost of ghosts) ghost.dispose();
      });
      effect(() => {
        const doc = visibleDoc.get();
        const control = controlById(doc, id);
        if (!control) return;
        previewed.get();
        untrack(() => {
          for (const ghost of ghosts) ghost.dispose();
          ghosts = [];
          const columns = new Map(
            templateColumns(control).map((column) => [
              column,
              cellTemplate(doc.controls, control, column),
            ]),
          );
          instance.designCells?.((column, index, cell) => {
            const template = columns.get(column);
            if (!template) {
              cell.replaceChildren([]);
              return;
            }
            if (index === 0) {
              const slot = instance.slot?.(column);
              if (!slot) return;
              cell.replaceChildren([slot.h(template.height)]);
              return;
            }
            const ghost = new Box()
              .relative()
              .widthSizing("fill")
              .h(template.height)
              .minW(0)
              .opacity(0.35)
              .inert(true);
            const built = new Map<string, Widget>();
            for (const c of template.controls) {
              const made = types.get().type(c.type).build("design", designProps(c));
              made.widget.absolute().move(c.x, c.y, c.width, c.height);
              built.set(c.id, made.widget);
            }
            for (const c of template.controls) {
              const child = built.get(c.id);
              if (!child) throw new Error(`Missing cell ghost ${c.id}`);
              ((c.parent !== undefined ? built.get(c.parent) : undefined) ?? ghost).child(child);
            }
            ghosts.push(ghost);
            cell.replaceChildren([ghost]);
          });
        });
      });
    };
    // A UserControl's surface is designed as it is placed: no window frame.
    const isSurface = untrack(() => form.doc.get().form.userControl === true);
    // The form on Brush's sunken client area (set up below, once its
    // frame is drawn).
    const stage = new Artboard();
    const surface = stage
      .designSurface<WrenchDesignItem>()
      .minItemSize(10)
      .bindSurfaceSize(formSize)
      .bindSelection(form.selection)
      .onSelectionChange((ids) => {
        form.selection.set([...ids]);
      })
      .bindTool(form.tool);
    surface
      // Each control's own widget, built when it is placed (in its own
      // reactive scope, which the surface ends when the control goes).
      .onItemNeeded((item) => {
        // A placed UserControl draws its surface as it is now: its image is
        // built again whenever the project's UserControls change.
        if (!builtinControlType(item.control.type)) {
          // A new image replaces the old (which the surface disposes, once
          // it has taken out the controls placed in its slots).
          placedImage(item.id, item.control.type, (image, instance) => {
            surface.itemContent(item.id, image);
            // Its slots (F15.6) hold the form's controls placed in them.
            for (const slot of types.get().type(item.control.type).slots ?? []) {
              const box = instance.slot?.(slot.name);
              if (box) surface.itemSlot(item.id, slot.name, box);
            }
          });
          return;
        }
        const kind = types.get().type(item.control.type);
        const instance = kind.build("design", designProps(item.control));
        // The surface's wrapper carries the item's size (Fixed, or Hug to
        // its content); the control fills it — Fill in a Hugging box Hugs.
        instance.widget.widthSizing("fill").heightSizing("fill");
        // Its slots (a SplitView's panes, a TabbedPane's pages — one per tab,
        // so again whenever its Tabs change) hold the controls placed in
        // them; a Toolbar lays its controls out itself, in its own widget.
        let placed = false;
        const registerSlots = (control: ControlSpec) => {
          for (const name of slotNames(control)) {
            const box = instance.slot?.(name);
            if (box) surface.itemSlot(item.id, name, box);
          }
          if (kind.ownFlow)
            surface.itemSlot(item.id, "", instance.widget, flowOfControl(control) ?? undefined);
        };
        // Push live prop edits (the Properties window) into the retained widget.
        let stored: ReadonlySet<string> = new Set();
        effect(() => {
          const control = controlById(visibleDoc.get(), item.id);
          if (!control) return;
          for (const [key, value] of Object.entries(designProps(control))) instance.set(key, value);
          for (const [key, value] of Object.entries(
            unsetDerivedValues(types.get(), control, stored),
          ))
            instance.set(key, value);
          stored = new Set(Object.keys(control.props));
          instance.setStates(stateLooksOf(control));
          // Its structured design properties (a table's columns), and the
          // rows its formulas sketch while Items is bound.
          instance.designSpecs?.(control.specs, control.binds?.[REPEATER_ITEMS_KEY] !== undefined);
          if (placed)
            untrack(() => {
              registerSlots(control);
            });
        });
        showPreviewState(item.id, instance);
        // A UserControl's design picture paints into the control it names
        // (`#previewCanvas`), which its class declares a program paints
        // (`@wren-paint-surface event=…`).
        if (isSurface && kind.design.paintSurface?.event !== undefined) {
          const own = untrack(() =>
            project.project.get().userControls.find((u) => u.id === formId),
          );
          if (
            own &&
            controlPreview(
              own,
              {},
              untrack(() => types.get()),
            )?.canvas === item.control.name
          ) {
            const image = new Box()
              .relative()
              .clip()
              .inert(true)
              .widthSizing("fill")
              .heightSizing("fill")
              .child(instance.widget);
            surface.itemContent(item.id, image);
            effect(() => {
              const doc = form.doc.get();
              const unit = { id: formId, doc };
              previewTurn.get();
              const handle = paintControlPreview(
                untrack(() => project.project.get()),
                unit,
                {},
                new Map([[item.id, instance]]),
                image,
                (message) => {
                  output.appendEntries({ kind: "error", text: message });
                  dock.show("output").activatePanel("output");
                },
                untrack(() => types.get()),
                mayPaintPreview,
              );
              const stopScheme = effect(() => {
                handle.colorScheme(designScheme.get());
              });
              onCleanup(() => {
                stopScheme();
                handle.stop();
              });
            });
          } else surface.itemContent(item.id, instance.widget);
        } else surface.itemContent(item.id, instance.widget);
        placed = true;
        registerSlots(item.control);
        // A template container sketches its rows (F16 § 6.1): the template
        // sits in the first row's slot (the surface draws the template
        // controls there), and Rows − 1 faded, inert copies of it follow, so
        // the layout is judged with several rows without a VM. Rebuilt on every change
        // to the form (a template control moved, a Rows edit).
        if (kind.repeats) ghostRows(item.id, instance);
        if (instance.designCells) cellGhosts(item.id, instance);
      })
      .bindDesignItems(visibleItems)
      .onChange((change) => {
        if (!mobilePreview.get()) form.applyChange(change);
      })
      // Figma: double-clicking a resize handle makes those axes Hug.
      .onHandleDoubleClick((sample) => {
        if (!mobilePreview.get())
          form.hugContents(sample.id, [
            ...(sample.width ? (["width"] as const) : []),
            ...(sample.height ? (["height"] as const) : []),
          ]);
      });
    // Properties shows a Hug or Fill control's laid-out size; the layout
    // lands after the items do, so it re-reads once they have.
    form.setLaidOut((id) => surface.placed().find((item) => item.id === id) ?? null);
    surface.own(() => {
      form.setLaidOut(null);
    });
    effect(() => {
      form.items.get();
      const timer = setTimeout(() => {
        form.layoutChanged();
      }, 30);
      onCleanup(() => {
        clearTimeout(timer);
      });
    });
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
                  .background(accent())
                  .foreground(bgWindow())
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
      const color = visibleDoc.get().form.backColor;
      // A file can carry text that is not a colour. Paint the theme instead of
      // throwing out of this effect, which would leave the artboard blank.
      surface.background(colorOf(color) ?? bgWindow());
    });

    // The form wears the window frame it will run in — the system's own
    // titlebar, buttons and edges, tracking Text / BorderStyle / ControlBox /
    // MinButton / MaxButton — as the WinForms designer draws it. Width/Height
    // stay the client area; the frame is drawn around it. A press on its
    // titlebar selects the form.
    // The title is drawn as a real window of this look draws it (its palette
    // chevron included), and the form's toolbar is drawn in its slot, from the
    // form's default arrangement (a wallpaper's never shows, so it is not). A press on the strip opens the Customize
    // sheet over the form's model, as Form Toolbar… does.
    if (!isSurface)
      stage
        .windowFrame()
        .bindLook(
          computed(() => {
            const doc = visibleDoc.get();
            const info = project.project.get().project;
            const documentConfig = info.app.document;
            const wallpaper = info.app.entries.length
              ? info.app.entries.some(
                  (entry) => entry.startup === formId && entry.category === "wallpaper",
                )
              : info.app.kind === "wallpaper" && info.startup === formId;
            // A wallpaper runs on the desktop with no frame and no toolbar
            // strip (its commands sit on an unshown host): draw neither.
            return {
              ...formFrameLook(doc.form),
              ...(wallpaper ? { border: "none" as const } : { toolbar: previewToolbar(doc) }),
              ...(documentConfig?.form === formId
                ? {
                    document: true,
                    ...(documentConfig.icon ? { documentIcon: `px-${documentConfig.icon}` } : {}),
                  }
                : {}),
            };
          }),
        )
        .bindClientSize(formSize)
        .bindColorScheme(designScheme)
        .onTitlebarPress(() => {
          form.selectObject("");
        })
        .onToolbarPress(() => {
          customizeFormToolbar(form);
        });

    // The framed form on Brush's sunken client area, a grid cell in from its
    // top-left so the frame never touches the bevel. The right/bottom/corner
    // handles sit on the frame's outer edge and resize the client area. A form
    // paints the window colour, so the backdrop gets a workspace tint.
    stage
      .surfaceMargin(GRID)
      .bindSurfaceSize(formSize)
      .onSurfaceResize(({ width, height, phase }) => {
        if (mobilePreview.get()) return;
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
      .background(fg(0.16));
    // Options ▸ grid size / show grid / snap reach both the surface and the
    // form's own resize handles.
    effect(() => {
      const settings = opts.settings.get();
      surface.grid(settings.gridSize).showGrid(settings.showGrid).snap(settings.snapToGrid);
      if (mobilePreview.get()) stage.noResize();
      else
        stage.resizable({ snap: snapStep(settings), min: isSurface ? USER_CONTROL_MIN : FORM_MIN });
    });

    // ── Right-click: VB6's designer menu over the same commands ───────────────
    surface.onContextMenu((sample) => {
      // A right-click on an unselected control selects it first; on the bare
      // form it leaves the selection alone (Paste lands on the form).
      if (sample.itemId) form.selectOnly(sample.itemId);
      openContextMenu(
        sample.x,
        sample.y,
        new Menu().replaceItems(designerMenuItems()),
        environment(),
      );
    });
    // Double-click a control (or the form) → its default event's handler,
    // created when missing (VB6). The form's default event is Load.
    surface.onActivate((id) => {
      if (id === null) {
        showHandler(formId, FORM_OBJECT, "Load");
        return;
      }
      const control = controlById(form.doc.get(), id);
      const event = control ? types.get().type(control.type).events[0] : undefined;
      if (control && event) showHandler(formId, control.name, event.name);
    });
    // The window's Edit commands (edit.cut … edit.redo, their standard keys)
    // reach the designer while it has the focus: its own clipboard and
    // selection, and the window's history (the active form's).
    const historyTick = signal(0);
    surface.own(
      form.history.subscribe(() => {
        historyTick.set(untrack(() => historyTick.get()) + 1);
      }),
    );
    surface
      .bindEditOperations(
        computed(() => {
          historyTick.get();
          const operations: EditOperation[] = [];
          if (form.history.canUndo()) operations.push("undo");
          if (form.history.canRedo()) operations.push("redo");
          if (form.selected.get().length) operations.push("cut", "copy");
          if (form.canPaste()) operations.push("paste");
          operations.push("select-all");
          return operations;
        }),
      )
      .onEditCommand((operation) => void cx.dispatch(operation));
    surface.onFocusChange((focused) => {
      designerFocused.set(focused);
    });
    // Read-only while the program runs (or a peer has no host).
    stage.bindInert(locked);
    // A Toolbox tool dropped on the form places that control at its default
    // size. While the form is read-only the stage is inert, so it takes no
    // drop and the drag's outline stays dim.
    surface
      .allowDrop()
      .dropFilter("widgets")
      // While one is held over the form, the form shows where it will land
      // and how big it will be.
      .onDragOver((e) => {
        const tool = toolOf(e.data);
        if (e.state === "leave" || tool === null) surface.dropPreview(null);
        else surface.dropPreview({ x: e.x, y: e.y, ...types.get().type(tool).defaultSize });
      })
      .onDrop((e) => {
        const tool = toolOf(e.data);
        if (tool === null) surface.dropPreview(null);
        else surface.createAt(tool, e.x, e.y);
      });
    designers.set(formId, surface);
    stage.own(() => {
      if (designers.get(formId) === surface) designers.delete(formId);
      livePreview.dispose();
    });
    const chips = new Map<string, Widget>();
    const cords = buildCordsLayer(formId, form, surface, stage, chips, previewFailed);
    const area = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .relative()
      .children([
        designerToolbar(),
        stage,
        buildTrayStrip(formId, form, chips, cords.connect, cords.chipTargets, cords.relayout),
        cords.canvas,
        cords.labels,
      ]);
    // A canvas keeps its own size (a replaced box: inset does not stretch
    // it), so the cords canvas follows the work area's.
    area.onResize((sample) => {
      if (sample.id === area.id) cords.canvas.w(sample.width).h(sample.height);
    });
    return area;
  }

  // ── Cords (F16 § 8): a binding's line from its control to its source ──────
  // A Canvas over the whole work area — the Artboard and the tray strip —
  // painted and simulated by cords-worker.ts (Verlet ropes: sag, swing,
  // settle, sleep; the catenary under reduced motion), and a layer of label
  // chips and end grips over it (real text: hover, click). Anchors are
  // measured on the page: a control's rect from the surface (the drag's
  // preview, so a moving control's cords follow it), a chip's from the
  // strip, both in the canvas's frame, re-sent when the document, the
  // layout, a drag or the Artboard's scroll changes. Shown for the
  // selection, for all while Alt is held, and for all with View ▸ Show
  // Bindings — up to CORD_CAP, past which only the selection's draw. Red: a
  // static cycle (bindingCycles); amber: a run reported the binding failed;
  // a pulse: a run reported it fired. A connect drag (§ 8.4) — Ctrl-drag or
  // right-drag from a control or chip, or a cord end's grip — pulls a live
  // rope to a target, rings the targets a compatible binding exists for
  // (connect.ts), and drops into a popup of them; a label's double-click
  // opens its formula, Delete unbinds it.
  interface CordsLayer {
    /** A run's bound row pushed: pulse its cord. */
    pulse(controlId: string, key: string): void;
    /** A run's bound row failed: its cord turns amber. */
    failed(label: string): void;
    /** A run started: no cord has failed yet. */
    reset(): void;
    /** Delete with a label selected unbinds it; false when none is. */
    unbindSelected(): boolean;
    /** Escape mid-drag: the rope recoils. False when nothing was dragging. */
    cancelDrag(): boolean;
  }
  const cordsLayers = new Map<string, CordsLayer>();
  /** The chip or control a connect drag may land on, and the one under the
   *  pointer; the strip rings its chips with it. */
  interface ConnectTargets {
    readonly ids: ReadonlySet<string>;
    readonly active: string | null;
  }
  /** The connect gesture as the strip's chips and the layer's grips drive
   *  it (the surface drives its own through onConnect). Points are client
   *  pixels. */
  interface ConnectDriver {
    begin(from: CordEnd, clientX: number, clientY: number): void;
    move(clientX: number, clientY: number): void;
    end(clientX: number, clientY: number): void;
    cancel(): void;
  }
  function buildCordsLayer(
    formId: string,
    form: WrenchStore,
    surface: DesignSurface<WrenchDesignItem>,
    stage: Artboard,
    chips: ReadonlyMap<string, Widget>,
    previewFailed: ReadSignal<PreviewFailures>,
  ): {
    canvas: Canvas;
    labels: Box;
    connect: ConnectDriver;
    chipTargets: ReadSignal<ConnectTargets>;
    /** Re-measures the cords' anchors (the tray strip scrolled or grew). */
    relayout: () => void;
  } {
    const canvas = new Canvas().absolute().inset(0).noPointer().z(5);
    // A painter worker needs the desktop; a headless view (the tests'
    // recording renderer) keeps the labels and draws no cords.
    let worker: ReturnType<typeof canvasPainterWorker> | null = null;
    try {
      worker = canvasPainterWorker(canvas, new URL("./cords-worker.ts", import.meta.url));
    } catch {
      worker = null;
    }
    const labels = new Box().absolute().inset(0).noPointer().z(6).clip();
    const layoutTick = signal(0);
    const bump = () => {
      layoutTick.set(layoutTick.get() + 1);
    };
    stage.onScroll(() => {
      bump();
    });
    canvas.onResize(() => {
      bump();
    });
    const debug = storage.get("yore.wrench.cordsDebug") === "1";
    const dbg = (...args: unknown[]) => {
      if (debug) console.log("[wrench-cords]", ...args);
    };

    // ── The worker channel ──────────────────────────────────────────────
    // Every command carries a serial; the worker's sleep report echoes the
    // last it saw, so a report that crossed a later command is ignored. The
    // canvas animates (Update + Paint each display frame) from a command
    // that may wake a rope until the worker says every rope sleeps.
    let serial = 0;
    type Command = CordsCommand extends infer C
      ? C extends CordsCommand
        ? Omit<C, "serial">
        : never
      : never;
    const send = (command: Command, wake: boolean) => {
      if (!worker) return;
      serial++;
      worker.post({ ...command, serial } as unknown as JsonValue);
      if (wake) canvas.animate(true);
      else canvas.refresh();
    };
    const labelById = new Map<string, Text>();
    const stackRow = new Map<string, number>();
    const placeLabel = (id: string, x: number, y: number) =>
      labelById.get(id)?.move(Math.round(x) - 40, Math.round(y) - 9 + (stackRow.get(id) ?? 0) * 18);
    worker?.onMessage((data) => {
      const report: unknown = data;
      if (typeof report !== "object" || report === null)
        throw new TypeError("Cords worker report must be an object");
      if (!("kind" in report)) return;
      if (report.kind === "midpoints") {
        if (!("points" in report) || !Array.isArray(report.points))
          throw new TypeError("Cords midpoint report requires points");
        const points: readonly unknown[] = report.points;
        for (const point of points) {
          if (
            typeof point !== "object" ||
            point === null ||
            !("id" in point) ||
            typeof point.id !== "string" ||
            !("x" in point) ||
            typeof point.x !== "number" ||
            !("y" in point) ||
            typeof point.y !== "number"
          )
            throw new TypeError("Cords midpoint requires an id and numeric coordinates");
          placeLabel(point.id, point.x, point.y);
        }
      } else if (report.kind === "asleep" && "serial" in report && report.serial === serial) {
        dbg("asleep: animation off");
        canvas.animate(false);
      }
    });
    worker?.onError((message) => {
      console.warn("[wrench-cords] worker:", message);
    });
    // Reduced motion and the display scale come from the canvas's
    // environment once it is on screen; the worker hears each change.
    let settings: { reducedMotion: boolean; scale: number } | null = null;
    const settingsOff: (() => void)[] = [];
    const postSettings = () => {
      const env = mountedEnvironmentOf(canvas);
      if (!env) return;
      const next = {
        reducedMotion: env.services.preferences.read().reducedMotion,
        scale: env.services.geometry.read().scale || 1,
      };
      if (!settings)
        settingsOff.push(
          env.services.preferences.subscribe(postSettings),
          env.services.geometry.subscribe(postSettings),
        );
      else if (settings.reducedMotion === next.reducedMotion && settings.scale === next.scale)
        return;
      settings = next;
      send({ kind: "settings", ...next, debug }, false);
    };
    canvas.own(() => {
      for (const off of settingsOff) off();
    });

    // ── Which cords, and their states ───────────────────────────────────
    const rowLabel = (type: string, key: string): string =>
      (types.get().has(type)
        ? types
            .get()
            .type(type)
            .props.find((p) => p.key === key)?.label
        : undefined) ?? defaultRowLabel(type, key);
    const all = computed(() => cordsFor(formId, form.doc.get(), rowLabel));
    const onCycle = computed(
      () => new Set(bindingCycles(formId, form.doc.get()).flatMap((c) => c.units)),
    );
    const failed = signal<ReadonlySet<string>>(new Set());
    /** Cords whose row the design preview could not read, with its error. */
    const stale = computed(() => staleCords(all.get(), previewFailed.get()));
    const selectedCord = signal<string | null>(null);
    const shown = computed((): CordSpec[] => {
      const list = all.get();
      const every = showBindings.get() || altHeld.get();
      const selected = new Set(form.selection.get());
      const tray = form.selectedTray.get();
      if (every && list.length <= CORD_CAP) return list;
      const touches = (end: CordEnd) =>
        end.kind === "control" ? selected.has(end.id) : tray === end.id;
      return list.filter((c) => touches(c.target) || touches(c.source));
    });
    // A label's selection ends with its cord, or when something other than
    // its target is picked (Delete then deletes the control, not the cord).
    effect(() => {
      const id = selectedCord.get();
      if (id === null) return;
      const cord = shown.get().find((c) => c.id === id);
      const sole =
        cord &&
        (cord.target.kind === "control"
          ? form.selection.get().length === 1 && form.selection.get()[0] === cord.target.id
          : form.selectedTray.get() === cord.target.id);
      if (!sole) selectedCord.set(null);
    });

    // ── Anchors and placement ───────────────────────────────────────────
    type Measured = ReturnType<Widget["measure"]>;
    const measured = (widget: Widget): Measured | null => {
      try {
        return widget.measure();
      } catch {
        return null;
      }
    };
    /** A control's or chip's rect in the canvas's frame (a drag's preview
     *  for a control), or null when it is not on screen. */
    const rectOf = (end: CordEnd, base: Measured, items = surface.previewed()): Rect | null => {
      if (end.kind === "control") {
        const surfaceBounds = measured(surface);
        const r = surfaceBounds ? absoluteRect(items, end.id) : null;
        if (!r || !surfaceBounds) return null;
        return {
          x: surfaceBounds.left - base.left + r.x,
          y: surfaceBounds.top - base.top + r.y,
          width: r.width,
          height: r.height,
        };
      }
      const chip = chips.get(end.id);
      const m = chip ? measured(chip) : null;
      if (!m) return null;
      return { x: m.left - base.left, y: m.top - base.top, width: m.width, height: m.height };
    };
    /** Hidden itself or inside something hidden (the Outline's eye). */
    const hiddenControl = (id: string, items = surface.previewed()): boolean => {
      for (let at: string | undefined = id; at !== undefined; ) {
        const item = items.find((i) => i.id === at);
        if (!item) return false;
        if (item.hidden) return true;
        at = item.parent;
      }
      return false;
    };
    const anchors = new Map<string, { from: Point; to: Point }>();
    const grips = new Map<string, { from: Box; to: Box }>();
    let pendingAttach: string | null = null;
    let placing: ReturnType<typeof setTimeout> | null = null;
    const place = () => {
      placing = null;
      const base = measured(canvas);
      if (!base || !base.width || !base.height) return;
      const cycles = onCycle.get();
      const failedIds = failed.get();
      const staleIds = stale.get();
      const drawn: CordInput[] = [];
      const seen = new Set<string>();
      // Cords between the same two ends share a midpoint: their labels stack.
      const stacked = new Map<string, number>();
      anchors.clear();
      // One view of the surface per placement (previewed() re-measures).
      const items = surface.previewed();
      for (const cord of shown.get()) {
        if (
          (cord.target.kind === "control" && hiddenControl(cord.target.id, items)) ||
          (cord.source.kind === "control" && hiddenControl(cord.source.id, items))
        )
          continue;
        const target = rectOf(cord.target, base, items);
        const source = rectOf(cord.source, base, items);
        if (!target || !source) continue;
        const { from, to } = anchorsOf(target, source, cord.source.kind === "tray");
        anchors.set(cord.id, { from, to });
        const state: CordState = cycles.has(cord.unit)
          ? "cycle"
          : failedIds.has(cord.id) || staleIds.has(cord.id)
            ? "failed"
            : "rest";
        drawn.push({ id: cord.id, from, to, state, twoWay: cord.twoWay });
        if (!labelById.has(cord.id)) labelById.set(cord.id, buildLabel(cord));
        const pair = `${cord.target.kind}:${cord.target.id}|${cord.source.kind}:${cord.source.id}`;
        const row = stacked.get(pair) ?? 0;
        stacked.set(pair, row + 1);
        stackRow.set(cord.id, row);
        // Without the worker (headless) the label sits on the catenary.
        if (!worker) {
          const at = labelPoint(catenary(from, to));
          placeLabel(cord.id, at.x, at.y);
        }
        let grip = grips.get(cord.id);
        if (!grip) {
          grip = { from: buildGrip(cord, "source"), to: buildGrip(cord, "target") };
          grips.set(cord.id, grip);
        }
        grip.from.move(Math.round(from.x) - 5, Math.round(from.y) - 5);
        grip.to.move(Math.round(to.x) - 5, Math.round(to.y) - 5);
        seen.add(cord.id);
      }
      for (const [id, chip] of Array.from(labelById)) {
        if (seen.has(id)) continue;
        labelById.delete(id);
        stackRow.delete(id);
        chip.dispose();
      }
      for (const [id, grip] of Array.from(grips)) {
        if (seen.has(id)) continue;
        grips.delete(id);
        grip.from.dispose();
        grip.to.dispose();
      }
      labels.replaceChildren([
        ...labelById.values(),
        ...Array.from(grips.values()).flatMap((g) => [g.from, g.to]),
      ]);
      postSettings();
      send({ kind: "cords", cords: drawn }, true);
      if (pendingAttach !== null && seen.has(pendingAttach)) {
        send({ kind: "attach", id: pendingAttach }, true);
        pendingAttach = null;
      }
    };
    // Measuring needs the layout settled: one place() per burst of changes.
    effect(() => {
      shown.get();
      onCycle.get();
      failed.get();
      stale.get();
      layoutTick.get();
      if (placing !== null) clearTimeout(placing);
      placing = setTimeout(place, 16);
    });
    // A drag's preview: the moving control's cords follow it at once (with
    // a worker to draw them; headless, the 16 ms timer is enough).
    if (worker)
      surface.onPreview(() => {
        if (placing !== null) clearTimeout(placing);
        placing = null;
        place();
      });
    canvas.own(() => {
      if (placing !== null) clearTimeout(placing);
    });

    // ── Labels and grips ────────────────────────────────────────────────
    const selectEnd = (end: CordEnd) => {
      if (end.kind === "control") form.selectOnly(end.id);
      else form.selectObject(end.id);
    };
    /** The formula popover for a cord's row (Properties' own path). */
    const editCord = (cord: CordSpec) => {
      selectEnd(cord.target);
      if (!grid.editFormula(cord.key)) setTimeout(() => grid.editFormula(cord.key), 0);
    };
    const unbindCord = (cord: CordSpec): string | null => {
      if (cord.target.kind === "control") {
        form.selectOnly(cord.target.id);
        return form.unbind(cord.key);
      }
      const name = trayItemById(form.doc.get(), cord.target.id)?.name ?? cord.target.id;
      return form.setFormulaText(cord.target.id, cord.key, "", `Clear ${name}'s formula`);
    };
    function buildLabel(cord: CordSpec): Text {
      const onCycleNow = computed(() => onCycle.get().has(cord.unit));
      const failedNow = computed(() => failed.get().has(cord.id));
      const staleNow = computed(() => stale.get().get(cord.id) ?? null);
      const picked = computed(() => selectedCord.get() === cord.id);
      const label = new Text(cord.label)
        .absolute()
        .pointerEvents("auto")
        .size(11)
        .padX(6)
        .padY(1)
        .rounded(4)
        .bindBackground(
          computed(() =>
            onCycleNow.get()
              ? danger(0.14)
              : failedNow.get() || staleNow.get() !== null
                ? warningColor(0.2)
                : accent(0.14),
          ),
        )
        .foreground(fg(0.9))
        .ellipsis()
        .maxW(220)
        .bindTooltip(
          computed(() =>
            cordTooltip(cord.label, {
              cycle: onCycleNow.get(),
              failed: failedNow.get(),
              stale: staleNow.get(),
            }),
          ),
        )
        .cursor("pointer")
        .onClick(() => {
          selectedCord.set(cord.id);
          selectEnd(cord.target);
        })
        .onDoubleClick(() => {
          editCord(cord);
        });
      label.own(effect(() => label.border(picked.get() ? accent(0.9) : transparentColor(), 1)));
      return label;
    }
    /** A cord end's grip: dragging the source end picks a new source for the
     *  row, dragging the target end moves the binding to another control. */
    function buildGrip(cord: CordSpec, end: "source" | "target"): Box {
      let press: { pointer: number; x: number; y: number; dragged: boolean } | null = null;
      const grip = new Box()
        .absolute()
        .w(10)
        .h(10)
        .rounded(5)
        .pointerEvents("auto")
        .background(accent(0.9))
        .opacity(0.45)
        .hover(new Style().opacity(1))
        .cursor("grab")
        .ariaLabel(`${end === "source" ? "Source" : "Target"} end of ${cord.label}`)
        .tooltip(
          end === "source" ? "Drag to read from something else" : "Drag to bind another control",
        );
      grip.onPointer((sample) => {
        if (sample.phase === "down") {
          if (sample.button !== 0 || press) return;
          press = {
            pointer: sample.pointerId,
            x: sample.clientX,
            y: sample.clientY,
            dragged: false,
          };
          grip.capturePointer(sample.pointerId);
          return { type: "prevent-default" };
        }
        if (!press || sample.pointerId !== press.pointer) return;
        if (sample.phase === "move") {
          if (!press.dragged) {
            if (Math.abs(sample.clientX - press.x) + Math.abs(sample.clientY - press.y) < 3)
              return { type: "prevent-default" };
            press.dragged = true;
            beginDrag(
              end === "source" ? cord.target : cord.source,
              end === "source" ? "target" : "source",
              sample.clientX,
              sample.clientY,
              cord,
            );
          }
          moveDrag(sample.clientX, sample.clientY);
          return { type: "prevent-default" };
        }
        if (sample.phase !== "up" && sample.phase !== "cancel") return;
        const was = press;
        press = null;
        grip.releasePointer(was.pointer);
        if (!was.dragged) return { type: "prevent-default" };
        if (sample.phase === "up") endDrag(sample.clientX, sample.clientY);
        else cancelDrag();
        return { type: "prevent-default" };
      });
      return grip;
    }

    // ── The connect drag (§ 8.4, § 8.5) ─────────────────────────────────
    const endKey = (end: CordEnd) => `${end.kind}:${end.id}`;
    const endName = (end: CordEnd): string =>
      (end.kind === "control"
        ? controlById(form.doc.get(), end.id)?.name
        : trayItemById(form.doc.get(), end.id)?.name) ?? "";
    /** What a source offers a formula: a chip's cell (the source itself),
     *  a Store's live members, a control's readable properties. */
    const membersOf = (end: CordEnd): ConnectMember[] => {
      if (end.kind === "tray") {
        const t = trayItemById(form.doc.get(), end.id);
        if (!t) return [];
        // What its kind declares a connect drag offers (#connect): the item
        // itself (a cell), or those members, typed by the language service's
        // class model with the item's type argument (a Store(of Todo)'s
        // selection is a Signal(of Todo or Null)); else its readable
        // properties.
        const offered = trayConnectMembers(t, opts.library.get()?.classes ?? null);
        if (offered) return offered;
        return readable(t.kind);
      }
      const control = controlById(form.doc.get(), end.id);
      if (!control) return [];
      return readable(controlShape(control.type).label);
    };
    /** A class's members, its ancestors' included (a Button's `text` is
     *  Widget's), nearest declaration first. */
    const lineage = (className: string): LangMember[] => {
      const lib = opts.library.get();
      const out: LangMember[] = [];
      for (let name: string | null = className; name; ) {
        const cls: LangClass | undefined = lib?.classes.get(name);
        if (!cls) break;
        out.push(...cls.members);
        name = cls.superclass;
      }
      return out;
    };
    /** A class's readable properties: its getters, one per name. */
    const readable = (className: string): ConnectMember[] => {
      const out = new Map<string, ConnectMember>();
      for (const m of lineage(className)) {
        if (m.kind !== "getter" || m.isStatic || !m.returns || out.has(m.name)) continue;
        if (/^(on|bind|link|get|is)[A-Z]/.test(m.name)) continue;
        out.set(m.name, { name: m.name, type: m.returns });
      }
      return [...out.values()];
    };
    /** A control's settable rows as the popup needs them. */
    const rowsOf = (control: ControlSpec): { rows: ConnectRow[]; isInput: boolean } => {
      const members = lineage(controlShape(control.type).label);
      const linkable = (key: string) =>
        members.some((m) => m.name === `link${key.charAt(0).toUpperCase()}${key.slice(1)}`);
      // The rows a formula can drive: the widget's own, with a setter (the
      // prelude binds those; Wrench's rows — the name, geometry, Tab order,
      // Default/Cancel, drag and drop — stay out, as in F16.4).
      const design = types.get().has(control.type) ? types.get().type(control.type).design : null;
      const bindable = (key: string) =>
        design?.rows.some((r) => r.key === key && r.setter) === true;
      const rows = specsFor(types.get(), form.doc.get(), [control.id])
        .filter(
          (spec) =>
            spec.key !== "name" &&
            eventOfKey(spec.key) === null &&
            (spec.kind === "formula" || bindable(spec.key)),
        )
        .map(
          (spec): ConnectRow => ({
            key: spec.key,
            label: spec.label,
            kind: spec.kind,
            linkable: spec.kind === "formula" ? spec.linkable === true : linkable(spec.key),
            ...(spec.kind === "formula" && spec.expects ? { expects: spec.expects } : {}),
            type: rowType(types.get(), control, spec.key),
          }),
        );
      return { rows, isInput: rows.some((r) => r.key === "text" && r.linkable) };
    };
    /** The bindings a drop of `source` on `target` could make; [] when none. */
    const candidatesFor = (source: CordEnd, target: CordEnd, only?: string): ConnectCandidate[] => {
      if (endKey(source) === endKey(target)) return [];
      const name = endName(source);
      if (!name) return [];
      const members = membersOf(source);
      if (target.kind === "tray") {
        // A tray item takes a formula in its kind's formula row (a
        // Computed's Formula).
        const t = trayItemById(form.doc.get(), target.id);
        const row = trayFormulaRow(t);
        if (!t || !row || (only && only !== row.key)) return [];
        return members.slice(0, CANDIDATE_CAP).map((m) => {
          const formula = m.name ? `${name}.${m.name}` : name;
          return { key: row.key, label: `${t.name} ← ${formula}`, formula, twoWay: false };
        });
      }
      const control = controlById(form.doc.get(), target.id);
      if (!control) return [];
      const { rows, isInput } = rowsOf(control);
      return connectCandidates(name, members, only ? rows.filter((r) => r.key === only) : rows, {
        targetIsInput: isInput,
      });
    };
    const chipTargets = signal<ConnectTargets>({ ids: new Set(), active: null });
    interface Drag {
      /** The end that stays: the source of a new cord or a moved target,
       *  the target when the source end is being chosen. */
      readonly fixed: CordEnd;
      /** Which end the pointer carries. */
      readonly carries: "target" | "source";
      /** The cord being rebound, when one is. */
      readonly rebind: CordSpec | null;
      /** Each landing's candidates, by end key. */
      readonly targets: Map<string, { end: CordEnd; candidates: ConnectCandidate[] }>;
      over: CordEnd | null;
    }
    let drag: Drag | null = null;
    const setRings = (d: Drag | null) => {
      const ids = d ? Array.from(d.targets.values()).map((t) => t.end) : [];
      surface.highlight(
        ids.filter((e) => e.kind === "control").map((e) => e.id),
        d?.over?.kind === "control" ? d.over.id : null,
      );
      chipTargets.set({
        ids: new Set(ids.filter((e) => e.kind === "tray").map((e) => e.id)),
        active: d?.over?.kind === "tray" ? d.over.id : null,
      });
    };
    /** The chip or control under a client point. */
    const hitEnd = (clientX: number, clientY: number): CordEnd | null => {
      for (const [id, chip] of chips) {
        const m = measured(chip);
        if (m && clientX >= m.left && clientX <= m.right && clientY >= m.top && clientY <= m.bottom)
          return { kind: "tray", id };
      }
      const sb = measured(surface);
      if (!sb) return null;
      const hit = hitItem(surface.previewed(), clientX - sb.left, clientY - sb.top);
      return hit ? { kind: "control", id: hit.id } : null;
    };
    const recoil = () => {
      send({ kind: "dragEnd", recoil: true }, true);
    };
    function beginDrag(
      fixed: CordEnd,
      carries: Drag["carries"],
      clientX: number,
      clientY: number,
      rebind: CordSpec | null = null,
    ): void {
      if (drag) cancelDrag();
      const targets: Drag["targets"] = new Map();
      const doc = form.doc.get();
      const ends: CordEnd[] = [
        ...doc.controls
          .filter((c) => !hiddenControl(c.id))
          .map((c): CordEnd => ({ kind: "control", id: c.id })),
        ...(doc.tray ?? []).map((t): CordEnd => ({ kind: "tray", id: t.id })),
      ];
      for (const end of ends) {
        if (endKey(end) === endKey(fixed)) continue;
        const candidates =
          carries === "target"
            ? candidatesFor(fixed, end, rebind?.key)
            : candidatesFor(end, fixed, rebind?.key ?? undefined);
        if (candidates.length) targets.set(endKey(end), { end, candidates });
      }
      drag = { fixed, carries, rebind, targets, over: null };
      dbg("connect begin", { fixed, carries, targets: targets.size });
      setRings(drag);
      moveDrag(clientX, clientY);
    }
    function moveDrag(clientX: number, clientY: number): void {
      const d = drag;
      if (!d) return;
      const base = measured(canvas);
      if (!base) return;
      const p = { x: clientX - base.left, y: clientY - base.top };
      const fixedRect = rectOf(d.fixed, base);
      if (!fixedRect) return;
      const hit = hitEnd(clientX, clientY);
      const over = hit && d.targets.has(endKey(hit)) ? hit : null;
      if (
        endKey(over ?? { kind: "control", id: "" }) !==
        endKey(d.over ?? { kind: "control", id: "" })
      ) {
        d.over = over;
        setRings(d);
      }
      const from = anchorsOf(
        { ...p, width: 1, height: 1 },
        fixedRect,
        d.fixed.kind === "tray",
      ).from;
      send({ kind: "drag", from, to: p }, true);
    }
    function endDrag(clientX: number, clientY: number): void {
      const d = drag;
      if (!d) return;
      moveDrag(clientX, clientY);
      drag = null;
      setRings(null);
      const over = d.over;
      const landing = over ? d.targets.get(endKey(over)) : undefined;
      if (!over || !landing) {
        dbg("connect end: nothing");
        recoil();
        return;
      }
      // The rope attaches where the cord will hang while the popup asks.
      const base = measured(canvas);
      const overRect = base && rectOf(over, base);
      const fixedRect = base && rectOf(d.fixed, base);
      if (overRect && fixedRect) {
        const pair =
          d.carries === "target"
            ? anchorsOf(overRect, fixedRect, d.fixed.kind === "tray")
            : anchorsOf(fixedRect, overRect, over.kind === "tray");
        send({ kind: "drag", from: pair.from, to: pair.to }, true);
      }
      const target = d.carries === "target" ? over : d.fixed;
      const source = d.carries === "target" ? d.fixed : over;
      openConnectMenu(clientX, clientY, landing.candidates, target, source, d.rebind);
    }
    function cancelDrag(): boolean {
      if (!drag) return false;
      dbg("connect cancel");
      drag = null;
      setRings(null);
      recoil();
      return true;
    }
    /** The popup of compatible bindings (§ 8.4): a pick commits one step and
     *  the cord snaps on; Other formula… opens the popover prefilled with
     *  the source; closing it without a pick recoils. */
    function openConnectMenu(
      x: number,
      y: number,
      candidates: ConnectCandidate[],
      target: CordEnd,
      source: CordEnd,
      rebind: CordSpec | null,
    ): void {
      let picked = false;
      const sourceName = endName(source);
      const commit = (c: ConnectCandidate) => {
        picked = true;
        let refusal: string | null;
        if (
          rebind &&
          rebind.target.kind === "control" &&
          target.kind === "control" &&
          endKey(rebind.target) !== endKey(target)
        )
          refusal = form.moveBinding(
            rebind.target.id,
            rebind.key,
            target.id,
            c.key,
            c.formula,
            c.twoWay,
          );
        else if (target.kind === "control") {
          form.selectOnly(target.id);
          refusal = form.bindFormula(c.key, c.formula, c.twoWay);
        } else {
          const name = trayItemById(form.doc.get(), target.id)?.name ?? "";
          refusal = form.setFormulaText(target.id, c.key, c.formula, `Bind ${name} ← ${c.formula}`);
        }
        if (refusal) {
          opts.onRejected(refusal);
          recoil();
          return;
        }
        send({ kind: "dragEnd", recoil: false }, true);
        pendingAttach = `${target.id}.${c.key}.${sourceName}`;
        selectedCord.set(pendingAttach);
      };
      const other = () => {
        picked = true;
        send({ kind: "dragEnd", recoil: false }, true);
        selectEnd(target);
        // A tray item's formula row is its kind's (a Computed's Formula).
        const trayRow =
          target.kind === "tray" ? trayFormulaRow(trayItemById(form.doc.get(), target.id)) : null;
        const key = rebind?.key ?? candidates[0]?.key ?? trayRow?.key ?? "text";
        if (!grid.editFormula(key, sourceName))
          setTimeout(() => grid.editFormula(key, sourceName), 0);
      };
      const menu = new Menu().replaceItems([
        new Menu(`${endName(target)} ← ${sourceName}`).header(),
        ...candidates.map((c) =>
          new Menu(c.label).onClick(() => {
            commit(c);
          }),
        ),
        ...(candidates.length ? [new Menu().separator()] : []),
        new Menu("Other formula…").onClick(other),
      ]);
      openMenu(
        {
          menu,
          x,
          y,
          onClose: () => {
            if (!picked) recoil();
          },
        },
        environment(),
      );
    }
    surface.onConnect((sample) => {
      const sb = measured(surface);
      if (!sb) return;
      const clientX = sb.left + sample.x;
      const clientY = sb.top + sample.y;
      switch (sample.phase) {
        case "begin":
          beginDrag({ kind: "control", id: sample.from }, "target", clientX, clientY);
          return;
        case "move":
          moveDrag(clientX, clientY);
          return;
        case "end":
          endDrag(clientX, clientY);
          return;
        case "cancel":
          cancelDrag();
      }
    });
    const connect: ConnectDriver = {
      begin: (from, clientX, clientY) => {
        beginDrag(from, "target", clientX, clientY);
      },
      move: moveDrag,
      end: endDrag,
      cancel: () => void cancelDrag(),
    };

    // ── The run channel (pulse, amber) ──────────────────────────────────
    const pulsedAt = new Map<string, number>();
    const layer: CordsLayer = {
      pulse(controlId, key) {
        const now = Date.now();
        for (const c of shown.get()) {
          if (c.target.kind !== "control" || c.target.id !== controlId || c.key !== key) continue;
          if (now - (pulsedAt.get(c.id) ?? 0) < 100) continue;
          pulsedAt.set(c.id, now);
          dbg("pulse", c.id);
          send({ kind: "pulse", id: c.id }, true);
        }
      },
      failed(label) {
        const parts = label.split(".");
        const rowName = parts[parts.length - 1];
        const name = parts[parts.length - 2];
        if (!rowName || !name) return;
        const ids = all
          .get()
          .filter((c) => {
            if (c.target.kind !== "control") return false;
            const control = controlById(form.doc.get(), c.target.id);
            return control?.name === name && rowLabel(control.type, c.key) === rowName;
          })
          .map((c) => c.id);
        if (!ids.length) return;
        dbg("failed", label, ids);
        failed.set(new Set([...failed.get(), ...ids]));
      },
      reset() {
        if (failed.get().size) failed.set(new Set());
      },
      unbindSelected() {
        const id = selectedCord.get();
        const cord = id !== null ? all.get().find((c) => c.id === id) : undefined;
        if (!cord) return false;
        const refusal = unbindCord(cord);
        if (refusal) opts.onRejected(refusal);
        selectedCord.set(null);
        return true;
      },
      cancelDrag,
    };
    cordsLayers.set(formId, layer);
    canvas.own(() => {
      if (cordsLayers.get(formId) === layer) cordsLayers.delete(formId);
    });
    return { canvas, labels, connect, chipTargets, relayout: bump };
  }

  // ── The component tray (F16 § 4): a strip of chips under the form ─────────
  // One chip per item — its kind's glyph, its name, its type in dim text —
  // selected like a control (Properties shows its rows), F2 renames, Delete
  // removes, a double-click opens its Value / Formula row (a kind with
  // events, a Timer: its first event's handler), right-click: Rename, Delete,
  // Find Code Uses. Empty, it says where components come from. It is not a
  // dock panel: the tray belongs to the form it is under.
  function buildTrayStrip(
    formId: string,
    form: WrenchStore,
    chipWidgets?: Map<string, Widget>,
    connect?: ConnectDriver,
    connectTargets?: ReadSignal<ConnectTargets>,
    relayout?: () => void,
  ): Box {
    const ids = computed(() => (form.doc.get().tray ?? []).map((t) => t.id));
    const rename = async (id: string): Promise<void> => {
      const item = trayItemById(form.doc.get(), id);
      if (!item) return;
      const name = await promptDialog(`Rename ${item.name}:`, {
        title: "Rename Component",
        defaultValue: item.name,
        okLabel: "Rename",
        parent: window,
      });
      if (name === null || name === item.name) return;
      const refusal = form.renameObject(id, name);
      if (refusal) opts.onRejected(refusal);
    };
    const remove = (id: string): void => {
      form.selectObject(id);
      form.deleteSelection();
    };
    const open = (id: string): void => {
      const item = trayItemById(form.doc.get(), id);
      if (!item) return;
      // Its kind's editor (a Store's default data), else its first event's
      // handler, else its first expression or formula row (a Computed's
      // Formula, a Signal's Value).
      const kind = trayKind(item.kind);
      if (trayEditor(kind?.editor)) {
        project.openTrayEditor(formId, id);
        return;
      }
      const event = kind?.events[0];
      if (event) {
        showHandler(formId, item.name, event.name);
        return;
      }
      form.selectObject(id);
      const row = kind?.rows.find((r) => r.role === "formula" || r.role === "expression")?.key;
      if (!row) return;
      form.propertyKey.set(row);
      grid.focusRow(row);
    };
    const findUses = (id: string): void => {
      const doc = form.doc.get();
      const item = trayItemById(doc, id);
      if (!item) return;
      const ref = controlRef(formId, id);
      showReferences(
        language.referencesOf({
          key: `provider:${ref}`,
          name: item.name,
          kind: "object",
          owner: doc.form.name,
          definition: { kind: "provider", ref },
          fixed: null,
        }),
      );
    };
    const chipMenu = (id: string): Menu => {
      // Its kind's editor first, when it declares one (a Store's Edit
      // Default Data…).
      const editor = trayEditor(trayKind(trayItemById(form.doc.get(), id)?.kind ?? "")?.editor);
      return new Menu().replaceItems([
        ...(editor
          ? [
              new Menu(editor.label).onClick(() => {
                project.openTrayEditor(formId, id);
              }),
              new Menu().separator(),
            ]
          : []),
        new Menu("Rename…").shortcutHint("F2").onClick(() => void rename(id)),
        new Menu("Delete")
          .icon("delete")
          .shortcutHint("Delete")
          .onClick(() => {
            remove(id);
          }),
        new Menu().separator(),
        new Menu("Find Code Uses").shortcutHint(formatShortcut("shift+f12")).onClick(() => {
          findUses(id);
        }),
      ]);
    };
    const chip = (id: string): Widget => {
      const widget = chipWidget(id);
      chipWidgets?.set(id, widget);
      widget.own(() => {
        if (chipWidgets?.get(id) === widget) chipWidgets.delete(id);
      });
      return widget;
    };
    const chipWidget = (id: string): Widget => {
      const item = computed(() => trayItemById(form.doc.get(), id));
      const kind = trayKind(untrack(() => item.get())?.kind ?? "");
      const selected = computed(() => form.selectedTray.get() === id);
      const typeText = computed(() => {
        const t = item.get();
        if (!t) return "";
        // A kind with a type row reads with what it holds: Signal(of Num).
        const row = trayRowWith(trayKind(t.kind), "type");
        if (!row) return t.kind;
        return `${t.kind}(of ${String(trayRowValue(t, row.key) ?? "") || "Any"})`;
      });
      // A ring while a connect drag could land here (F16 § 8.4), brighter
      // under the pointer.
      const ring = computed(() => {
        const t = connectTargets?.get();
        if (!t || !t.ids.has(id)) return null;
        return accent(t.active === id ? 0.3 : 0.12);
      });
      const button = new Button()
        .look("tool")
        .flexRow()
        .items("center")
        .gap(6)
        .padX(8)
        .flexNone()
        .tooltip(kind?.description ?? "")
        .ariaLabel(`${untrack(() => item.get())?.name ?? ""} — ${kind?.label ?? ""}`)
        .bindPressed(selected)
        .bindBackground(ring)
        .children([
          new Icon(kind?.icon ?? "star"),
          new Text().bindText(computed(() => item.get()?.name ?? "")),
          new Text().bindText(typeText).foreground(fg(0.55)).size(12),
        ])
        .onClick(() => {
          form.selectObject(id);
        })
        .onDoubleClick(() => {
          open(id);
        });
      // A right-button or Ctrl press: a connect drag once it moves (the
      // chip is the source), else the click it was — the menu the platform
      // sent meanwhile waits for the release (as the surface does).
      let press: {
        pointer: number;
        x: number;
        y: number;
        dragged: boolean;
        held: RightClickSample | null;
      } | null = null;
      let swallowMenu = false;
      const showMenu = (sample: RightClickSample) => {
        form.selectObject(id);
        openContextMenu(sample.x, sample.y, chipMenu(id), environment());
      };
      button.onRightClick((sample: RightClickSample) => {
        if (swallowMenu) {
          swallowMenu = false;
          return;
        }
        if (press && !press.dragged) {
          press.held = sample;
          return;
        }
        showMenu(sample);
      });
      if (connect)
        button.onPointer((sample) => {
          if (sample.phase === "down") {
            if (press || locked.get()) return;
            if (!(sample.button === 2 || (sample.button === 0 && sample.modifiers.ctrl))) return;
            press = {
              pointer: sample.pointerId,
              x: sample.clientX,
              y: sample.clientY,
              dragged: false,
              held: null,
            };
            button.capturePointer(sample.pointerId);
            return { type: "prevent-default" };
          }
          if (!press || sample.pointerId !== press.pointer) return;
          if (sample.phase === "move") {
            if (!press.dragged) {
              if (Math.abs(sample.clientX - press.x) + Math.abs(sample.clientY - press.y) < 3)
                return { type: "prevent-default" };
              press.dragged = true;
              press.held = null;
              connect.begin({ kind: "tray", id }, sample.clientX, sample.clientY);
            }
            connect.move(sample.clientX, sample.clientY);
            return { type: "prevent-default" };
          }
          if (sample.phase !== "up" && sample.phase !== "cancel") return;
          const was = press;
          press = null;
          button.releasePointer(was.pointer);
          if (was.dragged) {
            if (sample.phase === "up") connect.end(sample.clientX, sample.clientY);
            else connect.cancel();
            swallowMenu = true;
            setTimeout(() => (swallowMenu = false), 0);
          } else if (sample.phase === "up") {
            if (was.held) showMenu(was.held);
            else form.selectObject(id);
          }
          return { type: "prevent-default" };
        });
      // The selected chip shows in the strip once it scrolls (a component
      // just added is selected; a new chip mounts after this runs).
      const reveal = () => {
        if (button.lifecycle === "mounted" && untrack(() => selected.get()))
          button.scrollIntoView("nearest");
      };
      button.own(
        effect(() => {
          if (!selected.get()) return;
          if (button.lifecycle === "mounted") reveal();
          else setTimeout(reveal, 0);
        }),
      );
      return button;
    };
    const hint = new Text("No components")
      .foreground(fg(0.5))
      .size(12)
      .padX(8)
      .minH(24)
      .verticalAlignment("middle")
      .bindVisible(computed(() => ids.get().length === 0));
    // The chips wrap onto more lines and the strip grows with them, up to
    // TRAY_MAX_HEIGHT (about three lines); past that it scrolls up and down
    // with the thin scrollbar — the tray is chrome, not the form.
    const chips = each(ids, chip).flexRow().wrap().items("center").gap(4);
    const strip = new Box()
      .flexCol()
      .flexNone()
      .minH(30)
      .maxH(TRAY_MAX_HEIGHT)
      .padX(4)
      .padY(3)
      .scrollY()
      .thinScrollbar()
      .borderTop(accent(0.15))
      .ariaLabel("Component tray")
      .bindInert(locked)
      .children([hint, chips]);
    // A chip's cord anchors move when the strip scrolls or grows a line.
    strip.onOwnScroll(() => relayout?.());
    strip.onResize((sample) => {
      if (sample.id === strip.id) relayout?.();
    });
    return strip.onKeyStroke((sample) => {
      // Left/Right/Home/End walk the chips; F2 renames and Delete removes
      // the selected one.
      const id = form.selectedTray.get();
      if (id === null) return;
      const list = ids.get();
      const at = list.indexOf(id);
      const go = (index: number) => {
        const next = itemAt(list, Math.max(0, Math.min(list.length - 1, index)));
        if (next !== undefined) form.selectObject(next);
        return { type: "consume" as const };
      };
      switch (sample.key) {
        case "ArrowLeft":
          return go(at - 1);
        case "ArrowRight":
          return go(at + 1);
        case "Home":
          return go(0);
        case "End":
          return go(list.length - 1);
        case "F2":
          void rename(id);
          return { type: "consume" };
        case "Delete":
        case "Backspace":
          remove(id);
          return { type: "consume" };
        default:
          return;
      }
    });
  }

  /** The Design tab's own toolbar: the designer's commands that have no
   *  standard key. The clipboard lives on the right-click menu and its keys;
   *  the Format commands are grouped behind menu buttons. */
  function designerToolbar(): Toolbar {
    const formatButton = (icon: string, tip: string, items: () => Menu[]) =>
      new Button()
        .look("tool")
        .icon(icon)
        .tooltip(tip)
        .ariaLabel(tip)
        .menu(liveMenu("", items))
        .bindEnabled(computed(() => !locked.get()));
    return new Toolbar()
      .flexNone()
      .ariaLabel("Designer")
      .children([
        commandButton("numbered-list", "Tab Order", "tab-order")
          .bindPressed(tabOrderMode)
          .bindEnabled(computed(() => !locked.get())),
        commandButton("link", "Show Bindings", "show-bindings").bindPressed(showBindings),
        commandButton("script", "View Code", "view-code"),
        new ToolbarSeparator(),
        formatButton("wrench-bring-front", "Order", orderMenuItems),
        formatButton("align-left", "Align", () => formatRows("align")),
        formatButton("wrench-same-size", "Make Same Size", () => formatRows("size")),
        formatButton("wrench-hspace-equal", "Spacing", () => [
          ...formatRows("hspace", true),
          new Menu().separator(),
          ...formatRows("vspace", true),
        ]),
        formatButton("wrench-center-h", "Center in Window", () => formatRows("center", true)),
        commandButton("lock", "Lock Controls", "format-lock")
          .bindPressed(computed(() => store.doc.get().form.locked))
          .bindEnabled(computed(() => !locked.get())),
        new ToolbarSeparator(),
        layoutButton(),
        schemeButton(),
        stateButton(),
      ]);
  }

  function layoutButton(): Button {
    const choice = (mobile: boolean): Menu =>
      new Menu(mobile ? "Mobile" : "Desktop")
        .indicator("radio")
        .bindChecked(computed(() => mobilePreview.get() === mobile))
        .onClick(() => {
          store.pointerTool();
          mobilePreview.set(mobile);
        });
    return new Button()
      .look("tool")
      .dropdown()
      .bindText(computed(() => `Layout: ${mobilePreview.get() ? "Mobile" : "Desktop"}`))
      .tooltip("Preview mobile layout and overrides; edit values in Properties")
      .menu(new Menu().replaceItems([choice(false), choice(true)]));
  }

  /** Show the selected controls in one of their states (Hover, Pressed,
   *  Selected, Focused), to edit its look against the canvas. */
  function stateButton(): Button {
    const choice = (state: StateName | null): Menu =>
      new Menu(state ? STATE_LABELS[state] : "Normal")
        .indicator("radio")
        .bindChecked(computed(() => designState.get() === state))
        .onClick(() => {
          setDesignState(state);
        });
    return new Button()
      .look("tool")
      .dropdown()
      .bindText(
        computed(() => {
          const state = designState.get();
          return `State: ${state ? STATE_LABELS[state] : "Normal"}`;
        }),
      )
      .tooltip("Show the selected controls in a state, to design its look")
      .menu(new Menu().replaceItems([choice(null), ...STATE_NAMES.map(choice)]));
  }

  /** Preview the forms in light or dark mode, whatever the desktop is in. */
  function schemeButton(): Button {
    const labels = { desktop: "Desktop", light: "Light", dark: "Dark" } as const;
    const choice = (mode: "light" | "dark" | null): Menu =>
      new Menu(labels[mode ?? "desktop"])
        .indicator("radio")
        .bindChecked(computed(() => designScheme.get() === mode))
        .onClick(() => {
          designScheme.set(mode);
        });
    return new Button()
      .look("tool")
      .dropdown()
      .bindText(computed(() => `Preview: ${labels[designScheme.get() ?? "desktop"]}`))
      .tooltip("Preview the form in light or dark mode")
      .menu(
        new Menu().replaceItems([
          new Menu("Appearance").header(),
          choice(null),
          choice("light"),
          choice("dark"),
        ]),
      );
  }

  // ── Center: the document well — a Design and a Code tab per form, a Code
  // tab per module, as the project store lists them. Each pane is built the
  // first time its tab shows (under its own reactive root: DocumentLayout calls
  // the factory from inside its own effect) and disposed when it closes. ───
  const codeViews = new Map<string, CodeView>();
  /** Bumped when a Code tab is built or disposed (the map is not reactive). */
  const codeViewsChanged = signal(0);
  let collaborate: ((unit: string) => Promise<CodeCollaboration | null>) | null = null;
  /** Each unit's marks (live checks, a Run's errors), kept while its Code
   *  tab is closed so it shows them when it opens. */
  const unitDiagnostics = signal<ReadonlyMap<string, readonly CodeEditorDiagnostic[]>>(new Map());
  const moduleName = (id: string) =>
    computed(() => project.modules.get().find((m) => m.id === id)?.name ?? "");
  const testName = (id: string) =>
    computed(() => project.tests.get().find((t) => t.id === id)?.name ?? "");
  const isTest = (id: string) => project.tests.get().some((t) => t.id === id);
  const recordName = (id: string) => project.records.get().find((r) => r.id === id)?.name ?? "";
  const isRecord = (id: string | null) =>
    id !== null && project.records.get().some((r) => r.id === id);
  const unitName = (id: string) =>
    project.storeOf(id)?.formName.get() ??
    (moduleName(id).get() || testName(id).get() || recordName(id));
  /** A tray editor tab's item, and the editor its kind declares. */
  const trayTabItem = (tab: { readonly unit: string; readonly item?: string }) =>
    project
      .storeOf(tab.unit)
      ?.doc.get()
      .tray?.find((item) => item.id === tab.item);
  const trayTabEditor = (tab: { readonly unit: string; readonly item?: string }) => {
    const item = trayTabItem(tab);
    return item ? trayEditor(trayKind(item.kind)?.editor) : null;
  };

  function formSource(form: WrenchStore, id: string): CodeSource {
    return {
      code: form.code,
      className: form.formName,
      eventObjects: form.eventObjects,
      running: form.running,
      readOnly: form.readOnly,
      procedureKind: "method",
      setCode: (code) => {
        form.setCode(code);
      },
      ensureHandler: (object, event) => form.ensureHandler(object, event),
      addProcedure: (kind, name, params) => form.addProcedure(kind, name, params),
      debug: codeDebug(id),
    };
  }
  function codeDebug(unit: string): CodeSource["debug"] {
    const bp = opts.breakpoints;
    return {
      breakpoints: computed(() => bp.lines.get().get(unit) ?? []),
      toggle: (line) => {
        bp.toggle(unit, line);
      },
      set: (lines) => {
        bp.set(unit, lines);
      },
      executionLine: computed(() => {
        const pause = opts.pause.get();
        return pause && pause.unit === unit ? pause.line : null;
      }),
      paused,
      async tip(expression) {
        if (!paused.get()) return null;
        const r = await opts.debug.evaluate(expression, selectedFrame.get());
        return r.ok ? `${expression} ${typedValue(r.value.type, r.value.value)}` : null;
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
      procedureKind: "static",
      setCode: (code) => {
        project.setModuleCode(id, code);
      },
      ensureHandler: () => null,
      addProcedure: (kind, name, params) => project.addModuleProcedure(id, kind, name, params),
      debug: codeDebug(id),
    };
  }
  /** A test file: a module's Code tab without the Procedure dropdown's
   *  Add Procedure (a test file declares no class to add one to). */
  function testSource(id: string): CodeSource {
    return {
      code: project.testCode(id),
      className: testName(id),
      eventObjects: { get: () => [] },
      running: project.running,
      readOnly: project.readOnly,
      procedureKind: "static",
      setCode: (code) => {
        project.setTestCode(id, code);
      },
      ensureHandler: () => null,
      addProcedure: () => null,
      // The outline is read from the code as it is now, so the ▶ marks
      // follow edits; each takes the last result of what it runs.
      debug: codeDebug(id),
      testMarks: computed(() =>
        testMarks(testOutline(project.testCode(id).get()), (path) => opts.tests.statusOf(id, path)),
      ),
      onTestMark: (line, bounds) => {
        // The most specific suite, section or test on that line.
        const mark = itemAt(
          testOutline(project.testCode(id).get())
            .filter((m) => m.line === line)
            .sort((a, b) => b.path.length - a.path.length),
          0,
        );
        if (!mark) return;
        openContextMenu(
          bounds.left,
          bounds.bottom,
          new Menu().replaceItems(
            testCommandItems({
              run: () => opts.onRunTests({ file: id, path: mark.path }),
              debug: () => opts.onDebugTest({ file: id, path: mark.path }),
            }),
          ),
          environment(),
        );
      },
    };
  }
  // The project's Wren language service: hover docs, completion and Go to
  // Definition for every Code tab, over the project's code and Wrench's
  // object model (language-provider.ts) and the Wren library.
  // The Immediate window's prompt is a scratch unit: it sees the project
  // (Forms, every class), and the project never sees it. A plain value, not a
  // signal: typing in Immediate must not re-run every Code tab's language
  // effects (the prompt asks the service itself).
  let immediateSource = "";
  let watchSource = "";
  let quickWatchSource = "";
  // While the program is stopped, a scratch line sees the selected frame's
  // locals, typed by the class each value has (design § 4.5): a fact about
  // a value that exists, which never reaches the Code tabs.
  const SCRATCH_UNITS: ReadonlySet<string> = new Set([
    IMMEDIATE_UNIT,
    WATCH_UNIT,
    QUICK_WATCH_UNIT,
  ]);
  function frameGlobals(unit: string): LangGlobal[] {
    const pause = opts.pause.get();
    if (!pause || !SCRATCH_UNITS.has(unit)) return [];
    const frame = pause.frames.find((f) => f.index === selectedFrame.get());
    return (frame?.variables ?? [])
      .filter((v) => /^[a-z_][A-Za-z0-9_]*$/.test(v.name) && v.name !== "this")
      .map((v) => ({
        name: v.name,
        // A class object's type is the class itself (static).
        ...(v.type === "Class"
          ? { type: { kind: "class", name: programClassName(v.value), static: true } as const }
          : v.type && v.type !== "Null"
            ? { type: { kind: "class", name: programClassName(v.type) } as const }
            : {}),
        detail: `${v.name} ${typedValue(v.type, v.value)}`,
        description: "A local of the stopped frame.",
        kind: "variable" as const,
      }));
  }
  // The projects this one imports: their modules are units of other modules
  // (completion, hover and Go to Definition reach them), and a problem with
  // an import is marked on its line.
  const libraryWatch = opts.watchLibraries();
  onCleanup(libraryWatch.dispose);
  const libraries = libraryWatch.resolved;
  // Their UserControls are control types of the project's forms (F15.5),
  // and so are the Controls packs' (placing one adds its import).
  effect(() => {
    project.libraries.set(libraries.get());
  });
  const controlPacks = opts.watchControlPacks();
  onCleanup(controlPacks.dispose);
  effect(() => {
    project.packs.set(controlPacks.packs.get());
  });
  // The formula being edited in the Properties popover (F16 § 5.2): its
  // unit reads the draft text, so completion, hover and diagnostics follow
  // every keystroke before anything is committed.
  let formulaDraft: { id: string; source: string } | null = null;
  const projectProvider = wrenchLanguageProvider(
    () => project.project.get(),
    () => libraries.get(),
    { service: () => language, draft: () => formulaDraft },
  );
  // The project's own type checking level (Code ▸ Type Checking in any of
  // its editors sets it; saved in the project, one undo step).
  const typing = {
    get: () => project.project.get().project.typing ?? ("standard" as const),
    set: (level: TypingLevel) => {
      project.setInfo({ typing: level });
    },
  };
  const language = createWrenLanguageService({
    typing: typing.get,
    library: () => opts.library.get(),
    provider: {
      ...projectProvider,
      units: () => [
        ...projectProvider.units(),
        { id: IMMEDIATE_UNIT, source: immediateSource, label: "Immediate", scratch: true },
        { id: WATCH_UNIT, source: watchSource, label: "Watch", scratch: true },
        { id: QUICK_WATCH_UNIT, source: quickWatchSource, label: "Quick Watch", scratch: true },
      ],
      globals: (unit) => [...(projectProvider.globals?.(unit) ?? []), ...frameGlobals(unit)],
    },
  });
  // ── Find All References and Rename Symbol ──────────────────────────────
  // Every rename in the project — F2 in a Code tab, the (Name) row, the
  // Outline's and Explorer's F2, a command's or popup's Name — goes through one engine
  // (refactor.ts). Its pieces land in each file's own history, linked, so
  // one undo from any tab restores all of them (the window history below).
  const linked = createLinkedSteps({
    // A file edited since the rename keeps its edits; say so, or the undo
    // looks like it half-worked.
    onSkipped: (skipped, label, undo) =>
      void notify(
        `${undo ? "Undo" : "Redo"} of "${label}" left ${skipped.join(", ")} as ${skipped.length === 1 ? "it is" : "they are"}: ${skipped.length === 1 ? "it was" : "they were"} edited since.`,
        { title: "Wrench" },
      ),
  });
  const refactor = createWrenchRefactor({
    project,
    service: () => language,
    linked,
    editorOf(unit) {
      const view = codeViews.get(unit);
      return view
        ? {
            applyEdits: (edits, label) => {
              view.applyEdits(edits, label);
            },
            history: () => view.history.get(),
          }
        : null;
    },
  });
  project.setRenameEngine(refactor);
  onCleanup(() => {
    project.setRenameEngine(null);
  });
  const renameOpts = {
    unitLabel: (unit: string) => unitName(unit),
    apply: (plan: Parameters<typeof refactor.apply>[0]) => refactor.apply(plan),
  };
  // ── Last Position (VB6's View ▸ Last Position, Ctrl+Shift+F2) ───────────
  const navHistory = createNavHistory();
  const navTick = signal(0);
  const bumpNav = () => {
    navTick.set(untrack(() => navTick.get()) + 1);
  };
  const canGoBack = computed(() => {
    navTick.get();
    return navHistory.canGoBack();
  });
  function hasCodePosition(pos: CodePosition): boolean {
    if (pos.kind === "decl") return language.declaration(pos.unit) !== null;
    return (
      !!project.storeOf(pos.unit) ||
      project.modules.get().some((m) => m.id === pos.unit) ||
      project.tests.get().some((t) => t.id === pos.unit)
    );
  }
  effect(() => {
    project.project.get();
    untrack(() => {
      if (navHistory.prune(hasCodePosition)) bumpNav();
    });
  });
  function currentCodePosition(): CodePosition | null {
    const tab = untrack(() => activeTabInfo.get());
    if (tab?.kind === "code") {
      const view = codeViews.get(tab.unit);
      return view ? { kind: "code", unit: tab.unit, ...view.caret() } : null;
    }
    if (tab?.kind === "decl") {
      const view = declViews.get(tab.unit);
      return view ? { kind: "decl", unit: tab.unit, ...view.caret() } : null;
    }
    return null;
  }
  function recordNavPosition(target?: CodeTarget): void {
    const from = currentCodePosition();
    if (from && navHistory.record(from, target)) bumpNav();
  }
  function goToLastPosition(): boolean {
    const pos = navHistory.pop({ current: currentCodePosition(), isValid: hasCodePosition });
    bumpNav();
    if (!pos) return false;
    navDebug("lastPosition", pos);
    const caret = { line: pos.line, col: pos.col };
    if (pos.kind === "decl") openDeclaration(pos.unit)?.reveal(caret);
    else openCode(pos.unit)?.reveal(caret);
    return true;
  }

  const references = createReferencesView({
    unitLabel: (unit) => unitName(unit),
    query: (symbol) => language.referencesOf(symbol),
    reveal(ref, focus) {
      const caret = { line: ref.line, col: ref.col };
      if (focus) {
        recordNavPosition({ kind: "code", unit: ref.unit, line: ref.line });
        openCode(ref.unit)?.reveal(caret);
      } else {
        project.openCode(ref.unit);
        codeViews.get(ref.unit)?.reveal(caret, false);
      }
    },
  });
  // Any edit or undo in any file re-asks a shown list (debounced), so its
  // rows keep pointing at the lines they name.
  effect(() => {
    project.project.get();
    references.programChanged();
  });
  // ── Problems: every file's, the compiler's with the language service's.
  // Each open Code tab asks the service about its own file as it is typed
  // in (wren/language/editor.ts); the whole program is asked again once
  // the project has been still for a moment.
  function revealProblem(p: Problem, focus: boolean): void {
    const caret = { line: p.line, col: p.col };
    if (focus) {
      recordNavPosition({ kind: "code", unit: p.unit, line: p.line });
      openCode(p.unit)?.reveal(caret);
    } else {
      project.openCode(p.unit);
      codeViews.get(p.unit)?.reveal(caret, false);
    }
  }
  const problemsView = createProblemsView({
    unitLabel: (unit) => unitName(unit),
    reveal: revealProblem,
  });
  const problemList = signal<readonly Problem[]>([]);
  // ── Tests: the last run's results, one row per test; a row's own output
  // beside the table (tests-view.ts). ─────────────────────────────────────
  const testsView = createTestsView({
    model: opts.tests,
    onRunAll: () => opts.onRunTests(),
    onRerunFailed: () => {
      const failed = opts.tests.failed.get();
      if (failed.length) return opts.onRunTests(failed);
      return;
    },
    onStop: () => opts.onStopTests(),
    onRunRow: (row) => opts.onRunTests({ file: row.file, path: row.path }),
    onDebugRow: (row) => opts.onDebugTest({ file: row.file, path: row.path }),
    onGoTo: (file, line) => {
      showCodeAt(file, line);
    },
    openMenu: (x, y, menu) => void openContextMenu(x, y, menu, environment()),
    onTestsOnSave: (on) => opts.onTestsOnSave(on),
    onAcceptSnapshot: (row, name) => opts.onAcceptSnapshot(row.id, name),
    onRejectSnapshot: (row, name) => opts.onRejectSnapshot(row.id, name),
    onAcceptAllSnapshots: () => opts.onAcceptAllSnapshots(),
    runTestsKey: keyHint("run-tests"),
  });
  let problemsTimer: ReturnType<typeof setTimeout> | null = null;
  function recomputeProblems(): void {
    const compiled = unitDiagnostics.get();
    const found: Problem[] = [];
    for (const list of language.problems().values()) found.push(...list);
    for (const [unit, list] of compiled)
      for (const d of list)
        found.push({
          unit,
          line: d.line,
          col: d.col ?? 1,
          severity: d.severity,
          message: d.message,
        });
    const order = project.project.get();
    const list = sortProblems(found, [
      ...order.forms.map((f) => f.id),
      ...order.modules.map((m) => m.id),
      ...order.userControls.map((u) => u.id),
    ]);
    problemList.set(list);
    problemsView.show(list);
  }
  effect(() => {
    project.project.get();
    unitDiagnostics.get();
    opts.library.get();
    libraries.get();
    untrack(() => {
      for (const view of codeViews.values()) view.refreshDiagnostics();
      if (problemsTimer) clearTimeout(problemsTimer);
      problemsTimer = setTimeout(() => {
        problemsTimer = null;
        recomputeProblems();
      }, PROBLEMS_DELAY_MS);
    });
  });
  onCleanup(() => {
    if (problemsTimer) clearTimeout(problemsTimer);
  });
  function showReferences(result: Parameters<typeof references.show>[0]): void {
    references.show(result);
    dock.show("references").activatePanel("references");
  }
  /** Go to Definition's destination: a place in a form's or module's code,
   *  a class's declaration tab, or a control in its form's designer. */
  function showDefinition(definition: Definition, from: string): void {
    navDebug("goTo", { from, definition });
    switch (definition.kind) {
      case "source": {
        const lib = parseLibraryUnit(definition.unit);
        if (lib) {
          opts.onOpenLibrary(lib.path, { ...definition, moduleId: lib.moduleId });
          return;
        }
        const isDecl = definition.unit.startsWith("decl:");
        const targetUnit = isDecl ? definition.unit.slice(5) : definition.unit;
        recordNavPosition({
          kind: isDecl ? "decl" : "code",
          unit: targetUnit,
          line: definition.line,
        });
        (isDecl ? openDeclaration(targetUnit) : openCode(targetUnit))?.reveal({
          line: definition.line,
          col: definition.col,
        });
        return;
      }
      case "declaration": {
        const decl = language.declaration(definition.className);
        const caret = decl ? declarationCaret(decl, definition) : null;
        recordNavPosition({
          kind: "decl",
          unit: definition.className,
          ...(caret ? { line: caret.line } : {}),
        });
        const view = openDeclaration(definition.className);
        if (caret) view?.reveal(caret);
        return;
      }
      case "provider": {
        const control = parseControlRef(definition.ref);
        if (control) {
          recordNavPosition();
          project.openDesign(control.formId);
          project.storeOf(control.formId)?.selectOnly(control.controlId);
          return;
        }
        if (definition.ref.startsWith("form:")) {
          recordNavPosition();
          project.openDesign(definition.ref.slice(5));
        }
      }
    }
  }
  /** Declaration tabs, by class name. */
  const declViews = new Map<string, DeclarationView>();
  function buildDeclaration(className: string): Widget {
    const decl = language.declaration(className);
    if (!decl) return new EmptyState(`${className} has no declaration.`);
    const view = buildDeclarationView(decl, {
      language,
      window,
      active: {
        get: () => {
          const tab = parseTabId(project.activeTab.get() ?? "");
          return tab?.kind === "decl" && tab.unit === className;
        },
      },
      goTo: (definition) => {
        showDefinition(definition, decl.unit);
      },
      openHelp: opts.onHelpClass,
      showReferences,
      rename: renameOpts,
    });
    declViews.set(className, view);
    codeViewsChanged.set(codeViewsChanged.get() + 1);
    view.pane.own(() => {
      if (declViews.get(className) === view) declViews.delete(className);
      codeViewsChanged.set(codeViewsChanged.get() + 1);
    });
    return view.pane;
  }
  /** A class's declaration tab, open and in front. */
  function openDeclaration(className: string): DeclarationView | null {
    project.openDeclaration(className);
    return declViews.get(className) ?? null;
  }

  /** A code action's command: Generate Event Handler on an event nothing
   *  is wired to — wire it to a new method and write the method (one step),
   *  then show it, as a double-click on the control does. */
  function runLanguageCommand(command: CodeActionCommand): string | null {
    if (command.id !== NEW_HANDLER_COMMAND) return `Wrench cannot ${command.id}.`;
    const { unit, object, event } = command.args;
    if (!unit || !object || !event || !project.storeOf(unit)) return "That form is not open.";
    showHandler(unit, object, event);
    return null;
  }

  function buildCode(unit: string): CodeView {
    const form = project.storeOf(unit);
    const source = form
      ? formSource(form, unit)
      : untrack(() => isTest(unit))
        ? testSource(unit)
        : moduleSource(unit);
    const code = buildCodeView(source, {
      typing,
      language,
      window,
      // The window's code.* commands act on this tab only while it is in
      // front. (Read through the tab signal: views are built during setup.)
      active: {
        get: () => {
          const tab = parseTabId(project.activeTab.get() ?? "");
          return tab?.kind === "code" && tab.unit === unit;
        },
      },
      onShow: () => {
        project.openCode(unit);
      },
      pickText: opts.pickText,
      unit,
      goTo: (definition) => {
        showDefinition(definition, unit);
      },
      openHelp: opts.onHelpClass,
      command: (name) => cx.dispatch(name),
      shortcut: keyHint,
      showReferences,
      rename: renameOpts,
      runCommand: runLanguageCommand,
      formatOnSave: computed(() => opts.settings.get().formatOnSave),
      canGoBack,
      onNavigate: (targetLine) => {
        recordNavPosition(
          targetLine !== undefined ? { kind: "code", unit, line: targetLine } : undefined,
        );
      },
    });
    effect(() => {
      code.setDiagnostics(unitDiagnostics.get().get(unit) ?? []);
    });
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
  /** The Customize Toolbar sheet over a form's toolbar: the form's commands to
   *  place, the form's arrangement, and `setToolbar` for each edit (one
   *  History step). One sheet at a time. */
  let toolbarSheet: Promise<void> | null = null;
  function customizeFormToolbar(target: WrenchStore): void {
    if (locked.get()) {
      opts.onRejected("The program is running. End it to edit the form.");
      return;
    }
    if (toolbarSheet) return;
    const model = formToolbarModel(target, opts.onRejected);
    toolbarSheet = customizeToolbar(window, model).finally(() => {
      model.dispose();
      toolbarSheet = null;
    });
  }

  /** A command's Run handler (its Handler method — wired to a new one when it
   *  has none), written when missing, shown in its form's Code tab. */
  function showCommandHandler(formId: string, id: string): void {
    const caret = project.storeOf(formId)?.ensureCommandHandler(id);
    if (caret) openCode(formId)?.reveal(caret);
  }
  const activeTabInfo = computed(() => parseTabId(project.activeTab.get() ?? ""));
  /** The unit the well is showing (a form or module id), if any. */
  const activeUnit = () => {
    const tab = activeTabInfo.get();
    return tab?.kind === "resource" || tab?.kind === "preferences" ? null : (tab?.unit ?? null);
  };
  // The project's symbols: the Command Palette's plain search (Ctrl+T, the
  // toolbar's field), the commands typed after `>`.
  symbolSearch({
    window,
    symbols: () => language.workspaceSymbols(),
    unitLabel: (unit) => unitName(unit),
    goTo: (definition) => {
      showDefinition(definition, activeUnit() ?? "");
    },
  });

  // In front of a Code tab or a declaration tab the Outline lists that
  // file's classes and members instead (sdk/wren/code-outline-view.ts): a
  // click puts the caret on the member, a double-click or Enter goes there.
  // The row the caret is in is the selected one.
  const codeOutlineTab = computed(() => {
    const tab = activeTabInfo.get();
    return tab && (tab.kind === "code" || tab.kind === "decl")
      ? { kind: tab.kind, unit: tab.unit }
      : null;
  });
  const codeOutlineTree = codeOutlineTreeOf({
    source: computed(() => {
      const tab = codeOutlineTab.get();
      if (!tab) return null;
      if (tab.kind === "decl") return language.declaration(tab.unit)?.source ?? null;
      return project.storeOf(tab.unit)?.code.get() ?? project.moduleCode(tab.unit).get();
    }),
    caretLine: computed(() => {
      const tab = codeOutlineTab.get();
      codeViewsChanged.get();
      if (!tab) return 0;
      const view = tab.kind === "decl" ? declViews.get(tab.unit) : codeViews.get(tab.unit);
      return view?.caretLine() ?? 0;
    }),
    reveal(line, focus) {
      const tab = untrack(() => codeOutlineTab.get());
      if (!tab) return;
      const caret = { line, col: 1 };
      if (focus) recordNavPosition({ kind: tab.kind, unit: tab.unit, line });
      if (tab.kind === "decl") {
        if (focus) openDeclaration(tab.unit)?.reveal(caret);
        else declViews.get(tab.unit)?.reveal(caret, false);
      } else if (focus) openCode(tab.unit)?.reveal(caret);
      else codeViews.get(tab.unit)?.reveal(caret, false);
    },
  });
  const inCode = computed(() => codeOutlineTab.get() !== null);
  const outline = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .children([
      new Box()
        .flexCol()
        .grow()
        .minH(0)
        .bindVisible(computed(() => !inCode.get()))
        .bindInert(locked)
        .child(outlineTree),
      new Box().flexCol().grow().minH(0).bindVisible(inCode).child(codeOutlineTree),
    ]);
  // The window's history: the Code tab in front has its editor's (named
  // typing steps, or the session's per-peer undo); otherwise the active
  // form's model history. Undo and Redo, the History panel and the
  // toolbar all read this one object — never the model's directly, or a
  // Code-tab Undo would rewind a hidden design change.
  history = computed<CodeHistory>(() => {
    const tab = activeTabInfo.get();
    codeViewsChanged.get();
    const view = tab?.kind === "code" ? codeViews.get(tab.unit) : undefined;
    return linked.wrap(view ? view.history.get() : project.active.get().history);
  });
  effect(() => opts.onWindowHistory(history.get()));

  function resourceText(name: string): string | null {
    const bytes = projectResource(project.project.get(), name);
    if (!bytes) return null;
    try {
      let text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (name.toLowerCase().endsWith(".json")) {
        try {
          text = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          // An invalid JSON resource still opens as editable text.
        }
      }
      return text;
    } catch {
      return null;
    }
  }
  function buildResource(name: string): Widget {
    if (name.toLowerCase().endsWith(".obj")) {
      const mesh = new MeshView().grow().minH(0).camera(11.5).orientation(0, 0.35);
      const error = new EmptyState().hidden();
      let previous: string | undefined;
      effect(() => {
        const doc = project.project.get();
        const resource = doc.resources?.find((entry) => entry.name === name);
        const encoded = resource?.base64 ?? resource?.text;
        if (encoded === previous) return;
        previous = encoded;
        try {
          const bytes = projectResource(doc, name);
          if (bytes) mesh.obj(bytes);
          mesh.hidden(false);
          error.hidden();
        } catch (failure) {
          mesh.hidden();
          error.text(String(failure)).hidden(false);
        }
      });
      return new Box()
        .flexCol()
        .fill()
        .child(
          new Box()
            .flexRow()
            .p(4)
            .child(
              new Button("Reset View").onClick(() => {
                mesh.orientation(0, 0.35);
              }),
            ),
        )
        .child(mesh)
        .child(error)
        .child(new Text("Wavefront OBJ · Drag to orbit · Geometry preview").p(6));
    }
    const value = resourceText(name);
    const bytes = projectResource(project.project.get(), name)?.length ?? 0;
    if (value === null)
      return new EmptyState(`${name} · ${bytes.toLocaleString()} bytes · Binary resource`);
    const isMarkdown = name.toLowerCase().endsWith(".md");
    const preview = isMarkdown ? new MarkdownView().markdown(value) : null;
    const editor = new CodeEditor()
      .language(isMarkdown ? "markdown" : name.toLowerCase().endsWith(".json") ? "json" : null)
      .lineNumbers()
      .lineWrap(isMarkdown)
      .doc(value)
      .grow()
      .minH(0)
      .onChange((text) => {
        const refused = project.setResource(name, new TextEncoder().encode(text));
        if (refused) opts.onRejected(refused);
        else preview?.markdown(text);
      });
    effect(() => editor.readOnly(project.running.get() || project.readOnly.get()));
    if (!preview) return editor;
    const sourcePane = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .children([new Text("Markdown").p(6), editor]);
    const previewPane = new Box()
      .flexCol()
      .grow()
      .minW(0)
      .minH(0)
      .children([
        new Text("Preview").p(6),
        preview.pictureBar(),
        new Box().grow().minH(0).scrollY().background(bgWindow()).child(preview),
      ]);
    return new SplitView(sourcePane, previewPane, {
      mode: "ratio",
      persistKey: "wrench.markdown-resource.split",
      min: 0.2,
      max: 0.8,
      defaultRatio: 0.5,
    });
  }

  // One DocumentLayoutTab object per tab id, so a strip retains its rows — in
  // whichever window the tab is. A record is made while a window's tab list
  // computes, so its title is built in a root of its own: as a child of that
  // computation it would die the next time the list changed.
  const tabObjects = new Map<string, { record: DocumentLayoutTab; dispose: () => void }>();
  function forgetTabRecord(id: string): void {
    tabObjects.get(id)?.dispose();
    tabObjects.delete(id);
  }
  function tabRecord(tab: ProjectTab): DocumentLayoutTab {
    const known = tabObjects.get(tab.id);
    if (known) return known.record;
    const isModule = !project.storeOf(tab.unit);
    return untrack(() =>
      reactiveRoot((dispose) => {
        const record: DocumentLayoutTab = {
          id: tab.id,
          title: computed(() =>
            tab.kind === "preferences"
              ? "Project Preferences"
              : tab.kind === "data"
                ? `${unitName(tab.unit)}.${trayTabItem(tab)?.name ?? ""} [${
                    trayTabEditor(tab)?.tab ?? ""
                  }]`
                : tab.kind === "record"
                  ? `${recordName(tab.unit)} [Record]`
                  : tab.kind === "decl"
                    ? `${tab.unit} [Declaration]`
                    : tab.kind === "resource"
                      ? tab.unit
                      : `${unitName(tab.unit)} [${tab.kind === "design" ? "Design" : "Code"}]`,
          ),
          icon:
            tab.kind === "data"
              ? (trayTabEditor(tab)?.icon ?? "card-text")
              : tab.kind === "record"
                ? "card-text"
                : tab.kind === "design"
                  ? "window-frame"
                  : tab.kind === "preferences"
                    ? "settings-cog"
                    : tab.kind === "decl"
                      ? "book"
                      : tab.kind === "resource"
                        ? "file-text"
                        : testById(project.snapshot(), tab.unit)
                          ? "check-double"
                          : isModule
                            ? "file-text"
                            : "script",
          closable: true,
        };
        tabObjects.set(tab.id, { record, dispose });
        return record;
      }),
    );
  }
  const tabListFor = (win: string) =>
    computed<readonly DocumentLayoutTab[]>(() => project.tabsIn(win).get().map(tabRecord));
  // A tab's pane: built the first time it shows, in whichever window, and
  // moved — never rebuilt — when the tab moves to another window.
  const buildPane = (id: string): Widget =>
    untrack(() =>
      reactiveRoot((dispose) => {
        const info = parseTabId(id);
        if (!info) throw new Error(`Cannot build invalid Wrench tab ${id}`);
        const form = project.storeOf(info.unit);
        const trayEditor = info.kind === "data" ? trayTabEditor(info) : null;
        const pane: Widget =
          info.kind === "preferences"
            ? projectPropertiesBody(
                project.snapshot(),
                opts.projectTitle.get(),
                (value) => {
                  project.setInfo(value);
                },
                opts.onRunEntry,
                computed(() =>
                  project.forms.get().map((form) => ({
                    value: form.id,
                    label: form.store.doc.get().form.name,
                  })),
                ),
              )
                .body.grow()
                .minH(0)
                .scrollY()
                .bindInert(locked)
            : info.kind === "data"
              ? form && trayEditor && info.item !== undefined
                ? trayEditor.view(project, form, info.item)
                : new Text("This component has no editor.").p(12)
              : info.kind === "record"
                ? recordView(project, info.unit)
                : info.kind === "design" && form
                  ? buildDesigner(info.unit, form)
                  : info.kind === "decl"
                    ? buildDeclaration(info.unit)
                    : info.kind === "resource"
                      ? buildResource(info.unit)
                      : buildCode(info.unit).pane;
        pane.own(dispose);
        return pane;
      }),
    );
  // Editor windows: a tab dragged off the IDE (or Move to New Window) opens
  // a bare window holding just a document grid, owned by this one. Its tabs
  // are the project's, and come back here when it closes.
  let editorSeq = 0;
  const editorKeys = new Map<Window, string>();
  const editorWindows = editorWindowTearOff<DocumentLayoutTab>({
    label: opts.projectTitle,
    build: (editor) => {
      const key = `editor${String(++editorSeq)}`;
      editorKeys.set(editor, key);
      return buildEditorLayout(editor, key);
    },
    adopt: (editor, request) => {
      const key = editorKeys.get(editor);
      if (key) project.moveTabToWindow(request.tab, key);
    },
    closed: (editor, info) => {
      const key = editorKeys.get(editor);
      if (!key) return;
      editorKeys.delete(editor);
      layouts.delete(key);
      // Closing with the IDE window: leave the tabs where they were, so the
      // stored layout still has this window (the store goes with the IDE).
      if (!info.ownerClosed) project.windowClosed(key);
    },
  });
  // Each window's layout by its store key, so a command acts in the window
  // in front.
  const layouts = new Map<string, DocumentLayout>();
  function documentLayoutFor(win: string, persistKey?: string): DocumentLayout {
    const layout = new DocumentLayout({ key: opts.dragKey, persistKey })
      .grow()
      .minH(0)
      .bindTabs(tabListFor(win))
      .bindActiveTab(project.activeIn(win))
      .onClose((id) => {
        project.closeTab(id);
        forgetTabRecord(id);
      })
      .onAdopt((request) => {
        project.moveTabToWindow(request.tab, win);
      })
      .onTearOff(editorWindows)
      .onActivate(() => {
        project.focusWindow(win);
      });
    layout.onPaneNeeded((id) => layout.paneContent(id, buildPane(id)));
    layouts.set(win, layout);
    layoutsChanged.set(untrack(() => layoutsChanged.get()) + 1);
    return layout;
  }
  /** Fill an editor window: the document grid, Wrench's keys, and a press
   *  anywhere on it making it the window the panels follow. */
  function buildEditorLayout(editor: Window, key: string): DocumentLayout {
    const layout = documentLayoutFor(key);
    editor.flexCol().fill().background(bgWindow()).foreground(fg()).child(layout);
    editor.onKey((event) => {
      onWindowKey(event);
    });
    // The window holds only the grid: a press anywhere in it counts.
    layout.onPress(() => {
      project.focusWindow(key);
    });
    return layout;
  }
  const tabs = documentLayoutFor(MAIN_WINDOW, opts.layoutKey).emptyState(
    new Box()
      .flexCol()
      .fill()
      .child(
        new EmptyState(
          "Open a form or a module from the Project Explorer (double-click it).",
        ).bindVisible(project.hasForms),
      )
      .child(
        addFormNote(
          "This project has no forms: its program starts at Main.run() and builds its windows in code. Open a module from the Project Explorer, or add a form to design one.",
        ).bindVisible(noForms),
      ),
  );
  // Only a press among the main window's documents brings it to the front.
  // The docked panels serve whichever window is in front, so pressing
  // Properties to edit an editor window's form must leave that window there.
  tabs.onPress(() => {
    project.focusWindow(MAIN_WINDOW);
  });

  // ── Output: System.print, compile and runtime errors (click → the line) ──
  const output = new Console({ prompt: null })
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
    prompt: {
      placeholder: "Run Wren in this program…",
      language: "wren",
    },
  })
    .grow()
    .minH(0)
    .onSubmit(({ line }) => opts.onImmediate(line));
  // A Wren editor on the project's language service: completion (Forms and
  // every class), hover, signature help and diagnostics.
  const immediateEditor = immediate.promptEditor();
  if (!immediateEditor) throw new Error("Immediate console requires its configured prompt editor");
  const immediateLanguage = wireCodeLanguage(immediateEditor, {
    typing,
    service: language,
    unit: IMMEDIATE_UNIT,
    window,
    goTo: (definition) => {
      if (definition.kind === "source" && definition.unit === IMMEDIATE_UNIT)
        return immediateEditor.setSelection({ line: definition.line, col: definition.col });
      showDefinition(definition, IMMEDIATE_UNIT);
      return;
    },
    openHelp: opts.onHelpClass,
    commandLine: true,
  });
  // The prompt's own Ctrl+. (its quick fixes) and Ctrl+T, before the
  // window's keymap sends them to the Code tab in front.
  immediateEditor.onKeyStroke((key) =>
    key.kind === "down" && !key.composing && immediateLanguage.handleKey(key)
      ? { type: "consume" }
      : undefined,
  );
  /** A scratch command line (a watch's expression, Quick Watch's) on the
   *  project's language service, like the Immediate prompt. */
  function scratchLanguage(editor: CodeEditor, unit: string): void {
    const code = wireCodeLanguage(editor, {
      typing,
      service: language,
      unit,
      window,
      goTo: (definition) => {
        if (definition.kind === "source" && definition.unit === unit)
          return editor.setSelection({ line: definition.line, col: definition.col });
        showDefinition(definition, unit);
        return;
      },
      openHelp: opts.onHelpClass,
      commandLine: true,
    });
    editor.onKeyStroke((key) =>
      key.kind === "down" && !key.composing && code.handleKey(key)
        ? { type: "consume" }
        : undefined,
    );
  }
  immediate.onPromptChange((text, replaced) => {
    immediateSource = text;
    if (replaced) immediateLanguage.documentReplaced();
  });

  // ── Watches: expressions re-evaluated after each event handler finishes
  // (no debugger needed: the values are read between events). ────────────
  const watches = signal<readonly string[]>([]);
  const watchValues = signal<readonly WatchValue[]>([]);
  const watchRows = computed(() =>
    watches.get().map((expr, index) => {
      const v = itemAt(watchValues.get(), index);
      // `as Contact = Contact(Ada)`: the value's class, then its text.
      const value = !v ? "" : v.type ? typedValue(v.type, v.value) : v.value;
      return { expr, index, value };
    }),
  );
  // A code editor's command line on its own scratch unit: completion and
  // hover over the project (and the stopped frame's locals), Enter adds.
  const watchInput = new CodeEditor()
    .language("wren")
    .commandLine()
    .placeholder("Add a watch: a Wren expression, then Enter")
    .flexNone()
    .m(6)
    .onChange((text) => (watchSource = text))
    .onSubmit((text) => {
      const expr = text.trim();
      if (!expr) return;
      watches.set([...watches.get(), expr]);
      watchInput.setValue("");
      watchSource = "";
      opts.onWatchesChanged();
    });
  scratchLanguage(watchInput, WATCH_UNIT);
  const watchList = new ListView<number>()
    .noBorder()

    .picking(false)
    .onRowNeeded(({ key, row: host }) => {
      if (typeof key !== "number") return;
      const row = itemAt(watchRows.get(), key);
      if (!row) return;
      host
        .child(new Text(row.expr).codeFont().size(13).grow().minW(0).ellipsis())
        .child(new Text(row.value).codeFont().size(13).foreground(fg(0.7)).ellipsis().maxW(260))
        .child(
          new Button()
            .look("ghost")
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
        );
    })
    .bindRows(
      computed(() =>
        watchRows.get().map((row) => ({ id: row.index, label: row.expr, detail: row.value })),
      ),
    )
    .grow()
    .minH(0);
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
  const USER_CONTROLS_FOLDER = "*usercontrols";
  const RECORDS_FOLDER = "*records";
  const TESTS_FOLDER = "*tests";
  const RESOURCES_FOLDER = "*resources";
  const SNAPSHOTS_FOLDER = "*snapshots";
  const LIBRARIES_FOLDER = "*libraries";
  // The projects this one imports (F12), as their import lines name them:
  // each library's modules and UserControls under it, one that cannot be
  // read dimmed.
  const libraryNodes = computed((): TreeNode[] => {
    const resolved = libraries.get();
    return (resolved?.direct ?? []).map((path) => {
      const lib = resolved?.libraries.get(path);
      const stem = path.slice(path.lastIndexOf("/") + 1).replace(/\.wrench$/i, "");
      return {
        id: `lib:${path}`,
        label: lib?.title ?? stem,
        icon: "library",
        renamable: false,
        ...(lib ? {} : { muted: true }),
        children: [
          ...(lib?.project.modules ?? []).map((m) => ({
            id: libraryUnitId(path, m.id),
            label: m.name,
            icon: "file-text",
            renamable: false,
          })),
          // Its UserControls (F15.5): the controls it gives a form.
          ...(lib?.controls ?? []).map((u) => ({
            id: u.id,
            label: u.doc.form.name,
            icon: userControlIcon(u.doc.form),
            renamable: false,
          })),
        ],
      };
    });
  });
  const explorerNodes = computed((): TreeNode[] => {
    const p = project.project.get();
    const libs = libraryNodes.get();
    const resources = groupResources(p.resources ?? []);
    return [
      {
        id: EXPLORER_ROOT,
        label: opts.projectTitle.get(),
        icon: "wrench",
        renamable: false,
        children: [
          {
            id: FORMS_FOLDER,
            label: "Windows",
            icon: "folder",
            renamable: false,
            children: p.forms.map((f) => ({
              id: f.id,
              label: f.doc.form.name,
              icon: "window-frame",
              toggles: [
                ...p.project.app.entries
                  .filter((entry) => entry.startup === f.id)
                  .map((entry) => ({
                    id: `target:${entry.id}`,
                    icon:
                      entry.category === "wallpaper"
                        ? "monitor"
                        : entry.kind === "app"
                          ? "window-frame"
                          : "gamepad",
                    label: `${entry.id === p.project.defaultTarget ? "Default run target" : "Run target"}: ${entry.label} (${entry.category})`,
                    on: true,
                  })),
                ...(p.project.app.document?.form === f.id
                  ? [{ id: "document", icon: "file-text", label: "Document form", on: true }]
                  : []),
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
          ...(p.tests.length
            ? [
                {
                  id: TESTS_FOLDER,
                  label: "Tests",
                  icon: "folder",
                  renamable: false,
                  children: p.tests.map((t) => ({
                    id: t.id,
                    label: t.name,
                    icon: "check-double",
                  })),
                },
              ]
            : []),
          ...(p.userControls.length
            ? [
                {
                  id: USER_CONTROLS_FOLDER,
                  label: "UserControls",
                  icon: "folder",
                  renamable: false,
                  children: p.userControls.map((u) => ({
                    id: u.id,
                    label: u.doc.form.name,
                    icon: userControlIcon(u.doc.form),
                  })),
                },
              ]
            : []),
          ...(p.records.length
            ? [
                {
                  id: RECORDS_FOLDER,
                  label: "Records",
                  icon: "folder",
                  renamable: false,
                  children: p.records.map((r) => ({
                    id: r.id,
                    label: r.name,
                    icon: "card-text",
                  })),
                },
              ]
            : []),
          ...(resources.program.length
            ? [
                {
                  id: RESOURCES_FOLDER,
                  label: "Resources",
                  icon: "folder",
                  renamable: false,
                  children: resources.program.map((name) => ({
                    id: `*resource:${name}`,
                    label: name,
                    icon: "file-text",
                    renamable: false,
                  })),
                },
              ]
            : []),
          // The tests' picture snapshots: the project keeps them, the
          // program never reads them (Make App leaves them out).
          ...(resources.snapshots.length
            ? [
                {
                  id: SNAPSHOTS_FOLDER,
                  label: "Snapshots",
                  icon: "folder",
                  renamable: false,
                  children: resources.snapshots.map((snap) => ({
                    id: `*resource:${snap.resource}`,
                    label: snap.name,
                    icon: "image",
                    renamable: false,
                  })),
                },
              ]
            : []),
          ...(libs.length
            ? [
                {
                  id: LIBRARIES_FOLDER,
                  label: "Libraries",
                  icon: "folder",
                  renamable: false,
                  children: libs,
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
  /** A form or a UserControl: it has a designer. */
  const isForm = (id: string | null) => id !== null && !!project.storeOf(id);
  /** A Libraries row: the library, and the module when it is one. */
  function libraryRow(id: string): { path: string; moduleId: string | null } | null {
    const unit = parseLibraryUnit(id);
    if (unit) return unit;
    return id.startsWith("lib:") ? { path: id.slice(4), moduleId: null } : null;
  }
  function openLibraryRow(row: { path: string; moduleId: string | null }): void {
    opts.onOpenLibrary(
      row.path,
      row.moduleId ? { moduleId: row.moduleId, line: 1, col: 1 } : undefined,
    );
  }
  function resourceRow(id: string): string | null {
    return id.startsWith("*resource:") ? id.slice("*resource:".length) : null;
  }
  function openResource(name: string): void {
    project.openResource(name);
  }
  function openHelpDocument(): void {
    if (!project.project.get().resources?.some((resource) => resource.name === "Help.md")) {
      const title = project.project.get().project.name || "Help";
      const refused = project.addResource("Help.md", new TextEncoder().encode(`# ${title}\n\n`));
      if (refused) {
        opts.onRejected(refused);
        return;
      }
    }
    openResource("Help.md");
  }
  function renameUnit(id: string, name: string): void {
    const form = project.storeOf(id);
    const message = form
      ? form.renameObject("", name)
      : isRecord(id)
        ? project.renameRecord(id, name)
        : isTest(id)
          ? project.renameTest(id, name)
          : project.renameModule(id, name);
    if (message) opts.onRejected(message);
  }
  const explorerTree = new Tree()
    .expanded([
      EXPLORER_ROOT,
      FORMS_FOLDER,
      MODULES_FOLDER,
      TESTS_FOLDER,
      USER_CONTROLS_FOLDER,
      RECORDS_FOLDER,
      RESOURCES_FOLDER,
      LIBRARIES_FOLDER,
    ])
    .grow()
    .minH(0)
    .ariaLabel("Project Explorer")
    .onSelect((id) => {
      explorerPick.set(id);
    })
    .onActivate((id) => {
      const lib = libraryRow(id);
      const resource = resourceRow(id);
      if (lib) openLibraryRow(lib);
      else if (resource !== null) openResource(resource);
      else if (isForm(id)) project.openDesign(id);
      else if (isRecord(id)) project.openRecord(id);
      else if (isUnit(id)) project.openCode(id);
    })
    .onRename((id, name) => {
      if (isUnit(id)) renameUnit(id, name);
    })
    .onRowToggle((_id, toggle) => {
      if (toggle.startsWith("target:") && !locked.get())
        opts.onRunEntry(toggle.slice("target:".length));
      if (toggle === "document") project.openPreferences();
    })
    .onKeys(({ key, preventDefault }) => {
      const unit = explorerPick.get();
      if ((key === "Delete" || key === "Backspace") && isUnit(unit)) {
        preventDefault();
        opts.onRemove(unit);
      }
    })
    .onContext((detail) => {
      if (detail.kind === "root") return;
      explorerPick.set(detail.id);
      openContextMenu(
        detail.x,
        detail.y,
        new Menu().replaceItems(explorerMenuItems(detail.id)),
        environment(),
      );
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
  function explorerMenuItems(id: string): Menu[] {
    const lib = libraryRow(id);
    if (lib)
      return [
        new Menu("Open in Wrench").icon("wrench").onClick(() => {
          openLibraryRow(lib);
        }),
      ];
    const resource = resourceRow(id);
    if (resource !== null)
      return [
        new Menu("View Resource").icon("file-text").onClick(() => {
          openResource(resource);
        }),
        new Menu("Remove Resource")
          .icon("delete")
          .enabled(!running.get() && !project.readOnly.get())
          .onClick(() => opts.onRemoveResource(resource)),
      ];
    const unit = isUnit(id) ? id : null;
    const form = unit !== null && isForm(unit);
    const record = unit !== null && isRecord(unit);
    const name = unit ? unitName(unit) : "";
    return [
      ...(unit
        ? [
            ...(record
              ? [
                  new Menu("Fields and Rules…").icon("card-text").onClick(() => {
                    project.openRecord(unit);
                  }),
                ]
              : [
                  new Menu("View Code").icon("script").onClick(() => {
                    project.openCode(unit);
                  }),
                ]),
            ...(form
              ? [
                  new Menu("View Object").icon("window-frame").onClick(() => {
                    project.openDesign(unit);
                  }),
                ]
              : []),
            new Menu().separator(),
          ]
        : []),
      command("add-form").menuItem(),
      command("add-module").menuItem(),
      command("add-test").menuItem(),
      new Menu("Add UserControl")
        .icon("package")
        .enabled(!running.get())
        .onClick(() => cx.dispatch("add-usercontrol")),
      new Menu("Add Record")
        .icon("card-text")
        .enabled(!running.get())
        .onClick(() => cx.dispatch("add-record")),
      ...(unit
        ? [
            new Menu().separator(),
            new Menu("Rename")
              .icon("pencil")
              .enabled(!running.get())
              .onClick(() => void explorerTree.beginRename(unit)),
            new Menu(`Remove ${name}`)
              .icon("delete")
              .enabled(!running.get())
              .onClick(() => opts.onRemove(unit)),
          ]
        : []),
      new Menu().separator(),
      command("project-preferences").menuItem(),
    ];
  }
  const explorerTool = (icon: string, tip: string, run: () => void) =>
    new Button().look("tool").icon(icon).tooltip(tip).ariaLabel(tip).onClick(run);
  const explorerPanel = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .ariaLabel("Project")
    .children([
      new Toolbar().flexNone().children([
        explorerTool("script", "View Code", () => {
          const unit = pickedUnit();
          if (unit && !isRecord(unit)) project.openCode(unit);
        }).bindEnabled(computed(() => isUnit(pickedUnit()) && !isRecord(pickedUnit()))),
        explorerTool("window-frame", "View Object", () => {
          const unit = pickedUnit();
          if (unit !== null && isForm(unit)) project.openDesign(unit);
        }).bindEnabled(computed(() => isForm(pickedUnit()))),
        new ToolbarSeparator(),
        new Button()
          .look("tool")
          .icon("plus")
          .tooltip("Add")
          .ariaLabel("Add")
          .menu(
            liveMenu("", () => [
              new Menu("Window")
                .icon("window-frame")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-form")),
              new Menu("Module")
                .icon("file-text")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-module")),
              new Menu("Test")
                .icon("check-double")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-test")),
              new Menu("UserControl")
                .icon("package")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-usercontrol")),
              new Menu("Record")
                .icon("card-text")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-record")),
              new Menu("Resource…")
                .icon("file-text")
                .enabled(!locked.get())
                .onClick(() => cx.dispatch("add-resource")),
              new Menu("Help Document")
                .icon("book")
                .enabled(!locked.get())
                .onClick(openHelpDocument),
            ]),
          )
          .bindEnabled(computed(() => !locked.get())),
        explorerTool("minus", "Remove", () => {
          const unit = pickedUnit();
          if (unit) opts.onRemove(unit);
        }).bindEnabled(computed(() => !(running.get() || !isUnit(pickedUnit())))),
      ]),
      explorerTree,
    ]);

  // ── Locals + Call Stack. Built here, not in the panels' content factories:
  // DockLayout calls those from inside its own render, which would own (and
  // later dispose) their bindings. ──────────────────────────────────────
  const debugPanelOpts = {
    pause: opts.pause,
    frame: selectedFrame,
    unitName,
    children: (ref: WrenValueRef) => opts.debug.children(ref),
    onFrame: (frame: number) => {
      showFrame(frame);
    },
  };
  const localsPanel = buildLocalsPanel(debugPanelOpts);
  const callStackPanel = buildCallStackPanel(debugPanelOpts);

  const commandsEditor = buildCommandsEditor(store, {
    viewCode: (id) => {
      showCommandHandler(project.activeForm.get(), id);
    },
    onRejected: (message) => opts.onRejected(message),
    environment,
    locked,
    editFormula: (id, request) => {
      openCommandFormula(id, request);
    },
  });

  const bindingsPanel = buildBindingsPanel({
    formId: project.activeForm,
    doc: store.doc,
    hasForms: project.hasForms,
    reveal(row) {
      project.openDesign(project.activeForm.get());
      store.selectObject(row.objectId);
      store.propertyKey.set(row.key);
      dock.show("properties").activatePanel("properties");
    },
  });

  const mobileDock = isMobile();
  const dock = new DockLayout({
    persistKey: mobileDock ? "wrench.dock.mobile" : "wrench.dock",
    defaultLayout: mobileDock ? WRENCH_MOBILE_LAYOUT : WRENCH_DEFAULT_LAYOUT,
  })
    .panel({
      id: "toolbox",
      title: "Toolbox",
      icon: "toolcase",
      minWidth: 100,
      // A tool per control type outgrows a short Toolbox slot; the panel scrolls rather than painting over its
      // neighbour.
      content: formPanel(
        new Box().flexCol().grow().minH(0).scrollY().child(toolbox),
        addFormNote("No windows to draw on."),
      ),
      menu: toolbox.viewMenu(),
    })
    .panel({
      id: "outline",
      title: "Outline",
      icon: "bulletlist",
      minWidth: 120,
      content: formPanel(outline, new EmptyState("No windows.")),
    })
    .panel({
      id: "explorer",
      title: "Project",
      icon: "folder",
      minWidth: 160,
      content: explorerPanel,
    })
    .panel({
      id: "properties",
      title: "Properties",
      icon: "settings-cog",
      minWidth: 200,
      content: new Box()
        .flexCol()
        .grow()
        .minH(0)
        .child(properties.bindVisible(propertiesActive))
        .child(
          new EmptyState("Select a Window Designer tab to inspect its properties.").bindVisible(
            computed(() => !propertiesActive.get()),
          ),
        ),
    })
    .panel({
      id: "output",
      title: "Output",
      icon: "terminal",
      minWidth: 200,
      content: output,
    })
    .panel({
      id: "immediate",
      title: "Immediate",
      icon: "enter-key",
      minWidth: 200,
      content: immediate,
    })
    .panel({
      id: "watches",
      title: "Watches",
      icon: "eye",
      minWidth: 200,
      content: watchPanel,
    })
    .panel({
      id: "locals",
      title: "Locals",
      icon: "list-box",
      minWidth: 200,
      content: localsPanel,
    })
    .panel({
      id: "callstack",
      title: "Call Stack",
      icon: "blocks",
      minWidth: 200,
      content: callStackPanel,
    })
    .panel({
      id: "references",
      title: "References",
      icon: "bulletlist",
      minWidth: 200,
      content: references.root,
    })
    .panel({
      id: "bindings",
      title: "Bindings",
      icon: "link",
      minWidth: 240,
      content: bindingsPanel,
    })
    .panel({
      id: "problems",
      title: "Problems",
      icon: "warning-diamond",
      minWidth: 200,
      content: problemsView.root,
    })
    .panel({
      id: "tests",
      title: "Tests",
      icon: "check-double",
      minWidth: 320,
      content: testsView.root,
      menu: testsView.menu,
    })
    .panel({
      id: "history",
      title: "History",
      icon: "clock",
      minWidth: 200,
    })
    .panel({
      id: "commands",
      title: "Commands",
      icon: "menu",
      minWidth: 200,
      content: commandsEditor.root,
    })
    // Built when first shown: it follows the document's versions.
    .onPanelNeeded((id) => {
      if (id === "history") dock.panelContent(id, opts.historyPanel(window));
    })
    .center(tabs)
    .grow()
    .minW(0)
    .minH(0);

  // ── The main toolbar (the window's toolbar slot): only what applies to
  // the whole project, whatever tab is in front — Run (Start, End and what
  // the program is doing), Project Preferences, the debugger (enabled while
  // a program runs), Make App and search on the right. Panels▾ ends the
  // status bar, as in every dock app. Undo/Redo/History, Print, Options and
  // Help are the title list's (and their keys); each tab carries its own
  // commands. ─────
  // What the program is doing: nothing in design, "Running", or where it
  // stopped — a click there shows that line.
  const runStateText = computed(() => {
    const pause = opts.pause.get();
    if (pause)
      return pause.unit ? `Paused at ${unitName(pause.unit)}:${String(pause.line)}` : "Paused";
    const state = opts.runState.get();
    return state === "running" ? "Running" : state === "starting" ? "Starting…" : "";
  });
  const runState = new Button()
    .look("tool")
    .bindText(runStateText)
    .bindTooltip(
      computed(() => (opts.pause.get()?.unit ? "Show the line the program stopped at" : "")),
    )
    .border(transparentColor())
    .background(transparentColor())
    .foreground(fg(0.6))
    .size(13)
    .minW(0)
    .padX(4)
    .hover(new Style().foreground(fg()))
    .bindVisible(computed(() => runStateText.get() !== ""))
    .onClick(() => {
      const pause = opts.pause.get();
      if (pause?.unit) showCodeAt(pause.unit, pause.line);
    });
  // The search field is a trigger: a click, Enter or the first typed key
  // opens the palette, whose own field takes the typing from there.
  const searchText = signal("");
  const search = new SearchField({ placeholder: "Search  (> for commands)" })
    .bindValue(searchText)
    .onInput((value) => {
      searchText.set(value);
    })
    .w(240)
    .minW(120)
    .h(22)
    .padY(0)
    .background(inputColor())
    .border(fg(0.25))
    .tooltip(
      `Go to a symbol (${keyHint("go-to-symbol") ?? ""}), or > for commands (${formatShortcut("mod+shift+p")})`,
    )
    .onClick(() => {
      openSearch(searchText.get());
    });
  search.onInput((value) => {
    typedAhead = value;
    if (!value) return;
    openSearch(value);
  });
  search.onEnter(() => {
    openSearch(searchText.get());
  });
  // The run target for Start (F5), and the main toolbar's items beside its
  // commands; the arrangement is declared with the commands below.
  window.addToolbarItem(
    new ToolbarItem("wrench.run-target", "Run Target").icon("target").content(
      new Select()
        .bindEntries(runTargetEntries)
        .bindValue(runTarget)
        .onChange((value) => {
          runTarget.set(value);
        })
        .bindEnabled(computed(() => hasRunTargets.get() && !running.get()))
        .ariaLabel("Run target")
        .tooltip("Run target for Start (F5)")
        .w(150)
        .flexNone(),
    ),
  );
  window.addToolbarItem(
    new ToolbarItem("wrench.run-state", "Run State").icon("info-box").content(runState),
  );
  // Pinned trailing: after the arrangement's flexible space it keeps its
  // place at the end, shrinking towards minW before buttons overflow.
  window.addToolbarItem(new ToolbarItem("wrench.search", "Search").icon("search").content(search));

  // ── Menus: the Format submenu (right-click + title palette), the Order
  // and Edit rows, and the designer's right-click menu. Built on open, so
  // enablement is current. ──────────────────────────────────────────────────
  function formatRows(group: FormatGroup, long = false): Menu[] {
    return FORMAT_COMMANDS.filter((c) => c.group === group).map((command) =>
      new Menu(long ? command.tooltip : command.label)
        .icon(command.icon)
        .enabled(store.formatEnabled(command.id))
        .onClick(() => void cx.dispatch(`format-${command.id}`)),
    );
  }
  function stateLookRows(): Menu[] {
    return STATE_NAMES.map((state) => command(`state-look-${state}`).menuItem());
  }
  function orderMenuItems(): Menu[] {
    return [command("bring-front").menuItem(), command("send-back").menuItem()];
  }

  // ── Commands: every titlebar, menu and palette row of Wrench's, declared
  // once (`wrench.<action>`), each running its action above. Their keys come
  // from the one table (store.ts WRENCH_SHORTCUTS). Edit's Cut, Copy, Paste,
  // Select All, Undo and Redo are the window's `edit.*` commands, which the
  // design surface answers (editOperations); Code's Quick Fix, formatting and
  // Go to Symbol are every Wren editor's `code.*`.
  /** A command or a declaration tab is in front: its keys (F12, F2…) apply,
   *  the designer's (Delete, ⌘D…) do not. */
  const textActive = computed(
    () => activeTabInfo.get()?.kind === "code" || activeTabInfo.get()?.kind === "decl",
  );
  const designActive = computed(() => !textActive.get() && project.hasForms.get());
  /** The designer's own modifier keys (⌘D, ⌘J, ⌘K) are its while it — or
   *  nothing in the window — has the focus: a focused text or code field
   *  (Properties, the Immediate prompt) keeps them. */
  const designerKeys = computed(
    () => designActive.get() && (designerFocused.get() || !contentFocused.get()),
  );
  /** The selected controls' commands (Delete, Duplicate): the designer's, and
   *  the Outline's, which lists the same selection (its own Delete key is
   *  its `onKeys`, so a press there runs once). Any other panel's focus —
   *  an Explorer folder row, the Watches list — leaves them alone. */
  const selectionKeys = computed(
    () => designerKeys.get() || (designActive.get() && outlineFocused.get()),
  );
  const selectedAny = computed(() => store.selected.get().length > 0);
  const testsBusy = computed(() => {
    const phase = opts.tests.phase.get();
    return phase === "waiting" || phase === "running";
  });
  /** The test file in front, when the active tab is one's Code tab. */
  const activeTestUnit = computed(() => {
    const tab = activeTabInfo.get();
    return tab?.kind === "code" && testById(project.project.get(), tab.unit) ? tab.unit : null;
  });
  const commands = new Map<string, Command>();
  const command = (name: string): Command => {
    const found = commands.get(name);
    if (!found) throw new Error(`Wrench command ${name} was not declared`);
    return found;
  };
  const declare = (
    name: string,
    label: string,
    group: string,
    spec: {
      readonly icon?: string;
      readonly enabled?: ReadSignal<boolean>;
      readonly checked?: ReadSignal<boolean>;
      readonly run?: () => unknown;
      /** Kept off the window (a child of a submenu command). */
      readonly child?: boolean;
    } = {},
  ): Command => {
    const made = new Command(`wrench.${name}`, label)
      .group(group)
      .icon(spec.icon ?? null)
      .onRun(spec.run ?? (() => void cx.dispatch(name)));
    const [first, ...more] = wrenchChords(name);
    if (first) made.shortcut(first, ...more);
    if (spec.enabled) made.bindEnabled(spec.enabled);
    if (spec.checked) made.bindChecked(spec.checked);
    commands.set(name, made);
    if (!spec.child) window.addCommand(made);
    return made;
  };
  const designerUnlocked = computed(() => designActive.get() && !locked.get());
  const cannotWrap = computed(
    () =>
      locked.get() ||
      !store.selected.get().length ||
      store.selected.get().some((control) => isLocked(store.doc.get(), control)),
  );

  // Run (VB6's Run menu). In break mode Start is Continue (F5).
  declare("run", "Start", "Run", {
    icon: "play",
    enabled: computed(() => paused.get() || (hasRunTargets.get() && !running.get())),
  });
  effect(() => void command("run").label(paused.get() ? "Continue" : "Start"));
  declare("end", "End", "Run", {
    icon: "stop",
    enabled: computed(() => running.get() || opts.tests.debugging.get()),
  });
  declare("restart", "Restart", "Run", { icon: "reload", enabled: running });
  declare("run-tests", "Run Tests", "Run", {
    icon: "checkbox-on",
    enabled: computed(() => !testsBusy.get()),
  });
  declare("run-tests-in-file", "Run Tests in File", "Run", {
    enabled: computed(() => activeTestUnit.get() !== null && !testsBusy.get()),
    run: () => {
      const unit = untrack(() => activeTestUnit.get());
      if (unit) return opts.onRunTests({ file: unit });
      return;
    },
  });

  // Project (VB6's Project menu, and the File menu's Print rows).
  const designable = computed(() => !running.get());
  declare("add-form", "Add Window", "Project", { icon: "window-frame", enabled: designable });
  declare("add-module", "Add Module", "Project", { icon: "file-text", enabled: designable });
  declare("add-test", "Add Test", "Project", { icon: "check-double", enabled: designable });
  // The form's commands, title list, toolbar and popups (F6): the Commands panel.
  declare("commands-editor", "Commands", "Project", {
    icon: "menu",
    run: () => void dock.show("commands").activatePanel("commands"),
  });
  // The toolbar a form's window opens with, arranged in the same Customize
  // sheet a window opens for its own: also a press on the form's toolbar strip.
  declare("form-toolbar", "Window Toolbar…", "Project", {
    icon: "tool-case",
    enabled: computed(
      () =>
        designable.get() &&
        !locked.get() &&
        project.hasForms.get() &&
        store.commands.get().length > 0,
    ),
    run: () => {
      customizeFormToolbar(store);
    },
  });
  declare("project-preferences", "Project Preferences", "Project", {
    icon: "settings-cog",
    enabled: designable,
    run: () => {
      project.openPreferences();
    },
  });
  declare("make-app", "Make App…", "Project", {
    icon: "archive",
    enabled: computed(() => hasRunTargets.get() && !(running.get() || opts.isPeer)),
  });
  // The document commands have no Save once the project has a file.
  declare("save", "Save Now", "Project", { icon: "save" });
  declare("print", "Print…", "Project", { icon: "printer" });
  declare("print-setup", "Print Setup…", "Project", { run: () => opts.onPrintSetup() });
  declare("share", "YoreLink…", "Project", { icon: "handshake", run: () => opts.onShare() });
  effect(() => void command("share").label(opts.sharing.get() ? "Stop YoreLink" : "YoreLink…"));

  // Edit: the designer's own rows beside the window's edit.* commands.
  declare("duplicate", "Duplicate", "Edit", {
    icon: "section-copy",
    enabled: computed(() => selectionKeys.get() && selectedAny.get()),
  });
  // Delete removes what deleteSelection acts on: the selected controls or
  // tray component — or unbinds a selected cord label, whose target is
  // always selected with it. Like Duplicate it acts only while the designer
  // or the Outline (or nothing) has the focus: a plain Delete from a panel
  // that does not use it (an Explorer folder row, the Watches list) must not
  // delete the controls selected in the designer.
  declare("delete", "Delete", "Edit", {
    icon: "delete",
    enabled: computed(
      () => selectionKeys.get() && (selectedAny.get() || store.selectedTray.get() !== null),
    ),
  });
  declare("wrap-horizontal", "Wrap in Horizontal Box", "Edit", {
    enabled: computed(() => designActive.get() && !cannotWrap.get()),
  });
  declare("wrap-vertical", "Wrap in Vertical Box", "Edit", {
    enabled: computed(() => designActive.get() && !cannotWrap.get()),
  });
  declare("make-usercontrol", "Make UserControl…", "Edit", {
    icon: "package",
    enabled: computed(() => designActive.get() && !running.get() && selectedAny.get()),
  });

  // Format (VB6's Format menu): Order, then a submenu per group, then Lock.
  declare("bring-front", "Bring to Front", "Format ▸ Order", {
    icon: "wrench-bring-front",
    enabled: computed(() => designerKeys.get() && selectedAny.get()),
  });
  declare("send-back", "Send to Back", "Format ▸ Order", {
    icon: "wrench-send-back",
    enabled: computed(() => designerKeys.get() && selectedAny.get()),
  });
  // Hover / Pressed / Selected / Focused looks for the selected controls:
  // checked while every one has the look; running one adds or removes it
  // for all.
  const stateLooksOpen = computed(
    () =>
      designActive.get() &&
      store.selected.get().length > 0 &&
      !store.running.get() &&
      !store.readOnly.get(),
  );
  for (const state of STATE_NAMES)
    declare(`state-look-${state}`, STATE_LABELS[state], "Format ▸ State Looks", {
      enabled: stateLooksOpen,
      checked: computed(() => store.hasStateLook(state)),
      run: () => {
        const message = store.setStateLook(state, !untrack(() => store.hasStateLook(state)));
        if (message) opts.onRejected(message);
      },
    });
  for (const group of FORMAT_GROUPS)
    declare(`format-${group}`, FORMAT_GROUP_LABELS[group], "Format", {
      enabled: designerUnlocked,
    }).submenu(
      FORMAT_COMMANDS.filter((c) => c.group === group).map((c) =>
        declare(`format-${c.id}`, c.label, "Format", {
          icon: c.icon,
          child: true,
          enabled: computed(() => designActive.get() && store.formatEnabled(c.id)),
        }),
      ),
    );
  declare("format-lock", FORMAT_GROUP_LABELS.lock, "Format", {
    icon: "lock",
    enabled: designActive,
    checked: computed(() => store.doc.get().form.locked),
  });

  // Code: the Code tab in front's (with code.* beside them).
  const codeInFront = computed(() => activeTabInfo.get()?.kind === "code");
  declare("go-to-definition", "Go to Definition", "Code", {
    icon: "arrow-right",
    enabled: textActive,
  });
  declare("last-position", "Last Position", "Code", {
    icon: "arrow-left",
    enabled: canGoBack,
  });
  declare("find-references", "Find All References", "Code", {
    icon: "bulletlist",
    enabled: textActive,
  });
  declare("rename-symbol", "Rename Symbol…", "Code", { icon: "pencil", enabled: textActive });
  declare("next-problem", "Next Problem", "Code", { icon: "arrow-down" });
  declare("previous-problem", "Previous Problem", "Code", { icon: "arrow-up" });
  declare("problems", "Problems", "Code", { icon: "warning-diamond" });
  // The editor's own commands, on the Code tab in front.
  const inCodeView = (run: (view: CodeView) => void) => () => {
    const view = codeCaret()?.view;
    if (!view) return;
    run(view);
    view.editor.focus();
  };
  declare("find", "Find…", "Code", {
    icon: "search",
    enabled: codeInFront,
    run: inCodeView((view) => view.editor.openSearch()),
  }).shortcut(standardChord("find"));
  declare("collapse-all", "Collapse All", "Code", {
    icon: "minus-box",
    enabled: codeInFront,
    run: inCodeView((view) => view.editor.foldAll()),
  });
  declare("expand-all", "Expand All", "Code", {
    icon: "plus-box",
    enabled: codeInFront,
    run: inCodeView((view) => view.editor.unfoldAll()),
  });
  const codeWritable = computed(() => codeInFront.get() && !locked.get());
  declare("add-procedure", "Add Procedure…", "Code", {
    icon: "plus",
    enabled: codeWritable,
    run: () => codeCaret()?.view.addProcedure(),
  });
  declare("insert-file", "Insert File…", "Code", {
    icon: "file-text",
    enabled: codeWritable,
    run: () => codeCaret()?.view.insertFile(),
  });
  declare("bookmarks", "Bookmarks", "Code", { icon: "bookmark", enabled: codeInFront }).submenu(
    liveMenu("", () => codeCaret()?.view.bookmarkItems() ?? []),
  );

  // Debug (VB6's Debug menu, F18). Start / Continue is Run's.
  // In break mode they step; in design they start the program stopped at its
  // first line, which needs something to run.
  const stepping = computed(() => paused.get() || (hasRunTargets.get() && !running.get()));
  declare("debug-break", "Break", "Debug", {
    icon: "pause",
    enabled: computed(() => running.get() && !paused.get()),
  });
  declare("debug-step-into", "Step Into", "Debug", { icon: "arrow-bar-down", enabled: stepping });
  declare("debug-step-over", "Step Over", "Debug", { icon: "forward", enabled: stepping });
  declare("debug-step-out", "Step Out", "Debug", { icon: "arrow-bar-up", enabled: paused });
  declare("debug-run-to-cursor", "Run To Cursor", "Debug", {
    enabled: computed(() => running.get() && codeInFront.get()),
  });
  declare("debug-set-next", "Set Next Statement", "Debug", {
    enabled: computed(() => paused.get() && codeInFront.get()),
  });
  declare("debug-toggle-breakpoint", "Toggle Breakpoint", "Debug", {
    icon: "circle",
    enabled: codeInFront,
  });
  declare("debug-clear-breakpoints", "Clear All Breakpoints", "Debug", {
    enabled: computed(() => opts.breakpoints.lines.get().size > 0),
  });
  declare("debug-quick-watch", "Quick Watch…", "Debug", { icon: "search", enabled: paused });
  declare("apply-code", "Apply Code Changes", "Debug", { icon: "zap", enabled: codePending });

  // View: which window the unit shows, the designer's views, then panels.
  declare("view-code", "View Code", "View", { icon: "script" });
  declare("view-object", "View Object", "View", {
    icon: "window-frame",
    enabled: project.hasForms,
  });
  declare("tab-order", "Tab Order", "View", {
    icon: "numbered-list",
    enabled: computed(() => !running.get() && !textActive.get()),
    checked: tabOrderMode,
  });
  declare("show-bindings", "Show Bindings", "View", { icon: "link", checked: showBindings });
  declare("split-right", "Split Right", "View", {
    // A group's only tab cannot be split off it.
    enabled: computed(
      () =>
        (frontLayout()
          .groups()
          .find((group) => group.tabs.includes(project.activeTab.get() ?? ""))?.tabs.length ?? 0) >=
        2,
    ),
  });
  declare("panels", "Panels", "View", { icon: "window-frame" }).submenu(
    liveMenu("", () => dock.viewMenuItems()),
  );
  declare("options", "Options…", "View", { icon: "gear" });
  declare("help", "Wrench Help", "Help", { icon: "book", run: () => opts.onHelp() });

  // Edit ▸, Code ▸, Debug ▸, Format ▸ and View ▸: the old titlebar menu's
  // submenus, each a live menu of the commands in its group (a sub-group,
  // "Format ▸ Order", its own submenu). They are rows over the commands, not
  // commands of their own, so a search finds each command once.
  const groupMenu = (name: string): Menu =>
    liveMenu("", () => {
      const rows: Menu[] = [];
      const nested = new Map<string, Command[]>();
      for (const c of window.commands()) {
        if (c.id.startsWith("wrench.menu-") || c.getLabel() === "") continue;
        const [head, sub] = c.getGroup().split(" ▸ ");
        if (head !== name) continue;
        if (!sub) {
          rows.push(c.menuItem());
          continue;
        }
        const members = nested.get(sub);
        if (members) {
          members.push(c);
          continue;
        }
        const list = [c];
        nested.set(sub, list);
        rows.push(liveMenu(sub, () => list.map((member) => member.menuItem())));
      }
      return rows;
    });
  // No group of their own: in their group's palette page they would repeat
  // it, and the title list is where they belong.
  for (const name of ["Edit", "Code", "Debug", "Format", "View"])
    window.addCommand(
      new Command(`wrench.menu-${name.toLowerCase()}`, name).submenu(groupMenu(name)),
    );

  // The palette's curated list: what the titlebar menu showed at its top,
  // then its Edit, Code, Debug, Format and View submenus.
  window.titleCommands([
    "wrench.run",
    "wrench.end",
    "wrench.restart",
    "separator",
    "wrench.run-tests",
    "wrench.run-tests-in-file",
    "separator",
    "wrench.add-form",
    "wrench.add-module",
    "wrench.add-test",
    "wrench.commands-editor",
    "wrench.form-toolbar",
    "wrench.project-preferences",
    "wrench.make-app",
    "separator",
    "wrench.menu-edit",
    "wrench.menu-code",
    "wrench.menu-debug",
    "wrench.menu-format",
    "wrench.menu-view",
    "separator",
    "wrench.options",
    "wrench.print",
    "wrench.print-setup",
    "wrench.share",
    "wrench.help",
  ]);
  // The main toolbar's default: the old Standard toolbar, in order. The
  // debugger's buttons stay (dimmed) outside a run instead of coming and
  // going.
  window.toolbar(
    [
      "wrench.run",
      "wrench.end",
      "wrench.run-target",
      "wrench.project-preferences",
      "wrench.run-state",
      "separator",
      "wrench.debug-break",
      "wrench.debug-step-into",
      "wrench.debug-step-over",
      "wrench.debug-step-out",
      "wrench.apply-code",
      "separator",
      "wrench.make-app",
      "flexible-space",
      "wrench.search",
    ],
    { id: "main" },
  );

  /** The designer's clipboard rows, on the form it is right-clicked on: its
   *  own commands (not on the window), so they act on the designer whatever
   *  had the focus. */
  const designerEdit = (operation: EditOperation, label: string, icon: string) =>
    new Command(`wrench.designer-${operation}`, label)
      .icon(icon)
      .shortcut(wrenchShortcut(operation))
      .onRun(() => void cx.dispatch(operation));
  const designerCut = designerEdit("cut", "Cut", "cut").bindEnabled(selectedAny);
  const designerCopy = designerEdit("copy", "Copy", "copy").bindEnabled(selectedAny);
  const designerPaste = designerEdit("paste", "Paste", "clipboard").bindEnabled(
    computed(() => store.canPaste()),
  );
  const designerSelectAll = designerEdit("select-all", "Select All", "square-dashed-cursor");
  function formatMenuItems(): Menu[] {
    return [
      ...FORMAT_GROUPS.map((group) => command(`format-${group}`).menuItem()),
      new Menu().separator(),
      command("format-lock").menuItem(),
    ];
  }
  /** The designer's right-click menu: VB6's designer menu over the commands. */
  function designerMenuItems(): Menu[] {
    return [
      designerCut.menuItem(),
      designerCopy.menuItem(),
      designerPaste.menuItem(),
      command("duplicate").menuItem(),
      command("delete").menuItem(),
      designerSelectAll.menuItem(),
      new Menu().separator(),
      command("wrap-horizontal").menuItem(),
      command("wrap-vertical").menuItem(),
      new Menu().separator(),
      liveMenu("Order", orderMenuItems).icon("wrench-bring-front"),
      liveMenu("State Looks", stateLookRows),
      ...formatMenuItems(),
      new Menu().separator(),
      command("tab-order").menuItem(),
      command("view-code").menuItem(),
      command("make-usercontrol").menuItem(),
      new Menu("Properties").icon("settings-cog").onClick(() => {
        dock.show("properties").activatePanel("properties");
      }),
    ];
  }

  // ── Keys: one window handler over a pure mapper (typing wins) ─────────────
  window.onKey((event) => {
    onWindowKey(event);
  });
  // Wrench's keys — the main window's, and every editor window's too.
  function onWindowKey(event: WindowKeySample): void {
    const command = wrenchKeyCommand(event);
    // The designer's own keys; every other key is a command's.
    if (!command || !designActive.get()) return;
    if (command.type === "type") {
      if (!store.selected.get().length && store.selectedObject.get() !== "") return;
      const key = store.typeToEditKey();
      if (!key) return;
      // The Properties panel may be closed or behind another tab.
      dock.show("properties").activatePanel("properties");
      if (!grid.focusRow(key, command.text)) return;
      event.preventDefault();
      event.consume();
      return;
    }
    if (command.type === "nudge") {
      if (!store.nudge(command)) return;
      event.preventDefault();
      event.consume();
      return;
    }
    if (!cx.dispatch(command.type)) return;
    event.preventDefault();
    event.consume();
  }

  // ── Status bar: the selection readout + the armed tool's hint ─────────────
  const hint = computed(() => {
    if (tabOrderMode.get())
      return "Tab Order: click controls in the order Tab visits them — Esc when done";
    const tool = store.tool.get();
    if (tool.kind !== "create") return store.doc.get().form.locked ? "Controls are locked" : "";
    const label = controlShape(tool.token).label;
    return store.sticky.get()
      ? `Placing ${label} controls — Esc to stop`
      : `Click or drag on the form to place a ${label}`;
  });
  const statusbar = new StatusBar()
    .items("center")
    .child(
      new Text()
        .bindText(
          computed(() =>
            project.hasForms.get()
              ? store.status.get()
              : "No designed windows: windows built in code",
          ),
        )
        .tabularNums()
        .selectable(),
    )
    .child(new Spacer())
    .child(new Text().bindText(hint).foreground(fg(0.6)).ellipsis());

  // ── Run lockout: the designer is read-only while the program runs. The
  // toolbar's run state ("Running", "Paused at …") says so; no banner. ─────
  toolbox.bindInert(locked);
  // The program's problems, counted; a click opens the Problems panel.
  const problemCount = new Button()
    .look("ghost")
    .mL(12)
    .padX(4)
    .foreground(fg(0.6))
    .child(
      new Text().bindText(
        computed(() => (problemList.get().length ? problemsSummary(problemList.get()) : "")),
      ),
    )
    .bindVisible(computed(() => problemList.get().length > 0))
    .tooltip("Problems")
    .onClick(() => void cx.dispatch("problems"));
  statusbar.child(problemCount);
  const shareStatus = new ShareStatus().mL(10).onClick(() => opts.onShareStatusClick());
  statusbar.child(shareStatus);
  // Panels▾: every dock panel, checked while it is open.
  statusbar.child(dock.panelsButton());
  // A YoreLink peer's session line ("Connecting to host…"), as Text shows it.
  const bannerText = signal<string | null>(null);
  const banner = new Notice()
    .flexNone()
    .padX(10)
    .padY(4)
    .size(13)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() === null));
  window.flexCol().fill().background(bgWindow()).foreground(fg());
  const root = window.children([banner, dock, statusbar]);
  // Reopen the tabs, splits and editor windows the project had last time;
  // the panels then follow the main window again. The grid reads what it
  // stored where it is shown, so this waits until it is in the window.
  if (project.restoreTabs(tabs.restoredTabs()).length)
    void tabs.restore().then(() => {
      project.focusWindow(MAIN_WINDOW);
    });
  function showCodeAt(unit: string, line: number): void {
    recordNavPosition({ kind: "code", unit, line });
    openCode(unit)?.reveal({ line, col: 1 });
  }
  return {
    root,
    selectedRunTarget: () => runTarget.get() || null,
    dock,
    surface: () => designers.get(project.activeForm.get()) ?? null,
    tabs,
    grid,
    designerMenuItems,
    explorerMenuItems,
    output(entry: RunOutput) {
      output.appendEntries({
        kind: entry.kind,
        text: entry.text,
        ...(entry.line !== undefined && entry.unit
          ? { link: `${entry.unit}:${String(entry.line)}` }
          : {}),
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
              types.get(),
              p.forms.map((f) => f.doc),
              what,
              projectName,
              p.modules,
            )
          : mod
            ? printJob(types.get(), [], what, projectName, [mod])
            : printJob(types.get(), store.doc.get(), what, projectName);
      // Print…'s pages are composed for paper only and never show.
      window.printContent(job, options);
    },
    selectedFrame: () => selectedFrame.get(),
    watchExpressions: () => watches.get(),
    setWatchValues(values: readonly WatchValue[]) {
      watchValues.set(values);
    },
    setDiagnostics(byUnit: ReadonlyMap<string, readonly CodeEditorDiagnostic[]>) {
      unitDiagnostics.set(byUnit);
    },
    showCode: showCodeAt,
    bindingPushed(formId: string, controlId: string, key: string) {
      cordsLayers.get(formId)?.pulse(controlId, key);
    },
    bindingFailed(formId: string, label: string) {
      cordsLayers.get(formId)?.failed(label);
    },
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
    setBanner: (text: string | null) => {
      bannerText.set(text);
    },
  };
}

export function buildWrenchView(
  window: Window,
  project: ProjectStore,
  opts: WrenchViewOpts,
): MountedView<WrenchViewHandle> {
  return mountView(window, (cx) => wrenchView(cx, project, opts));
}
