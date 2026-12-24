import { isWidgetEventResponse } from "./internal/widget-event-response.ts";
import { observeTooltip, observeTooltipHint, invalidateTooltip } from "./internal/tooltips.ts";
import { RichEditingController } from "./internal/rich-text/controller.ts";
import { ownsPointer } from "./internal/pointer-ownership.ts";
import { DragGestures } from "./internal/drag-gesture.ts";
import { composeStateLayers } from "./internal/state-layers.ts";
import {
  currentWebAccess,
  heldContent,
  heldPaint,
  WEB_CONTENT,
  WEB_PAINT,
  type WebAccess,
} from "./internal/web-access.ts";
import type {
  PrepareRichEditingHost,
  RichEditingHost,
  RichEditingTrace,
} from "../platform/renderer/rich-editing-host.ts";
import {
  TextEditingSession,
  editingPosition,
  type TextEditingCarry,
  type TextEditState,
} from "./internal/text-editing.ts";
import { textEditsChanged, watchTextEdits } from "./internal/edit-operations.ts";
import type { EditingRequest, EditingPresentation } from "../platform/renderer/editing-contract.ts";
// Renderer-independent widget kernel (#950).
//
// Widget identity, ownership, lifecycle, typed state, batching, and command
// ordering live here. This module has no DOM imports and no renderer-shaped
// string protocol.

import { flagLog, perfPhase } from "../platform/perf-debug.ts";
import { requiredItem } from "../std/array.ts";
import { readPersistentValue } from "../platform/renderer/persistent-storage.ts";
import {
  describeBudgetWindow,
  forgetBudgetWindow,
  windowBudget,
  type WindowBudgetKind,
} from "../platform/window-budget.ts";
import type { UiEnvironment } from "../platform/ui-environment.ts";
import type { UiHostServices } from "./internal/host-services.ts";
import { untrack } from "../std/signal.ts";
import { subscribed } from "./internal/listeners.ts";
import type { KeyInput } from "../platform/keyboard.ts";
import {
  keyDbg,
  keyDebugEnabled,
  ownerDbg,
  ownerDebugEnabled,
  tabDbg,
} from "../platform/tab-routing-debug.ts";
import { withKeyDispatchOrigin } from "./internal/key-hold.ts";
import {
  genericKeyDefault,
  windowKey,
  type ControlKeyDefault,
} from "./internal/key-hold-policy.ts";
import { validateGridAutoFillLayout } from "../platform/renderer/layout-contract.ts";
import { RENDERER_SNAPSHOT_ADMISSION } from "../platform/renderer/renderer-admission.ts";
import type {
  PreparedWindowFrameProjection,
  WindowFrameProjectionInput,
  WindowFrameProjectionState,
} from "../platform/renderer/window-frame-contract.ts";
import { windowFramePartPresentation } from "../platform/renderer/window-frame-contract.ts";
import { RENDERER_ROOT_RETIREMENT } from "../platform/desktop-input-routing.ts";
import {
  buttonNativeDefault,
  retireButtonKeyOperation,
  transitionButton,
  initialButtonBehaviorState,
  type ButtonBehaviorState,
} from "./internal/button-behavior.ts";
import {
  deliverOutsidePress,
  installInputRouting,
  inputRoutingScopeFor,
  InputRoutingScope,
  type KeyOperationJournal,
  type KeyOperationReceipt,
  routeTrace,
  type KeyRoutingResult,
  type OutsidePressRoute,
  type RootKeyRoute,
} from "./internal/input-routing-scope.ts";
import type { FocusChange, FocusRequest } from "./internal/focus-scope.ts";
import { effectiveMode, resolveSizing, type SizingContext, type WidgetSizing } from "./sizing.ts";
import {
  placementAxis,
  projectAxis,
  resolveAnchoring,
  type AnchoredPlacement,
  type AnchorAxis,
  type AxisFit,
} from "./anchoring.ts";
import {
  createMountedGroupRoot,
  createSemanticGroupScope,
  semanticGroupNamespace,
  type MountedGroupRoot,
  type SemanticGroupScope,
} from "./internal/semantic-group-scope.ts";
import {
  mountedCheckControllerFor,
  type MountedCheckController,
  type MountedCheckRootContract,
  type MountedCheckValue,
} from "./internal/mounted-check-controller.ts";
import { MountedCheckInputCoordinator } from "./internal/mounted-check-input.ts";
import { installWidgetKernelAccess, type WidgetKernel } from "./internal/widget-kernel-access.ts";
import type { CheckBehaviorEffect } from "./internal/check-behavior.ts";
import {
  MountedSliderController,
  type MountedSliderSnapshot,
} from "./internal/mounted-slider-controller.ts";
import {
  MountedSliderInputCoordinator,
  type MountedSliderInputHooks,
} from "./internal/mounted-slider-input.ts";
import {
  MountedWindowStateController,
  type MountedWindowStateTransition,
} from "./internal/mounted-window-state.ts";

import type {
  BorderState,
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  NamedPaintStates,
  PaintState,
  PrintOptions,
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  WidgetEventSink,
  RenderCommand,
  RenderPatch,
  RenderResult,
  WidgetRenderer,
  RenderSnapshot,
  WidgetState,
  SemanticsState,
  TextSelection,
  WidgetId,
  WidgetKind,
  FileDragSnapshot,
  FileDragRefusal,
  FileDragSource,
  FileDropTarget,
  ButtonControlInput,
  ButtonControlResult,
  WidgetHostInputSink,
  KeyValueSample,
  NativeButtonKeyCorrelation,
  RendererInputConfig,
  HostFocusRequest,
  HostFocusRequestResult,
  HeldKeyOperationReceipt,
  ScrollMetrics,
  PointerDownReport,
  WheelScrollReport,
} from "../platform/renderer/types.ts";
import type {
  CheckControlInput,
  CheckControlResult,
  CheckProjectionValue,
  PreparedCheckProjection,
  NativeCheckKeyCorrelation,
} from "../platform/renderer/check-control-contract.ts";
import type {
  SliderControlInput,
  SliderControlResult,
  SliderProjectionValue,
  PreparedSliderProjection,
  NativeSliderKeyCorrelation,
} from "../platform/renderer/slider-control-contract.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { timeTurn } from "../platform/turn-watch.ts";
import {
  fullyInView,
  keyScrollIntent,
  planScroll,
  wheelScrollIntent,
  type FocusReveal,
  type RevealRect,
  type ScrollCandidate,
  type ScrollIntent,
} from "./internal/scroll-policy.ts";

/** Keys that are not keyboard use for keyboard cues: modifiers alone. */
const CUE_SILENT_KEYS: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
]);
export type {
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  PaintState,
  PrintOptions,
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  WidgetEventSink,
  RenderCommand,
  RenderPatch,
  RenderResult,
  WidgetRenderer,
  RenderSnapshot,
  WidgetState,
  SemanticsState,
  TextSelection,
  WidgetId,
  WidgetKind,
  FileDragSnapshot,
  FileDragExport,
  FileDragSource,
  FileDropTarget,
} from "../platform/renderer/types.ts";

// Shared with the Tree's selection trace (sdk/gui/internal/widgets/tree.ts).
const SELECT_DEBUG = "yore.tree.selectDebug";
const PATCH_DEBUG = "yore.gui.patchDebug";
const HOST_DEBUG = "yore.gui.hostDebug";
// Reload after enabling: localStorage["yore.kernel.disposeDebug"] = "1".
const DISPOSE_DEBUG = readPersistentValue("yore.kernel.disposeDebug") === "1";
const DETACH_FOR_DISPOSAL = Symbol("widget.detachForDisposal");

export type WidgetLifecycle = "detached" | "mounted" | "disposed";

/** @internal Dialog/window-policy hooks provided by a mounted window frame. */
export interface WindowDialogKernelHooks {
  /** Whether the window is shown as a dialog (sheet or modal). */
  readonly isDialogPresentation: () => boolean;
  /** Explicit initial-focus widget requested on the window, or null. */
  readonly initialFocusTarget: () => WidgetNode | null;
  /** Whether the window has a close box (false for `noClose`). */
  readonly hasCloseBox: () => boolean;
  /** Presses the window's close box (runs `onCloseRequest` or closes). */
  readonly pressCloseBox: () => void;
}

/** Controls whose own executor takes the scrolling keys (a caret, a value,
 *  a grid or an engine), so the shared scroll policy never scrolls from
 *  them. Anything else that leaves a key alone lets it scroll, as a browser
 *  scrolls the page under a focused button or checkbox. */
const KEY_OWNING_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "text-field",
  "text-area",
  "slider",
  "rich-text-editor",
  "code-editor",
  "terminal-surface",
  "engine-surface",
  "web-view",
  "media-player",
]);

/** Keys that neither arm nor disarm the Escape-then-Tab traversal window.
 *  A bare modifier must stay transparent or a Shift+Tab escape could never be
 *  typed (Shift's own keydown would cancel the window), and the placeholder
 *  keys a browser reports for composition or for a key it cannot name are not
 *  user intent either. */
const TAB_ESCAPE_TRANSPARENT: ReadonlySet<string> = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "AltGraph",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Dead",
  "Process",
  "Unidentified",
]);

export interface WidgetMountOptions {
  readonly semanticGroupScope?: SemanticGroupScope;
}
export type Dispose = () => void;
export type WidgetEventPhase = "capture" | "bubble";
export type WidgetEventHandler<E extends WidgetEvent = WidgetEvent> =
  | ((event: E) => WidgetEventResponse)
  | ((event: E) => void);

/** A key pressed while a window leads input, before its content hears it. */
export interface WindowKeyInfo {
  readonly key: string;
  /** The physical key (`KeyF`), for a chord whose `key` a modifier changes
   *  (⌥⇧F types "Ï" on a Mac). */
  readonly code?: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly inText: boolean;
  readonly inLocalControl?: boolean;
}

/** Answers a window key: `consume` takes it from the content, `prevent-default`
 *  leaves it to the content but stops the platform's own default for it. */
export type WindowKeyHandler =
  | ((key: WindowKeyInfo) => WidgetEventResponse)
  | ((key: WindowKeyInfo) => void);

type WithoutPatchId<P> = P extends { readonly id: WidgetId } ? Omit<P, "id"> : never;
type StateRenderPatch = Extract<RenderPatch, { readonly changes: object }>;
/** A correlated update to one retained state area, before the node adds its id. */
export type StatePatch = WithoutPatchId<StateRenderPatch>;
type PatchArea = StatePatch["type"];

let nextWidgetId = 1;
const headlessSemanticGroupOwner = Object.freeze({});
const semanticGroupEnvironments = new WeakMap<
  SemanticGroupScope,
  UiEnvironment | typeof headlessSemanticGroupOwner
>();

function widgetId(): WidgetId {
  return nextWidgetId++ as WidgetId;
}

const STATE_AREAS = [
  "layout",
  "paint",
  "content",
  "control",
  "semantics",
  "interactions",
] as const satisfies readonly PatchArea[];

/** One `beginContentGeneration()` mark on a widget; see that method. */
interface ContentGeneration {
  active: boolean;
  readonly children: ReadonlySet<WidgetNode>;
  readonly cleanups: number;
  /** The handler registrations live at the mark, by identity (a handler
   *  removed since stays removed; one added since is dropped). */
  readonly handlers: ReadonlySet<HandlerEntry>;
  /** The interactions `#on` had declared at the mark. */
  readonly declared: ReadonlySet<keyof InteractionState>;
  readonly declaredDragBlock: boolean;
  readonly state: RenderSnapshot["state"];
  readonly fileDragSource: FileDragSource | null;
  readonly fileDropTarget: FileDropTarget | null;
  /** The two layers `paint.states` is composed from, at the mark. */
  readonly ownStates: NamedPaintStates | undefined;
  readonly stateOverrides: NamedPaintStates;
  /** Subclass state captured by `_contentGenerationMark()` at the mark. */
  readonly extra: unknown;
}

/** One registration of an event handler; its identity is the registration. */
interface HandlerEntry {
  readonly handler: WidgetEventHandler;
  readonly declare: boolean;
}

function emptyState(): WidgetState {
  return {
    layout: {},
    paint: {},
    content: {},
    control: {},
    semantics: {},
    interactions: {},
  };
}

/** `pending` collects the nodes whose `whenHostServices` hooks are waiting,
 *  while the subtree joins a root that has host services. */
function setRoot(node: WidgetNode, root: WidgetRoot | null, pending?: WidgetNode[]): void {
  if (node._root !== root) invalidateTooltip(node);
  if (node._root !== root) node._root?.unindexNode(node);
  // A disposal callback can rescue a descendant from a subtree just removed
  // from this root's index. Reassert membership even on a same-root move.
  root?.indexNode(node);
  node._root = root;
  node._detachedRoot = null;
  // Recompute only while attached. Clearing the root on dispose must keep
  // `_hosted` so leftover work after disconnect can no-op; a later headless
  // remount sets it false again.
  if (root) node._hosted = !!root.environment;
  if (pending && node._environmentHooks) pending.push(node);
  for (const child of node.childNodes) setRoot(child, root, pending);
}

/** A subtree joined a root with no host services: each waiting
 *  `whenHostServices` hook's `absent` report runs, once. The hooks stay, so
 *  a later move onto a hosted root still resolves them. */
function reportHostAbsent(node: WidgetNode): void {
  const reports = node._absentHooks;
  node._absentHooks = null;
  if (reports && node.lifecycle !== "disposed")
    for (const report of reports) {
      flagLog(HOST_DEBUG, "gui-host", "no host services", node.kind, node.id);
      try {
        untrack(report);
      } catch (error) {
        console.error("[gui-host] a whenHostServices absent report threw", error);
      }
    }
  for (const child of node.childNodes) reportHostAbsent(child);
}

function collectEnvironmentHooks(node: WidgetNode, pending: WidgetNode[]): void {
  if (node._environmentHooks) pending.push(node);
  for (const child of node.childNodes) collectEnvironmentHooks(child, pending);
}

/** Run the `whenHostServices` hooks of `pending`, each once. Returns whether
 *  any ran. Hooks run after the walk that found them, so one may change the
 *  tree; the caller collects again for hooks registered meanwhile. */
function runEnvironmentHooks(pending: readonly WidgetNode[], services: UiHostServices): boolean {
  let ran = false;
  for (const node of pending) {
    const hooks = node._environmentHooks;
    node._environmentHooks = null;
    node._absentHooks = null;
    if (!hooks || node.lifecycle === "disposed") continue;
    for (const hook of hooks) runEnvironmentHook(node, hook, services);
    ran = true;
  }
  return ran;
}

/** One hook. A hook that throws is reported and skipped: the others still
 *  run, and the mount or insert it runs inside still completes. Untracked:
 *  an insert may run inside a caller's effect, which must not come to
 *  depend on what a hook reads. */
function runEnvironmentHook(
  node: WidgetNode,
  hook: (services: UiHostServices) => void,
  services: UiHostServices,
): void {
  flagLog(HOST_DEBUG, "gui-host", "whenHostServices", node.kind, node.id, Object.keys(services));
  try {
    untrack(() => {
      hook(services);
    });
  } catch (error) {
    flagLog(HOST_DEBUG, "gui-host", "whenHostServices threw", node.kind, node.id, error);
    console.error("[gui-host] a whenHostServices hook threw", error);
  }
}

/** Before a root mount's first snapshot: run every hook waiting in the
 *  subtree, including any a hook registers, so the state they set is drawn
 *  from the start. */
function drainEnvironmentHooks(node: WidgetNode, services: UiHostServices): boolean {
  // The subtree is not attached yet; while its hooks run, a use-time read
  // inside one (`hostServices`) answers the services it is joining.
  const outer = draining;
  draining = { node, services };
  try {
    let ran = false;
    for (let pass = 0; ; pass++) {
      const pending: WidgetNode[] = [];
      collectEnvironmentHooks(node, pending);
      if (!pending.length) return ran;
      if (pass >= 100) throw new Error("whenHostServices hooks kept registering hooks");
      if (runEnvironmentHooks(pending, services)) ran = true;
    }
  } finally {
    draining = outer;
  }
}

/** The root-mount subtree whose hooks are running, and the services it is
 *  joining (`drainEnvironmentHooks`). */
let draining: { readonly node: WidgetNode; readonly services: UiHostServices } | null = null;

function setDetachedRoot(node: WidgetNode, root: WidgetRoot | null): void {
  invalidateTooltip(node);
  node._root?.unindexNode(node);
  node._root = null;
  node._detachedRoot = root;
  if (root) node._hosted = !!root.environment;
  for (const child of node.childNodes) setDetachedRoot(child, root);
}

/** Compare two attached nodes in document order without visiting their subtrees.
 * Null means an attachment changed during comparison; the caller walks the
 * current tree rather than failing a check projection. */
function compareWidgetOrder(left: WidgetNode, right: WidgetNode): number | null {
  if (left === right) return 0;
  const path = (node: WidgetNode): WidgetNode[] => {
    const ancestors: WidgetNode[] = [];
    for (let current: WidgetNode | null = node; current; current = current.parent)
      ancestors.push(current);
    return ancestors.reverse();
  };
  const a = path(left);
  const b = path(right);
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index++;
  if (index === 0) return null;
  if (index === a.length) return -1;
  if (index === b.length) return 1;
  const parent = a[index - 1];
  // Most refreshes change one member. Scanning for these two children avoids
  // allocating a map of every ordinary sibling in a wide list.
  const leftNode = a[index];
  const rightNode = b[index];
  if (!parent || !leftNode || !rightNode) return null;
  const leftAt = parent.childNodes.indexOf(leftNode);
  const rightAt = parent.childNodes.indexOf(rightNode);
  if (leftAt < 0 || rightAt < 0) return null;
  return leftAt - rightAt;
}

function setLifecycle(node: WidgetNode, lifecycle: WidgetLifecycle): void {
  const entries: Array<{
    node: WidgetNode;
    generation: number;
    owner: WidgetRoot | null;
  }> = [];
  const assign = (current: WidgetNode): void => {
    entries.push({
      node: current,
      generation: current._attachmentGeneration,
      owner: current._root ?? current._detachedRoot,
    });
    current._lifecycle = lifecycle;
    for (const child of current.childNodes) assign(child);
  };
  assign(node);
  // Publish only after the whole subtree has crossed the structural boundary.
  // A lifecycle observer may synchronously remount/reparent; guards keep the
  // stale publication tail from touching that newer attachment.
  for (const entry of entries) {
    if (
      entry.node._lifecycle !== lifecycle ||
      entry.node._attachmentGeneration !== entry.generation ||
      (entry.node._root ?? entry.node._detachedRoot) !== entry.owner
    )
      continue;
    entry.node._publishLifecycle();
    if (
      entry.node._lifecycle === lifecycle &&
      entry.node._attachmentGeneration === entry.generation &&
      (entry.node._root ?? entry.node._detachedRoot) === entry.owner
    )
      entry.node._scheduleMountedActions();
  }
}

function bumpAttachmentGeneration(node: WidgetNode): void {
  node._attachmentGeneration++;
  for (const child of node.childNodes) bumpAttachmentGeneration(child);
}

function isMounted(node: WidgetNode): boolean {
  return node.lifecycle === "mounted";
}

function assertMountParent(node: WidgetNode): void {
  if (node.parent) throw new Error("only an unparented widget can be mounted as a root");
}

function isButtonKey(sample: KeyInput): boolean {
  return sample.key === " " || sample.key === "Enter";
}

function assertAlive(node: WidgetNode): void {
  if (node.lifecycle === "disposed") throw new Error(`widget ${String(node.id)} is disposed`);
}

/** Headless dispose still throws. A hosted tree torn down on disconnect
 *  returns false so leftover reactive work can no-op instead of becoming a
 *  pageerror on whatever window opens next. */
function live(node: WidgetNode): boolean {
  if (node.lifecycle !== "disposed") return true;
  if (node._hosted) return false;
  throw new Error(`widget ${String(node.id)} is disposed`);
}

const leftoverWindowState: Readonly<WindowFrameProjectionState> = Object.freeze({
  visible: false,
  minimized: false,
  active: false,
  closed: false,
  collapsed: false,
  maximized: false,
  attention: false,
  notResponding: false,
  offDesktop: false,
  taskButtonHidden: false,
  pinned: false,
  unsaved: false,
});

function leftoverWindowStateTransition(): MountedWindowStateTransition {
  return {
    state: leftoverWindowState,
    revision: 0,
    current: () => false,
  };
}

function merge<T extends object>(target: T, changes: Partial<T>): void {
  for (const [key, value] of Object.entries(changes) as Array<[keyof T, T[keyof T] | undefined]>) {
    if (value === undefined) {
      if (Object.hasOwn(target, key) && !Reflect.deleteProperty(target, key))
        throw new TypeError(`Cannot remove retained state property ${String(key)}`);
    } else target[key] = value;
  }
}

/** The shallow difference of two snapshots of the same closed state area. */
function stateChanges<T extends object>(current: T, target: T): Partial<T> | null {
  const changes: Partial<T> = {};
  for (const key of Object.keys(current) as Array<Extract<keyof T, string>>)
    if (!(key in target)) changes[key] = undefined;
  for (const [key, value] of Object.entries(target) as Array<
    [Extract<keyof T, string>, T[Extract<keyof T, string>]]
  >)
    if (current[key] !== value) changes[key] = value;
  return Object.keys(changes).length ? changes : null;
}

function restoreStatePatch(
  current: WidgetState,
  target: WidgetState,
  area: PatchArea,
): StatePatch | null {
  switch (area) {
    case "layout": {
      const changes = stateChanges(current.layout, target.layout);
      return changes ? { type: area, changes } : null;
    }
    case "paint": {
      const changes = stateChanges(current.paint, target.paint);
      return changes ? { type: area, changes } : null;
    }
    case "content": {
      const changes = stateChanges(current.content, target.content);
      return changes ? { type: area, changes } : null;
    }
    case "control": {
      const changes = stateChanges(current.control, target.control);
      return changes ? { type: area, changes } : null;
    }
    case "semantics": {
      const changes = stateChanges(current.semantics, target.semantics);
      return changes ? { type: area, changes } : null;
    }
    case "interactions": {
      const changes = stateChanges(current.interactions, target.interactions);
      return changes ? { type: area, changes } : null;
    }
  }
}

function mergeStatePatch(state: WidgetState, patch: StatePatch): void {
  switch (patch.type) {
    case "layout":
      merge(state.layout, patch.changes);
      return;
    case "paint":
      merge(state.paint, patch.changes);
      return;
    case "content":
      merge(state.content, patch.changes);
      return;
    case "control":
      merge(state.control, patch.changes);
      return;
    case "semantics":
      merge(state.semantics, patch.changes);
      return;
    case "interactions":
      merge(state.interactions, patch.changes);
      return;
  }
}

function copyField<T>(to: Partial<T>, from: T, key: keyof T): void {
  to[key] = from[key];
}

function renderStatePatch(id: WidgetId, patch: StatePatch): StateRenderPatch {
  return Object.assign({ type: patch.type, id }, patch);
}

function coalesceStatePatch(
  previous: PendingRenderPatch | undefined,
  patch: StateRenderPatch,
): StateRenderPatch {
  if (previous?.type !== patch.type) return patch;
  return Object.assign({}, patch, { changes: { ...previous.changes, ...patch.changes } });
}

function strongerEventResponse(current: WidgetEventResponse, next: unknown): WidgetEventResponse {
  // A contextually-void callback may still return an incidental expression
  // value at runtime (for example `() => calls.push("pressed")`). Only the
  // closed response objects participate in routing.
  if (!isWidgetEventResponse(next) || next.type === "ignored") {
    return current;
  }
  if (
    next.type === "rich-text-paste" ||
    next.type === "rich-text-url-policy" ||
    next.type === "file-drag-start" ||
    next.type === "file-drop-over"
  )
    return next;
  if (
    current.type === "rich-text-paste" ||
    current.type === "rich-text-url-policy" ||
    current.type === "file-drag-start" ||
    current.type === "file-drop-over"
  )
    return current;
  if (current.type === "ignored") return next;
  if (current.type === next.type) return current;
  if (current.type === "consume" || next.type === "consume") return { type: "consume" };
  return { type: "consume" };
}

const stopsPropagation = (response: WidgetEventResponse): boolean =>
  response.type === "stop-propagation" ||
  response.type === "consume" ||
  response.type === "rich-text-paste" ||
  response.type === "rich-text-url-policy" ||
  response.type === "file-drag-start" ||
  response.type === "file-drop-over";

function interactionFor(type: WidgetEvent["type"]): keyof InteractionState {
  if (type === "window-frame") return "window-frame";
  if (type === "outside-press") return "outsidePress";
  if (type === "context-press") return "contextPress";
  if (type === "key") return "keyboard";
  if (type === "text-input") return "textInput";
  if (type === "rich-text-input") return "richTextInput";
  if (type === "rich-text-error") return "richTextError";
  if (type === "rich-text-paste") return "richTextPaste";
  if (type === "rich-text-selection") return "richTextSelection";
  if (type === "rich-text-link") return "richTextLink";
  if (type === "rich-text-context-menu") return "richTextContextMenu";
  if (type === "rich-text-embed") return "richTextEmbed";
  if (type === "rich-text-embed-geometry") return "richTextEmbedGeometry";
  if (type === "rich-text-url-policy") return "richTextUrlPolicy";
  if (type === "rich-text-history") return "richTextHistory";
  if (type === "code-editor-hover-position") return "codeEditorHoverPosition";
  if (type === "code-editor-chrome") return "codeEditorChrome";
  if (type === "code-editor-change") return "codeEditorChange";
  if (type === "code-editor-selection") return "codeEditorSelection";
  if (type === "code-editor-focus") return "codeEditorFocus";
  if (type === "code-editor-breakpoint") return "codeEditorBreakpoint";
  if (type === "code-editor-breakpoints-moved") return "codeEditorBreakpointsMoved";
  if (type === "code-editor-hover") return "codeEditorHover";
  if (type === "code-editor-data-tip-link") return "codeEditorDataTipLink";
  if (type === "code-editor-completion") return "codeEditorCompletion";
  if (type === "code-editor-code-action") return "codeEditorCodeAction";
  if (type === "code-editor-test-mark") return "codeEditorTestMark";
  if (type === "code-editor-submit") return "codeEditorSubmit";
  if (type === "code-editor-history") return "codeEditorHistory";
  if (type === "web-view-navigation") return "webViewNavigation";
  if (type === "web-view-load") return "webViewLoad";
  if (type === "web-view-message") return "webViewMessage";
  if (type === "image-load") return "imageLoad";
  if (type === "image-error") return "imageError";
  if (type === "file-drop" || type === "file-drop-over" || type === "file-drop-leave")
    return "fileDropTarget";
  if (
    type === "file-drag-prepare" ||
    type === "file-drag-start" ||
    type === "file-drag-end" ||
    type === "file-drag-refused"
  )
    return "fileDragSource";
  if (type === "word") return "word";
  if (type === "terminal-data") return "terminalData";
  if (type === "terminal-resize") return "terminalResize";
  if (type === "terminal-ready") return "terminalReady";
  if (type === "terminal-error") return "terminalError";
  if (type === "terminal-title") return "terminalTitle";
  if (type === "terminal-bell") return "terminalBell";
  if (type === "terminal-cwd") return "terminalCwd";
  if (type === "terminal-clipboard") return "terminalClipboard";
  if (type === "terminal-notification") return "terminalNotification";
  if (type === "terminal-link") return "terminalLink";
  if (type === "terminal-marks") return "terminalMarks";
  if (type === "terminal-viewport") return "terminalViewport";
  if (type === "terminal-search") return "terminalSearch";
  if (type === "terminal-key") return "terminalKey";
  if (type === "vector-canvas-pointer") return "vectorCanvasPointer";
  if (type === "vector-canvas-double-click") return "vectorCanvasDoubleClick";
  if (type === "media-loaded") return "mediaLoaded";
  if (type === "media-time") return "mediaTime";
  if (type === "media-playing") return "mediaPlaying";
  if (type === "media-play-result") return "mediaPlayResult";
  if (type === "pdf-page-highlight") return "pdfPageHighlight";
  if (type === "file-drop-error") return "fileDropTarget";
  if (type === "canvas-pointer-lock") return "canvasPointerLock";
  if (type === "canvas-worker-frame") return "canvasWorkerFrame";
  return type;
}

/**
 * What a node asks of the root it is attached to. `MountedRoot` (below) is the
 * root under a real renderer: focus, input routing and the control
 * controllers live there. A `RemoteRoot` (sdk/gui/internal/remote-root.ts)
 * implements the same surface for a tree whose program runs in a worker:
 * it posts the patches to the main thread's shadow of the tree and answers
 * reads from a mirror, and owns no input state (#1973).
 */
export interface WidgetRoot {
  /** The node mounted as this root, when the root owns a local renderer mount. */
  readonly node?: WidgetNode;
  readonly environment?: UiEnvironment | undefined;
  /** What the root's host supplies (windows, files, widget state…): an
   *  environment root's are its environment's; a worker's `RemoteRoot` is
   *  given its own. Undefined: a root with no host (a bare renderer mount). */
  readonly hostServices?: UiHostServices | undefined;
  /** Record `node` in the root's id index (#2000): lookups never walk the tree. */
  indexNode(node: WidgetNode): void;
  /** Drop `node` from the id index if it is the indexed node for its id. */
  unindexNode(node: WidgetNode): void;
  /** Drop `node` and its descendants from the id index. */
  unindexSubtree(node: WidgetNode): void;
  /** Refresh check order after a sibling list is reordered in one pass. */
  noteChildOrder(parent: WidgetNode): void;
  readonly renderer: { readonly nativeWebContent?: boolean };
  queue(patch: RenderPatch): void;
  queueChildren(parent: WidgetNode): void;
  flush(): void;
  /** How many batches the renderer has been given. A node out of the tree
   *  while one is applied is gone from the renderer, and what the renderer
   *  held for it (a canvas's surface) with it. */
  readonly batches: number;
  command(command: RenderCommand): RenderResult;
  whenReady(id: WidgetId): Promise<void>;
  editing(id: WidgetId, request: EditingRequest): EditingPresentation;
  /** Mark an explicit user-style text edit before its eventual Enter/blur commit. */
  textUserEdit(id: WidgetId): void;
  /** A programmatic text value supersedes the draft's restore point. */
  textProgramValue(id: WidgetId, value: string): void;
  selectInputLead(selected: boolean, fallback?: WidgetRoot): void;
  keyRoute(): RootKeyRoute | null;
  noteWindowPressActivation(pointerId: number, activated: boolean): void;
  /** Give up the keyboard focus a widget of this root holds: its window is
   *  no longer where the keys go. The root gives it back when it next leads
   *  (`selectInputLead(true)`) and nothing else in it took the focus. */
  releaseInputFocus(): void;
  pressAccessKey(key: string): boolean;
  pressWindowAction(action: "default" | "cancel"): boolean;
  /** True when cancellation can run a focus or editor callback. */
  cancelInput(node: WidgetNode, options?: { preserveLegacyFocus?: boolean }): boolean;
  /** Lets go of a keyboard focus whose widget is gone, with no event for it. */
  releaseDisposedFocus(): void;
  admitSubtrees(nodes: readonly WidgetNode[]): void;
  hasSnapshotAdmission(): boolean;
  updateCheckState(node: WidgetNode, patch: StatePatch): boolean;
  updateSliderState(node: WidgetNode, patch: StatePatch): boolean;
  updateCheckMembership(): void;
  updateSliderMembership(): void;
  checkEligibilityChanged(node: WidgetNode, patch: StatePatch): void;
  windowFrameState(id: WidgetId): Readonly<WindowFrameProjectionState>;
  windowFrameStateRevision(id: WidgetId): number;
  reviseWindowFrameState(
    id: WidgetId,
    patch: Partial<WindowFrameProjectionState>,
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition;
  captureWindowFrameState(id: WidgetId): MountedWindowStateTransition;
  /** A text widget's editing session as the Edit commands see it, or null
   *  when its renderer edits it natively (`WidgetNode.textEditState`). */
  textEditState(node: WidgetNode): TextEditState | null;
  /** Host input that did not arrive from this root's renderer. */
  dispatchHostEvent?(event: WidgetEvent): WidgetEventResponse;
}

/** A widget state area a patch names. */
export type { PatchArea };

/**
 * The root of every widget: a node of the retained tree the renderer draws.
 * Its own members are the renderer's; a script uses its subclasses'.
 */
export class WidgetNode {
  static {
    installWidgetKernelAccess(
      (node) =>
        (node.#kernel ??= {
          onKeyEvent: (handler, phase) => node.onKeyEvent(handler, phase),
          onFocusEvent: (handler, phase) => node.onFocusEvent(handler, phase),
          onPointerEvent: (handler, phase) => node.onPointerEvent(handler, phase),
          onWheelEvent: (handler, phase) => node.onWheelEvent(handler, phase),
          onScrollEvent: (handler, phase) => node.onScrollEvent(handler, phase),
          onWindowFrameEvent: (handler, phase) => node.onWindowFrameEvent(handler, phase),
          onPressEvent: (handler, phase) => node.onPressEvent(handler, phase),
          onOutsidePressEvent: (handler, phase) => node.onOutsidePressEvent(handler, phase),
          onContextPressEvent: (handler, phase) => node.onContextPressEvent(handler, phase),
          onEvent: (type, handler, phase, options) => node.onEvent(type, handler, phase, options),
          get state() {
            return node.state;
          },
          get environment() {
            return node.environment;
          },
          requireEnvironment: () => node.requireEnvironment(),
          get hostServices() {
            return node.hostServices;
          },
          whenHostServices: (fn, absent) => {
            node.whenHostServices(fn, absent);
          },
          snapshot: () => node.snapshot(),
          layout: (changes) => node.layout(changes),
          sizing: (value) => node.sizing(value),
          get sizingValue() {
            return node.sizingValue;
          },
          paint: (changes) => node.paint(changes),
          get ownStates() {
            return node.ownPaintStates();
          },
          get stateOverrides() {
            return node.paintStateOverrides();
          },
          setStateOverrides: (states) => node.setStateOverrides(states),
          content: (changes) => node.content(changes),
          control: (changes) => node.control(changes),
          semantics: (changes) => node.semantics(changes),
          interactions: (changes) => node.interactions(changes),
          fileDragSource: (source) => node.fileDragSource(source),
          fileDropTarget: (target) => node.fileDropTarget(target),
          updateControlFromRenderer: (changes) => {
            node.updateControlFromRenderer(changes);
          },
          dispatchEvent: (event) => {
            if (node._root?.dispatchHostEvent) return node._root.dispatchHostEvent(event);
            // A headless host may own a detached Window. It still has one
            // kernel node, so preserve capture/bubble and response merging.
            const capture = node._dispatch(event, "capture");
            return stopsPropagation(capture)
              ? capture
              : strongerEventResponse(capture, node._dispatch(event, "bubble"));
          },
          beginContentGeneration: () => node.beginContentGeneration(),
          setInputRouteLead: (selected, fallback) => node.setInputRouteLead(selected, fallback),
          noteWindowPressActivation: (pointerId, activated) => {
            node.noteWindowPressActivation(pointerId, activated);
          },
          releaseInputRouteFocus: () => node.releaseInputRouteFocus(),
          whenReady: () => node.whenReady(),
          printTask: (options) => node.#print(options ?? {}),
          mount: (renderer, target, environment, options) =>
            node.mount(renderer, target, environment, options),
        }),
    );
  }

  #kernel: WidgetKernel | null = null;
  /** The widget's id: unique on the page, and what events name it by (`targets`, `e.id`). */
  readonly id = widgetId();
  /** The widgets inside this one, in order. */
  readonly childNodes: WidgetNode[] = [];
  protected readonly state = emptyState();
  /** The widget this one is inside, or null. */
  parent: WidgetNode | null = null;
  _root: WidgetRoot | null = null;
  _detachedRoot: WidgetRoot | null = null;
  _hosted = false;
  _lifecycle: WidgetLifecycle = "detached";
  _attachmentGeneration = 0;
  /** `whenHostServices` hooks waiting for this node's first host. */
  _environmentHooks: Array<(services: UiHostServices) => void> | null = null;
  /** The `absent` reports of those hooks, for a root that has no host. */
  _absentHooks: Array<() => void> | null = null;
  #cleanups: Dispose[] = [];
  #generations: ContentGeneration[] = [];
  #mountedActions: Array<() => void> = [];
  #cancelMountedActions: Dispose | null = null;
  #fileDragSource: FileDragSource | null = null;
  /** While `replaceChildren` runs: its child-list and membership updates,
   *  done once at the end instead of once per insert and removal. */
  #childBatch: { queued: boolean; membership: boolean; admitted: Set<WidgetNode> } | null = null;
  #fileDropTarget: FileDropTarget | null = null;
  /** The widget's own state styles and the looks laid over them; `paint.states`
   *  is their composition (internal/state-layers.ts). */
  #ownStates: NamedPaintStates | undefined = undefined;
  #stateOverrides: NamedPaintStates = {};
  #fileDropRevision = 0;
  #fileDragExport: FileDragSnapshot | FileDragRefusal | null = null;
  #fileDragPaths: readonly string[] = [];
  #fileDragFailure: { error: unknown } | null = null;
  #fileDragPrepared = false;
  #fileDragPreparing = false;
  #fileDragGeneration = 0;
  #fileDragRevision = 0;
  #fileDragOwner: FileDragSource | null = null;
  /** Per-axis sizing (sizing.ts): resolved against the container whenever
   *  either changes, so it survives a re-parent or a direction change. */
  #sizing: WidgetSizing | null = null;
  /** Anchoring (anchoring.ts): lowered to offsets against the frame, again
   *  whenever the sizing or the frame (a re-parent) changes. */
  #anchoring: AnchoredPlacement | null = null;
  #handlers = new Map<WidgetEvent["type"], { capture: HandlerEntry[]; bubble: HandlerEntry[] }>();
  /** Interactions `#on` declared, so removing their last handler can take
   *  them back (one the widget declared itself stays). */
  #declaredInteractions = new Set<keyof InteractionState>();
  /** Whether `#on("drag")` set `dragBlock` (rather than the widget itself). */
  #declaredDragBlock = false;
  /** Whether the program it belongs to may use the network
   *  (internal/web-access.ts); null where nobody has to be asked. */
  #webAccess: WebAccess | null = currentWebAccess();
  #webAnswer: Dispose | null = null;

  protected constructor(readonly kind: WidgetKind) {
    if (ownsPointer(kind)) merge<InteractionState>(this.state.interactions, { dragBlock: true });
  }

  /** Services of the current mounted owner; detached widgets have no ambient host. */
  protected get environment(): UiEnvironment | null {
    return this._root?.environment ?? null;
  }

  /** Whether the mounted renderer shows web pages itself (see
   *  `WidgetRenderer.nativeWebContent`); false while detached. */
  protected rendererShowsWebContent(): boolean {
    return this._root?.renderer.nativeWebContent === true;
  }

  protected requireEnvironment(): UiEnvironment {
    const environment = this.environment;
    if (!environment) throw new Error("widget has no owning UI environment");
    return environment;
  }

  /** The services of the root this widget is in now (its environment's, or
   *  a worker root's own); null while detached or under a root with no host.
   *  Resolve it when a use-time action happens (writing state, floating a
   *  panel); never keep it. */
  protected get hostServices(): UiHostServices | null {
    if (this._root) return this._root.hostServices ?? null;
    // Inside a root mount's hooks, before the subtree is attached.
    const subtree = draining;
    return subtree?.node.contains(this) ? subtree.services : null;
  }

  /**
   * A one-shot initial resolve: run `fn` once, with the host services of the
   * first root this widget joins that has them — now if it is in one, else
   * when it is mounted as a root in an environment, inserted into a tree that
   * has a host, or attached under a worker's `RemoteRoot`. It runs before the
   * widget's state is first drawn there, so what it sets (a restored width)
   * shows from the first frame. It never runs again, even if the widget
   * moves to another root.
   *
   * On a root mount it runs before the widget is attached; `this.hostServices`
   * already answers the services it is joining there, so a use-time read
   * the hook triggers (an effect it sets off) sees them too.
   *
   * Use-time actions (floating a panel, presenting a window, writing state)
   * are not for this hook: resolve `this.hostServices` when they happen, and
   * skip them when there is none.
   *
   * A widget under a root with no host never runs it, and calls `absent`
   * (once per root it joins without one) so it can report the service
   * unavailable as it would on a host that lacks it; a disposed one drops
   * it. A hook that throws is logged (`console.error`, and `[gui-host]`
   * under `localStorage["yore.gui.hostDebug"]="1"`) and the rest still run.
   */
  protected whenHostServices(fn: (services: UiHostServices) => void, absent?: () => void): void {
    if (this.lifecycle === "disposed") return;
    const services = this.hostServices;
    if (services) {
      runEnvironmentHook(this, fn, services);
      return;
    }
    (this._environmentHooks ??= []).push(fn);
    if (!absent) return;
    // Already on a root that has no host: report it now (rule 3: an unbound
    // host seam says so, it never waits silently or reaches for another).
    if (this._root) {
      flagLog(HOST_DEBUG, "gui-host", "no host services", this.kind, this.id);
      untrack(absent);
    } else (this._absentHooks ??= []).push(absent);
  }

  /** Where the widget is in its life: "detached" (not shown yet), "mounted" (on screen) or "disposed". */
  get lifecycle(): WidgetLifecycle {
    return this._lifecycle;
  }

  /** This node's last snapshot, while nothing in its subtree has changed
   *  since: no state, no child list. A children patch re-sends every child
   *  its parent keeps; an unchanged one is sent as the same object, which a
   *  renderer may recognize instead of comparing the subtree again (a
   *  windowed grid keeps hundreds of tiles each time a row turns over).
   *  Null here means null on every ancestor (`#staleSnapshot`). */
  #snapshot: RenderSnapshot | null = null;

  /** Something a snapshot of this node holds changed: its own state or its
   *  child list. Every ancestor's snapshot holds it too. */
  #staleSnapshot(): void {
    if (!this.#snapshot) return;
    this.#snapshot = null;
    for (let node = this.parent; node !== null && node.#snapshot; node = node.parent)
      node.#snapshot = null;
  }

  protected snapshot(): RenderSnapshot {
    return (this.#snapshot ??= {
      id: this.id,
      kind: this.kind,
      state: {
        layout: { ...this.state.layout },
        paint: { ...this.#paintBeforeWebAccess(this.state.paint) },
        content: { ...this.beforeWebAccess(this.state.content) },
        control: { ...this.state.control },
        semantics: this.#tooltipSemantics(),
        interactions: { ...this.state.interactions },
      },
      children: this.childNodes.map((child) => child.snapshot()),
    });
  }

  /** Content changes as they are shown: without what is on the web while the
   *  program may not use the network. It is asked about, and what was held is
   *  shown when it may (`webAccessAnswered`). */
  protected beforeWebAccess(changes: Partial<ContentState>): Partial<ContentState> {
    const access = this.#webAccess;
    if (!access || access.granted) return changes;
    const held = heldContent(access, this.state.content, changes);
    if (held.changes !== changes) this.#awaitWebAccess(access, held.waits);
    return held.changes;
  }

  #paintBeforeWebAccess(changes: Partial<PaintState>): Partial<PaintState> {
    const access = this.#webAccess;
    if (!access || access.granted) return changes;
    const held = heldPaint(changes);
    if (held.changes !== changes) this.#awaitWebAccess(access, held.waits);
    return held.changes;
  }

  #awaitWebAccess(access: WebAccess, ask: boolean): void {
    this.#webAnswer ??= access.onAnswer(() => {
      this.webAccessAnswered();
    });
    if (ask) void access.check().catch(() => {});
    else access.look();
  }

  /** The user answered about the program this widget held something for. */
  protected webAccessAnswered(): void {
    if (this.#webAccess?.granted) {
      this.#webAnswer?.();
      this.#webAnswer = null;
    }
    this.#staleSnapshot();
    const { content, paint } = this.state;
    const shown: Partial<ContentState> = {};
    for (const key of WEB_CONTENT) if (content[key] !== undefined) copyField(shown, content, key);
    const look: Partial<PaintState> = {};
    for (const key of WEB_PAINT) if (paint[key] !== undefined) copyField(look, paint, key);
    const root = this._root;
    if (!root) return;
    root.queue({ type: "content", id: this.id, changes: this.beforeWebAccess(shown) });
    root.queue({ type: "paint", id: this.id, changes: this.#paintBeforeWebAccess(look) });
  }

  /** Whether the program this widget belongs to may use the network now; when it
   *  has to be asked about, `then` runs once it may. For what a widget loads
   *  without its renderer. */
  protected webAccessAllows(then: () => void): boolean {
    return this.#webAccess?.allows(then) ?? true;
  }

  /** A widget put in a program's is that program's, unless it is another's. */
  #joinWebAccess(access: WebAccess): void {
    if (this.#webAccess) return;
    this.#webAccess = access;
    this.#staleSnapshot();
    for (const child of this.childNodes) child.#joinWebAccess(access);
  }

  // Tooltip text remains accessible even before its floating surface opens.
  // Keep authored semantics separate so changing a hint never overwrites an
  // explicit name, and adding a caption restores the name from content.
  #hasCaption(): boolean {
    return (
      Boolean(this.state.content.text?.trim()) ||
      this.childNodes.some(
        (child) =>
          !child.state.layout.hidden &&
          !child.state.semantics.hidden &&
          !child.state.semantics.inert &&
          child.state.paint.visibility !== "hidden" &&
          (Boolean(child.state.semantics.label) || child.#hasCaption()),
      )
    );
  }

  #tooltipSemantics(): SemanticsState {
    const semantics = this.state.semantics;
    const tooltip = this.state.content.tooltip;
    if (!tooltip) return { ...semantics };
    return {
      ...semantics,
      label: semantics.label ?? (this.#hasCaption() ? undefined : tooltip),
      description: semantics.description ?? tooltip,
    };
  }

  #queueTooltipSemantics(clearOwn = false): void {
    const queue = (node: WidgetNode, clear = false): void => {
      if (!node.state.content.tooltip && !clear) return;
      const { label, description } = node.#tooltipSemantics();
      node._root?.queue({ type: "semantics", id: node.id, changes: { label, description } });
    };
    queue(this, clearOwn);
    for (let node = this.parent; node; node = node.parent) queue(node);
  }

  protected layout(changes: Partial<LayoutState>): this {
    validateGridAutoFillLayout(changes);
    this.#update({ type: "layout", changes });
    if ("hidden" in changes) this.#queueTooltipSemantics();
    // What this box is to its children (a row, a column, positioned) and
    // to itself (positioned or in flow) decides what their sizing means.
    if ("position" in changes || "overflowX" in changes || "overflowY" in changes)
      this.#resolveSizing();
    if ("mode" in changes || "align" in changes)
      for (const child of this.childNodes) child.#resolveSizing();
    return this;
  }

  /** Set one axis's sizing (or both); `undefined` leaves an axis as it is. */
  protected sizing(value: WidgetSizing): this {
    this.#sizing = { ...this.#sizing, ...value };
    this.#resolveSizing();
    // A child that Fills an axis this box now Hugs Hugs too, and whether a
    // child's size comes from outside (its children's `containerSized`)
    // follows this box's sizing.
    for (const child of this.childNodes) {
      child.#resolveSizing();
      for (const grandchild of child.childNodes) grandchild.#resolveSizing();
    }
    return this;
  }

  /** The sizing last set, per axis (null: never set). */
  protected get sizingValue(): WidgetSizing | null {
    return this.#sizing;
  }

  #resolveSizing(): void {
    if (this.lifecycle === "disposed") return;
    if (this.#sizing)
      this.#update({ type: "layout", changes: resolveSizing(this.#sizing, this.#sizingContext()) });
    this.#resolveAnchoring();
  }

  /** Place the widget by anchoring (null: stop; the offsets it has stay). */
  protected anchoring(value: AnchoredPlacement | null): this {
    const was = this.#anchoring;
    this.#anchoring = value;
    // Offsets from the middle are the anchoring's own: they would win over
    // the `left`/`top` the caller gives next.
    if (!value && was)
      this.#update({ type: "layout", changes: { centerLeft: undefined, centerTop: undefined } });
    this.#resolveAnchoring();
    return this;
  }

  /** The anchoring last set (null: none). */
  protected get anchoringValue(): AnchoredPlacement | null {
    return this.#anchoring;
  }

  #resolveAnchoring(): void {
    const placement = this.#anchoring;
    if (!placement || this.lifecycle === "disposed") return;
    const layout = resolveAnchoring(
      placement,
      { x: this.#anchorFit("x").fill, y: this.#anchorFit("y").fill },
      this.parent ? this.parent.#borders() : { top: 0, right: 0, bottom: 0, left: 0 },
    );
    this.#update({ type: "layout", changes: layout });
  }

  /** This box's own border widths: its anchored children's offsets are
   *  measured from inside them (the padding box, as in the layout). */
  #borders(): { top: number; right: number; bottom: number; left: number } {
    const paint = this.state.paint;
    const width = (side: BorderState | undefined) => side?.width ?? paint.border?.width ?? 0;
    return {
      top: width(paint.borderTop),
      right: width(paint.borderRight),
      bottom: width(paint.borderBottom),
      left: width(paint.borderLeft),
    };
  }

  /** Whether an anchored axis stretches (its sizing is Fill), and its bounds. */
  #anchorFit(axis: AnchorAxis): AxisFit {
    const sizing = this.#sizing?.[axis === "x" ? "width" : "height"];
    if (sizing?.mode !== "fill") return { fill: false };
    return {
      fill: true,
      ...(sizing.min !== undefined ? { min: sizing.min } : {}),
      ...(sizing.max !== undefined ? { max: sizing.max } : {}),
    };
  }

  /** This box's outer size as its anchored children see it now: its own
   *  anchoring's projected size, a fixed size it was given, else what the
   *  layout last made it; null when none is known (not laid out yet). */
  #frameSize(axis: AnchorAxis): number | null {
    const key = axis === "x" ? "width" : "height";
    const own = this.anchoredBox();
    if (own) return own[key];
    const sizing = this.#sizing?.[key];
    if (sizing?.mode === "fixed") return sizing.size;
    const declared = this.state.layout[key];
    if (declared?.unit === "px") return declared.value;
    return this.#laidOutSize(key);
  }

  /** What the layout last made this widget along `key` (null: nothing yet,
   *  or a renderer that does not measure). */
  #laidOutSize(key: "width" | "height"): number | null {
    if (this.lifecycle !== "mounted" || !this._root) return null;
    try {
      const measured = this.measureLayout()[key];
      return measured > 0 ? measured : null;
    } catch {
      return null;
    }
  }

  /** Where an anchored widget is in its frame now (null: not anchored): its
   *  placement projected onto the frame's current size — the same rule the
   *  layout realizes — at its own size on an axis that does not stretch. */
  protected anchoredBox(): { x: number; y: number; width: number; height: number } | null {
    const placement = this.#anchoring;
    if (!placement) return null;
    const axisNow = (axis: AnchorAxis) => {
      const value = placementAxis(placement, axis);
      const fit = this.#anchorFit(axis);
      // A start edge stays put whatever the frame does.
      const now =
        !fit.fill && value.anchor === "start"
          ? value.frame
          : ((this.parent ? this.parent.#frameSize(axis) : null) ?? value.frame);
      if (fit.fill) return projectAxis(value, fit, now);
      const key = axis === "x" ? "width" : "height";
      const sizing = this.#sizing?.[key];
      const size = sizing?.mode === "fixed" ? sizing.size : (this.#laidOutSize(key) ?? value.size);
      return projectAxis(value, fit, now, size);
    };
    const x = axisNow("x");
    const y = axisNow("y");
    return { x: x.start, y: y.start, width: x.size, height: y.size };
  }

  /** The outer size of the frame an anchored widget is in, along `axis`,
   *  now (the placement's own when nothing better is known). */
  protected anchorFrameNow(axis: AnchorAxis): number {
    const stored = this.#anchoring ? placementAxis(this.#anchoring, axis).frame : 0;
    return (this.parent ? this.parent.#frameSize(axis) : null) ?? stored;
  }

  /** Whether Fill keeps no floor at the widget's content minimum, as for a
   *  box that scrolls: its content fits itself to whatever room it is given
   *  (a web page scrolls inside it, a document reflows). */
  protected fillsWithoutContentFloor(_axis: "width" | "height"): boolean {
    return false;
  }

  #sizingContext(): SizingContext {
    const { position: own, overflowX, overflowY } = this.state.layout;
    const shrinksX =
      this.fillsWithoutContentFloor("width") ||
      overflowX === "auto" ||
      overflowX === "scroll" ||
      this.state.paint.typography?.ellipsis === true;
    const shrinksY =
      this.fillsWithoutContentFloor("height") || overflowY === "auto" || overflowY === "scroll";
    const scrolls = shrinksX || shrinksY ? { shrinks: { width: shrinksX, height: shrinksY } } : {};
    if (own === "absolute" || own === "fixed") return { container: "absolute", ...scrolls };
    const parent = this.parent;
    if (!parent) return { container: "block", ...scrolls };
    const { mode, align } = parent.state.layout;
    const sized = parent.#sizedFromOutside();
    return {
      ...scrolls,
      container: mode === "row" || mode === "column" || mode === "grid" ? mode : "block",
      ...(align !== undefined ? { align } : {}),
      ...(parent.#sizing ? { containerSizing: parent.#sizing } : {}),
      ...(sized ? { containerSized: sized } : {}),
    };
  }

  /** The axes on which this box's size comes from outside it: its sizing
   *  is Fixed, or Fill while its own container does not Hug that axis
   *  (`SizingContext.containerSized`). Null when it has no sizing. */
  #sizedFromOutside(): { width: boolean; height: boolean } | null {
    const own = this.#sizing;
    if (!own) return null;
    const outer = this.parent ? this.parent.#sizing : null;
    const sized = (axis: "width" | "height"): boolean => {
      const value = own[axis];
      if (!value) return false;
      const context: SizingContext = {
        container: "block",
        ...(outer ? { containerSizing: outer } : {}),
      };
      return effectiveMode(value, axis, context) !== "hug";
    };
    return { width: sized("width"), height: sized("height") };
  }

  /**
   * Patches the widget's paint. A `states` here is the widget's OWN state
   * styles (its face's hover wash, its focus ring): what is painted is them
   * with the state overrides (`setStateOverrides`) laid over them, so the
   * widget restyling itself never wipes a caller's looks.
   */
  protected paint(changes: Partial<PaintState>): this {
    if ("states" in changes) {
      this.#ownStates = changes.states;
      changes = { ...changes, states: composeStateLayers(changes.states, this.#stateOverrides) };
    }
    const ellipsis = this.state.paint.typography?.ellipsis === true;
    this.#update({ type: "paint", changes });
    if ("visibility" in changes) this.#queueTooltipSemantics();
    // Text cut with an ellipsis may be narrower than it: its sizing says so.
    if ((this.state.paint.typography?.ellipsis === true) !== ellipsis) this.#resolveSizing();
    // Anchored children's offsets are measured from inside the borders.
    if (
      "border" in changes ||
      "borderTop" in changes ||
      "borderRight" in changes ||
      "borderBottom" in changes ||
      "borderLeft" in changes
    )
      for (const child of this.childNodes) child.#resolveAnchoring();
    return this;
  }

  /** The widget's own state styles, as `paint({ states })` last wrote them
   *  (`state.paint.states` is them with the overrides over them). */
  protected ownPaintStates(): NamedPaintStates {
    return this.#ownStates ?? {};
  }

  /** The looks laid over the widget's own state styles. */
  protected paintStateOverrides(): NamedPaintStates {
    return this.#stateOverrides;
  }

  /** Replaces the looks laid over the widget's own state styles: per state,
   *  what a look sets wins over the widget's own (internal/state-layers.ts);
   *  a state left out shows the widget's own. */
  protected setStateOverrides(states: NamedPaintStates): this {
    this.#stateOverrides = states;
    return this.#update({
      type: "paint",
      changes: { states: composeStateLayers(this.#ownStates, states) },
    });
  }

  protected content(changes: Partial<ContentState>): this {
    // Plain text replaces styled text: its ranges index the old text.
    if ("text" in changes && !("styledText" in changes) && this.state.content.styledText)
      changes = { ...changes, styledText: undefined };
    this.#update({ type: "content", changes });
    if ("tooltip" in changes || "text" in changes)
      this.#queueTooltipSemantics("tooltip" in changes);
    return this;
  }

  protected control(changes: Partial<ControlState>): this {
    return this.#update({ type: "control", changes });
  }

  protected semantics(changes: Partial<SemanticsState>): this {
    this.#update({ type: "semantics", changes });
    if ("label" in changes || "description" in changes || "hidden" in changes || "inert" in changes)
      this.#queueTooltipSemantics();
    return this;
  }

  protected interactions(changes: Partial<InteractionState>): this {
    return this.#update({ type: "interactions", changes });
  }

  protected onPressEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("press", handler, phase);
  }

  protected onOutsidePressEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "outside-press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("outside-press", handler, phase);
  }

  protected onContextPressEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "context-press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("context-press", handler, phase);
  }

  protected onInputEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "input" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("input", handler, phase);
  }

  protected onChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("change", handler, phase);
  }

  protected onKeyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "key" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("key", handler, phase);
  }

  protected onTextInputEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "text-input" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("text-input", handler, phase);
  }

  protected onFocusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "focus" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("focus", handler, phase);
  }

  protected onWindowFrameEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "window-frame" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("window-frame", handler, phase);
  }

  protected onLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("link", handler, phase);
  }

  protected onImageLoadEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "image-load" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("image-load", handler, phase);
  }

  protected onImageErrorEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "image-error" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("image-error", handler, phase);
  }

  protected onWordEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "word" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("word", handler, phase);
  }

  protected onRichTextInputEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-input" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-input", handler, phase);
  }

  protected onRichTextErrorEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-error" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-error", handler, phase);
  }

  protected onRichTextPasteEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-paste" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-paste", handler, phase);
  }

  protected onRichTextSelectionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-selection" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-selection", handler, phase);
  }

  protected onRichTextLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-link", handler, phase);
  }

  protected onRichTextContextMenuEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-context-menu" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-context-menu", handler, phase);
  }

  protected onRichTextEmbedEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-embed" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed", handler, phase);
  }

  protected onRichTextEmbedGeometryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-embed-geometry" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed-geometry", handler, phase);
  }

  protected onRichTextUrlPolicyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-url-policy" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-url-policy", handler, phase);
  }

  protected onRichTextHistoryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-history" }>>,
  ): this {
    return this.#on("rich-text-history", handler, "bubble");
  }

  protected onCodeEditorHoverPositionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-hover-position" }>>,
  ): this {
    return this.#on("code-editor-hover-position", handler, "bubble");
  }

  protected onCodeEditorChromeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-chrome" }>>,
  ): this {
    return this.#on("code-editor-chrome", handler, "bubble");
  }

  protected applyEditing(request: EditingRequest): EditingPresentation {
    if (!this._root) throw new Error("widget is not mounted");
    const view = this._root.editing(this.id, request);
    this._root.queue({ type: "content", id: this.id, changes: {} });
    return view;
  }

  /** The standard Edit commands' view of this text widget's editing session
   *  (its selection and undo state), or null when it is not mounted or its
   *  renderer edits it natively (a DOM text field). A reactive read: it
   *  follows the session's edits. `applyEditing` performs on that session. */
  protected textEditState(): TextEditState | null {
    return this._root?.textEditState(this) ?? null;
  }

  protected onCodeEditorChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-change", handler, phase);
  }

  protected onCodeEditorSelectionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-selection" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-selection", handler, phase);
  }

  protected onCodeEditorFocusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-focus" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-focus", handler, phase);
  }

  protected onCodeEditorBreakpointEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-breakpoint" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-breakpoint", handler, phase);
  }

  protected onCodeEditorBreakpointsMovedEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-breakpoints-moved" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-breakpoints-moved", handler, phase);
  }

  protected onCodeEditorHoverEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-hover" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-hover", handler, phase);
  }

  protected onCodeEditorDataTipLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-data-tip-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-data-tip-link", handler, phase);
  }

  protected onCodeEditorSubmitEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-submit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-submit", handler, phase);
  }

  protected onCodeEditorHistoryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-history" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-history", handler, phase);
  }

  protected onCodeEditorCompletionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-completion" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-completion", handler, phase);
  }

  protected onCodeEditorCodeActionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-code-action" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-code-action", handler, phase);
  }

  protected onCodeEditorTestMarkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-test-mark" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-test-mark", handler, phase);
  }

  protected onWebViewNavigationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-navigation" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-navigation", handler, phase);
  }

  protected onWebViewLoadEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-load" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-load", handler, phase);
  }

  protected onWebViewMessageEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-message" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-message", handler, phase);
  }

  protected onTerminalDataEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-data" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-data", handler, phase);
  }

  protected onTerminalResizeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-resize" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-resize", handler, phase);
  }

  protected onTerminalReadyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-ready" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-ready", handler, phase);
  }

  protected onTerminalErrorEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-error" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-error", handler, phase);
  }

  protected onTerminalTitleEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-title" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-title", handler, phase);
  }

  protected onTerminalBellEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-bell" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-bell", handler, phase);
  }

  protected onTerminalCwdEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-cwd" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-cwd", handler, phase);
  }

  protected onTerminalClipboardEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-clipboard" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-clipboard", handler, phase);
  }

  protected onTerminalNotificationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-notification" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-notification", handler, phase);
  }

  protected onTerminalLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-link", handler, phase);
  }

  protected onTerminalMarksEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-marks" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-marks", handler, phase);
  }

  protected onTerminalViewportEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-viewport" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-viewport", handler, phase);
  }

  protected onTerminalSearchEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-search" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-search", handler, phase);
  }

  protected onTerminalKeyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-key" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-key", handler, phase);
  }

  protected onMediaLoadedEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-loaded" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-loaded", handler, phase);
  }

  protected onMediaTimeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-time" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-time", handler, phase);
  }

  protected onMediaPlayingEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-playing" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-playing", handler, phase);
  }

  protected onMediaPlayResultEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-play-result" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-play-result", handler, phase);
  }

  protected onPdfPageHighlightEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "pdf-page-highlight" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("pdf-page-highlight", handler, phase);
  }

  protected onCanvasWorkerFrameEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "canvas-worker-frame" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("canvas-worker-frame", handler, phase);
  }

  protected onCanvasPointerLockEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "canvas-pointer-lock" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("canvas-pointer-lock", handler, phase);
  }

  protected onScrollEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "scroll" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("scroll", handler, phase);
  }

  protected onResizeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "resize" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("resize", handler, phase);
  }

  protected onVisibilityEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "visibility" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("visibility", handler, phase);
  }

  protected onPointerEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "pointer" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("pointer", handler, phase);
  }

  protected onWheelEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "wheel" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("wheel", handler, phase);
  }

  protected onDragEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "drag" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("drag", handler, phase);
  }

  protected onFileDropEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "file-drop" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("file-drop", handler, phase);
  }

  protected onVectorCanvasPointerEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "vector-canvas-pointer" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("vector-canvas-pointer", handler, phase);
  }

  protected onVectorCanvasDoubleClickEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "vector-canvas-double-click" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("vector-canvas-double-click", handler, phase);
  }

  protected fileDragSource(source: FileDragSource | null): this {
    if (!live(this)) return this;
    this.#fileDragSource = source;
    this.#fileDragOwner = null;
    this.#fileDragRevision++;
    this.#fileDragExport = null;
    this.#fileDragFailure = null;
    this.#fileDragPrepared = false;
    this.#fileDragPreparing = false;
    this.#fileDragGeneration++;
    return this.interactions({ fileDragSource: source ? true : undefined });
  }

  protected fileDropTarget(target: FileDropTarget | null): this {
    if (!live(this)) return this;
    this.#fileDropRevision++;
    this.#fileDropTarget = target;
    return this.interactions({
      fileDropTarget: target ? true : undefined,
      fileDropInto: target?.into,
      fileDropActive: undefined,
    });
  }

  /** Whether an accepted file drag is over this target: retained so every
   *  renderer shows the same highlight from one decision. */
  #setFileDropActive(active: boolean): void {
    if ((this.state.interactions.fileDropActive === true) === active) return;
    this.interactions({ fileDropActive: active ? true : undefined });
  }

  protected updateControlFromRenderer(changes: Partial<ControlState>): void {
    if (this.lifecycle === "disposed") {
      if (this._hosted) return;
      throw new Error(`widget ${String(this.id)} is disposed`);
    }
    this.#staleSnapshot();
    merge(this.state.control, changes);
  }

  /** Retain an already-committed domain observation without echoing a patch. */
  protected updateContentFromRenderer(changes: Partial<ContentState>): void {
    if (this.lifecycle === "disposed") {
      if (this._hosted) return;
      throw new Error(`widget ${String(this.id)} is disposed`);
    }
    this.#staleSnapshot();
    merge(this.state.content, changes);
  }

  /** Puts a widget inside this one, after its other children. */
  append(child: WidgetNode): this {
    return this.insert(child, this.childNodes.length);
  }

  /** Puts a widget inside this one at an index (0: first). */
  insert(child: WidgetNode, index: number): this {
    if (!live(this) || !live(child)) return this;
    if (child === this || child.contains(this)) throw new Error("widget cycle");
    // A child being disposed is temporarily parentless while it still carries
    // its old root. Only the root node itself owns a mount that cannot move.
    if (child.parent === null && child._root?.node === child)
      throw new Error("a mounted root cannot be moved into another tree; dispose its mount first");

    const oldParent = child.parent;
    const oldRoot = child._root ?? child._detachedRoot;
    const newRoot = this._root;
    const destinationAttachmentGeneration = this._attachmentGeneration;
    if (!this.#childBatch?.admitted.has(child) || (oldParent !== null && oldParent !== this))
      newRoot?.admitSubtrees([child]);
    if (oldParent && oldParent !== this) {
      const oldAttachmentGeneration = child._attachmentGeneration;
      // Temporary migration boundary: legacy native controls preserve focus and
      // selection across an identity-preserving same-root move. Migrated
      // Button/check input still retires, and attachment generation invalidates
      // this delivery.
      oldRoot?.cancelInput(child, { preserveLegacyFocus: oldRoot === newRoot });
      if (!live(this) || !live(child)) return this;
      if (child === this || child.contains(this)) throw new Error("widget cycle");
      if (
        this._root !== newRoot ||
        this._attachmentGeneration !== destinationAttachmentGeneration ||
        child.parent !== oldParent ||
        (child._root ?? child._detachedRoot) !== oldRoot ||
        child._attachmentGeneration !== oldAttachmentGeneration
      )
        return this;
      // Focus-loss callbacks may preserve this attachment while changing its
      // descendants. Re-admit the current subtree without undoing callback intent.
      newRoot?.admitSubtrees([child]);
    }
    if (oldParent) {
      const oldIndex = oldParent.childNodes.indexOf(child);
      oldParent.#staleSnapshot();
      if (oldIndex >= 0) oldParent.childNodes.splice(oldIndex, 1);
      // The old parent's membership reconciliation runs before setRoot below.
      // Retire this subtree from its index now when it crosses roots.
      if (oldRoot !== newRoot) oldRoot?.unindexSubtree(child);
      // A same-root move is not a membership boundary. Queue its old-parent
      // realization first, then reconcile checks after the destination has
      // completed the structural transfer below.
      oldParent.#queueChildren(oldRoot !== newRoot);
    }

    // A node arriving from another parent cannot already be in this list.
    // Avoid scanning a growing sibling list for every new child in a bulk
    // replacement (a restored Glyphs grid has thousands of them).
    const existing = oldParent === this ? this.childNodes.indexOf(child) : -1;
    this.#staleSnapshot();
    if (existing >= 0) this.childNodes.splice(existing, 1);
    const at = Math.max(0, Math.min(index, this.childNodes.length));
    if (at === this.childNodes.length) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    child.parent = this;
    if (this.#webAccess) child.#joinWebAccess(this.#webAccess);
    if (oldParent !== this) {
      child.#resolveSizing();
      // Whether the child is sized from outside depends on this box.
      if (child.#sizing) for (const grandchild of child.childNodes) grandchild.#resolveSizing();
    }

    if (oldParent !== this) bumpAttachmentGeneration(child);

    if (newRoot) {
      if (oldRoot && oldRoot !== newRoot) {
        oldRoot.queue({ type: "release", id: child.id, preserve: true });
      }
      const services = newRoot.hostServices;
      const pending: WidgetNode[] | undefined = services ? [] : undefined;
      setRoot(child, newRoot, pending);
      if (!services) reportHostAbsent(child);
      if (pending?.length) {
        // The patch that introduces the subtree goes first, even inside a
        // replaceChildren batch: a hook's state changes queue patches for
        // these nodes, and a retained scene (Skia's) refuses a patch for a
        // node it has not been given yet. The children snapshots are taken
        // at flush, so the hooks' state is in the subtree's first frame.
        newRoot.queueChildren(this);
        if (!services) throw new Error("Environment hooks require mounted host services");
        runEnvironmentHooks(pending, services);
      }
      setLifecycle(child, this.lifecycle === "mounted" ? "mounted" : "detached");
    } else {
      setDetachedRoot(child, oldRoot);
      setLifecycle(child, "detached");
    }
    this.#queueChildren();
    return this;
  }

  /**
   * Makes a list of widgets this one's children, in order; the others leave (they are not disposed).
   */
  replaceChildren(children: readonly WidgetNode[]): this {
    if (!live(this)) return this;
    const keep = new Set(children);
    if (keep.size !== children.length) throw new Error("duplicate widget child");
    // The list it already has: nothing moves, so nothing is queued or newly
    // admitted (a Tree re-rendering its rows for a selection change).
    if (
      children.length === this.childNodes.length &&
      children.every((child, index) => child === this.childNodes[index])
    )
      return this;
    const incoming = children.filter((child) => child.parent !== this);
    if (this._root?.hasSnapshotAdmission()) {
      let ancestors: Set<WidgetNode> | null = null;
      for (const child of children) {
        if (!live(child)) return this;
        if (child === this) throw new Error("widget cycle");
        if (child.parent !== this && child.childNodes.length > 0) {
          if (ancestors === null) {
            ancestors = new Set();
            for (let cur = this.parent; cur; cur = cur.parent) ancestors.add(cur);
          }
          if (ancestors.has(child)) throw new Error("widget cycle");
        }
      }
      // Reject the complete proposed list before removing any accepted child.
      // Children already attached here were admitted on their first attach.
      if (incoming.length) this._root.admitSubtrees(incoming);
    }
    // One child-list patch and one membership pass for the whole list: per
    // insert, each walked the window's tree, which made an N-row rebuild
    // (a code outline on every keystroke) quadratic.
    const outer = this.#childBatch;
    const batch = outer ?? { queued: false, membership: false, admitted: new Set<WidgetNode>() };
    for (const child of incoming) batch.admitted.add(child);
    this.#childBatch = batch;
    try {
      const removing = this.childNodes.filter((child) => !keep.has(child));
      if (removing.length === 1) {
        const only = removing[0];
        if (only) this.remove(only);
      } else if (removing.length > 1) {
        const removingSet = new Set(removing);
        for (const child of removing) {
          if (child.parent !== this) continue;
          if ((this._root ?? this._detachedRoot)?.cancelInput(child)) batch.admitted.clear();
        }
        // Focus-loss callbacks may synchronously remove, reparent, or dispose
        // children (or this parent). Recheck ownership before detaching.
        if (!live(this)) return this;
        const detached: WidgetNode[] = [];
        let kept = 0;
        for (const child of this.childNodes) {
          if (removingSet.has(child) && child.parent === this) detached.push(child);
          else this.childNodes[kept++] = child;
        }
        if (detached.length) {
          this.#staleSnapshot();
          this.childNodes.length = kept;
          const detachedRoot = this._root ?? this._detachedRoot;
          for (const child of detached) {
            if (child.parent !== this) continue;
            bumpAttachmentGeneration(child);
            child.parent = null;
            setDetachedRoot(child, detachedRoot);
            setLifecycle(child, "detached");
          }
          this.#queueChildren();
        }
      }
      // A bulk replacement commonly keeps most old siblings and appends new
      // ones. Attach the newcomers, then order the list once; repeatedly
      // inserting the kept siblings searches and splices the same large list.
      // A move from another parent still uses insert's cancellation and
      // generation checks for each child.
      if (children.every((child) => child.parent === this || child.parent === null)) {
        for (const child of children)
          if (child.parent === null) this.insert(child, this.childNodes.length);
        const present = new Set(this.childNodes);
        if (
          this.childNodes.length === children.length &&
          children.every((child) => child.parent === this && present.has(child))
        ) {
          let index = 0;
          this.#staleSnapshot();
          for (const child of children) this.childNodes[index++] = child;
          this._root?.noteChildOrder(this);
          this.#queueChildren();
        } else children.forEach((child, index) => this.insert(child, index));
      } else children.forEach((child, index) => this.insert(child, index));
    } finally {
      if (!outer) {
        this.#childBatch = null;
        if (batch.queued) this.#queueChildren(batch.membership);
      }
    }
    return this;
  }

  /** Takes a child out of this widget; true when it was one. */
  remove(child: WidgetNode): boolean {
    if (!live(this)) return false;
    const index = this.childNodes.indexOf(child);
    if (index < 0) return false;
    if ((this._root ?? this._detachedRoot)?.cancelInput(child)) this.#childBatch?.admitted.clear();
    // Focus-loss callbacks may synchronously remove or reparent this child.
    // Recheck the relationship before applying the original mutation.
    if (child.parent !== this) return true;
    const currentIndex = this.childNodes.indexOf(child);
    if (currentIndex < 0) return true;
    this.#staleSnapshot();
    this.childNodes.splice(currentIndex, 1);
    bumpAttachmentGeneration(child);
    child.parent = null;
    setDetachedRoot(child, this._root ?? this._detachedRoot);
    setLifecycle(child, "detached");
    this.#queueChildren();
    return true;
  }

  /** Takes every child out of this widget. */
  clearChildren(): this {
    if (!live(this)) return this;
    for (const child of this.childNodes.slice()) if (child.parent === this) this.remove(child);
    return this;
  }

  /** Retire direct children at one structural boundary before keyed cleanup. */
  [DETACH_FOR_DISPOSAL](removing: ReadonlySet<WidgetNode>): void {
    const children = this.childNodes;
    const detached: WidgetNode[] = [];
    let retained = 0;
    for (const child of children) {
      if (removing.has(child)) detached.push(child);
      else children[retained++] = child;
    }
    this.#staleSnapshot();
    if (!detached.length) return;
    children.length = retained;
    for (const child of detached) {
      child.parent = null;
      (child._root ?? child._detachedRoot)?.unindexSubtree(child);
    }
    this.#queueChildren();
  }

  /** Whether a widget is this one or inside it. */
  contains(candidate: WidgetNode): boolean {
    for (let current: WidgetNode | null = candidate; current; current = current.parent) {
      if (current === this) return true;
    }
    return false;
  }

  /** Runs `dispose` when the widget is disposed: a cleanup that lives as long as the widget. */
  own(dispose: Dispose): this {
    if (!live(this)) return this;
    this.#cleanups.push(dispose);
    return this;
  }

  /**
   * Mark this widget's own content — its six state areas, its children, its
   * event handlers, and its `own()` cleanups — so everything added afterwards
   * can be discarded as one unit while the widget itself stays mounted.
   *
   * Disposing the returned handle disposes every child appended since the
   * mark, runs the cleanups registered since the mark (newest first), drops
   * the handlers registered since the mark, and patches the state areas back
   * to the mark (removed keys clear in the renderer). Generations nest:
   * disposing an outer one retires any inner one begun after it, and a
   * retired handle is a no-op. A disposed widget retires them all.
   *
   * Subscriptions a caller took elsewhere (frame events, timers, stores) are
   * not tracked — register them through `own()` so the generation frees them.
   */
  protected beginContentGeneration(): Dispose {
    assertAlive(this);
    const handlers = new Set<HandlerEntry>();
    for (const lists of this.#handlers.values())
      for (const entry of [...lists.capture, ...lists.bubble]) handlers.add(entry);
    const generation: ContentGeneration = {
      active: true,
      children: new Set(this.childNodes),
      cleanups: this.#cleanups.length,
      handlers,
      declared: new Set(this.#declaredInteractions),
      declaredDragBlock: this.#declaredDragBlock,
      // As it is, not as it is shown before the program may use the network.
      state: {
        ...this.snapshot().state,
        paint: { ...this.state.paint },
        content: { ...this.state.content },
      },
      fileDragSource: this.#fileDragSource,
      fileDropTarget: this.#fileDropTarget,
      ownStates: this.#ownStates,
      stateOverrides: this.#stateOverrides,
      extra: this._contentGenerationMark(),
    };
    this.#generations.push(generation);
    return () => {
      this.#disposeContentGeneration(generation);
    };
  }

  #disposeContentGeneration(generation: ContentGeneration): void {
    if (!generation.active) return;
    const index = this.#generations.indexOf(generation);
    for (const retired of this.#generations.splice(index)) retired.active = false;
    if (this.lifecycle === "disposed") return;

    for (const child of this.childNodes.slice())
      if (!generation.children.has(child)) child.dispose();
    for (const cleanup of this.#cleanups.splice(generation.cleanups).reverse()) cleanup();
    for (const [type, lists] of this.#handlers) {
      lists.capture = lists.capture.filter((entry) => generation.handlers.has(entry));
      lists.bubble = lists.bubble.filter((entry) => generation.handlers.has(entry));
      if (lists.capture.length === 0 && lists.bubble.length === 0) this.#handlers.delete(type);
    }
    if (this.#fileDragSource !== generation.fileDragSource)
      this.fileDragSource(generation.fileDragSource);
    if (this.#fileDropTarget !== generation.fileDropTarget)
      this.fileDropTarget(generation.fileDropTarget);
    // `paint.states` below is the composition of these, as it was at the mark.
    this.#ownStates = generation.ownStates;
    this.#stateOverrides = generation.stateOverrides;
    for (const area of STATE_AREAS) {
      const patch = restoreStatePatch(this.state, generation.state, area);
      if (patch) this.#update(patch);
    }
    // What `#on` declared is what it had at the mark; a declaring handler
    // removed since then takes its interaction with it even though the
    // state restore just put it back.
    this.#declaredInteractions = new Set(
      [...generation.declared].filter((interaction) => this.state.interactions[interaction]),
    );
    this.#declaredDragBlock = generation.declaredDragBlock && !!this.state.interactions.dragBlock;
    for (const interaction of this.#declaredInteractions) this.#releaseInteraction(interaction);
    this.#queueTooltipSemantics(true);
    this._contentGenerationDisposed(generation.extra);
  }

  /** @internal Capture subclass state the kernel does not track, at the mark;
   * handed back to `_contentGenerationDisposed` when that generation ends. */
  _contentGenerationMark(): unknown {
    return undefined;
  }

  /** @internal Runs once per effective generation dispose (never for a retired
   * mark), after this widget's own content is back at the mark. Subclasses
   * restore state the kernel does not track — a window puts back the key
   * handler that was installed at the mark. */
  _contentGenerationDisposed(_mark: unknown): void {}

  /** Applies pending changes to the screen now instead of at the next frame. */
  flush(): void {
    this._root?.flush();
  }

  #windowKeyHandler: WindowKeyHandler | null = null;

  /** The handler for this window root's keys. The content hears a key first
   *  (commands run from it), so this hears only a key nothing there took. */
  protected setWindowKeyHandler(handler: WindowKeyHandler | null): this {
    this.#windowKeyHandler = handler;
    return this;
  }

  /** @internal The mounted root's route to its window key handler. */
  _windowKeyHandler(): WindowKeyHandler | null {
    return this.#windowKeyHandler;
  }

  /** @internal Whether this widget's native key default can run later. */
  _keyDefault(sample: KeyInput): ControlKeyDefault {
    return genericKeyDefault(sample);
  }

  /** @internal Apply a replayable key to this original focus owner. */
  _replayKey(_sample: KeyInput): void {}

  #deferredKeyCommands: ((sample: KeyInput, focusId: WidgetId | null) => boolean) | null = null;

  /** @internal A window supplies its existing command matcher for replay. */
  _setDeferredKeyCommands(run: (sample: KeyInput, focusId: WidgetId | null) => boolean): void {
    this.#deferredKeyCommands = run;
  }

  /** @internal Run the matching command once at the original focus owner. */
  _runDeferredKeyCommands(sample: KeyInput, focusId: WidgetId | null): boolean {
    return this.#deferredKeyCommands?.(sample, focusId) ?? false;
  }

  /** @internal Synchronous semantic window/group selection for the shared
   * environment keyboard route. */
  protected setInputRouteLead(selected: boolean, fallback?: WidgetNode): this {
    if (!this._root) return this;
    this._root.selectInputLead(selected, fallback?._root ?? undefined);
    return this;
  }

  /** @internal One physical press's accepted window activation. */
  protected noteWindowPressActivation(pointerId: number, activated: boolean): void {
    this._root?.noteWindowPressActivation(pointerId, activated);
  }

  /** Run once after attachment, with commands flushing the realized renderer tree.
   * Detached widgets retain pending actions without polling a host clock. */
  protected afterMount(action: () => void): void {
    if (!live(this)) return;
    this.#mountedActions.push(action);
    this._scheduleMountedActions();
  }

  /** @internal Lifecycle scheduling; pending actions follow the current owner. */
  _scheduleMountedActions(): void {
    this.#cancelMountedActions?.();
    this.#cancelMountedActions = null;
    if (this.lifecycle !== "mounted" || !this.#mountedActions.length) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      this.#cancelMountedActions = null;
      if (this.lifecycle !== "mounted") return;
      while (this.#mountedActions.length && isMounted(this)) {
        const action = requiredItem(this.#mountedActions, 0);
        this.#mountedActions.shift();
        action();
      }
    };
    const environment = this.environment;
    if (environment) {
      this.#cancelMountedActions = environment.services.scheduler.microtask(run);
    } else {
      // Low-level renderer mounts may omit services; no browser API is needed.
      this.#cancelMountedActions = () => {
        cancelled = true;
      };
      queueMicrotask(run);
    }
  }

  protected whenReady(): Promise<void> {
    if (!live(this)) return Promise.resolve();
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.whenReady(this.id);
  }

  /** Gives the widget the keyboard focus. A widget not mounted yet, or
   *  whose window is not on screen yet (a dialog's field focused in the
   *  dialog's Load), takes it once its window shows; one disposed first
   *  never does. */
  focus(preventScroll = false): this {
    if (!live(this)) return this;
    if (!this._root) {
      this.afterMount(() => this.focus(preventScroll));
      return this;
    }
    this._root.command({ type: "focus", id: this.id, preventScroll });
    return this;
  }

  /** Takes the keyboard focus away from the widget. */
  blur(): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "blur", id: this.id });
    return this;
  }

  /** Makes the widget the active one in its window (a window: brings it to the front). */
  activate(): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "activate", id: this.id });
    return this;
  }

  /** Presses an access key (the letter or digit of an `&x` caption) in the
   *  widget's window, as Alt+that key does when nothing handles it — for a
   *  host that held the key while its own handler decided. True when a
   *  control answered it. */
  pressAccessKey(key: string): boolean {
    if (!live(this) || !this._root) return false;
    return this._root.pressAccessKey(key);
  }

  /** Presses the widget's window's default button ("default", Enter's) or
   *  cancel button ("cancel", Escape's), as the key does when nothing else
   *  takes it — for a host that held the key while its own handler
   *  decided. True when there was one to press. */
  pressWindowAction(action: "default" | "cancel"): boolean {
    if (!live(this) || !this._root) return false;
    return this._root.pressWindowAction(action);
  }

  /** Where the widget is on the screen and how big, in pixels (it must be on screen). */
  measure(): Rect {
    if (!live(this)) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "measure", id: this.id });
    if (result.type !== "rect") throw new Error("renderer returned no measurement");
    return result.rect;
  }

  /** Where layout put the widget and how big, in pixels, before any visual transform. */
  measureLayout(): Rect {
    if (!live(this)) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "measure-layout", id: this.id });
    if (result.type !== "rect") throw new Error("renderer returned no layout measurement");
    return result.rect;
  }

  /**
   * Scrolls the widget's containers until it shows: "nearest" (the least scrolling), "start", "center" or "end".
   */
  scrollIntoView(block: "nearest" | "start" | "center" | "end" = "nearest"): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-into-view", id: this.id, block });
    return this;
  }

  /** Scrolls the widget's content to left, top, in pixels. */
  scrollTo(left: number, top: number): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-to", id: this.id, left, top });
    return this;
  }

  /** Scrolls the widget's content to left, top, animated where the renderer
   *  can animate it. */
  protected scrollSmoothlyTo(left: number, top: number): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-to", id: this.id, left, top, smooth: true });
    return this;
  }

  /** Scrolls the widget's content to its end (the bottom of a log). */
  scrollToEnd(): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-to-end", id: this.id });
    return this;
  }

  /** The selected characters of the widget's text, or null when it has no focus. */
  textSelection(): TextSelection | null {
    if (!live(this)) return null;
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "read-text-selection", id: this.id });
    if (result.type !== "text-selection") throw new Error("renderer returned no text selection");
    return result.selection;
  }

  /** Selects the characters from start up to end of the widget's text. */
  setTextSelection(selection: TextSelection): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "set-text-selection", id: this.id, selection });
    return this;
  }

  /** Sends a pointer's events to this widget until it is released, wherever the pointer goes. */
  capturePointer(pointerId: number): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "capture-pointer", id: this.id, pointerId });
    return this;
  }

  /** Stops sending a captured pointer's events to this widget. */
  releasePointer(pointerId: number): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "release-pointer", id: this.id, pointerId });
    return this;
  }

  /** Puts text on the clipboard. */
  writeClipboard(text: string): this {
    if (!live(this)) return this;
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "write-clipboard", id: this.id, text });
    return this;
  }

  /** Print this widget and everything under it (roadmap I15).
   *
   *  The renderer masks the rest of the desktop and paginates this subtree
   *  where it already stands, so what prints is what the widget shows —
   *  including a field's current value and a list that scrolled past its
   *  window. The live UI is untouched: the masking rules exist only inside
   *  `@media print`. What `options` leaves out comes from the widget's
   *  window: its page setup, and its title for the page header.
   *
   *  @example
   *  ```wren
   *  import "gui/toolkit" for Text
   *  var sheet = Text.new("Invoice")
   *  if (false) sheet.print({"orientation": "landscape", "margin": "narrow"})
   *  ```
   */
  print(options: PrintOptions = {}): this {
    // A print's end only settles (it never rejects); this form does not wait.
    void this.#print(options);
    return this;
  }

  /** Prints, and says when the print has ended: null when the renderer
   *  cannot tell. */
  #print(options: PrintOptions): Promise<void> | null {
    if (!live(this)) return null;
    if (!this._root) throw new Error("widget is not mounted");
    // The nearest ancestor's defaults win over farther ones; `options` over all.
    const merged: PrintOptions = { ...this.inheritedPrintDefaults(), ...options };
    const result = this._root.command({ type: "print", id: this.id, options: merged });
    return result.type === "print-task" ? result.value : null;
  }

  private inheritedPrintDefaults(): PrintOptions {
    return { ...this.parent?.inheritedPrintDefaults(), ...this.printDefaults() };
  }

  /** What a print of this widget or one inside it starts from, before its
   *  own options (a Window's page setup and title). */
  protected printDefaults(): PrintOptions {
    return {};
  }

  protected invokeRenderer(command: RenderCommand): RenderResult {
    // Void / `this`-returning leftovers (WebView.postMessage, …) no-op. Typed readers must use `invokeRendererResult`.
    if (!live(this)) return { type: "none" };
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.command(command);
  }

  protected invokeRendererResult(command: RenderCommand): RenderResult {
    // Typed leftover readers (RichTextEditor#result, CodeEditor#result, …)
    // unwrap a matching result kind. Keep failing loud with `is disposed`
    // instead of a second unwrap error.
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.command(command);
  }

  /** Internal semantic Window state boundary. Concrete Window methods expose
   * the typed public API without sending state reads to a renderer. */
  protected readMountedWindowState(): Readonly<WindowFrameProjectionState> {
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.windowFrameState(this.id);
  }

  protected reviseMountedWindowState(
    patch: Partial<WindowFrameProjectionState>,
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    if (!live(this)) return leftoverWindowStateTransition();
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.reviseWindowFrameState(this.id, patch, onAccepted, onCommitted);
  }

  protected mountedWindowStateRevision(): number {
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.windowFrameStateRevision(this.id);
  }

  protected captureMountedWindowState(): MountedWindowStateTransition {
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.captureWindowFrameState(this.id);
  }

  /** @internal The UI environment's route to `mount` (sdk/platform cannot
   * reach the kernel accessor). A Window mounts its frame. */
  _mountAsRoot<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options?: WidgetMountOptions,
  ): MountedWidgetTree<TTarget, TTree> {
    return this.mount(renderer, target, environment, options);
  }

  /** @internal Host window policy: the window stopped being where keys go,
   * so a focus held inside it is released (a press on a control that keeps
   * the focus, or on a titlebar, moves no native focus by itself). */
  protected releaseInputRouteFocus(): this {
    this._root?.releaseInputFocus();
    return this;
  }

  /** @internal The UI environment's route to `setInputRouteLead`. */
  _selectInputLead(selected: boolean): void {
    this.setInputRouteLead(selected);
  }

  /** @internal Whether this node may be mounted as a renderer root right now.
   * A semantic Window reports on the private frame it actually mounts. */
  _mountableAsRoot(): boolean {
    return this.lifecycle === "detached" && !this.parent;
  }

  /** Postcommit reactive publication hook overridden by Window. */
  _publishWindowFrameState(_revision: number): void {}

  /** The widget that hears a key typed into this mounted root while nothing
   *  in it has the focus (a window frame: its content). Null: none. */
  _rootKeyTarget(): WidgetNode | null {
    return null;
  }

  /** @internal Dialog/window-policy hooks provided by a mounted window frame. */
  _windowDialogHooks(): WindowDialogKernelHooks | null {
    return null;
  }

  _publishLifecycle(): void {}

  /** The node realized by this widget's renderer root. */
  // oxlint-disable-next-line typescript/prefer-return-this-type -- A composite may select a different WidgetNode.
  protected mountRootNode(): WidgetNode {
    return this;
  }

  protected mount<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options: WidgetMountOptions = {},
  ): MountedWidgetTree<TTarget, TTree> {
    return this.mountRootNode().#mountSelected(renderer, target, environment, options);
  }

  #mountSelected<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options: WidgetMountOptions = {},
  ): MountedWidgetTree<TTarget, TTree> {
    assertAlive(this);
    if (environment?.disposed) throw new Error("UI environment is disposed");
    assertMountParent(this);
    if (this._root) throw new Error("widget is already attached to a renderer");
    let snapshot = this.snapshot();
    renderer[RENDERER_SNAPSHOT_ADMISSION]?.({ type: "initial-snapshot", target, root: snapshot });
    // After admission (a refused mount keeps its hooks for a retry) and
    // before the snapshot the renderer starts from.
    if (environment && drainEnvironmentHooks(this, environment.hostServices)) {
      assertAlive(this);
      assertMountParent(this);
      snapshot = this.snapshot();
      renderer[RENDERER_SNAPSHOT_ADMISSION]?.({ type: "initial-snapshot", target, root: snapshot });
    }
    const detachedRoot = this._detachedRoot;
    const root = new MountedRoot(renderer, target, this, environment, options);
    root.start(snapshot);
    if (detachedRoot) detachedRoot.queue({ type: "release", id: this.id, preserve: true });
    // Normally empty: a hook registered while the renderer started.
    const late: WidgetNode[] | undefined = environment ? [] : undefined;
    setRoot(this, root, late);
    if (late?.length) {
      if (!environment) throw new Error("Environment hooks require a mounted environment");
      runEnvironmentHooks(late, environment.hostServices);
    } else if (!environment) reportHostAbsent(this);
    try {
      root.finishMount();
      setLifecycle(this, "mounted");
    } catch (error) {
      root.unmount();
      throw error;
    }
    return new MountedWidgetTree(root);
  }

  /**
   * Takes the widget off the screen for good and releases what it holds; a disposed widget cannot come back.
   */
  dispose(): void {
    if (this.lifecycle === "disposed") return;
    invalidateTooltip(this);
    this.#fileDragOwner = null;
    this.#fileDragRevision++;
    this.#fileDragGeneration++;
    const root = this._root ?? this._detachedRoot;
    if (this.parent) {
      const parent = this.parent;
      this.parent = null;
      const index = parent.childNodes.indexOf(this);
      parent.#staleSnapshot();
      if (index >= 0) parent.childNodes.splice(index, 1);
      root?.unindexSubtree(this);
      parent.#queueChildren();
      root?.releaseDisposedFocus();
    }
    // One cleanup that throws must not keep the others from letting go of what
    // they hold (a popover's Escape): all of them run, then it is reported.
    const failures: unknown[] = [];
    const attempt = (step: Dispose): void => {
      try {
        step();
      } catch (error) {
        failures.push(error);
      }
    };
    while (this.childNodes.length) {
      const child = this.childNodes[0];
      if (!child) break;
      attempt(() => {
        child.dispose();
      });
      // An override that threw before it got here still lets go of what the
      // widget holds. One that stays even so would be asked again for ever.
      if (this.childNodes[0] === child)
        attempt(() => {
          WidgetNode.prototype.dispose.call(child);
        });
      if (this.childNodes[0] === child) this.childNodes.shift();
    }
    attempt(() => this.#cancelMountedActions?.());
    this.#cancelMountedActions = null;
    this.#mountedActions = [];
    this._environmentHooks = null;
    this._absentHooks = null;
    attempt(() => this.#webAnswer?.());
    this.#webAnswer = null;
    this.#handlers.clear();
    this.#declaredInteractions.clear();
    this.#declaredDragBlock = false;
    for (const retired of this.#generations.splice(0)) retired.active = false;
    for (const cleanup of this.#cleanups.splice(0).reverse()) attempt(cleanup);
    this._lifecycle = "disposed";
    this._publishLifecycle();
    if (root) root.queue({ type: "dispose", id: this.id });
    // A cleanup can reattach this node while disposal is still in progress.
    // Leave neither a dead child nor a stale entry in the new root.
    const reattachedParent = this.parent as WidgetNode | null;
    if (reattachedParent) {
      const parent = reattachedParent;
      this.parent = null;
      const index = parent.childNodes.indexOf(this);
      parent.#staleSnapshot();
      if (index >= 0) parent.childNodes.splice(index, 1);
      parent.#queueChildren();
    }
    (this._root ?? this._detachedRoot)?.unindexNode(this);
    root?.unindexNode(this);
    this._root = null;
    this._detachedRoot = null;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Widget disposal failed");
  }

  /** A retained composition may derive its layout from descendant values.
   * Runs for detached trees as well as mounted ones; no renderer measurement. */
  protected descendantChanged(
    node: WidgetNode,
    area: "layout" | "paint" | "content" | "children",
  ): void {
    this.parent?.descendantChanged(node, area);
  }

  #shownPatch(patch: StatePatch): StatePatch {
    if (patch.type === "content") return { ...patch, changes: this.beforeWebAccess(patch.changes) };
    if (patch.type === "paint")
      return { ...patch, changes: this.#paintBeforeWebAccess(patch.changes) };
    return patch;
  }

  #update(patch: StatePatch): this {
    if (this.lifecycle === "disposed") {
      // Hosted trees drop leftover paints after disconnect. Headless mounts
      // still throw so tests catch updates after an explicit dispose.
      if (this._hosted) return this;
      throw new Error(`widget ${String(this.id)} is disposed`);
    }
    if (this._root?.updateSliderState(this, patch)) return this;
    if (this._root?.updateCheckState(this, patch)) return this;
    invalidateTooltip(this);
    this.#staleSnapshot();
    mergeStatePatch(this.state, patch);
    if (patch.type === "semantics" && "selected" in patch.changes)
      flagLog(
        SELECT_DEBUG,
        "tree-select",
        "queue selected",
        this.id,
        patch.changes.selected,
        this._root ? "mounted" : "no root",
      );
    this._root?.queue(renderStatePatch(this.id, this.#shownPatch(patch)));
    this._root?.checkEligibilityChanged(this, patch);
    if (patch.type === "layout" || patch.type === "paint" || patch.type === "content")
      this.descendantChanged(this, patch.type);
    return this;
  }

  /** Hear one event type by name, whatever it is: the shadow of a worker's
   *  tree relays every type its nodes declare (sdk/gui/internal/shadow-tree.ts). */
  protected onEvent(
    type: WidgetEvent["type"],
    handler: WidgetEventHandler,
    phase: WidgetEventPhase = "bubble",
    options: { declare?: boolean } = {},
  ): this {
    return this.#on(type, handler, phase, options.declare ?? true);
  }

  #on<E extends WidgetEvent>(
    type: E["type"],
    handler: WidgetEventHandler<E>,
    phase: WidgetEventPhase,
    declare = true,
  ): this {
    if (!live(this)) return this;
    let handlers = this.#handlers.get(type);
    if (!handlers) {
      handlers = { capture: [], bubble: [] };
      this.#handlers.set(type, handlers);
    }
    // A relay that only forwards what descendants declared does not make
    // this node a target of its own (the shadow tree's root relays).
    if (declare && !this.state.interactions[interactionFor(type)]) {
      const interaction = interactionFor(type);
      // A widget that handles drags owns the press, so a drag-anywhere or
      // titlebar-less window must not move from it too: it blocks the frame
      // drag exactly as `noDrag()` and the pointer-owning controls do.
      if (type === "drag" && !this.state.interactions.dragBlock) this.#declaredDragBlock = true;
      this.interactions(
        type === "drag" ? { [interaction]: true, dragBlock: true } : { [interaction]: true },
      );
      this.#declaredInteractions.add(interaction);
    }
    const entry: HandlerEntry = { handler: handler as WidgetEventHandler, declare };
    handlers[phase].push(entry);
    subscribed(() => {
      this.#off(type, phase, entry);
    });
    return this;
  }

  /** Removes one registration; the interaction `#on` declared for it goes
   *  too once no declaring handler of that interaction is left. */
  #off(type: WidgetEvent["type"], phase: WidgetEventPhase, entry: HandlerEntry): void {
    if (!live(this)) return;
    const lists = this.#handlers.get(type);
    if (!lists) return;
    const index = lists[phase].indexOf(entry);
    if (index < 0) return;
    lists[phase] = lists[phase].filter((other) => other !== entry);
    if (lists.capture.length === 0 && lists.bubble.length === 0) this.#handlers.delete(type);
    this.#releaseInteraction(interactionFor(type));
  }

  /** Un-declares an interaction `#on` declared once no declaring handler
   *  of it is left (with the `dragBlock` a drag handler brought). */
  #releaseInteraction(interaction: keyof InteractionState): void {
    if (!this.#declaredInteractions.has(interaction)) return;
    for (const [other, remaining] of this.#handlers)
      if (
        interactionFor(other) === interaction &&
        [...remaining.capture, ...remaining.bubble].some((candidate) => candidate.declare)
      )
        return;
    this.#declaredInteractions.delete(interaction);
    const dragBlock = interaction === interactionFor("drag") && this.#declaredDragBlock;
    if (dragBlock) this.#declaredDragBlock = false;
    this.interactions(
      dragBlock ? { [interaction]: undefined, dragBlock: undefined } : { [interaction]: undefined },
    );
  }

  _dispatch(
    event: WidgetEvent,
    phase: WidgetEventPhase,
    isCurrent: () => boolean = () => true,
  ): WidgetEventResponse {
    let response: WidgetEventResponse = { type: "ignored" };
    if (
      (event.type === "file-drop" || event.type === "file-drop-error") &&
      event.id === this.id &&
      event.targetRevision !== undefined &&
      event.targetRevision !== this.#fileDropRevision
    )
      return response;
    const handlers = this.#handlers.get(event.type)?.[phase] ?? [];
    for (const { handler } of handlers) {
      if (!isCurrent()) return response;
      response = strongerEventResponse(
        response,
        event.type === "key"
          ? withKeyDispatchOrigin(
              this === this._root?.node?._rootKeyTarget() ? "window" : "widget",
              () => handler(event),
            )
          : handler(event),
      );
      if (!isCurrent()) return response;
      if (response.type === "consume") break;
    }
    if (!isCurrent()) return response;
    if (phase === "bubble") {
      if (event.type === "file-drag-prepare") {
        const source = this.#fileDragSource;
        if (source) {
          const paths = [...source.paths()];
          if (
            paths.length !== this.#fileDragPaths.length ||
            paths.some((path, index) => path !== this.#fileDragPaths[index])
          ) {
            this.#fileDragPaths = paths;
            this.#fileDragExport = null;
            this.#fileDragFailure = null;
            this.#fileDragPrepared = false;
            this.#fileDragPreparing = false;
            this.#fileDragGeneration++;
          }
          if (source.prepareExport && !this.#fileDragPrepared && !this.#fileDragPreparing) {
            const generation = this.#fileDragGeneration;
            this.#fileDragPreparing = true;
            void source
              .prepareExport(paths)
              .then(
                (value) => {
                  if (this.#fileDragSource === source && this.#fileDragGeneration === generation) {
                    this.#fileDragExport = value;
                    this.#fileDragPrepared = true;
                  }
                },
                (error: unknown) => {
                  if (this.#fileDragSource === source && this.#fileDragGeneration === generation)
                    this.#fileDragFailure = { error };
                },
              )
              .finally(() => {
                if (this.#fileDragGeneration === generation) this.#fileDragPreparing = false;
              });
          }
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      } else if (event.type === "file-drag-start") {
        const source = this.#fileDragSource;
        if (source) {
          const revision = ++this.#fileDragRevision;
          this.#fileDragOwner = null;
          let paths: readonly string[] = [];
          try {
            paths = [...source.paths()];
          } catch {
            paths = [];
          }
          if (
            !isCurrent() ||
            this.#fileDragSource !== source ||
            this.#fileDragRevision !== revision
          )
            return response;
          if (this.#fileDragFailure) source.onExportError?.(this.#fileDragFailure.error);
          if (
            !isCurrent() ||
            this.#fileDragSource !== source ||
            this.#fileDragRevision !== revision
          )
            return response;
          source.onStart?.(paths);
          if (
            !isCurrent() ||
            this.#fileDragSource !== source ||
            this.#fileDragRevision !== revision
          )
            return response;
          this.#fileDragOwner = source;
          const prepared =
            paths.length === this.#fileDragPaths.length &&
            paths.every((path, index) => path === this.#fileDragPaths[index])
              ? this.#fileDragExport
              : null;
          const refused = prepared !== null && "refused" in prepared;
          response = strongerEventResponse(response, {
            type: "file-drag-start",
            paths,
            ...(source.itemId ? { itemId: source.itemId } : {}),
            export: refused ? null : prepared,
            ...(refused ? { exportRefused: true as const } : {}),
          });
        }
      } else if (event.type === "file-drag-refused") {
        const source = this.#fileDragOwner;
        const prepared = this.#fileDragExport;
        if (source && this.#fileDragSource === source && prepared && "refused" in prepared) {
          source.onExportError?.(new Error(prepared.refused));
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      } else if (event.type === "file-drag-end") {
        const source = this.#fileDragOwner;
        this.#fileDragOwner = null;
        this.#fileDragRevision++;
        if (source && this.#fileDragSource === source) {
          this.#fileDragExport = null;
          this.#fileDragFailure = null;
          this.#fileDragPrepared = false;
          this.#fileDragPreparing = false;
          this.#fileDragGeneration++;
          source.onEnd?.();
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      } else if (event.type === "file-drop-over") {
        const target = this.#fileDropTarget;
        if (target) {
          const accepted = event.external
            ? Boolean(target.onExternalDrop)
            : (target.accepts?.(event.paths, event.itemId) ?? event.paths.length > 0);
          if (!isCurrent() || this.#fileDropTarget !== target) return response;
          if (accepted && event.point) target.onOver?.(event.paths, event.point, event.itemId);
          if (!isCurrent() || this.#fileDropTarget !== target) return response;
          this.#setFileDropActive(accepted);
          response = strongerEventResponse(response, {
            type: "file-drop-over",
            accepted,
            ...(event.external ? { targetRevision: this.#fileDropRevision } : {}),
            // Alt (Option) asks for a copy where the target would move.
            effect: !accepted
              ? "none"
              : event.point?.modifiers?.alt && target.dropEffect === "move"
                ? "copy"
                : (target.dropEffect ?? "copy"),
          });
        }
      } else if (event.type === "file-drop-error") {
        if (this.#fileDropTarget?.onExternalDropError) {
          this.#fileDropTarget.onExternalDropError(event.error);
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      } else if (event.type === "file-drop-leave") {
        this.#setFileDropActive(false);
        this.#fileDropTarget?.onLeave?.();
      } else if (event.type === "file-drop") {
        const target = this.#fileDropTarget;
        this.#setFileDropActive(false);
        if (target) {
          const result =
            event.drop.type === "internal"
              ? target.onDrop(event.drop.paths, event.point, event.drop.itemId)
              : target.onExternalDrop?.(event.drop.files, event.point);
          if (result instanceof Promise)
            void result.catch((error: unknown) => {
              console.warn(error);
            });
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      }
    }
    return response;
  }

  #queueChildren(reconcileChecks = true): void {
    this.#staleSnapshot();
    const batch = this.#childBatch;
    if (batch) {
      batch.queued = true;
      batch.membership ||= reconcileChecks;
      return;
    }
    this._root?.queueChildren(this);
    this.descendantChanged(this, "children");
    this.#queueTooltipSemantics();
    if (reconcileChecks) {
      this._root?.updateCheckMembership();
      this._root?.updateSliderMembership();
    }
  }
}

// An editor's undo history and selection, kept on its node between the
// session a move ended and the one its new group or window starts (a
// DocumentLayout tab split or torn off). Keyed weakly: an editor that never
// returns is collected with its node.
const carriedEditing = new WeakMap<WidgetNode, TextEditingCarry>();

// Child snapshots are materialized from the live parent during flush.
type PendingRenderPatch =
  | RenderPatch
  | { readonly type: "snapshotChildren"; readonly id: WidgetId };

class MountedRoot<TTarget, TTree> implements WidgetRoot, RootKeyRoute, OutsidePressRoute {
  dispatchHostEvent(event: WidgetEvent): WidgetEventResponse {
    return this.#dispatch(event, false);
  }

  static readonly MAX_FLUSH_GENERATIONS = 100;
  get hostServices(): UiHostServices | undefined {
    return this.environment?.hostServices;
  }
  readonly #nodesById = new Map<WidgetId, WidgetNode>();
  readonly #checkNodes = new Map<WidgetId, WidgetNode>();
  #orderedCheckNodes: WidgetNode[] = [];
  readonly #checkOrderDirty = new Set<WidgetId>();
  #buildingInitialIndex = false;
  readonly #sliderNodes = new Map<WidgetId, WidgetNode>();
  #checkMembershipDirty = false;
  #sliderMembershipDirty = false;
  // Reload after enabling: localStorage["yore.kernel.membershipDebug"] = "1".
  readonly #membershipDebug = readPersistentValue("yore.kernel.membershipDebug") === "1";
  // Reload after enabling: localStorage["yore.kernel.indexDebug"] = "1".
  readonly #indexDebug = readPersistentValue("yore.kernel.indexDebug") === "1";
  #childrenSources = new Map<WidgetId, WidgetNode>();
  readonly #editors = new Map<
    WidgetId,
    { generation: number; authored: string; session: TextEditingSession }
  >();
  readonly #textCommits = new WeakMap<WidgetNode, { baseline: string; edited: boolean }>();
  readonly #richEditors = new Map<
    WidgetId,
    { generation: number; controller: RichEditingController }
  >();
  #tree!: TTree;
  #started = false;
  #starting = false;
  #stopped = false;
  #retirementPrepared = false;
  #preparingRetirement = false;
  #unmounting = false;
  #scheduled = false;
  #scheduleTicket = 0;
  #flushing = false;
  #cancelScheduled: Dispose | null = null;
  /** The widget whose focus this root gave up when another window took the
   *  keys (`releaseInputFocus`), restored when the root leads again. */
  #releasedFocus: WidgetId | null = null;
  #cancelLeadRestore: (() => void) | null = null;
  /** A focus a program asked for while this root's window could not take
   *  the keys (a dialog's field focused in the dialog's Load, before the
   *  dialog shows; a hidden or minimized window): given when the frame
   *  shows. */
  #requestedFocus: { readonly id: WidgetId; readonly preventScroll: boolean } | null = null;
  #cancelRequestedFocus: (() => void) | null = null;
  #initialFocusDone = false;
  #batches = 0;
  #coalesced = new Map<string, PendingRenderPatch>();
  #coalescedIds = new Set<WidgetId>();
  #ordered: RenderPatch[] = [];
  // Release patches retain their order, but a later dispose for the same node
  // cancels them. Mark those releases by identity and compact once per flush;
  // filtering the entire ordered queue on every dispose is quadratic when a
  // keyed collection retires many siblings in one signal update.
  #orderedReleases = new Map<WidgetId, RenderPatch[]>();
  #cancelledReleases = new Set<RenderPatch>();
  #disposeQueueCount = 0;
  #disposeQueueMs = 0;
  #inputScope: InputRoutingScope | null = null;
  #windowPressActivation: { pointerId: number; activated: boolean } | null = null;
  #buttonOperations = 0;
  #buttonStates = new Map<WidgetId, ButtonBehaviorState>();
  #buttonKeyOperations = new Map<WidgetId, number>();
  #retiringInput = new Set<WidgetId>();
  #focusRequest: FocusRequest<RootKeyRoute> | null = null;
  #focusRelease: { token: number; id: WidgetId } | null = null;
  #focusReleaseToken = 0;
  /** Set by Escape while a control that declares `tabKey: "input"` holds
   *  focus: the next unmodified Tab traverses instead of reaching the
   *  control. This is the keyboard escape route that keeps such a control
   *  from trapping focus. Cleared by that Tab, by any other key, and by a
   *  focus change. */
  #tabEscapeArmed: WidgetId | null = null;
  /** Where the last primary press in this root landed, until focus next
   *  moves here: keyboard scrolling starts from it (#1505). */
  #pressAnchor: WidgetId | null = null;
  readonly #focusCompletions = new Map<number, (confirmed: boolean) => void>();
  readonly #checkGroupRoot: MountedGroupRoot = createMountedGroupRoot();
  readonly #checkController: MountedCheckController;
  readonly #checkContract: MountedCheckRootContract;
  readonly #checkInput: MountedCheckInputCoordinator;
  #checkOperations = 0;
  #checkAuthoredGeneration = 0;
  readonly #checkNodeRevisions = new Map<WidgetId, number>();
  readonly #checkKeyOperations = new Map<WidgetId, number>();
  readonly #checkOperationRevisions = new Map<number, ReadonlyMap<WidgetId, number>>();
  #hasChecks = false;
  readonly #sliderInput = new MountedSliderInputCoordinator();
  readonly #sliders = new Map<
    WidgetId,
    { node: WidgetNode; generation: number; controller: MountedSliderController }
  >();
  readonly #sliderAuthoredRevisions = new Map<WidgetId, number>();
  readonly #sliderProjectionRevisions = new Map<WidgetId, number>();
  #sliderAdmissionPending = false;
  #windowState: MountedWindowStateController | null = null;
  /** The drag gesture, recognized here from the reported pointer stream so
   *  every renderer delivers the same `drag` events. */
  readonly #drags: DragGestures;
  #windowProjectionIssued = 0;
  #windowProjectionAccepted = 0;

  constructor(
    readonly renderer: WidgetRenderer<TTarget, TTree>,
    readonly target: TTarget,
    readonly node: WidgetNode,
    readonly environment?: UiEnvironment,
    readonly options: WidgetMountOptions = {},
  ) {
    this.#drags = new DragGestures({
      path: (id) =>
        this.#captureRoute(id).path.map((node) => {
          const interactions = widgetKernel(node).state.interactions;
          return {
            id: node.id,
            drag: interactions.drag === true,
            dragBlock: interactions.dragBlock === true,
          };
        }),
      live: (id) => {
        const node = this.#find(id);
        return !this.#stopped && node !== null && node.lifecycle === "mounted";
      },
      bounds: (id) => {
        const measured = this.command({ type: "measure", id });
        return measured.type === "rect"
          ? measured.rect
          : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
      capture: (id, pointerId) => void this.command({ type: "capture-pointer", id, pointerId }),
      release: (id, pointerId) => void this.command({ type: "release-pointer", id, pointerId }),
      dispatch: (event) => this.#dispatch(event),
    });
    if (this.#indexDebug) console.info("[kernel-index] checking root", node.id);
    // The renderer may report events during its first mount, before setRoot
    // assigns ownership to the already-built widget tree.
    this.#buildingInitialIndex = true;
    const index = (node: WidgetNode): void => {
      this.indexNode(node);
      for (const child of node.childNodes) index(child);
    };
    index(node);
    this.#buildingInitialIndex = false;
    this.semanticGroupScope = options.semanticGroupScope ?? createSemanticGroupScope();
    this.#checkController = mountedCheckControllerFor(this.semanticGroupScope);
    this.#checkContract = this.#createCheckContract();
    this.#checkInput = new MountedCheckInputCoordinator(this.#createCheckInputHooks());
    if (options.semanticGroupScope) {
      const owner = semanticGroupEnvironments.get(options.semanticGroupScope);
      const requestedOwner = environment ?? headlessSemanticGroupOwner;
      if (owner && owner !== requestedOwner)
        throw new Error("semantic group scope belongs to another input-routing domain");
      semanticGroupEnvironments.set(options.semanticGroupScope, requestedOwner);
    }
  }

  readonly semanticGroupScope: SemanticGroupScope;

  indexNode(node: WidgetNode): void {
    this.#nodesById.set(node.id, node);
    if (node.kind === "checkbox" || node.kind === "radio") {
      this.#checkNodes.set(node.id, node);
      if (this.#buildingInitialIndex) this.#orderedCheckNodes.push(node);
      else this.#checkOrderDirty.add(node.id);
      this.#checkMembershipDirty = true;
    } else if (node.kind === "slider") {
      this.#sliderNodes.set(node.id, node);
      this.#sliderMembershipDirty = true;
    }
  }

  unindexNode(node: WidgetNode): void {
    if (this.#nodesById.get(node.id) !== node) return;
    this.#nodesById.delete(node.id);
    if (node.kind === "checkbox" || node.kind === "radio") {
      this.#checkNodes.delete(node.id);
      this.#checkOrderDirty.add(node.id);
      this.#checkMembershipDirty = true;
    } else if (node.kind === "slider") {
      this.#sliderNodes.delete(node.id);
      this.#sliderMembershipDirty = true;
    }
  }

  unindexSubtree(node: WidgetNode): void {
    // The outer disposal already removed this entire subtree. Descendant
    // dispose calls must not repeat the walk at every depth.
    if (this.#nodesById.get(node.id) !== node) return;
    this.unindexNode(node);
    for (const child of node.childNodes) this.unindexSubtree(child);
  }

  noteChildOrder(parent: WidgetNode): void {
    if (this.#checkNodes.size === 0) return;
    for (const node of this.#checkNodes.values())
      if (parent.contains(node)) this.#checkOrderDirty.add(node.id);
    if (this.#checkOrderDirty.size > 0) this.#checkMembershipDirty = true;
  }

  #rebuildCheckOrder(): void {
    this.#orderedCheckNodes = [];
    this.#checkNodes.clear();
    const visit = (node: WidgetNode): void => {
      if (node.kind === "checkbox" || node.kind === "radio") {
        this.#orderedCheckNodes.push(node);
        this.#checkNodes.set(node.id, node);
      }
      for (const child of node.childNodes) visit(child);
    };
    visit(this.node);
    this.#checkOrderDirty.clear();
  }

  #refreshCheckOrder(): void {
    if (this.#checkOrderDirty.size === 0) return;
    // Unchanged members remain ordered. Remove only the affected identities,
    // then merge them back at their current positions in the tree. Projecting
    // all checks still costs O(checks). Authored revisions with unchanged
    // topology skip ordinary widgets entirely.
    const retained = this.#orderedCheckNodes.filter(
      (node) => !this.#checkOrderDirty.has(node.id) && this.#checkNodes.get(node.id) === node,
    );
    const changed: WidgetNode[] = [];
    for (const id of this.#checkOrderDirty) {
      const node = this.#checkNodes.get(id);
      if (node) changed.push(node);
    }
    const ordering = { invalid: false };
    const invalidOrder = (): boolean => ordering.invalid;
    const compare = (a: WidgetNode, b: WidgetNode): number => {
      const order = compareWidgetOrder(a, b);
      if (order === null) {
        ordering.invalid = true;
        return 0;
      }
      return order;
    };
    changed.sort(compare);
    if (invalidOrder()) {
      this.#rebuildCheckOrder();
      return;
    }
    const ordered: WidgetNode[] = [];
    let kept = 0;
    for (const node of changed) {
      while (kept < retained.length && compare(requiredItem(retained, kept), node) < 0)
        ordered.push(requiredItem(retained, kept++));
      if (invalidOrder()) {
        this.#rebuildCheckOrder();
        return;
      }
      ordered.push(node);
    }
    while (kept < retained.length) ordered.push(requiredItem(retained, kept++));
    this.#orderedCheckNodes = ordered;
    this.#checkOrderDirty.clear();
  }

  #assertMembershipIndex(): void {
    if (!this.#indexDebug) return;
    const checks = new Map<WidgetId, WidgetNode>();
    const sliders = new Map<WidgetId, WidgetNode>();
    const visit = (node: WidgetNode): void => {
      if (node.kind === "checkbox" || node.kind === "radio") checks.set(node.id, node);
      else if (node.kind === "slider") sliders.set(node.id, node);
      for (const child of node.childNodes) visit(child);
    };
    visit(this.node);
    this.#refreshCheckOrder();
    if (
      checks.size !== this.#checkNodes.size ||
      checks.size !== this.#orderedCheckNodes.length ||
      sliders.size !== this.#sliderNodes.size ||
      [...checks].some(([id, node]) => this.#checkNodes.get(id) !== node) ||
      [...checks.keys()].some((id, index) => this.#orderedCheckNodes[index]?.id !== id) ||
      [...sliders].some(([id, node]) => this.#sliderNodes.get(id) !== node)
    )
      throw new Error("Widget membership index disagrees with the mounted tree");
  }

  /** Read host configuration at each admission boundary, including legacy peers
   *  that supply no input contract until a capability is requested. */
  #readInputConfig(): RendererInputConfig | undefined {
    return this.renderer.inputConfig;
  }

  start(snapshot: RenderSnapshot): void {
    if (this.#started) return;
    this.#checkController.assertMountAdmission();
    const inputConfig = this.#readInputConfig();
    if (inputConfig) {
      if (!this.renderer.requestFocus)
        throw new Error("Renderer input contract requires requestFocus");
      if (!this.renderer.readInputAvailability)
        throw new Error("Renderer input contract requires readInputAvailability");
      if (inputConfig.buttonExecutor.key === "native-peer" && !this.renderer.prepareButtonKey)
        throw new Error("Native Button key execution requires prepareButtonKey");
      if (
        inputConfig.buttonExecutor.programmatic === "native-peer" &&
        !this.renderer.requestButtonActivation
      )
        throw new Error("Native Button programmatic execution requires requestButtonActivation");
      if (
        (inputConfig.buttonExecutor.pointer === "shared" ||
          inputConfig.buttonExecutor.key === "shared") &&
        !this.renderer.projectButtonPressed
      )
        throw new Error("Shared Button execution requires projectButtonPressed");
      if (inputConfig.editingExecutor === "shared" && !this.renderer.keyDefault)
        throw new Error("Shared editing execution requires keyDefault");
      const check = inputConfig.checkExecutor;
      if (
        (check.checkbox.key === "native-peer" || check.radio.key === "native-peer") &&
        !this.renderer.prepareCheckKey
      )
        throw new Error("Native check key execution requires prepareCheckKey");
      if (
        (check.checkbox.programmatic === "native-peer" ||
          check.radio.programmatic === "native-peer") &&
        !this.renderer.requestCheckActivation
      )
        throw new Error("Native check programmatic execution requires requestCheckActivation");
      if (
        (check.checkbox.pointer === "shared" ||
          check.checkbox.key === "shared" ||
          check.radio.pointer === "shared" ||
          check.radio.key === "shared") &&
        !this.renderer.projectCheckPressed
      )
        throw new Error("Shared check execution requires projectCheckPressed");
      const slider = inputConfig.sliderExecutor;
      if (slider.key === "native-peer" && !this.renderer.prepareSliderKey)
        throw new Error("Native Slider key execution requires prepareSliderKey");
      if (
        slider.pointer === "shared" &&
        (!this.renderer.projectSliderActive || !this.renderer.releaseSliderCapture)
      )
        throw new Error("Shared Slider pointer execution requires active and capture hooks");
    }
    if (inputConfig?.keyboardDelivery === "broker") {
      const environment = this.environment;
      if (!environment) throw new Error("Broker keyboard delivery requires a UI environment");
      inputRoutingScopeFor(environment).claimDelivery("broker");
      this.#inputScope = installInputRouting(
        environment,
        environment.services.keyboard.pushRoute,
        (dispose) => {
          environment.own(dispose);
        },
      );
    } else if (inputConfig?.keyboardDelivery === "direct") {
      this.#inputScope = this.environment
        ? inputRoutingScopeFor(this.environment)
        : this.options.semanticGroupScope
          ? inputRoutingScopeFor(this.semanticGroupScope)
          : new InputRoutingScope();
      this.#inputScope.claimDelivery("direct");
    }
    const eventSink = this.#charged("event", (event: WidgetEvent): WidgetEventResponse => {
      if (event.type !== "pointer") {
        const response = this.#dispatch(event);
        // A scroll handler may replace a virtual window. The renderer can
        // paint in this same turn, so retire old rows before returning.
        if (event.type === "scroll" && !this.#stopped) this.flush();
        return response;
      }
      const response = this.#dispatch(event);
      return this.#stopped ? response : strongerEventResponse(response, this.#drags.pointer(event));
    });
    const inputs: WidgetHostInputSink = {
      tooltip: (observation) => {
        const target = this.#find(observation.id);
        if (!target || !this.environment || this.#stopped) return;
        const current = this.#captureRoute(target.id).isCurrent;
        observeTooltipHint(
          this.environment,
          observation,
          target,
          () => current() && this.#eligible(target, true) && this.#realizedAvailable(target.id),
        );
      },
      event: eventSink,
      cancelPointerGestures: (pointerId) => {
        this.#drags.cancel(pointerId);
      },
      attachRichEditing: (id, prepare, trace) => this.#attachRichEditing(id, prepare, trace),
      editing: this.#charged("input", (id, request) => this.editing(id, request)),
      prepareEditingNavigation: async (id, session, right, extend) => {
        this.editing(id, { session, input: { type: "read" } });
        const editor = this.#editors.get(id);
        if (!editor) throw new Error("Editing navigation requires an admitted session");
        await editor.session.prepareNavigation(right, extend);
      },
      retireEditingWork: (work) => {
        if (!this.environment) throw new Error("Editing effects require an awaited environment");
        this.environment.retirement.own(work);
      },
      prepareEditingPointer: async (id, session, offset) => {
        this.editing(id, { session, input: { type: "read" } });
        const editor = this.#editors.get(id);
        if (!editor) throw new Error("Editing pointer work requires an admitted session");
        return editor.session.pointerRuns(offset);
      },
      editingFocused: (id) => {
        const owner = this.#inputScope?.focus.current();
        return owner?.root === this && owner.id === id && this.focusEligible(id);
      },
      holdsFocus: (id) => {
        const owner = this.#inputScope?.focus.current();
        return owner?.root === this && owner.id === id;
      },
      userInteractionEligible: (ownerId, targetWidgets) =>
        this.#userInteractionEligible(ownerId, targetWidgets),
      observeFocus: (observation) => {
        if (!this.#inputScope) return;
        if (this.#retiringInput.has(observation.id)) return;
        const target = this.#find(observation.id);
        if (!target || target._root !== this) return;
        if (observation.focused && !this.#eligible(target)) return;
        const pending = this.#focusRequest;
        if (
          observation.focused ||
          (this.#focusRequest?.owner?.root === this &&
            this.#focusRequest.owner.id === observation.id)
        )
          this.#focusRequest = null;
        this.#commitFocus(
          this.#inputScope.focus.observe({ root: this, id: observation.id }, observation.focused),
        );
        if (
          pending &&
          (observation.focused ||
            (pending.owner?.root === this && pending.owner.id === observation.id))
        ) {
          const actual = this.#inputScope.focus.current();
          this.#completeFocusRequest(
            pending.token,
            pending.owner === null
              ? actual === null
              : actual?.root === pending.owner.root && actual.id === pending.owner.id,
          );
        }
      },
      resolveFocus: (token, confirmed) => {
        if (this.#focusRelease?.token === token) {
          this.#focusRelease = null;
          return;
        }
        const request = this.#focusRequest;
        if (!request || request.token !== token || !this.#inputScope) return;
        this.#focusRequest = null;
        const valid =
          confirmed &&
          (!request.owner ||
            (request.owner.root.alive() &&
              request.owner.root.ownsFocus(request.owner.id) &&
              request.owner.root.focusEligible(request.owner.id)));
        this.#commitFocus(this.#inputScope.focus.resolve(request, valid));
        const actual = this.#inputScope.focus.current();
        this.#completeFocusRequest(
          token,
          request.owner === null
            ? actual === null
            : actual?.root === request.owner.root && actual.id === request.owner.id,
        );
      },
      key: (sample) => {
        const routed = this.#inputScope?.dispatch(sample) ?? this.#keyResult();
        if (keyDebugEnabled())
          keyDbg("direct", { root: this.node.kind, ...routeTrace(sample, routed) });
        return routed;
      },
      wheel: this.#charged("input", (report) => this.#wheelScroll(report)),
      observePointerPress: (id) => {
        this.#pressAnchor = id;
      },
      // Every root of the environment hears the press, not just the one the
      // renderer delivered it to: a menu is its own root.
      pointerDown: (report) =>
        this.#inputScope
          ? this.#inputScope.pointerDown(report)
          : deliverOutsidePress([this], report),
      heldKeyOperations: (id) => this.#heldKeyOperations(id),
      button: this.#charged("input", (input) => this.#receiveButton(input)),
      beginButtonOperation: () => ++this.#buttonOperations,
      groupNamespace: semanticGroupNamespace(this.semanticGroupScope),
      beginCheckOperation: () => ++this.#checkOperations,
      check: this.#charged("input", (input) => this.#receiveCheck(input)),
      beginSliderOperation: () => this.#sliderInput.begin(),
      slider: this.#charged("input", (input) => this.#receiveSlider(input)),
    };
    // Renderers attach their rich-editing hosts while building the initial
    // tree, before WidgetNode.mount publishes this root on its nodes.
    this.#starting = true;
    try {
      this.#tree = this.renderer.mount(snapshot, this.target, eventSink, inputs);
    } catch (error) {
      for (const id of this.#richEditors.keys()) this.#retireRichEditor(id);
      throw error;
    } finally {
      this.#starting = false;
    }
    this.#started = true;
    describeBudgetWindow(this.node.id, () => budgetLabel(this.node));
    this.#inputScope?.addOutsidePressRoute(this);
    if (inputConfig?.keyboardDelivery === "direct") {
      if (this.options.semanticGroupScope) this.#inputScope?.selectLeadIfNone(this);
      else this.#inputScope?.selectLead(this);
    }
  }

  finishMount(): void {
    this.#checkController.mount(this.#checkContract);
    this.#hasChecks = this.#checkNodes.size > 0;
    this.#checkMembershipDirty = false;
    this.#syncSliders();
    this.#admitWindowFrameState();
  }

  admitSubtrees(nodes: readonly WidgetNode[]): void {
    const admit = this.renderer[RENDERER_SNAPSHOT_ADMISSION];
    if (!admit) return;
    admit.call(this.renderer, {
      type: "inserted-subtrees",
      target: this.target,
      tree: this.#tree,
      subtrees: nodes.map((node) => widgetKernel(node).snapshot()),
    });
  }

  hasSnapshotAdmission(): boolean {
    return this.renderer[RENDERER_SNAPSHOT_ADMISSION] !== undefined;
  }

  #admitWindowFrameState(): void {
    if (this.node.kind !== "application-window") return;
    const frame = widgetKernel(this.node).state.content.windowFrame;
    if (!frame) throw new Error("Application Window has no frame options");
    const generation = this.node._attachmentGeneration;
    let controller!: MountedWindowStateController;
    controller = new MountedWindowStateController({
      id: this.node.id,
      current: () =>
        !this.#stopped &&
        this.node._root === this &&
        this.node._attachmentGeneration === generation &&
        this.#windowState === controller,
      issueRevision: () => ++this.#windowProjectionIssued,
      acceptedProjectionRevision: () => this.#windowProjectionAccepted,
      prepare: (input) => this.renderer.prepareWindowFrameProjection(this.#tree, input),
      commitAccepted: (_state, revision) => {
        this.#windowProjectionAccepted = revision;
      },
      rollbackAccepted: (_state, revision) => {
        this.#windowProjectionAccepted = revision;
      },
      publishAccepted: (_state, revision) => {
        this.node._publishWindowFrameState(revision);
        if ((this.#requestedFocus || !this.#initialFocusDone) && this.#frameTakesKeys())
          this.#scheduleRequestedFocus();
      },
      suspend: ({ state, current }) => {
        this.#suspendWindowInput(state, current);
      },
      retire: () => {
        this.unmount();
      },
    });
    this.#windowState = controller;
    controller.admit({
      visible: false,
      minimized: frame.minimized ?? false,
      active: false,
      closed: false,
      collapsed: false,
      maximized: false,
      attention: false,
      notResponding: false,
      offDesktop: false,
      taskButtonHidden: frame.noTaskButton ?? false,
      pinned: frame.sticky ?? false,
      unsaved: false,
    });
  }

  windowFrameState(id: WidgetId): Readonly<WindowFrameProjectionState> {
    if (id !== this.node.id || this.node.kind !== "application-window" || !this.#windowState)
      throw new Error("Window frame state is not admitted");
    const state = this.#windowState.accepted;
    if (!state) throw new Error("Window frame state is not admitted");
    return state;
  }

  windowFrameStateRevision(id: WidgetId): number {
    this.windowFrameState(id);
    const state = this.#windowState;
    if (!state) throw new Error("Window frame state is not admitted");
    return state.acceptedRevision;
  }

  reviseWindowFrameState(
    id: WidgetId,
    patch: Partial<WindowFrameProjectionState>,
    onAccepted?: () => void,
    onCommitted?: (transition: MountedWindowStateTransition) => void,
  ): MountedWindowStateTransition {
    this.windowFrameState(id);
    const state = this.#windowState;
    if (!state) throw new Error("Window frame state is not admitted");
    return state.revise(patch, onAccepted, onCommitted);
  }

  captureWindowFrameState(id: WidgetId): MountedWindowStateTransition {
    this.windowFrameState(id);
    const state = this.#windowState;
    if (!state) throw new Error("Window frame state is not admitted");
    return state.capture();
  }

  #suspendWindowInput(
    state: Readonly<WindowFrameProjectionState>,
    currentRevision: () => boolean,
  ): void {
    const rootUnavailable = !state.visible || state.minimized || state.closed || state.offDesktop;
    const frameOptions = widgetKernel(this.node).state.content.windowFrame;
    const paperTitleHidden =
      frameOptions !== undefined &&
      windowFramePartPresentation(frameOptions, state, "window-titlebar").hidden === true;
    if (!rootUnavailable && !state.collapsed && !paperTitleHidden) return;
    const nodes: WidgetNode[] = [];
    const visit = (node: WidgetNode): void => {
      nodes.push(node);
      for (const child of node.childNodes) visit(child);
    };
    if (rootUnavailable) visit(this.node);
    else {
      for (const child of this.node.childNodes) {
        if (state.collapsed && child.kind === "window-body") visit(child);
        if (paperTitleHidden && child.kind === "window-titlebar") visit(child);
      }
    }
    const ids = new Set(nodes.map((node) => node.id));
    const failures: unknown[] = [];
    const attempt = (operation: () => void): void => {
      if (!currentRevision()) return;
      try {
        operation();
      } catch (failure) {
        failures.push(failure);
      }
    };

    for (const node of nodes) {
      if (!currentRevision()) break;
      if (node.kind === "button") {
        const value = this.#buttonStates.get(node.id);
        if (value) {
          const cancelled = transitionButton(
            value,
            { type: "button-cancel", reason: "hidden" },
            {
              eligible: false,
              response: { type: "ignored" },
              shortcutConsumed: false,
              executor: this.renderer.inputConfig.buttonExecutor.pointer,
            },
          );
          this.#buttonStates.set(node.id, cancelled.state);
          this.#buttonKeyOperations.delete(node.id);
          attempt(() => this.renderer.projectButtonPressed?.(this.#tree, node.id, false));
        }
      } else if (node.kind === "checkbox" || node.kind === "radio") {
        const live = this.#checkInput.liveOperations(node.id);
        let keys: readonly number[] = [];
        attempt(() => {
          keys = this.#checkInput.cancelKeyboard(node.id);
        });
        this.#checkKeyOperations.delete(node.id);
        if (this.renderer.inputConfig.checkExecutor[node.kind].key === "native-peer")
          for (const operation of keys) {
            if (!currentRevision()) break;
            attempt(() =>
              this.renderer.prepareCheckKey?.(this.#tree, {
                id: node.id,
                operation,
                key: " ",
                phase: "cancel",
              }),
            );
          }
        attempt(() => {
          this.#checkInput.suspendControl(node.id, live);
        });
      } else if (node.kind === "slider") {
        const slider = this.#sliders.get(node.id)?.controller;
        if (slider) {
          attempt(() => {
            this.#settleSliderHolds(node.id);
          });
          const operations = slider.liveOperations();
          attempt(() => {
            slider.suspend();
          });
          for (const operation of operations) this.#sliderInput.cancelOperation(node.id, operation);
        }
      }
    }
    // Legacy renderer input currently supports root/body scopes. A hidden
    // paper header must not cancel body input; its semantic focus/request
    // cleanup is handled by the exact title subtree above.
    if (rootUnavailable || state.collapsed) {
      // A drag inside the retired window ends, as a stream the host lost.
      attempt(() => {
        this.#drags.cancel(null);
      });
      attempt(() => {
        this.renderer.releaseWindowLegacyInput(this.#tree, {
          id: this.node.id,
          bodyOnly: !rootUnavailable,
          acceptedRevision: this.#windowProjectionAccepted,
        });
      });
    }
    if (currentRevision() && this.#inputScope) {
      const focusedBefore = this.#inputScope.focus.current();
      const releaseId =
        focusedBefore?.root === this && ids.has(focusedBefore.id) ? focusedBefore.id : null;
      const requested = this.#inputScope.focus.requested();
      if (requested?.root === this && ids.has(requested.id)) {
        const request = this.#focusRequest;
        if (request?.owner?.root === this && request.owner.id === requested.id) {
          this.#focusRequest = null;
          attempt(() => {
            this.#completeFocusRequest(request.token, false);
          });
        }
        attempt(() => {
          const scope = this.#inputScope;
          if (!scope) throw new Error("Focus observation requires a live input scope");
          this.#commitFocus(scope.focus.observe(requested, false));
        });
      }
      const focused = this.#inputScope.focus.current();
      if (currentRevision() && focused?.root === this && ids.has(focused.id))
        attempt(() => {
          const scope = this.#inputScope;
          if (!scope) throw new Error("Focus observation requires a live input scope");
          this.#commitFocus(scope.focus.observe(focused, false));
        });
      if (currentRevision() && releaseId !== null && this.#inputScope.focus.current() === null)
        attempt(() => {
          this.#releaseHostFocus(releaseId);
        });
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Window input suspension failed");
  }

  #createCheckContract(): MountedCheckRootContract {
    return {
      root: this.#checkGroupRoot,
      captureValidity: () => {
        const generation = this.node._attachmentGeneration;
        const authoredGeneration = this.#checkAuthoredGeneration;
        return () =>
          !this.#stopped &&
          this.node._root === this &&
          this.node._attachmentGeneration === generation &&
          this.#checkAuthoredGeneration === authoredGeneration;
      },
      values: () => this.#checkValues(),
      prepareProjection: (revision, values) => {
        // Live membership patches realize new checks in their adapter-isolated
        // state before the cross-root prepared projection names/selects them.
        this.flush();
        return this.renderer.prepareCheckProjection(this.#tree, revision, values);
      },
      commitSemantic: (_revision, values) => {
        this.#applyCheckValues(values);
      },
      rollbackSemantic: (_revision, values) => {
        this.#applyCheckValues(values);
      },
      eligible: (id) => this.focusEligible(id),
      requestFocus: (id, complete, origin) => {
        const node = this.#find(id);
        const generation = node?._attachmentGeneration;
        return this.#requestFocus(id, true, undefined, "nearest", (confirmed) => {
          if (
            confirmed &&
            origin === "tab" &&
            node?.kind === "text-field" &&
            node._root === this &&
            node._attachmentGeneration === generation &&
            this.ownsFocus(id)
          )
            this.command({
              type: "set-text-selection",
              id,
              selection: {
                start: 0,
                end: (widgetKernel(node).state.control.value ?? "").length,
              },
            });
          complete(confirmed);
        });
      },
      activateRadio: (id) => {
        const target = this.#find(id);
        if (!target || target.kind !== "radio") return;
        this.#receiveCheck({
          type: "check-programmatic-activation",
          id,
          operation: ++this.#checkOperations,
        });
      },
      tabCandidates: () => {
        const candidates: Array<{
          id: WidgetId;
          kind: "ordinary" | "checkbox" | "radio";
          group: string;
          checked: boolean;
          tabIndex: number;
        }> = [];
        const visit = (node: WidgetNode): void => {
          const tabIndex = widgetKernel(node).state.semantics.tabIndex ?? 0;
          if (
            this.#eligible(node) &&
            (node.kind !== "slider" || this.#sliders.has(node.id)) &&
            widgetKernel(node).state.semantics.disabled !== true &&
            widgetKernel(node).state.semantics.hidden !== true &&
            sequentialTabStop(node)
          )
            candidates.push({
              id: node.id,
              kind: node.kind === "checkbox" || node.kind === "radio" ? node.kind : "ordinary",
              group: widgetKernel(node).state.control.group ?? "",
              checked: widgetKernel(node).state.control.checked ?? false,
              tabIndex,
            });
          for (const child of node.childNodes) visit(child);
        };
        visit(this.node);
        return candidates;
      },
      invalidateAuthored: (id) => {
        this.#checkNodeRevisions.set(id, (this.#checkNodeRevisions.get(id) ?? 0) + 1);
      },
      retire: () => {
        this.unmount();
      },
    };
  }

  #checkValues(): readonly MountedCheckValue[] {
    this.#refreshCheckOrder();
    return this.#orderedCheckNodes.map((node) => ({
      id: node.id,
      kind: node.kind as "checkbox" | "radio",
      group: widgetKernel(node).state.control.group ?? "",
      checked: widgetKernel(node).state.control.checked ?? false,
    }));
  }

  #applyCheckValues(values: readonly CheckProjectionValue[]): void {
    for (const value of values) {
      const node = this.#find(value.id);
      if (!node || (node.kind !== "checkbox" && node.kind !== "radio"))
        throw new Error("check transaction target is stale");
      merge(widgetKernel(node).state.control, {
        checked: value.checked,
        group: value.group ?? undefined,
      });
      merge(widgetKernel(node).state.semantics, { checked: value.checked });
    }
  }

  #receiveCheck(
    input: CheckControlInput,
    priorResponse?: WidgetEventResponse,
    shortcutConsumed = false,
    journal?: KeyOperationJournal,
  ): CheckControlResult {
    if (
      input.type === "check-native-provisional" &&
      !this.#checkOperationRevisions.has(input.operation)
    )
      this.#checkOperationRevisions.set(
        input.operation,
        new Map(input.observed.map(({ id }) => [id, this.#checkNodeRevisions.get(id) ?? 0])),
      );
    try {
      return this.#checkInput.receive(input, priorResponse, shortcutConsumed, (operation) => {
        if (input.type === "check-key") journal?.own(this.#checkKeyReceipt(input.id, operation));
      });
    } catch (error) {
      // A failed provisional delivery cannot be followed by a correlated host
      // settlement because the adapter call itself did not complete.
      if (input.type === "check-native-provisional")
        this.#checkOperationRevisions.delete(input.operation);
      try {
        this.#checkInput.retire(input.id, input.operation);
      } catch {
        // Preserve the user/mechanical callback error that aborted delivery.
      }
      throw error;
    } finally {
      if (input.type === "check-native-settlement" || input.type === "check-operation-cancel")
        this.#checkOperationRevisions.delete(input.operation);
    }
  }

  #createCheckInputHooks(): ConstructorParameters<typeof MountedCheckInputCoordinator>[0] {
    return {
      current: (id) => {
        const target = this.#find(id);
        return Boolean(target && target._root === this && !this.#stopped);
      },
      capture: (input) => this.#captureRoute(input.id).isCurrent,
      context: (id, input, response, shortcutConsumed) => {
        const target = this.#find(id);
        if (!target || (target.kind !== "checkbox" && target.kind !== "radio"))
          throw new Error("check input target is stale");
        const route = checkRoute(input);
        return {
          kind: target.kind,
          eligible:
            this.#eligible(target) &&
            this.#realizedAvailable(id) &&
            widgetKernel(target).state.control.enabled !== false &&
            widgetKernel(target).state.semantics.disabled !== true &&
            widgetKernel(target).state.semantics.hidden !== true,
          response,
          shortcutConsumed,
          executor: this.renderer.inputConfig.checkExecutor[target.kind][route],
          currentChecked: widgetKernel(target).state.control.checked ?? false,
          authoredRevision: this.#checkNodeRevisions.get(id) ?? 0,
        };
      },
      dispatchInput: (input) => {
        if (input.type === "check-pointer")
          return this.#dispatch({
            type: "pointer",
            id: input.id,
            phase: input.phase,
            ...input.sample,
          });
        if (input.type === "check-key")
          return this.#dispatch({ type: "key", id: input.id, ...input.sample });
        return { type: "ignored" };
      },
      publishPress: (input) => this.#dispatch(this.#checkPressEvent(input)),
      requestFocus: (id) => {
        this.#requestPressFocus(id);
      },
      applyEffect: (id, effect) => this.#applyCheckEffect(id, effect),
      restoreEffect: (input) => ({
        type: "restore-native-checks",
        revision: this.#checkController.revision,
        values:
          input.type === "check-native-provisional"
            ? input.observed.flatMap(({ id }) => {
                const target = this.#find(id);
                return target && (target.kind === "checkbox" || target.kind === "radio")
                  ? [{ id, checked: widgetKernel(target).state.control.checked ?? false }]
                  : [];
              })
            : [],
      }),
    };
  }

  #checkPressEvent(input: CheckControlInput): Extract<WidgetEvent, { type: "press" }> {
    if (input.type === "check-native-provisional")
      return { type: "press", id: input.id, ...input.sample };
    const pointer = input.type === "check-pointer" ? input.sample : null;
    return {
      type: "press",
      id: input.id,
      button: pointer?.button ?? 0,
      clientX: pointer?.clientX ?? 0,
      clientY: pointer?.clientY ?? 0,
      clickCount: 1,
      ...(pointer?.pointerType ? { pointerType: pointer.pointerType } : {}),
      bounds: pointer?.bounds ?? {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
      },
      modifiers:
        pointer?.modifiers ??
        (input.type === "check-key"
          ? input.sample.modifiers
          : { shift: false, alt: false, ctrl: false, meta: false }),
    };
  }

  #applyCheckEffect(id: WidgetId, effect: CheckBehaviorEffect): WidgetEventResponse {
    if (effect.type === "project-pressed") {
      this.renderer.projectCheckPressed?.(this.#tree, id, effect.pressed);
      return { type: "ignored" };
    }
    if (effect.type === "request-native-activation") {
      this.renderer.requestCheckActivation?.(this.#tree, id, effect.operation);
      return { type: "ignored" };
    }
    if (effect.type !== "transact") return { type: "ignored" };
    const target = this.#find(id);
    if (!target || (target.kind !== "checkbox" && target.kind !== "radio"))
      return { type: "ignored" };
    if (effect.proposal === "captured-default")
      merge(widgetKernel(target).state.control, {
        checked: target.kind === "checkbox" ? !effect.capturedDefaultChecked : true,
      });
    else if (effect.proposal === "native-final") {
      const captured = this.#checkOperationRevisions.get(effect.operation);
      for (const observed of effect.observed ?? []) {
        const observedTarget = this.#find(observed.id);
        if (
          observedTarget &&
          (observedTarget.kind === "checkbox" || observedTarget.kind === "radio") &&
          (captured?.get(observed.id) ?? -1) === (this.#checkNodeRevisions.get(observed.id) ?? 0)
        )
          merge(widgetKernel(observedTarget).state.control, { checked: observed.checked });
      }
    }
    let notificationResponse: WidgetEventResponse = { type: "ignored" };
    this.#checkController.revise(
      this.#checkContract,
      widgetKernel(target).state.control.checked ? target.id : undefined,
      effect.notification === "change"
        ? () => {
            const current = this.#find(id);
            if (!current) return;
            notificationResponse = this.#dispatch({
              type: "change",
              id,
              value: widgetKernel(current).state.control.value ?? "",
              checked: widgetKernel(current).state.control.checked ?? false,
            });
          }
        : undefined,
    );
    return notificationResponse;
  }

  updateSliderState(node: WidgetNode, patch: StatePatch): boolean {
    if (node.kind !== "slider") return false;
    if (patch.type === "semantics") {
      const semantic = patch.changes;
      if (!("valueNow" in semantic) && !("valueMin" in semantic) && !("valueMax" in semantic))
        return false;
      const { valueNow: _now, valueMin: _min, valueMax: _max, ...ordinary } = semantic;
      merge(widgetKernel(node).state.semantics, ordinary);
      if (Object.keys(ordinary).length)
        this.queue({ type: "semantics", id: node.id, changes: ordinary });
      return true;
    }
    if (patch.type !== "control") return false;
    const control = patch.changes;
    if (!("value" in control) && !("min" in control) && !("max" in control) && !("step" in control))
      return false;
    const { value: _value, min: _min, max: _max, step: _step, ...ordinary } = control;
    merge(widgetKernel(node).state.control, control);
    if (Object.keys(ordinary).length)
      this.queue({ type: "control", id: node.id, changes: ordinary });
    this.checkEligibilityChanged(node, patch);
    const entry = this.#sliders.get(node.id);
    if (entry) {
      this.#sliderAuthoredRevisions.set(
        node.id,
        (this.#sliderAuthoredRevisions.get(node.id) ?? 0) + 1,
      );
      entry.controller.authored();
    }
    return true;
  }

  updateSliderMembership(): void {
    if (!this.#started || this.#stopped) return;
    this.#assertMembershipIndex();
    // Ordinary siblings do not change slider admission. Flushing on every
    // sibling insertion/removal defeats patch coalescing (and repeatedly
    // realizes partially rebuilt child lists). Only a changed slider set or
    // attachment generation needs the synchronous admission barrier.
    if (!this.#sliderMembershipDirty) return;
    this.#sliderMembershipDirty = false;
    if (this.#membershipDebug)
      console.info("[kernel-membership] sliders", this.node.id, this.#sliderNodes.size);
    if (this.#flushing) {
      this.#sliderAdmissionPending = true;
      return;
    }
    // Structural realization occurs before callback-free Slider preparation.
    perfPhase("slider-membership-flush", () => {
      this.flush();
    });
    if (!this.#isStopped()) this.#syncSliders();
  }

  #syncSliders(): void {
    this.#sliderAdmissionPending = false;
    this.#sliderMembershipDirty = false;
    // Admission callbacks can dispose or move a node. Keep this pass stable.
    const current = new Map(this.#sliderNodes);
    for (const [id, entry] of this.#sliders) {
      if (
        current.get(id) === entry.node &&
        entry.node._attachmentGeneration === entry.generation &&
        entry.node._root === this
      )
        continue;
      entry.controller.cancel();
      this.#sliders.delete(id);
      this.#sliderAuthoredRevisions.delete(id);
      if (!current.has(id)) this.#sliderProjectionRevisions.delete(id);
    }
    for (const [id, node] of current) {
      if (this.#sliders.has(id)) continue;
      const generation = node._attachmentGeneration;
      const controller = new MountedSliderController(
        id,
        {
          current: () =>
            !this.#stopped &&
            node._root === this &&
            node._attachmentGeneration === generation &&
            this.#find(id) === node,
          eligible: () =>
            this.#eligible(node) &&
            this.#realizedAvailable(id) &&
            widgetKernel(node).state.control.enabled !== false &&
            widgetKernel(node).state.semantics.disabled !== true &&
            widgetKernel(node).state.semantics.hidden !== true,
          capture: () => this.#captureRoute(id).isCurrent,
          snapshot: () => this.#sliderSnapshot(node),
          control: () => widgetKernel(node).state.control,
          commitSemantic: (value, expectedAuthoredRevision) => {
            if ((this.#sliderAuthoredRevisions.get(id) ?? 0) !== expectedAuthoredRevision)
              throw new Error("Slider authored revision changed");
            merge(widgetKernel(node).state.control, {
              value: value.value,
              min: value.min,
              max: value.max,
              step: value.step,
            });
            merge(widgetKernel(node).state.semantics, {
              valueNow: Number(value.value),
              valueMin: value.min,
              valueMax: value.max,
            });
          },
          rollbackSemantic: (value) => {
            merge(widgetKernel(node).state.control, {
              value: value.value,
              min: value.min,
              max: value.max,
              step: value.step,
            });
            merge(widgetKernel(node).state.semantics, {
              valueNow: Number(value.value),
              valueMin: value.min,
              valueMax: value.max,
            });
          },
          prepareProjection: (revision, value) =>
            this.renderer.prepareSliderProjection(this.#tree, revision, value),
          dispatchInput: (value, cause) =>
            this.#dispatch({ type: "input", id, value: value.value, cause }, false),
          dispatchChange: (value, cause) =>
            this.#dispatch({ type: "change", id, value: value.value, checked: null, cause }, false),
          projectActive: (active) => {
            if (
              node._root === this &&
              node._attachmentGeneration === generation &&
              this.#find(id) === node
            )
              this.renderer.projectSliderActive?.(this.#tree, id, active);
          },
          releaseLogicalCapture: (operation, pointerId) =>
            this.renderer.releaseSliderCapture?.(this.#tree, id, operation, pointerId),
          projectionIssued: (revision) => this.#sliderProjectionRevisions.set(id, revision),
          retire: () => {
            if (node.lifecycle !== "disposed") node.dispose();
          },
        },
        this.#sliderInput.issuedThrough,
        this.#sliderProjectionRevisions.get(id) ?? 0,
      );
      this.#sliders.set(id, { node, generation, controller });
      try {
        controller.authored();
      } catch (error) {
        // Admission succeeds only after the initial authoritative projection.
        // A failed first projection leaves the host's staged control isolated
        // and removes the half-mounted controller. The next explicit flush
        // deliberately retries this same attachment with a later revision.
        this.#sliders.delete(id);
        this.#sliderAuthoredRevisions.delete(id);
        this.#sliderAdmissionPending = true;
        try {
          controller.cancel();
        } catch {
          // Preserve the projection failure that rejected admission.
        }
        throw error;
      }
    }
  }

  #receiveSlider(
    input: SliderControlInput,
    priorResponse: WidgetEventResponse = { type: "ignored" },
    shortcutConsumed = false,
  ): SliderControlResult {
    return this.#sliderInput.receive(
      input,
      priorResponse,
      shortcutConsumed,
      this.#sliderInputHooks(),
    );
  }

  /** A held slider key cut off (focus lost, disabled, hidden, suspended)
   *  settles its moved value once, as its key-up would have. Every caller
   *  must run it BEFORE the controller's suspend()/cancel()/cancelKeyboard():
   *  it runs the app's onChange through the hold's live operation, and once
   *  that operation is retired the settle is silently skipped. */
  #settleSliderHolds(id: WidgetId): void {
    if (this.#sliderInput.heldKeyCount === 0) return;
    this.#sliderInput.settleHeldKeys(id, this.#sliderInputHooks());
  }

  #sliderInputHooks(): MountedSliderInputHooks {
    return {
      target: (id) => {
        const entry = this.#sliders.get(id);
        if (!entry) return null;
        return {
          controller: entry.controller,
          current: () =>
            this.#sliders.get(id) === entry &&
            entry.node._root === this &&
            entry.node._attachmentGeneration === entry.generation,
          value: () => widgetKernel(entry.node).state.control.value ?? "0",
        };
      },
      dispatchPointer: (pointer) =>
        this.#dispatch(
          { type: "pointer", id: pointer.id, phase: pointer.phase, ...pointer.sample },
          false,
        ),
      requestFocus: (id) => {
        this.#requestPressFocus(id);
      },
      keyExecutor: () => this.renderer.inputConfig.sliderExecutor.key,
      prepareKey: (id, operation, key, phase) =>
        this.renderer.prepareSliderKey?.(this.#tree, { id, operation, key, phase }),
    };
  }

  #sliderSnapshot(node: WidgetNode): MountedSliderSnapshot {
    return {
      id: node.id,
      value: widgetKernel(node).state.control.value ?? "0",
      min: widgetKernel(node).state.control.min ?? 0,
      max: widgetKernel(node).state.control.max ?? 100,
      step: widgetKernel(node).state.control.step ?? 1,
      authoredRevision: this.#sliderAuthoredRevisions.get(node.id) ?? 0,
    };
  }

  updateCheckState(node: WidgetNode, patch: StatePatch): boolean {
    if (node.kind !== "checkbox" && node.kind !== "radio") return false;
    if (patch.type === "semantics" && "checked" in patch.changes) {
      const { checked: _checked, ...ordinary } = patch.changes;
      merge(widgetKernel(node).state.semantics, ordinary);
      merge(widgetKernel(node).state.semantics, {
        checked: widgetKernel(node).state.control.checked ?? false,
      });
      if (Object.keys(ordinary).length)
        this.queue({ type: "semantics", id: node.id, changes: ordinary });
      return true;
    }
    if (patch.type !== "control" || (!("checked" in patch.changes) && !("group" in patch.changes)))
      return false;
    const changes = patch.changes;
    const { checked, group, ...ordinary } = changes;
    merge(widgetKernel(node).state.control, ordinary);
    const hasChecked = Object.prototype.hasOwnProperty.call(changes, "checked");
    const hasGroup = Object.prototype.hasOwnProperty.call(changes, "group");
    // A write of the value it already has, while no check operation is in
    // flight, changes nothing anyone could see: no revision (which walks the
    // whole tree for the contract's values — 200 bound rows each writing
    // their cell's value walked it 200 times, F16.5). During an operation
    // the same write is an authored veto and must bump the revision.
    const current = widgetKernel(node).state.control;
    if (
      !this.#checkInput.busy &&
      this.#checkOperationRevisions.size === 0 &&
      (!hasChecked || (current.checked ?? false) === (checked ?? false)) &&
      (!hasGroup || (current.group ?? "") === (group ?? ""))
    ) {
      if (Object.keys(ordinary).length)
        this.queue({ type: "control", id: node.id, changes: ordinary });
      return true;
    }
    merge(widgetKernel(node).state.control, {
      ...(hasChecked ? { checked } : {}),
      ...(hasGroup ? { group } : {}),
    });
    if (Object.keys(ordinary).length)
      this.queue({ type: "control", id: node.id, changes: ordinary });
    this.#checkAuthoredGeneration++;
    this.#checkNodeRevisions.set(node.id, (this.#checkNodeRevisions.get(node.id) ?? 0) + 1);
    if (node.kind === "radio" && hasChecked && checked === true) {
      const authoredGroup = widgetKernel(node).state.control.group ?? "";
      if (authoredGroup) this.#checkController.markRadioSelectionIntent(authoredGroup);
    }
    this.#checkController.revise(
      this.#checkContract,
      widgetKernel(node).state.control.checked ? node.id : undefined,
    );
    return true;
  }

  updateCheckMembership(): void {
    this.#assertMembershipIndex();
    if (!this.#checkMembershipDirty) return;
    this.#checkMembershipDirty = false;
    const hasChecks = this.#checkNodes.size > 0;
    if (!hasChecks) {
      this.#orderedCheckNodes = [];
      this.#checkOrderDirty.clear();
    }
    if (!this.#hasChecks && !hasChecks) return;
    if (this.#membershipDebug)
      console.info("[kernel-membership] checks", this.node.id, this.#checkNodes.size);
    this.#checkAuthoredGeneration++;
    this.#checkController.revise(this.#checkContract);
    this.#hasChecks = this.#checkNodes.size > 0;
  }

  checkEligibilityChanged(node: WidgetNode, patch: StatePatch): void {
    const becameUnavailable =
      (patch.type === "control" && patch.changes.enabled === false) ||
      (patch.type === "semantics" &&
        (patch.changes.inert === true ||
          patch.changes.disabled === true ||
          patch.changes.hidden === true)) ||
      (patch.type === "layout" && patch.changes.hidden === true) ||
      (patch.type === "paint" && patch.changes.visibility === "hidden");
    if (!becameUnavailable) return;
    if (node.kind === "slider") {
      this.#settleSliderHolds(node.id);
      this.#sliders.get(node.id)?.controller.cancel();
      this.#sliderInput.cancelControl(node.id);
      return;
    }
    // Ancestor availability is GUI semantic policy. Retire every mounted
    // Slider operation in that subtree before a renderer mechanically hides it.
    for (const [id, slider] of this.#sliders) {
      let current: WidgetNode | null = slider.node.parent;
      while (current && current !== node) current = current.parent;
      if (current !== node) continue;
      this.#settleSliderHolds(id);
      slider.controller.cancel();
      this.#sliderInput.cancelControl(id);
    }
    if (node.kind !== "checkbox" && node.kind !== "radio") return;
    const operations = this.#checkInput.cancelKeyboard(node.id);
    this.#checkKeyOperations.delete(node.id);
    if (this.renderer.inputConfig.checkExecutor[node.kind].key === "native-peer")
      for (const operation of operations)
        this.renderer.prepareCheckKey?.(this.#tree, {
          id: node.id,
          operation,
          key: " ",
          phase: "cancel",
        });
  }

  /** Queue `parent`'s child list. Flush snapshots the live children:
   *  a renderer re-applies every child's state from them, and one captured
   *  now would undo a state write made later in the same batch whose patch
   *  was coalesced into an earlier slot (a Tree row's `selected`, set by an
   *  effect that runs after the rows were re-parented). */
  queueChildren(parent: WidgetNode): void {
    if (this.#stopped) return;
    // Already queued for this parent in this generation: flush reads its
    // live list, so subsequent changes need no new queue entry.
    if (
      this.#coalesced.has(`${String(parent.id)}:children`) &&
      this.#childrenSources.get(parent.id) === parent
    )
      return;
    this.#childrenSources.set(parent.id, parent);
    this.queue({ type: "snapshotChildren", id: parent.id });
  }

  queue(patch: PendingRenderPatch): void {
    if (this.#stopped) return;
    const queuedAt = DISPOSE_DEBUG && patch.type === "dispose" ? performance.now() : 0;
    flagLog(PATCH_DEBUG, "gui-patch", "queue", this.node.id, patch.type, patch.id, {
      flushing: this.#flushing,
      unmounting: this.#unmounting,
    });
    if (patch.type === "dispose") {
      this.#childrenSources.delete(patch.id);
      this.#buttonStates.delete(patch.id);
      this.#buttonKeyOperations.delete(patch.id);
      if (this.#coalescedIds.delete(patch.id)) {
        const prefix = `${String(patch.id)}:`;
        this.#coalesced.delete(`${prefix}layout`);
        this.#coalesced.delete(`${prefix}paint`);
        this.#coalesced.delete(`${prefix}content`);
        this.#coalesced.delete(`${prefix}control`);
        this.#coalesced.delete(`${prefix}semantics`);
        this.#coalesced.delete(`${prefix}interactions`);
        this.#coalesced.delete(`${prefix}children`);
      }
      for (const release of this.#orderedReleases.get(patch.id) ?? [])
        this.#cancelledReleases.add(release);
      this.#orderedReleases.delete(patch.id);
      this.#ordered.push(patch);
    } else if (
      patch.type === "layout" ||
      patch.type === "paint" ||
      patch.type === "content" ||
      patch.type === "control" ||
      patch.type === "semantics" ||
      patch.type === "interactions"
    ) {
      const key = `${String(patch.id)}:${patch.type}`;
      this.#coalescedIds.add(patch.id);
      this.#coalesced.set(key, coalesceStatePatch(this.#coalesced.get(key), patch));
    } else if (patch.type === "snapshotChildren" || patch.type === "children") {
      this.#coalescedIds.add(patch.id);
      this.#coalesced.set(`${String(patch.id)}:children`, patch);
    } else {
      this.#ordered.push(patch);
      const releases = this.#orderedReleases.get(patch.id) ?? [];
      releases.push(patch);
      this.#orderedReleases.set(patch.id, releases);
    }
    if (queuedAt) {
      this.#disposeQueueCount++;
      this.#disposeQueueMs += performance.now() - queuedAt;
    }
    // The active flush owns draining fresh generations. Scheduling here would
    // create an automatic retry after a bounded runaway drain fails.
    if (this.#flushing || this.#scheduled) return;
    this.#scheduled = true;
    const ticket = ++this.#scheduleTicket;
    if (this.environment) {
      this.#cancelScheduled = this.environment.services.scheduler.microtask(() => {
        if (ticket !== this.#scheduleTicket) return;
        this.#cancelScheduled = null;
        this.flush();
      });
    } else
      queueMicrotask(() => {
        if (ticket === this.#scheduleTicket) this.flush();
      });
  }

  #cancelFlushSchedule(): void {
    this.#scheduleTicket++;
    this.#scheduled = false;
    const cancel = this.#cancelScheduled;
    this.#cancelScheduled = null;
    cancel?.();
  }

  get batches(): number {
    return this.#batches;
  }

  /** Reentrant renderer and event callbacks may stop the root before the next read. */
  #isStopped(): boolean {
    return this.#stopped;
  }

  flush(): void {
    if (this.#stopped || this.#flushing) return;
    if (!this.#coalesced.size && !this.#ordered.length) {
      this.#flushQueued();
      return;
    }
    timeTurn("kernel.flush", () => {
      this.#flushQueued();
    });
  }

  #flushQueued(): void {
    this.#cancelFlushSchedule();
    this.#flushing = true;
    let generations = 0;
    // Realizing this root's own updates is its window's time.
    const budget = windowBudget();
    const charge = budget.begin(this.node.id, "update");
    try {
      while (!this.#isStopped() && (this.#coalesced.size || this.#ordered.length)) {
        if (generations++ >= MountedRoot.MAX_FLUSH_GENERATIONS) {
          // Leave the undrained generation queued, but do not let a microtask
          // retry an update cycle that has already proved runaway.
          this.#cancelFlushSchedule();
          throw new Error("Widget renderer exceeded 100 reentrant patch generations");
        }
        // Detach this generation before resolving lazy child snapshots. Any
        // queue() re-entering from that work belongs to the next generation.
        const coalesced = this.#coalesced;
        const childrenSources = this.#childrenSources;
        const cancelledReleases = this.#cancelledReleases;
        const ordered = cancelledReleases.size
          ? this.#ordered.filter((patch) => !cancelledReleases.has(patch))
          : this.#ordered;
        this.#coalesced = new Map();
        this.#coalescedIds = new Set();
        this.#childrenSources = new Map();
        this.#ordered = [];
        this.#orderedReleases = new Map();
        this.#cancelledReleases = new Set();
        if (DISPOSE_DEBUG && this.#disposeQueueCount)
          console.info("[kernel-dispose] queued patches", {
            count: this.#disposeQueueCount,
            queueMs: +this.#disposeQueueMs.toFixed(1),
            cancelledReleases: cancelledReleases.size,
          });
        this.#disposeQueueCount = 0;
        this.#disposeQueueMs = 0;
        const ready: RenderPatch[] = [];
        for (const patch of coalesced.values()) {
          if (patch.type !== "snapshotChildren" && patch.type !== "children") {
            ready.push(patch);
            continue;
          }
          const parent = childrenSources.get(patch.id);
          childrenSources.delete(patch.id);
          if (this.#unmounting)
            flagLog(PATCH_DEBUG, "gui-patch", "unmount children", this.node.id, patch.id, {
              parent: parent?.parent?.id,
              owned: parent?._root === this,
              lifecycle: parent?.lifecycle,
              reachable: parent === this.node || (parent ? this.node.contains(parent) : false),
              rootChildren: this.node.childNodes.map((child) => child.id),
            });
          // Its former root's ancestor patch removes the subtree. Applying a
          // stale child patch afterward would target an attachment now gone.
          if (
            !parent ||
            parent._root !== this ||
            parent.lifecycle === "disposed" ||
            (parent !== this.node && !this.node.contains(parent))
          ) {
            continue;
          }
          ready.push({
            type: "children",
            id: patch.id,
            children: parent.childNodes.map((child) => widgetKernel(child).snapshot()),
          });
        }
        // Likewise a state patch for a node no longer in this root: it was
        // removed after the change was queued. A node never flushed yet is
        // unknown to the renderer (Wrench's DesignSurface styles an item
        // wrapper, then takes it out to wait for its slot); one it knows is
        // detached there, and the children snapshot that places it again
        // carries its whole state.
        // The detached batch is handed to the renderer exactly once. If apply
        // throws, it may be partially realized and is deliberately not replayed;
        // independently queued reentrant work remains in the fresh queues.
        const batch: RenderPatch[] = [];
        for (const patch of ready) {
          if (patch.type === "children" || this.#nodesById.get(patch.id)?._root === this)
            batch.push(patch);
        }
        for (const patch of ordered) batch.push(patch);
        flagLog(
          PATCH_DEBUG,
          "gui-patch",
          "apply",
          this.node.id,
          batch.map((patch) => `${patch.type}:${String(patch.id)}`),
        );
        const selected = batch.flatMap((patch) =>
          patch.type === "semantics" && "selected" in patch.changes
            ? [`${String(patch.id)}=${String(patch.changes.selected)}`]
            : [],
        );
        if (selected.length)
          flagLog(SELECT_DEBUG, "tree-select", "apply batch", selected.join(" "));
        this.#batches++;
        this.renderer.apply(this.#tree, batch);
      }
    } finally {
      this.#flushing = false;
      budget.end(charge);
    }
    if (this.#sliderAdmissionPending && !this.#isStopped()) this.#syncSliders();
  }

  command(command: RenderCommand): RenderResult {
    const budget = windowBudget();
    const charge = budget.begin(this.node.id, "update");
    try {
      return this.#command(command);
    } finally {
      budget.end(charge);
    }
  }

  /** Time spent dispatching to this root's handlers is its window's: the root
   *  is the window frame, so its id is the frame id the budget is keyed by. */
  #charged<A extends unknown[], R>(
    kind: WindowBudgetKind,
    run: (...args: A) => R,
  ): (...args: A) => R {
    return (...args) => {
      const budget = windowBudget();
      const charge = budget.begin(this.node.id, kind);
      try {
        return run(...args);
      } finally {
        budget.end(charge);
      }
    };
  }

  #command(command: RenderCommand): RenderResult {
    this.flush();
    if (this.#stopped) throw new Error("Widget tree was unmounted while flushing a command");
    if (this.#inputScope && (command.type === "focus" || command.type === "blur")) {
      if (command.type === "focus" && !this.#frameTakesKeys()) {
        this.#requestedFocus = { id: command.id, preventScroll: command.preventScroll ?? false };
        ownerDbg("held", { frame: this.node.id, id: command.id });
        return { type: "none" };
      }
      // A later focus, or a blur of the widget, supersedes one still waiting.
      if (command.type === "focus" || this.#requestedFocus?.id === command.id)
        this.#dropRequestedFocus();
      if (command.type === "blur") {
        const current = this.#inputScope.focus.current();
        if (current?.root !== this || current.id !== command.id) return { type: "none" };
      }
      this.#requestFocus(
        command.type === "focus" ? command.id : null,
        true,
        command.type === "focus" ? command.preventScroll : undefined,
        "center-if-needed",
      );
      return { type: "none" };
    }
    if (
      this.#inputScope &&
      command.type === "activate" &&
      this.#find(command.id)?.kind === "button"
    ) {
      const operation = ++this.#buttonOperations;
      const result = this.#transitionButton(
        { type: "button-programmatic-activation", id: command.id, operation },
        { type: "ignored" },
      );
      if (result.effect.type === "request-native-activation")
        this.renderer.requestButtonActivation?.(this.#tree, command.id, operation);
      return { type: "none" };
    }
    const checkTarget = command.type === "activate" ? this.#find(command.id) : null;
    if (checkTarget?.kind === "checkbox" || checkTarget?.kind === "radio") {
      this.#receiveCheck({
        type: "check-programmatic-activation",
        id: command.id,
        operation: ++this.#checkOperations,
      });
      return { type: "none" };
    }
    return this.renderer.command(this.#tree, command);
  }

  alive = (): boolean => this.#started && !this.#stopped;

  outsidePressCandidates = (targetWidgets: readonly WidgetId[]): readonly WidgetId[] => {
    if (!this.alive()) return [];
    const ids: WidgetId[] = [];
    const visit = (node: WidgetNode): void => {
      if (
        widgetKernel(node).state.interactions.outsidePress &&
        !targetWidgets.includes(node.id) &&
        this.#eligible(node)
      )
        ids.push(node.id);
      for (const child of node.childNodes) visit(child);
    };
    visit(this.node);
    return ids;
  };

  deliverOutsidePress = this.#charged(
    "event",
    (id: WidgetId, report: PointerDownReport): WidgetEventResponse =>
      this.#dispatch({
        type: "outside-press",
        id,
        clientX: report.clientX,
        clientY: report.clientY,
        targetWidgets: report.targetWidgets,
      }),
  );

  captureRoute = (id: WidgetId): (() => boolean) => this.#captureRoute(id).isCurrent;

  #heldKeyOperations(id: WidgetId): readonly HeldKeyOperationReceipt[] {
    if (!this.#started || this.#stopped) return Object.freeze([]);
    const target = this.#find(id);
    if (!target || target._root !== this || target.lifecycle !== "mounted")
      return Object.freeze([]);
    const receipts: HeldKeyOperationReceipt[] = [];
    if (target.kind === "button") {
      const state = this.#buttonStates.get(id);
      const operations = new Set(
        [state?.keyArm?.operation, state?.pendingNativeKeyOperation].filter(
          (operation): operation is number => operation !== null && operation !== undefined,
        ),
      );
      for (const operation of operations)
        receipts.push(Object.freeze({ coordinator: "button", operation }));
    } else if (target.kind === "checkbox" || target.kind === "radio") {
      const operation = this.#checkKeyOperations.get(id);
      if (operation !== undefined && this.#checkInput.liveOperations(id).includes(operation))
        receipts.push(Object.freeze({ coordinator: "check", operation }));
    } else if (target.kind === "slider") {
      const operation = this.#sliders.get(id)?.controller.heldKeyOperation();
      if (operation !== null && operation !== undefined)
        receipts.push(Object.freeze({ coordinator: "slider", operation }));
    }
    return Object.freeze(receipts);
  }

  focusLost = (id: WidgetId): void => {
    if (this.#tabEscapeArmed === id) {
      tabDbg("disarm", { reason: "focus-lost", focused: id });
      this.#tabEscapeArmed = null;
    }
    // Direct delivery has no broker-owned sequence receipt yet. Broker roots
    // retire exact journaled operations after every stale route is invalidated.
    if (this.renderer.inputConfig.keyboardDelivery === "direct") {
      const state = this.#buttonStates.get(id);
      if (state) {
        const cancelled = transitionButton(
          state,
          { type: "button-cancel", reason: "focus-loss" },
          {
            eligible: false,
            response: { type: "ignored" },
            shortcutConsumed: false,
            executor: "shared",
          },
        );
        this.#buttonStates.set(id, cancelled.state);
        this.#buttonKeyOperations.delete(id);
        this.renderer.projectButtonPressed?.(this.#tree, id, false);
      }
      const check = this.#find(id);
      if (check?.kind === "checkbox" || check?.kind === "radio") {
        const operations = this.#checkInput.cancelKeyboard(id);
        this.#checkKeyOperations.delete(id);
        if (this.renderer.inputConfig.checkExecutor[check.kind].key === "native-peer")
          for (const operation of operations)
            this.renderer.prepareCheckKey?.(this.#tree, {
              id,
              operation,
              key: " ",
              phase: "cancel",
            });
      }
      // A held key cut off by the focus leaving settles first.
      this.#settleSliderHolds(id);
      this.#sliders.get(id)?.controller.cancelKeyboard();
      this.#sliderInput.cancelControl(id);
    }
    if (this.ownsFocus(id)) this.#dispatch({ type: "focus", id, focused: false });
  };

  focusGained = (id: WidgetId): void => {
    this.#pressAnchor = null;
    if (this.ownsFocus(id)) this.#dispatch({ type: "focus", id, focused: true });
  };

  #commitFocus(change: FocusChange<RootKeyRoute>): void {
    const same =
      change.previous?.root === change.current?.root && change.previous?.id === change.current?.id;
    if (same) return;
    if (ownerDebugEnabled())
      ownerDbg("shared", {
        from: change.previous
          ? `${String(change.previous.root.budgetFrame ?? "unframed")}:${String(change.previous.id)}`
          : null,
        to: change.current
          ? `${String(change.current.root.budgetFrame ?? "unframed")}:${String(change.current.id)}`
          : null,
      });
    const scope = this.#inputScope;
    if (!scope) return;
    const intended = scope.focus.capture();
    const intendedOwner = intended.owner;
    if (
      intendedOwner?.root !== change.current?.root ||
      intendedOwner?.id !== change.current?.id ||
      !intended.current()
    )
      return;
    const finishRetirement = scope.invalidateStaleRoutes();
    let failed = false;
    let primary: unknown;
    const publish = (): void => {
      if (!intended.current()) return;
      change.previous?.root.focusLost(change.previous.id);
      if (!intended.current() || !intendedOwner) return;
      const alive = intendedOwner.root.alive();
      if (!intended.current()) return;
      const eligible = alive && intendedOwner.root.focusEligible(intendedOwner.id);
      if (!intended.current()) return;
      if (!eligible) {
        this.#commitFocus(scope.focus.observe(intendedOwner, false));
        return;
      }
      intendedOwner.root.focusGained(intendedOwner.id);
    };
    try {
      publish();
    } catch (error) {
      failed = true;
      primary = error;
    }
    const cleanup = finishRetirement();
    if (failed) {
      if (cleanup.length)
        throw new AggregateError([primary, ...cleanup], "Focus transition failed");
      throw primary;
    }
    if (cleanup.length === 1) throw cleanup[0];
    if (cleanup.length > 1) throw new AggregateError(cleanup, "Focus route retirement failed");
  }

  #ownsFocusRequest(token: number): boolean {
    return this.#focusRequest?.token === token;
  }

  #requestFocus(
    id: WidgetId | null,
    focusVisible: boolean,
    preventScroll?: boolean,
    reveal?: FocusReveal,
    complete?: (confirmed: boolean) => void,
  ): boolean {
    if (
      reveal &&
      id !== null &&
      preventScroll !== true &&
      this.renderer.inputConfig.scrollExecutor.reveal === "shared"
    ) {
      const then = complete;
      complete = (confirmed) => {
        if (confirmed && this.ownsFocus(id)) this.#revealFocus(id, reveal);
        then?.(confirmed);
      };
    }
    if (!this.#inputScope || !this.renderer.requestFocus) {
      complete?.(false);
      return false;
    }
    if (id !== null && (this.#retiringInput.has(id) || !this.focusEligible(id))) {
      complete?.(false);
      return false;
    }
    if (this.#focusRequest) this.#completeFocusRequest(this.#focusRequest.token, false);
    const request = this.#inputScope.focus.request(id === null ? null : { root: this, id });
    this.#focusRequest = request;
    if (complete) this.#focusCompletions.set(request.token, complete);
    const outcome = this.renderer.requestFocus(this.#tree, {
      token: request.token,
      id,
      ...(preventScroll === undefined ? {} : { preventScroll }),
      focusVisible,
    });
    if (outcome === "pending") return true;
    if (!this.#ownsFocusRequest(request.token)) {
      const current = this.#inputScope.focus.current();
      const confirmed =
        request.owner === null
          ? current === null
          : current?.root === request.owner.root && current.id === request.owner.id;
      this.#completeFocusRequest(request.token, confirmed);
      return confirmed;
    }
    this.#focusRequest = null;
    const confirmed =
      outcome === "confirmed" &&
      (request.owner === null ||
        (request.owner.root.alive() && request.owner.root.focusEligible(request.owner.id)));
    this.#commitFocus(this.#inputScope.focus.resolve(request, confirmed));
    const actual = this.#inputScope.focus.current();
    const actualConfirmed =
      request.owner === null
        ? actual === null
        : actual?.root === request.owner.root && actual.id === request.owner.id;
    this.#completeFocusRequest(request.token, actualConfirmed);
    return actualConfirmed;
  }

  #completeFocusRequest(token: number, confirmed: boolean): void {
    const complete = this.#focusCompletions.get(token);
    this.#focusCompletions.delete(token);
    complete?.(confirmed);
  }

  keyRoute(): RootKeyRoute {
    return this;
  }

  selectInputLead(selected: boolean, fallback: WidgetRoot | null = null): void {
    if (!this.#inputScope || this.#stopped) return;
    this.#inputScope.selectLead(this, selected, fallback?.keyRoute() ?? null);
    this.#cancelLeadRestore?.();
    this.#cancelLeadRestore = null;
    if (selected && this.#releasedFocus !== null) this.#scheduleLeadRestore();
    if (selected && (this.#requestedFocus || !this.#initialFocusDone) && this.#frameTakesKeys())
      this.#scheduleRequestedFocus();
  }

  noteWindowPressActivation(pointerId: number, activated: boolean): void {
    if (this.#stopped) return;
    // The click follows pointer-up, and some pointers never produce one. Keep
    // only the latest admission so an unclicked pointer cannot accumulate.
    this.#windowPressActivation = { pointerId, activated };
  }

  releaseInputFocus(): void {
    if (!this.#inputScope || this.#stopped) return;
    // Only a focus this root holds: a null request clears the scope's focus
    // whoever owns it.
    const current = this.#inputScope.focus.current();
    if (current?.root !== this) return;
    this.#releasedFocus = current.id;
    this.#requestFocus(null, false);
  }

  /** The window leads again (its titlebar, its taskbar button, a press in
   *  it): the widget it gave up the focus from gets it back, as a window
   *  system returns the keys to a window's last focused control. Deferred
   *  past the activating input, so a press that focuses something in the
   *  window itself wins and nothing is focused twice. */
  #scheduleLeadRestore(): void {
    const run = () => {
      this.#cancelLeadRestore = null;
      const id = this.#releasedFocus;
      this.#releasedFocus = null;
      if (id === null || this.#stopped || !this.#inputScope) return;
      if (this.#inputScope.focus.current()?.root === this) return;
      if (!this.focusEligible(id)) return;
      this.#requestFocus(id, false, true);
    };
    if (this.environment)
      this.#cancelLeadRestore = this.environment.services.scheduler.delay(0, run);
    else {
      const timer = setTimeout(run, 0);
      this.#cancelLeadRestore = () => {
        clearTimeout(timer);
      };
    }
  }

  cancelInput(node: WidgetNode, options: { preserveLegacyFocus?: boolean } = {}): boolean {
    const requested = this.#inputScope?.focus.requested();
    const currentFocus = this.#inputScope?.focus.current();
    const requestedId = requested?.root === this ? requested.id : null;
    const currentFocusId = currentFocus?.root === this ? currentFocus.id : null;
    const hasMaps =
      this.#editors.size > 0 ||
      this.#buttonStates.size > 0 ||
      this.#buttonKeyOperations.size > 0 ||
      this.#richEditors.size > 0;
    const hasActive = (cur: WidgetNode): boolean => {
      const id = cur.id;
      if (
        id === requestedId ||
        id === currentFocusId ||
        cur.kind === "checkbox" ||
        cur.kind === "radio" ||
        cur.kind === "slider" ||
        (hasMaps &&
          (this.#editors.has(id) ||
            this.#buttonStates.has(id) ||
            this.#buttonKeyOperations.has(id) ||
            this.#richEditors.has(id)))
      )
        return true;
      for (const child of cur.childNodes) if (hasActive(child)) return true;
      return false;
    };
    if (!hasActive(node)) return false;
    const nodes: WidgetNode[] = [];
    const visit = (current: WidgetNode): void => {
      nodes.push(current);
      for (const child of current.childNodes) visit(child);
    };
    visit(node);
    const ids = new Set(nodes.map((current) => current.id));
    let mayRunCallbacks = nodes.some((current) => this.#editors.has(current.id));
    for (const id of ids) this.#retiringInput.add(id);
    try {
      let releasedFocus: WidgetId | null = null;
      if (this.#inputScope) {
        const requested = this.#inputScope.focus.requested();
        const preserveRequested = Boolean(
          options.preserveLegacyFocus &&
          requested?.root === this &&
          ids.has(requested.id) &&
          !isMigratedInputKind(this.#find(requested.id)?.kind),
        );
        if (requested?.root === this && ids.has(requested.id) && !preserveRequested) {
          mayRunCallbacks = true;
          if (this.#focusRequest?.owner?.root === this && ids.has(this.#focusRequest.owner.id))
            this.#focusRequest = null;
          this.#commitFocus(this.#inputScope.focus.observe(requested, false));
        }
        const current = this.#inputScope.focus.current();
        const preserveCurrent = Boolean(
          options.preserveLegacyFocus &&
          current?.root === this &&
          ids.has(current.id) &&
          !isMigratedInputKind(this.#find(current.id)?.kind),
        );
        if (current?.root === this && ids.has(current.id) && !preserveCurrent) {
          mayRunCallbacks = true;
          releasedFocus = current.id;
          this.#commitFocus(this.#inputScope.focus.observe(current, false));
        }
      }
      for (const current of nodes) {
        if (this.#buttonStates.has(current.id))
          this.renderer.projectButtonPressed?.(this.#tree, current.id, false);
        this.#buttonStates.delete(current.id);
        this.#buttonKeyOperations.delete(current.id);
        if (current.kind === "checkbox" || current.kind === "radio") {
          this.renderer.projectCheckPressed?.(this.#tree, current.id, false);
          this.#checkInput.retireControl(current.id);
          this.#checkKeyOperations.delete(current.id);
          this.#checkNodeRevisions.delete(current.id);
          for (const [operation, revisions] of this.#checkOperationRevisions)
            if (revisions.has(current.id)) this.#checkOperationRevisions.delete(operation);
        }
        if (current.kind === "slider") {
          const slider = this.#sliders.get(current.id);
          slider?.controller.cancel();
          this.#sliders.delete(current.id);
          this.#sliderAuthoredRevisions.delete(current.id);
          this.#sliderInput.cancelControl(current.id);
        }
      }
      if (releasedFocus !== null) this.#releaseHostFocus(releasedFocus);
    } finally {
      for (const current of nodes) {
        const owner = this.#editors.get(current.id);
        if (owner) {
          // The editor may be on its way to another group or window; the
          // session that takes it there continues this one's history.
          carriedEditing.set(current, owner.session.carry());
          owner.session.dispose();
        }
        this.#editors.delete(current.id);
        this.#retireRichEditor(current.id);
        this.#retiringInput.delete(current.id);
      }
    }
    return mayRunCallbacks;
  }

  /** A disposed widget had the keyboard: nothing has it now, and keys go to
   *  the window again. The renderer's own report comes with the next frame,
   *  for a widget this root no longer knows. */
  releaseDisposedFocus(): void {
    const scope = this.#inputScope;
    const owner = scope?.focus.current();
    if (!scope || owner?.root !== this || this.#find(owner.id)) return;
    this.#commitFocus(scope.focus.observe(owner, false));
  }

  #ownsFocusRelease(token: number): boolean {
    return this.#focusRelease?.token === token;
  }

  #releaseHostFocus(id: WidgetId): void {
    if (!this.renderer.requestFocus || this.#stopped) return;
    const release = { token: --this.#focusReleaseToken, id };
    this.#focusRelease = release;
    const outcome = this.renderer.requestFocus(this.#tree, {
      token: release.token,
      id: null,
      releaseId: id,
      focusVisible: false,
    });
    if (outcome !== "pending" && this.#ownsFocusRelease(release.token)) this.#focusRelease = null;
  }

  restoreFocus = (id: WidgetId): boolean => this.#requestFocus(id, false);

  /** The focus a pointer press on a control requests, unless the control
   *  declares `pressFocus: "keep"` (a toolbar button acting on the focused
   *  editor): then the focus stays where it is. */
  #requestPressFocus(id: WidgetId, preventScroll?: boolean): void {
    const target = this.#find(id);
    if (target && widgetKernel(target).state.control.pressFocus === "keep") return;
    this.#requestFocus(id, false, preventScroll);
  }

  #isPrimaryPress(event: WidgetEvent): boolean {
    if (event.type === "pointer") return event.phase === "down" && event.button === 0;
    if (event.type === "vector-canvas-pointer")
      return event.sample.phase === "down" && event.sample.button === 0;
    return false;
  }

  #inWindowBody(target: WidgetNode): boolean {
    for (let node: WidgetNode | null = target; node; node = node.parent)
      if (node.kind === "window-body") return true;
    return false;
  }

  /** A primary press takes the focus for the nearest focus stop around the
   *  pressed widget: one that declares `pressFocus: "take"` (an editing
   *  surface such as a drawing), or a container stop (a list, grid, tree or
   *  table, whose rows never take the focus) when the renderer's
   *  `pressFocusExecutor` is shared — a browser focuses a container stop by
   *  itself, a renderer with no native focus (Skia) does not. A control with a focus executor of its own (a button, a
   *  check, a field, a capability with a private peer) keeps the press. */
  #focusPressedSurface(pressed: WidgetNode): void {
    for (let node: WidgetNode | null = pressed; node && node._root === this; node = node.parent) {
      const { control } = widgetKernel(node).state;
      const container =
        this.renderer.inputConfig.pressFocusExecutor === "shared" &&
        control.pressFocus === undefined &&
        !NATURAL_TAB_STOP_KINDS.has(node.kind) &&
        !OWN_PRESS_FOCUS_KINDS.has(node.kind) &&
        declaresTabStop(node);
      if (control.pressFocus === "take" || container) {
        if (ownerDebugEnabled())
          ownerDbg("press-walk", { pressed: pressed.id, take: `${String(node.id)}:${node.kind}` });
        const owner = this.#inputScope?.focus.current();
        if (owner?.root === this && owner.id === node.id) return;
        // Without scrolling: a surface larger than its view (an artboard)
        // must not move under the pointer between the press and its gesture.
        this.#requestPressFocus(node.id, true);
        return;
      }
      if (control.pressFocus !== undefined || node.kind === "button" || declaresTabStop(node)) {
        if (ownerDebugEnabled())
          ownerDbg("press-walk", { pressed: pressed.id, keep: `${String(node.id)}:${node.kind}` });
        return;
      }
    }
    if (ownerDebugEnabled()) ownerDbg("press-walk", { pressed: pressed.id, stop: null });
    // Release text editing when a primary press lands on ordinary content.
    // Other keyboard focus owners (such as a container during a pointer
    // chord) retain their focus. Explicit keep-focus controls returned above.
    if (this.renderer.inputConfig.pressFocusExecutor === "shared") {
      const owner = this.#inputScope?.focus.current();
      if (owner?.root === this) {
        const node = this.#find(owner.id);
        if (node && (this.textEditState(node) !== null || this.#richEditors.has(owner.id))) {
          // The window's own chrome is not content: closing, moving or
          // resizing it leaves the caret in the content.
          if (this.#inWindowBody(node) && !this.#inWindowBody(pressed)) return;
          this.#requestFocus(null, false, true);
        }
      }
    }
  }

  ownsFocus = (id: WidgetId): boolean => {
    const target = this.#find(id);
    return Boolean(target && target._root === this && target.lifecycle === "mounted");
  };

  focusEligible = (id: WidgetId): boolean => {
    // Suggestions for a field: it keeps the focus while one is picked.
    if (widgetKernel(this.node).state.interactions.keysWithOpener) return false;
    const target = this.#find(id);
    return Boolean(
      target &&
      (target.kind !== "slider" || this.#sliders.has(id)) &&
      this.#eligible(target) &&
      this.#realizedAvailable(id) &&
      widgetKernel(target).state.semantics.disabled !== true &&
      widgetKernel(target).state.semantics.hidden !== true,
    );
  };

  #eligible(target: WidgetNode, presentation = false): boolean {
    const windowOptions =
      this.node.kind === "application-window"
        ? widgetKernel(this.node).state.content.windowFrame
        : undefined;
    const windowState = this.#windowState?.accepted;
    if (this.node.kind === "application-window") {
      const frame = this.#windowState?.accepted;
      if (!frame) return false;
      if (!frame.visible || frame.minimized || frame.closed || frame.offDesktop) return false;
      if (frame.collapsed) {
        let ancestor: WidgetNode | null = target;
        while (ancestor && ancestor !== this.node) {
          if (ancestor.kind === "window-body") return false;
          ancestor = ancestor.parent;
        }
      }
    }
    let current: WidgetNode | null = target;
    while (current) {
      const projectedHidden =
        windowOptions &&
        windowState &&
        (current.kind === "window-titlebar" ||
          current.kind === "window-resize" ||
          current.kind === "window-collapse")
          ? windowFramePartPresentation(windowOptions, windowState, current.kind).hidden === true
          : false;
      if (
        current._root !== this ||
        current.lifecycle !== "mounted" ||
        (!presentation && widgetKernel(current).state.control.enabled === false) ||
        widgetKernel(current).state.layout.hidden === true ||
        widgetKernel(current).state.semantics.inert === true ||
        widgetKernel(current).state.paint.visibility === "hidden" ||
        projectedHidden
      )
        return false;
      if (current === this.node) return true;
      current = current.parent;
    }
    return false;
  }

  /** Whether this root's window frame can take the keys: shown, not
   *  minimized, closed or on another desktop. A root that is not a window
   *  always can. */
  #frameTakesKeys(): boolean {
    if (this.node.kind !== "application-window") return true;
    const frame = this.#windowState?.accepted;
    return Boolean(
      frame && frame.visible && !frame.minimized && !frame.closed && !frame.offDesktop,
    );
  }

  /** The frame shows, or leads while shown: initial focus (for dialog
   *  presentations and windows naming `initialFocus`) and any focus a program
   *  asked for before the frame could take keys land here, past the
   *  transition. A focus taken in the window meanwhile (a press in it) is
   *  newer and wins. */
  #scheduleRequestedFocus(): void {
    if (this.#cancelRequestedFocus) return;
    const run = () => {
      this.#cancelRequestedFocus = null;
      if (this.#stopped || !this.#inputScope || !this.#frameTakesKeys()) return;
      const current = this.#inputScope.focus.current();
      // Shown without leading (a float reopened beside its owner, a window
      // coming back with its desktop) while another window holds the
      // focus: it waits until this one leads rather than take it away.
      if (current && current.root !== this && !this.#inputScope.leads(this)) {
        if (this.#requestedFocus)
          ownerDbg("held-waiting", { frame: this.node.id, id: this.#requestedFocus.id });
        return;
      }
      const request = this.#requestedFocus;
      this.#requestedFocus = null;
      if (!this.#initialFocusDone) {
        this.#initialFocusDone = true;
        const hooks = this.node._windowDialogHooks();
        if (hooks) {
          if (current?.root === this) {
            if (request) ownerDbg("held-superseded", { frame: this.node.id, id: request.id });
            ownerDbg("initial", {
              frame: this.node.id,
              rule: "existing",
              id: current.id,
              landed: true,
            });
            return;
          }
          // Rule 1: explicit Window.initialFocus(widget), if set and eligible.
          const explicit = hooks.initialFocusTarget();
          if (explicit && explicit._root === this && this.#eligible(explicit)) {
            const landed = this.#requestFocus(explicit.id, true, false, "center-if-needed");
            ownerDbg("initial", {
              frame: this.node.id,
              rule: "explicit",
              id: explicit.id,
              landed,
            });
            return;
          }
          // Rule 2: a focus already requested during Load wins unchanged.
          if (request) {
            const landed = this.#requestFocus(
              request.id,
              true,
              request.preventScroll,
              "center-if-needed",
            );
            ownerDbg("initial", {
              frame: this.node.id,
              rule: "requested",
              id: request.id,
              landed,
            });
            ownerDbg("held-landed", { frame: this.node.id, id: request.id, landed });
            return;
          }
          // Rules 3 & 4 apply only to dialog presentations (sheet or modal).
          if (hooks.isDialogPresentation()) {
            const contentRoot = this.node._rootKeyTarget() ?? this.node;
            // Rule 3: first eligible text-field / text-area in tree order,
            // with its text selected.
            const field = this.#firstDialogField(contentRoot);
            if (field) {
              const landed = this.#requestFocus(field.id, true, false, "center-if-needed");
              if (landed) {
                const value = widgetKernel(field).state.control.value ?? "";
                field.setTextSelection({ start: 0, end: value.length });
              }
              ownerDbg("initial", {
                frame: this.node.id,
                rule: "field",
                id: field.id,
                landed,
              });
              return;
            }
            // Rule 4: the window's default button (eligible, enabled).
            const defaultButton = this.#findWindowAction("default");
            if (defaultButton) {
              const landed = this.#requestFocus(defaultButton.id, true, false, "center-if-needed");
              ownerDbg("initial", {
                frame: this.node.id,
                rule: "default-button",
                id: defaultButton.id,
                landed,
              });
              return;
            }
            // Rule 5: nothing.
            ownerDbg("initial", { frame: this.node.id, rule: "none", id: null, landed: false });
            return;
          }
        }
      }
      if (!request) return;
      if (current?.root === this) {
        ownerDbg("held-superseded", { frame: this.node.id, id: request.id });
        return;
      }
      const landed = this.#requestFocus(
        request.id,
        true,
        request.preventScroll,
        "center-if-needed",
      );
      ownerDbg("held-landed", { frame: this.node.id, id: request.id, landed });
    };
    if (this.environment)
      this.#cancelRequestedFocus = this.environment.services.scheduler.microtask(run);
    else {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) run();
      });
      this.#cancelRequestedFocus = () => {
        cancelled = true;
      };
    }
  }

  #firstDialogField(root: WidgetNode): WidgetNode | null {
    const state = widgetKernel(root).state;
    if (
      (root.kind === "text-field" || root.kind === "text-area") &&
      this.#eligible(root) &&
      state.semantics.disabled !== true &&
      state.semantics.hidden !== true
    )
      return root;
    for (const child of root.childNodes) {
      const found = this.#firstDialogField(child);
      if (found) return found;
    }
    return null;
  }

  #dropRequestedFocus(): void {
    this.#requestedFocus = null;
    this.#cancelRequestedFocus?.();
    this.#cancelRequestedFocus = null;
  }

  #realizedAvailable(id: WidgetId): boolean {
    const facts = this.renderer.readInputAvailability?.(this.#tree, id);
    return Boolean(facts?.attached && facts.displayed);
  }

  /** The frame a key routed here is charged to: this root is the window frame. */
  get budgetFrame(): WidgetId {
    return this.node.id;
  }

  publicKey = (id: WidgetId, input: KeyInput): WidgetEventResponse => {
    // Keyboard cues (the focus ring) show once the user types or navigates;
    // a modifier alone or a command chord (Ctrl+S) is not keyboard use, as
    // :focus-visible has it.
    if (
      input.kind === "down" &&
      !CUE_SILENT_KEYS.has(input.key) &&
      !input.ctrl &&
      !input.meta &&
      !input.alt
    )
      this.renderer.keyboardUsed?.(this.#tree);
    return this.#dispatch({
      type: "key",
      id,
      kind: input.kind,
      key: input.key,
      code: input.code,
      keyCode: input.keyCode,
      location: input.location,
      inText: input.inText,
      inLocalControl: input.inLocalControl,
      repeat: input.repeat,
      composing: input.composing,
      modifiers: {
        shift: input.shift,
        alt: input.alt,
        ctrl: input.ctrl,
        meta: input.meta,
      },
    });
  };

  rootKey = (input: KeyInput): WidgetEventResponse => {
    const target = this.node._rootKeyTarget();
    if (!target || target._root !== this || !this.#windowRootInputAvailable())
      return { type: "ignored" };
    return this.publicKey(target.id, input);
  };

  keyDefault = (id: WidgetId, input: KeyInput): ControlKeyDefault =>
    this.#find(id)?._keyDefault(input) ?? genericKeyDefault(input);

  keyAlive = (id: WidgetId): boolean => this.#find(id)?._root === this;

  runDeferredCommands = (input: KeyInput, id: WidgetId | null): boolean =>
    this.node._runDeferredKeyCommands(input, id);

  /** Replay a held default against the original node, never the new focus. */
  replayKeyDefault = (id: WidgetId | null, sample: KeyInput): string => {
    const node = id === null ? null : this.#find(id);
    if (node && node._root === this && node._keyDefault(sample) === "replay") {
      node._replayKey(sample);
      return "control";
    }
    if (!windowKey(sample)) return "none";
    if (sample.alt && !sample.ctrl && !sample.meta) {
      const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(sample.code);
      return m && this.pressAccessKey(m.at(1) ?? m.at(2) ?? "") ? "access" : "none";
    }
    if (sample.key === "Enter") {
      const modAccept = (sample.ctrl || sample.meta) && !sample.alt && !sample.shift;
      if (!modAccept && (sample.ctrl || sample.meta || sample.alt || sample.shift)) return "none";
      if (sample.inMultilineText && !modAccept) return "none";
      if (!modAccept && (node?.kind === "button" || node?.kind === "link")) return "none";
      return this.pressWindowAction("default") ? "default" : "none";
    }
    if (sample.key === "Escape" && !sample.ctrl && !sample.meta && !sample.alt && !sample.shift) {
      if (this.pressWindowAction("cancel")) return "cancel";
      const hooks = this.node._windowDialogHooks();
      if (hooks?.isDialogPresentation() && hooks.hasCloseBox()) {
        hooks.pressCloseBox();
        return "cancel";
      }
      return "none";
    }
    return "none";
  };

  localKeyContext = (id: WidgetId, _input: KeyInput): boolean => this.#find(id)?.kind === "slider";

  shortcut = (input: KeyInput): WidgetEventResponse => {
    if (!this.#windowRootInputAvailable()) return { type: "ignored" };
    const handler = this.node._windowKeyHandler();
    if (!handler || input.kind !== "down") return { type: "ignored" };
    return (
      handler({
        key: input.key,
        code: input.code,
        ctrl: input.ctrl,
        meta: input.meta,
        alt: input.alt,
        shift: input.shift,
        inText: input.inText,
        inLocalControl: input.inLocalControl,
      }) ?? { type: "ignored" }
    );
  };

  /** Whether the focused control declared that it executes an unmodified Tab
   *  itself. A chord always belongs to traversal. */
  #controlConsumesTab(id: WidgetId, input: KeyInput): boolean {
    if (input.ctrl || input.meta || input.alt) return false;
    if (this.#editors.get(id)?.session.tabFocusMode) return false;
    const node = this.#find(id);
    return !!node && widgetKernel(node).state.control.tabKey === "input";
  }

  /** Do what an access key does in this root (a window): the first control,
   *  in tree order, whose caption marks `key` and that the user can reach —
   *  a label's control takes the focus; a button, checkbox or radio takes
   *  the focus and is pressed; anything else takes the focus. False when
   *  nothing answers it. */
  pressAccessKey = (key: string): boolean => {
    const wanted = key.toLowerCase();
    const visit = (node: WidgetNode): WidgetNode | null => {
      if (widgetKernel(node).state.semantics.accessKey === wanted && this.#eligible(node))
        return node;
      for (const child of node.childNodes) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    const target = visit(this.node);
    if (!target) return false;
    const labelled = widgetKernel(target).state.semantics.accessTarget;
    if (labelled !== undefined) {
      const control = this.#find(labelled);
      if (!control || !this.#eligible(control)) return false;
      control.focus();
      return true;
    }
    target.focus();
    if (target.kind === "button" || target.kind === "checkbox" || target.kind === "radio")
      target.activate();
    return true;
  };

  #findWindowAction(action: "default" | "cancel"): WidgetNode | null {
    const visit = (node: WidgetNode): WidgetNode | null => {
      const state = widgetKernel(node).state;
      if (
        node.kind === "button" &&
        state.control.windowAction === action &&
        this.#eligible(node) &&
        state.semantics.disabled !== true &&
        state.semantics.hidden !== true
      )
        return node;
      for (const child of node.childNodes) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this.node);
  }

  /** Press the first eligible button in this root (a window) that declares
   *  `windowAction: action`. False when there is none. */
  pressWindowAction = (action: "default" | "cancel"): boolean => {
    const target = this.#findWindowAction(action);
    if (!target) return false;
    target.activate();
    return true;
  };

  /** Enter or Escape that nothing handled: the window's default or cancel
   *  button (and for a dialog presentation with no cancel button, Escape
   *  presses the close box). Enter on a focused button is that button's, and
   *  in a multi-line field it is a new line unless Ctrl/Cmd is held; Escape
   *  that armed a Tab escape from an editor is the editor's. */
  #windowActionDefault(
    focused: WidgetId | null,
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
  ): KeyRoutingResult | null {
    if (input.kind !== "down" || input.repeat || input.composing) return null;
    if (response.type === "prevent-default" || response.type === "consume" || shortcutConsumed)
      return null;
    if (input.key === "Enter") {
      const modAccept = (input.ctrl || input.meta) && !input.alt && !input.shift;
      if (!modAccept && (input.ctrl || input.meta || input.alt || input.shift)) return null;
      if (input.inMultilineText && !modAccept) return null;
      if (
        !modAccept &&
        focused !== null &&
        ["button", "link"].includes(this.#find(focused)?.kind ?? "")
      )
        return null;
      return this.pressWindowAction("default") ? this.#keyResult(true, "suppress", response) : null;
    }
    if (input.key === "Escape") {
      if (input.ctrl || input.meta || input.alt || input.shift) return null;
      if (this.#tabEscapeArmed !== null) return null;
      if (this.pressWindowAction("cancel")) return this.#keyResult(true, "suppress", response);
      const hooks = this.node._windowDialogHooks();
      if (hooks?.isDialogPresentation() && hooks.hasCloseBox()) {
        hooks.pressCloseBox();
        return this.#keyResult(true, "suppress", response);
      }
      return null;
    }
    return null;
  }

  /** Alt+letter (or digit) that nothing handled: the window's access key. */
  #accessKeyDefault(
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
  ): KeyRoutingResult | null {
    if (input.kind !== "down" || input.composing || !input.alt || input.ctrl || input.meta)
      return null;
    if (response.type === "prevent-default" || response.type === "consume" || shortcutConsumed)
      return null;
    const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(input.code);
    if (!m) return null;
    return this.pressAccessKey(m.at(1) ?? m.at(2) ?? "")
      ? this.#keyResult(true, "suppress", response)
      : null;
  }

  rendererDefault = (
    id: WidgetId,
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    journal: KeyOperationJournal,
  ): KeyRoutingResult => {
    const result = this.#controlKeyDefault(id, input, response, shortcutConsumed, journal);
    if (!this.ownsFocus(id) || this.#withinKeyOwner(id)) return result;
    return this.#keyScrollDefault(this.#pressAnchor ?? id, input, result, shortcutConsumed);
  };

  #controlKeyDefault = (
    id: WidgetId,
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    journal: KeyOperationJournal,
  ): KeyRoutingResult => {
    if (!this.ownsFocus(id)) return this.#keyResult();
    const accessKey = this.#accessKeyDefault(input, response, shortcutConsumed);
    if (accessKey) return accessKey;
    if (input.kind === "down" && input.key !== "Tab" && !TAB_ESCAPE_TRANSPARENT.has(input.key)) {
      const armed = input.key === "Escape" && this.#controlConsumesTab(id, input) ? id : null;
      if (armed !== null || this.#tabEscapeArmed !== null)
        tabDbg("arm", { key: input.key, focused: id, armed });
      this.#tabEscapeArmed = armed;
    }
    const windowAction = this.#windowActionDefault(id, input, response, shortcutConsumed);
    if (windowAction) return windowAction;
    if (input.key === "Tab") {
      tabDbg("broker", {
        phase: input.kind,
        armed: this.#tabEscapeArmed,
        root: this.node.kind,
        rootId: this.node.id,
        focused: id,
        kind: this.#find(id)?.kind ?? null,
        shift: input.shift,
        ctrl: input.ctrl,
        alt: input.alt,
        meta: input.meta,
        inText: input.inText,
        inLocalControl: input.inLocalControl ?? false,
        appResponse: response.type,
        tabExecutor: this.renderer.inputConfig.tabExecutor,
      });
      if (
        input.kind !== "down" ||
        input.composing ||
        response.type === "prevent-default" ||
        response.type === "consume"
      )
        return this.#keyResult(
          response.type !== "ignored",
          response.type === "ignored" ? "allow" : "suppress",
          response,
        );
      if (this.renderer.inputConfig.tabExecutor === "native-peer")
        return this.#keyResult(response.type !== "ignored", "allow", response);
      const escaping = this.#tabEscapeArmed === id;
      this.#tabEscapeArmed = null;
      if (!escaping && this.#controlConsumesTab(id, input)) {
        tabDbg("control-input", { focused: id, shift: input.shift });
        // Continue to the control's renderer default. Native editors have no
        // later DOM key listener to execute a Tab reserved for editing.
      } else return this.#tabDefault(id, input, response);
    }
    const target = this.#find(id);
    if (target?.kind === "slider") {
      const result = this.#sliderInput.key(
        id,
        input,
        response,
        shortcutConsumed,
        this.#sliderInputHooks(),
        (operation) => {
          journal.own(this.#sliderKeyReceipt(id, input.key, operation));
        },
      );
      if (result) return this.#keyResult(result.handled, result.nativeDefault, result.response);
    }
    if (target?.kind === "checkbox" || target?.kind === "radio") {
      if (
        target.kind === "radio" &&
        input.kind === "down" &&
        !input.composing &&
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(input.key)
      ) {
        if (response.type === "prevent-default" || response.type === "consume" || shortcutConsumed)
          return this.#keyResult(true, "suppress", response);
        const group = widgetKernel(target).state.control.group ?? "";
        const peers = this.#checkController
          .radioPeers(group)
          .filter(({ root, id: peer }) => root.eligible(peer));
        const current = peers.findIndex(
          ({ root, id: peer }) => root === this.#checkContract && peer === id,
        );
        if (current < 0 || peers.length < 2) return this.#keyResult(true, "suppress", response);
        const delta = input.key === "ArrowRight" || input.key === "ArrowDown" ? 1 : -1;
        const next = peers[(current + delta + peers.length) % peers.length];
        if (!next) return this.#keyResult(true, "suppress", response);
        const sourceRoute = this.#captureRoute(id).isCurrent;
        next.root.requestFocus(next.id, (confirmed) => {
          const source = this.#find(id);
          if (
            confirmed &&
            sourceRoute() &&
            source?.kind === "radio" &&
            (widgetKernel(source).state.control.group ?? "") === group &&
            this.#checkController
              .radioPeers(group)
              .some(({ root, id: peer }) => root === next.root && peer === next.id)
          )
            next.root.activateRadio(next.id);
        });
        return this.#keyResult(true, "suppress", response);
      }
      if (input.key !== " ") return this.#keyResult(false, "allow", response);
      const existing = this.#checkKeyOperations.get(id);
      const operation = existing ?? ++this.#checkOperations;
      if (input.kind === "down" && !existing) this.#checkKeyOperations.set(id, operation);
      const result = this.#receiveCheck(
        {
          type: "check-key",
          id,
          operation,
          sample: {
            kind: input.kind,
            key: input.key,
            code: input.code,
            keyCode: input.keyCode,
            location: input.location,
            inText: input.inText,
            repeat: input.repeat,
            composing: input.composing,
            modifiers: {
              shift: input.shift,
              alt: input.alt,
              ctrl: input.ctrl,
              meta: input.meta,
            },
          },
        },
        response,
        shortcutConsumed,
        journal,
      );
      const executor = this.renderer.inputConfig.checkExecutor[target.kind].key;
      if (executor === "native-peer")
        this.renderer.prepareCheckKey?.(this.#tree, {
          id,
          operation,
          key: " ",
          phase: input.composing || result.nativeDefault === "suppress" ? "cancel" : input.kind,
        });
      if (input.kind === "up" || input.composing) this.#checkKeyOperations.delete(id);
      return result;
    }
    if (target?.kind === "button") {
      if (input.key !== " " && input.key !== "Enter")
        return this.#keyResult(false, "allow", response);
      if (input.key === "Enter" && input.kind === "up")
        return this.#keyResult(false, "allow", response);
      let operation: number;
      if (input.key === "Enter") operation = ++this.#buttonOperations;
      else {
        const existing = this.#buttonKeyOperations.get(id);
        operation = existing ?? ++this.#buttonOperations;
        if (input.kind === "down") this.#buttonKeyOperations.set(id, operation);
      }
      const result = this.#transitionButton(
        {
          type: "button-key",
          id,
          operation,
          sample: {
            kind: input.kind,
            key: input.key,
            code: input.code,
            keyCode: input.keyCode,
            location: input.location,
            inText: input.inText,
            repeat: input.repeat,
            composing: input.composing,
            modifiers: {
              shift: input.shift,
              alt: input.alt,
              ctrl: input.ctrl,
              meta: input.meta,
            },
          },
        },
        response,
        shortcutConsumed,
        journal,
      );
      if (this.#readInputConfig()?.buttonExecutor.key === "native-peer" && isButtonKey(input)) {
        this.renderer.prepareButtonKey?.(this.#tree, {
          id,
          operation,
          key: input.key,
          phase: input.composing || result.nativeDefault === "suppress" ? "cancel" : input.kind,
        });
      }
      if (input.key === " " && (input.kind === "up" || input.composing))
        this.#buttonKeyOperations.delete(id);
      return result;
    }
    if (response.type === "consume" || response.type === "prevent-default")
      return this.#keyResult(true, "suppress", response);
    // Link activation is a toolkit default. Run
    // after public handlers and shortcuts, before a renderer's editing default.
    if (
      target &&
      input.kind === "down" &&
      input.key === "Enter" &&
      !input.composing &&
      !input.repeat &&
      !input.alt &&
      !input.ctrl &&
      !input.meta &&
      !shortcutConsumed &&
      this.#userInteractionEligible(
        id,
        this.#captureRoute(id).path.map((node) => node.id),
      )
    ) {
      if (target.kind === "link") {
        const href = widgetKernel(target).state.content.linkHref;
        if (href) {
          this.#dispatch({ type: "link", id, href });
          return this.#keyResult(true, "suppress", response);
        }
      }
    }
    const defaultResult = this.renderer.keyDefault?.(this.#tree, id, {
      kind: input.kind,
      key: input.key,
      code: input.code,
      keyCode: input.keyCode,
      location: input.location,
      repeat: input.repeat,
      shift: input.shift,
      alt: input.alt,
      ctrl: input.ctrl,
      meta: input.meta,
      inText: input.inText,
      inLocalControl: input.inLocalControl,
      composing: input.composing,
    });
    return this.#keyResult(
      defaultResult?.handled ?? false,
      defaultResult?.nativeDefault ?? "allow",
    );
  };

  noFocusDefault = (input: KeyInput, response: WidgetEventResponse): KeyRoutingResult => {
    const result = this.#noFocusKeyDefault(input, response);
    if (this.#pressAnchor === null || !this.#windowRootInputAvailable()) return result;
    return this.#keyScrollDefault(this.#pressAnchor, input, result, false);
  };

  #noFocusKeyDefault = (input: KeyInput, response: WidgetEventResponse): KeyRoutingResult => {
    if (!this.#windowRootInputAvailable()) return this.#keyResult();
    const accessKey = this.#accessKeyDefault(input, response, false);
    if (accessKey) return accessKey;
    const windowAction = this.#windowActionDefault(null, input, response, false);
    if (windowAction) return windowAction;
    if (response.type !== "consume" && response.type !== "prevent-default") {
      const unfocused = this.renderer.unfocusedKeyDefault?.(this.#tree, {
        kind: input.kind,
        key: input.key,
        code: input.code,
        keyCode: input.keyCode,
        location: input.location,
        repeat: input.repeat,
        shift: input.shift,
        alt: input.alt,
        ctrl: input.ctrl,
        meta: input.meta,
        inText: input.inText,
        inLocalControl: input.inLocalControl,
        composing: input.composing,
      });
      if (unfocused?.handled) return this.#keyResult(true, unfocused.nativeDefault, response);
    }
    if (input.key === "Tab")
      tabDbg("broker-nofocus", { phase: input.kind, shift: input.shift, node: this.node.kind });
    if (input.key !== "Tab" || input.kind !== "down" || input.composing)
      return this.#keyResult(response.type !== "ignored", "allow", response);
    if (this.renderer.inputConfig.tabExecutor === "native-peer")
      return this.#keyResult(response.type !== "ignored", "allow", response);
    return this.#tabDefault(null, input, response);
  };

  /** A scrolling key nothing else took scrolls the nearest scroller around
   *  `start` (the focused control, or what was pressed since) that can move
   *  that way, unless the renderer's platform does it itself. */
  #keyScrollDefault(
    start: WidgetId,
    input: KeyInput,
    result: KeyRoutingResult,
    shortcutConsumed: boolean,
  ): KeyRoutingResult {
    if (
      this.renderer.inputConfig.scrollExecutor.key !== "shared" ||
      this.#withinKeyOwner(start) ||
      result.handled ||
      result.nativeDefault === "suppress" ||
      result.response.type !== "ignored" ||
      shortcutConsumed ||
      input.kind !== "down" ||
      input.composing ||
      input.inText
    )
      return result;
    const intent = keyScrollIntent(input);
    if (!intent) return result;
    return this.#scroll(start, intent)
      ? this.#keyResult(true, "suppress", result.response)
      : result;
  }

  /** Whether `id` is, or sits inside, a control that takes the scrolling
   *  keys itself — including one whose focus is its capability's own (a
   *  terminal, an engine) and so was only pressed, never kernel-focused. */
  #withinKeyOwner(id: WidgetId): boolean {
    for (let node = this.#find(id); node && node._root === this; node = node.parent)
      if (KEY_OWNING_KINDS.has(node.kind)) return true;
    return false;
  }

  /** A wheel turn its target left alone: the shared scroll policy (#1505). */
  #wheelScroll(report: WheelScrollReport): boolean {
    if (this.#stopped || this.renderer.inputConfig.scrollExecutor.wheel !== "shared") return false;
    // Zoom gestures remain host policy.
    if (report.modifiers.ctrl) return false;
    return this.#scroll(report.id, wheelScrollIntent({ ...report, shift: report.modifiers.shift }));
  }

  /** Scroll for `intent` from `start` outward; true when anything moved. */
  #scroll(start: WidgetId, intent: ScrollIntent): boolean {
    let moved = false;
    for (const move of planScroll(intent, this.#scrollCandidates(start))) {
      if (this.#stopped) return true;
      const result = this.command({
        type: "scroll-to",
        id: move.id,
        left: move.left,
        top: move.top,
      });
      if (result.type === "scrolled" && result.moved) moved = true;
    }
    return moved;
  }

  /** The widgets from `start` out to this root that the user can scroll. */
  *#scrollCandidates(start: WidgetId): Generator<ScrollCandidate> {
    for (let node = this.#find(start); node && node._root === this; node = node.parent) {
      if (!this.#eligible(node)) continue;
      // The overflow the renderer realized: recipe defaults applied, and a
      // visible axis computed to auto beside one that scrolls.
      const metrics = this.#scrollMetrics(node.id);
      const x = metrics.overflowX === "auto" || metrics.overflowX === "scroll";
      const y = metrics.overflowY === "auto" || metrics.overflowY === "scroll";
      if (x || y) yield { id: node.id, x, y, metrics: () => metrics };
    }
  }

  #scrollMetrics(id: WidgetId): ScrollMetrics {
    const result = this.command({ type: "scroll-metrics", id });
    if (result.type !== "scroll-metrics")
      throw new Error("Shared scrolling requires the renderer to report scroll-metrics");
    return result.metrics;
  }

  /** Show a control focus moved to. Keyboard traversal brings it to the
   *  nearest edge of each scroller around it; a program's focus() centres
   *  it when it is not already in full view. */
  #revealFocus(id: WidgetId, reveal: FocusReveal): void {
    if (reveal === "nearest") {
      this.command({ type: "scroll-into-view", id, block: "nearest" });
      return;
    }
    const target = this.command({ type: "measure", id });
    if (target.type !== "rect") return;
    const viewports: RevealRect[] = [];
    for (
      let node = this.#find(id)?.parent ?? null;
      node && node._root === this;
      node = node.parent
    ) {
      const { overflowX, overflowY } = this.#scrollMetrics(node.id);
      if (overflowX === "visible" && overflowY === "visible") continue;
      const viewport = this.command({ type: "measure", id: node.id });
      if (viewport.type === "rect") viewports.push(viewport.rect);
    }
    if (!fullyInView(target.rect, viewports))
      this.command({ type: "scroll-into-view", id, block: "center" });
  }

  #tabDefault(
    currentId: WidgetId | null,
    input: KeyInput,
    response: WidgetEventResponse,
  ): KeyRoutingResult {
    const stops = this.#checkController.tabStops().map((stop, order) => ({ ...stop, order }));
    if (!stops.length) return this.#keyResult(false, "allow", response);
    stops.sort((left, right) => {
      const leftRank = left.tabIndex > 0 ? left.tabIndex : Number.MAX_SAFE_INTEGER;
      const rightRank = right.tabIndex > 0 ? right.tabIndex : Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank || left.order - right.order;
    });
    const current =
      currentId === null
        ? -1
        : stops.findIndex(({ root, id }) => root === this.#checkContract && id === currentId);
    const next = input.shift
      ? current <= 0
        ? stops.length - 1
        : current - 1
      : (current + 1) % stops.length;
    const target = stops[next];
    if (!target) return this.#keyResult(false, "allow", response);
    const requested = target.root.requestFocus(target.id, () => {}, "tab");
    tabDbg("traverse", {
      from: currentId,
      fromIndex: current,
      to: target.id,
      toIndex: next,
      stops: stops.length,
      requested,
    });
    return this.#keyResult(requested, requested ? "suppress" : "allow", response);
  }

  #windowRootInputAvailable(): boolean {
    if (this.node.kind !== "application-window") return true;
    const state = this.#windowState?.accepted;
    return Boolean(state?.visible && !state.minimized && !state.closed && !state.offDesktop);
  }

  whenReady(id: WidgetId): Promise<void> {
    this.flush();
    if (this.#stopped)
      return Promise.reject(new Error("Widget tree was unmounted while flushing readiness"));
    return this.renderer.whenReady?.(this.#tree, id) ?? Promise.resolve();
  }

  #find(id: WidgetId): WidgetNode | null {
    const found = this.#nodesById.get(id) ?? null;
    if (this.#indexDebug) this.#checkNodeIndex();
    return found;
  }

  #checkNodeIndex(): void {
    if (this.#stopped) return;
    const visited = new Map<WidgetId, WidgetNode>();
    const visit = (node: WidgetNode): void => {
      if (node.lifecycle === "disposed") return;
      visited.set(node.id, node);
      for (const child of node.childNodes) visit(child);
    };
    visit(this.node);
    if (
      visited.size === this.#nodesById.size &&
      [...visited].every(([id, node]) => this.#nodesById.get(id) === node)
    )
      return;
    console.error("[kernel-index] index differs from live widget DFS", {
      root: this.node.id,
      indexed: [...this.#nodesById.keys()],
      visited: [...visited.keys()],
    });
    throw new Error("[kernel-index] widget index is inconsistent");
  }

  #keyResult(
    handled = false,
    nativeDefault: "allow" | "suppress" = "allow",
    response: WidgetEventResponse = { type: "ignored" },
  ): KeyRoutingResult {
    return { handled, nativeDefault, response };
  }

  #buttonKeyOperationCurrent(state: ButtonBehaviorState, operation: number): boolean {
    return state.keyArm?.operation === operation || state.pendingNativeKeyOperation === operation;
  }

  #buttonKeyReceipt(id: WidgetId, operation: number, key: string): KeyOperationReceipt {
    const attachment = this.#captureRoute(id).isCurrent;
    const executor = this.renderer.inputConfig.buttonExecutor.key;
    return Object.freeze({
      current: () => {
        const state = this.#buttonStates.get(id);
        return Boolean(attachment() && state && this.#buttonKeyOperationCurrent(state, operation));
      },
      cancel: () => {
        const state = this.#buttonStates.get(id);
        if (!attachment() || !state || !this.#buttonKeyOperationCurrent(state, operation)) return;
        const wasPressed = Boolean(state.pointerArm ?? state.keyArm);
        const retired = retireButtonKeyOperation(state, operation);
        this.#buttonStates.set(id, retired);
        if (this.#buttonKeyOperations.get(id) === operation) this.#buttonKeyOperations.delete(id);
        const failures: unknown[] = [];
        if (executor === "shared" && wasPressed !== Boolean(retired.pointerArm ?? retired.keyArm))
          try {
            this.renderer.projectButtonPressed?.(this.#tree, id, false);
          } catch (error) {
            failures.push(error);
          }
        if (executor === "native-peer" && attachment())
          try {
            this.renderer.prepareButtonKey?.(this.#tree, {
              id,
              operation,
              key: key === "Enter" ? "Enter" : " ",
              phase: "cancel",
            });
          } catch (error) {
            failures.push(error);
          }
        if (failures.length)
          throw new AggregateError(failures, "Button key operation cancellation failed");
      },
    });
  }

  #checkKeyReceipt(id: WidgetId, operation: number): KeyOperationReceipt {
    const attachment = this.#captureRoute(id).isCurrent;
    const target = this.#find(id);
    const kind = target?.kind === "radio" ? "radio" : "checkbox";
    const executor = this.renderer.inputConfig.checkExecutor[kind].key;
    return Object.freeze({
      current: () => attachment() && this.#checkKeyOperations.get(id) === operation,
      cancel: () => {
        if (!attachment() || this.#checkKeyOperations.get(id) !== operation) return;
        this.#checkKeyOperations.delete(id);
        const failures: unknown[] = [];
        if (this.#checkInput.liveOperations(id).includes(operation))
          try {
            this.#checkInput.retire(id, operation);
          } catch (error) {
            failures.push(error);
          }
        if (executor === "native-peer" && attachment())
          try {
            this.renderer.prepareCheckKey?.(this.#tree, {
              id,
              operation,
              key: " ",
              phase: "cancel",
            });
          } catch (error) {
            failures.push(error);
          }
        if (failures.length)
          throw new AggregateError(failures, "Check key operation cancellation failed");
      },
    });
  }

  #sliderKeyReceipt(id: WidgetId, key: string, operation: number): KeyOperationReceipt {
    const attachment = this.#captureRoute(id).isCurrent;
    const controller = this.#sliders.get(id)?.controller;
    const executor = this.renderer.inputConfig.sliderExecutor.key;
    return Object.freeze({
      current: () =>
        Boolean(
          controller &&
          attachment() &&
          this.#sliders.get(id)?.controller === controller &&
          this.#sliderInput.ownsKey(id, key, operation) &&
          controller.hasOperation(operation),
        ),
      cancel: () => {
        if (
          !controller ||
          !attachment() ||
          this.#sliders.get(id)?.controller !== controller ||
          !this.#sliderInput.ownsKey(id, key, operation) ||
          !controller.hasOperation(operation)
        )
          return;
        this.#sliderInput.cancelKey(id, key, operation);
        const failures: unknown[] = [];
        try {
          controller.cancelOperation(operation);
        } catch (error) {
          failures.push(error);
        }
        if (executor === "native-peer" && attachment())
          try {
            this.renderer.prepareSliderKey?.(this.#tree, {
              id,
              operation,
              key,
              phase: "cancel",
            });
          } catch (error) {
            failures.push(error);
          }
        if (failures.length)
          throw new AggregateError(failures, "Slider key operation cancellation failed");
      },
    });
  }

  #receiveButton(input: ButtonControlInput): ButtonControlResult {
    try {
      return this.#receiveButtonUnchecked(input);
    } catch (error) {
      this.#retireFailedButtonOperation(input);
      throw error;
    }
  }

  #receiveButtonUnchecked(input: ButtonControlInput): ButtonControlResult {
    const routeIsCurrent = this.#captureRoute(input.id).isCurrent;
    let response: WidgetEventResponse = { type: "ignored" };
    if (input.type === "button-pointer") {
      response = this.#dispatch({
        type: "pointer",
        id: input.id,
        phase: input.phase,
        ...input.sample,
      });
    } else if (input.type === "button-key") {
      response = this.#dispatch({ type: "key", id: input.id, ...input.sample });
    }
    if (!routeIsCurrent() || (!this.ownsFocus(input.id) && input.type === "button-key"))
      return { ...this.#keyResult(false, "suppress", response), effect: { type: "none" } };
    if (!this.#find(input.id) || this.#stopped)
      return { ...this.#keyResult(false, "suppress", response), effect: { type: "none" } };
    return this.#transitionButton(input, response);
  }

  #retireFailedButtonOperation(input: ButtonControlInput): void {
    const state = this.#buttonStates.get(input.id);
    if (!state) return;
    const executor =
      input.type === "button-pointer" || input.type === "button-native-pointer"
        ? this.renderer.inputConfig.buttonExecutor.pointer
        : this.renderer.inputConfig.buttonExecutor.key;
    const cancellation: ButtonControlInput | null =
      input.type === "button-pointer"
        ? { ...input, phase: "cancel", inside: false }
        : input.type === "button-native-pointer"
          ? { ...input, phase: "cancel" }
          : input.type === "button-key"
            ? { ...input, sample: { ...input.sample, kind: "up" } }
            : null;
    if (!cancellation) return;
    const wasPressed = Boolean(state.pointerArm ?? state.keyArm);
    const retired = transitionButton(state, cancellation, {
      eligible: false,
      response: { type: "ignored" },
      shortcutConsumed: false,
      executor,
    });
    this.#buttonStates.set(input.id, retired.state);
    const isPressed = Boolean(retired.state.pointerArm ?? retired.state.keyArm);
    if (executor === "shared" && wasPressed !== isPressed)
      this.renderer.projectButtonPressed?.(this.#tree, input.id, isPressed);
  }

  #transitionButton(
    input: ButtonControlInput,
    response: WidgetEventResponse,
    shortcutConsumed = false,
    journal?: KeyOperationJournal,
  ): ButtonControlResult {
    const target = this.#find(input.id);
    if (
      !target ||
      target.kind !== "button" ||
      (!this.ownsFocus(input.id) && input.type === "button-key")
    )
      return { ...this.#keyResult(false, "suppress", response), effect: { type: "none" } };
    const route =
      input.type === "button-pointer" || input.type === "button-native-pointer"
        ? "pointer"
        : input.type === "button-programmatic-activation"
          ? "programmatic"
          : input.type === "button-native-activation" && input.cause === "pointer"
            ? "pointer"
            : input.type === "button-native-activation" && input.cause === "programmatic"
              ? "programmatic"
              : "key";
    const config = this.#readInputConfig();
    if (!config) throw new Error("Button input requires an explicit renderer input contract");
    const executor = config.buttonExecutor[route];
    const eligible =
      this.#eligible(target) &&
      this.#realizedAvailable(input.id) &&
      widgetKernel(target).state.semantics.disabled !== true &&
      widgetKernel(target).state.semantics.hidden !== true;
    const stateBeforeTransition = this.#buttonStates.get(input.id) ?? initialButtonBehaviorState();
    const transitioned = transitionButton(stateBeforeTransition, input, {
      eligible,
      response,
      shortcutConsumed,
      executor,
    });
    const wasPressed = Boolean(
      this.#buttonStates.get(input.id)?.pointerArm ?? this.#buttonStates.get(input.id)?.keyArm,
    );
    this.#buttonStates.set(input.id, transitioned.state);
    if (
      input.type === "button-key" &&
      !this.#buttonKeyOperationCurrent(stateBeforeTransition, input.operation) &&
      this.#buttonKeyOperationCurrent(transitioned.state, input.operation)
    )
      journal?.own(this.#buttonKeyReceipt(input.id, input.operation, input.sample.key));
    const isPressed = Boolean(transitioned.state.pointerArm ?? transitioned.state.keyArm);
    if (executor === "shared" && wasPressed !== isPressed)
      this.renderer.projectButtonPressed?.(this.#tree, input.id, isPressed);
    if (
      transitioned.focusDefault === "allow" &&
      input.type === "button-pointer" &&
      input.phase === "down"
    )
      this.#requestPressFocus(input.id);
    let finalResponse = response;
    let activationRouteInvalidated = false;
    if (transitioned.effect.type === "activate" && this.ownsFocus(input.id)) {
      const activationRouteIsCurrent = this.#captureRoute(input.id).isCurrent;
      const sample =
        input.type === "button-native-activation"
          ? input.sample
          : {
              button: 0,
              clientX: input.type === "button-pointer" ? input.sample.clientX : 0,
              clientY: input.type === "button-pointer" ? input.sample.clientY : 0,
              // A pointer's click count (a double-click is the second).
              clickCount:
                input.type === "button-pointer" ? Math.max(1, input.sample.detail ?? 1) : 1,
              bounds:
                input.type === "button-pointer"
                  ? input.sample.bounds
                  : {
                      left: 0,
                      top: 0,
                      right: 0,
                      bottom: 0,
                      width: 0,
                      height: 0,
                    },
              modifiers:
                input.type === "button-pointer" || input.type === "button-key"
                  ? input.sample.modifiers
                  : { shift: false, alt: false, ctrl: false, meta: false },
            };
      finalResponse = strongerEventResponse(
        finalResponse,
        this.#dispatch({ type: "press", id: input.id, ...sample }),
      );
      activationRouteInvalidated = !activationRouteIsCurrent() || !this.ownsFocus(input.id);
    }
    return {
      handled: transitioned.handled,
      response: finalResponse,
      nativeDefault:
        transitioned.nativeDefault === "suppress" ||
        activationRouteInvalidated ||
        buttonNativeDefault(finalResponse) === "suppress"
          ? "suppress"
          : "allow",
      effect:
        transitioned.effect.type === "request-native-activation"
          ? transitioned.effect
          : { type: "none" },
    };
  }

  #retireRichEditor(id: WidgetId): void {
    const owner = this.#richEditors.get(id);
    if (!owner) return;
    this.#richEditors.delete(id);
    const environment = this.environment;
    if (!environment) throw new Error("Rich editor retirement requires an awaited environment");
    environment.retirement.own(owner.controller.dispose());
  }

  #attachRichEditing(
    id: WidgetId,
    prepare: PrepareRichEditingHost,
    trace?: RichEditingTrace,
  ): RichEditingHost {
    const node = this.#find(id);
    const ownsNode = () => node && (node._root === this || (this.#starting && node._root === null));
    if (!node || this.#stopped || !ownsNode() || node.kind !== "rich-text-editor")
      throw new Error("Rich editing requires an active rich-text widget");
    if (!this.environment) throw new Error("Rich editing requires an awaited UI environment");
    const generation = node._attachmentGeneration;
    trace?.("host:attach", { id, generation });
    const existing = this.#richEditors.get(id);
    if (existing?.generation === generation)
      throw new Error("Rich editing host is already attached");
    if (existing) this.#retireRichEditor(id);
    const retired = new Error("Rich editing host is retired");
    const assertActive = () => {
      if (
        this.#stopped ||
        !ownsNode() ||
        node._attachmentGeneration !== generation ||
        this.#retiringInput.has(id)
      )
        throw retired;
    };
    const controller = new RichEditingController(
      (href) => {
        assertActive();
        const response = this.#dispatch({ type: "rich-text-url-policy", id, href });
        return response.type === "rich-text-url-policy" && response.allowed;
      },
      async (value, signal) => {
        assertActive();
        trace?.("host:prepare", { id, generation, revision: value.revision });
        const commit = await prepare(value, signal);
        return () => {
          assertActive();
          trace?.("host:commit", { id, generation, revision: value.revision });
          commit();
        };
      },
      undefined,
      trace,
    );
    const canEdit = () => {
      assertActive();
      return !(widgetKernel(node).state.control.readOnly ?? false);
    };
    /** Whether the program is to do `command`, an Undo or a Redo. */
    const isForProgram = (command: string): command is "undo" | "redo" =>
      (command === "undo" || command === "redo") &&
      widgetKernel(node).state.control.undoExecutor === "program";
    /** Reports it once what was typed before it is in the document, and refuses
     * it where the editor's own session would. */
    const handToProgram = async (action: "undo" | "redo") => {
      const shown = await controller.flush();
      if (!canEdit()) throw new Error("Rich editing document is read only");
      if (shown.state.composing)
        throw new Error("Rich composition must finish before another editing command");
      this.#dispatch({ type: "rich-text-history", id, action });
      return shown;
    };
    this.#richEditors.set(id, { generation, controller });
    return Object.freeze({
      session: controller.session,
      get presented() {
        assertActive();
        return controller.presented;
      },
      open: async (source) => {
        assertActive();
        return controller.open(source);
      },
      load: async (source) => {
        assertActive();
        return controller.load(source);
      },
      loadTree: async (root) => {
        assertActive();
        return controller.loadTree(root);
      },
      receive: async (content) => {
        assertActive();
        return controller.receive(content);
      },
      receiveOver: async (content, over) => {
        assertActive();
        return controller.receiveOver(content, over);
      },
      applyChange: async (change) => {
        assertActive();
        return controller.applyChange(change);
      },
      input: async (command) => {
        assertActive();
        const readOnly = widgetKernel(node).state.control.readOnly ?? false;
        trace?.("host:input", { id, generation, command: command.type, readOnly });
        if (isForProgram(command.type)) return handToProgram(command.type);
        return controller.input(command, readOnly);
      },
      apply: async (request) => {
        assertActive();
        return controller.apply(request, widgetKernel(node).state.control.readOnly ?? false);
      },
      format: async (command, value) => {
        assertActive();
        if (isForProgram(command)) return handToProgram(command);
        return controller.format(
          command,
          value,
          widgetKernel(node).state.control.readOnly ?? false,
        );
      },
      copyInput: async (write) => {
        assertActive();
        return controller.copyInput(write);
      },
      cutInput: async (write) => {
        assertActive();
        return controller.cutInput(write, canEdit);
      },
      copySelection: async (revision, write) => {
        assertActive();
        return controller.copySelection(revision, write);
      },
      cutSelection: async (revision, write) => {
        assertActive();
        return controller.cutSelection(revision, write, canEdit);
      },
      pasteSelection: async (revision, read) => {
        assertActive();
        return controller.pasteSelection(revision, read, canEdit);
      },
      selectFromHost: async (resolve) => {
        assertActive();
        return controller.selectFromHost(async (value, signal) => {
          assertActive();
          const selection = await resolve(value, signal);
          assertActive();
          return selection;
        });
      },
      selectText: async (text, selection) => {
        assertActive();
        return controller.selectText(
          text,
          selection,
          widgetKernel(node).state.control.readOnly ?? false,
        );
      },
      refreshPresentation: async () => {
        assertActive();
        return controller.refreshPresentation();
      },
      checkpoint: async (prepare) => {
        assertActive();
        return controller.checkpoint(async (snapshot, signal) => {
          assertActive();
          const nodes = await prepare(snapshot, signal);
          assertActive();
          return nodes;
        });
      },
      flush: async () => {
        assertActive();
        return controller.flush();
      },
    } satisfies RichEditingHost);
  }

  /** See `WidgetNode.textEditState`. */
  textEditState(node: WidgetNode): TextEditState | null {
    const id = node.id;
    if (this.#stopped || node._root !== this || node.lifecycle !== "mounted") return null;
    // A code editor always edits through a session here; a field only when
    // the renderer runs the shared executor (the DOM's are native inputs).
    const shared =
      node.kind === "code-editor" ||
      ((node.kind === "text-field" || node.kind === "text-area") &&
        this.#readInputConfig()?.editingExecutor === "shared");
    if (!shared) return null;
    watchTextEdits(node);
    const owner = this.#editors.get(id);
    // The session hears only with its next input that a field is a password's.
    const secret = widgetKernel(node).state.control.inputType === "password";
    if (owner && owner.generation === node._attachmentGeneration && !secret)
      return owner.session.editState();
    // A password, or no input has reached it yet: nothing to copy or undo.
    const code = widgetKernel(node).state.content.codeEditor;
    const text = code?.document ?? widgetKernel(node).state.control.value ?? "";
    return { selected: "", length: text.length, canUndo: false, canRedo: false };
  }

  editing(id: WidgetId, request: EditingRequest): EditingPresentation {
    const node = this.#find(id);
    if (!node || this.#stopped || node._root !== this)
      throw new Error("Editing input targets an inactive widget");
    const code = widgetKernel(node).state.content.codeEditor;
    if (node.kind !== "code-editor" && node.kind !== "text-field" && node.kind !== "text-area")
      throw new Error("Editing requires a text widget");
    const authored = code?.document ?? widgetKernel(node).state.control.value ?? "";
    let owner = this.#editors.get(id);
    if (!owner || owner.generation !== node._attachmentGeneration) {
      // A new session for this widget. Its surface may be the same live one
      // that was attached before (a pane re-parented, or moved to another
      // window's root with its tab), still holding the replaced session's
      // token: its request is current input, so it starts the new session.
      request = { ...request, session: undefined };
      const carried = owner?.session.carry() ?? carriedEditing.get(node);
      carriedEditing.delete(node);
      owner?.session.dispose();
      const generation = node._attachmentGeneration;
      owner = {
        generation,
        authored,
        session: new TextEditingSession(
          authored,
          (input) => {
            if (node._root === this && node._attachmentGeneration === generation && !this.#stopped)
              this.editing(id, { input });
          },
          () => {
            if (node._root === this && node._attachmentGeneration === generation && !this.#stopped)
              this.queue({ type: "content", id, changes: {} });
          },
          this.environment
            ? (retirement) => {
                const environment = this.environment;
                if (!environment)
                  throw new Error("Editor retirement requires an awaited environment");
                environment.retirement.own(retirement);
              }
            : undefined,
        ),
      };
      if (carried) owner.session.adopt(carried);
      this.#editors.set(id, owner);
    }
    if (authored !== owner.authored) {
      owner.session.synchronize(authored);
      owner.authored = authored;
    }
    const presentation = owner.session.apply(
      request,
      code?.readOnly ?? widgetKernel(node).state.control.readOnly ?? false,
      {
        singleLine: node.kind === "text-field",
        maxLength: widgetKernel(node).state.control.maxLength,
        secret: widgetKernel(node).state.control.inputType === "password",
        code: !!code,
        language: code?.language,
        codeState: code,
        wholeLines: this.environment?.services.longLines !== "in-part",
      },
    );
    if (presentation.linesTooLong) this.hostServices?.windows?.linesTooLong?.(node);
    if (presentation.changed) {
      owner.authored = presentation.document;
      if (code) {
        widgetKernel(node).content({ codeEditor: { ...code, document: presentation.document } });
        this.#dispatch({
          type: "code-editor-change",
          id,
          document: presentation.document,
          userEdit: presentation.userEdit,
        });
      } else {
        widgetKernel(node).control({ value: presentation.document });
        this.#dispatch({ type: "input", id, value: presentation.document });
      }
    }
    if (code && presentation.selectionChanged && node._root === this && !this.#isStopped())
      this.#dispatch({
        type: "code-editor-selection",
        id,
        selection: editingPosition(presentation.document, presentation.state.selection.focus),
      });
    if (code && presentation.completionChanged && node._root === this && !this.#isStopped())
      this.#dispatch({
        type: "code-editor-completion",
        id,
        open: presentation.completion !== null,
      });
    if (code && presentation.movedBreakpoints && node._root === this && !this.#isStopped())
      this.#dispatch({
        type: "code-editor-breakpoints-moved",
        id,
        lines: presentation.movedBreakpoints,
      });
    if (code && presentation.intent && node._root === this && !this.#isStopped()) {
      const intent = presentation.intent;
      this.#dispatch(
        intent.type === "submit"
          ? { type: "code-editor-submit", id, document: intent.document }
          : intent.type === "history"
            ? { type: "code-editor-history", id, direction: intent.direction }
            : intent.type === "breakpoint"
              ? { type: "code-editor-breakpoint", id, line: intent.line }
              : intent.type === "action"
                ? { type: "code-editor-code-action", id, line: intent.line, bounds: intent.bounds }
                : intent.type === "test"
                  ? { type: "code-editor-test-mark", id, line: intent.line, bounds: intent.bounds }
                  : { type: "code-editor-data-tip-link", id, line: intent.line, col: intent.col },
      );
    }
    if (code && presentation.hoverChanged && node._root === this && !this.#isStopped())
      this.#dispatch({ type: "code-editor-hover", id, hover: presentation.hover });
    // The Edit commands' enabled state follows the session.
    textEditsChanged(node);
    return presentation;
  }

  #dispatch(event: WidgetEvent, updateFromRenderer = true): WidgetEventResponse {
    if (event.type === "press") {
      const activatedWindow =
        event.pointerId === undefined
          ? (event.activatedWindow ?? false)
          : this.#windowPressActivation?.pointerId === event.pointerId
            ? this.#windowPressActivation.activated
            : false;
      if (this.#windowPressActivation?.pointerId === event.pointerId)
        this.#windowPressActivation = null;
      event = { ...event, activatedWindow };
    }
    const target = this.#find(event.id);
    if (!target || this.#stopped || target._root !== this) return { type: "ignored" };
    if (this.environment) {
      const current = this.#captureRoute(event.id).isCurrent;
      observeTooltip(
        this.environment,
        event,
        target,
        () => current() && this.#eligible(target, true) && this.#realizedAvailable(target.id),
      );
    }
    // A press is a new intent: it closes any Escape-armed traversal window,
    // even when it lands inside the control that armed it and so never
    // changes focus.
    if (this.#tabEscapeArmed !== null && event.type === "pointer" && event.phase === "down") {
      tabDbg("disarm", { reason: "pointer-down", focused: this.#tabEscapeArmed });
      this.#tabEscapeArmed = null;
    }
    if (updateFromRenderer && this.#isPrimaryPress(event)) this.#focusPressedSurface(target);
    if (
      updateFromRenderer &&
      target.kind === "slider" &&
      (event.type === "input" || event.type === "change")
    )
      return { type: "ignored" };
    // Text controls have no native change route. Only the shared edit policy
    // below can publish their committed value.
    if (
      updateFromRenderer &&
      event.type === "change" &&
      (target.kind === "text-field" || target.kind === "text-area")
    )
      return { type: "ignored" };

    if (updateFromRenderer && event.type === "input")
      widgetKernel(target).updateControlFromRenderer({ value: event.value });
    if (updateFromRenderer && event.type === "change") {
      widgetKernel(target).updateControlFromRenderer(
        target.kind === "checkbox" || target.kind === "radio"
          ? { value: event.value }
          : {
              value: event.value,
              ...(event.checked === null ? {} : { checked: event.checked }),
            },
      );
    }

    if (event.type !== "key") this.#observeTextCommit(target, event);

    const { path, isCurrent: pathIsCurrent } = this.#captureRoute(event.id);
    if (!pathIsCurrent()) return { type: "ignored" };
    const genericPress =
      event.type === "press" &&
      target.kind !== "button" &&
      target.kind !== "checkbox" &&
      target.kind !== "radio" &&
      target.kind !== "slider";
    const pathIds = path.map((node) => node.id);
    // The click a drag ends in is not a click.
    if (event.type === "press" && this.#drags.takeSuppressedPress(pathIds))
      return { type: "consume" };
    const routeIsCurrent = (): boolean =>
      pathIsCurrent() && (!genericPress || this.#userInteractionEligible(event.id, pathIds));
    if (!routeIsCurrent()) return genericPress ? { type: "prevent-default" } : { type: "ignored" };
    let response: WidgetEventResponse = { type: "ignored" };
    // Stopping propagation and cancelling a default are distinct. A press
    // that stops bubbling still activates its link unless it was prevented.
    const pressDefault = (): WidgetEventResponse => {
      if (
        event.type === "press" &&
        (response.type === "ignored" || response.type === "stop-propagation")
      ) {
        const link = path.find((node) => node.kind === "link");
        const href = link && widgetKernel(link).state.content.linkHref;
        if (link && href && event.button === 0) {
          this.#dispatch({ type: "link", id: link.id, href });
          return { type: "consume" };
        }
      }
      return response;
    };
    for (let index = path.length - 1; index >= 0; index--) {
      if (!routeIsCurrent())
        return genericPress
          ? strongerEventResponse(response, { type: "prevent-default" })
          : response;
      const node = path[index];
      if (!node) continue;
      response = strongerEventResponse(
        response,
        node._dispatch(event, "capture", genericPress ? routeIsCurrent : pathIsCurrent),
      );
      if (!routeIsCurrent())
        return genericPress
          ? strongerEventResponse(response, { type: "prevent-default" })
          : response;
      if (stopsPropagation(response)) return pressDefault();
    }
    // Capture handlers may claim a key before it reaches the text control.
    // Commit at the start of its bubble path, where its old local handler ran.
    if (event.type === "key") this.#observeTextCommit(target, event);
    // pointerenter/pointerleave are boundary events: native DOM dispatches a
    // distinct event for each entered/left element, but they do not bubble.
    // Preserve that contract so a child's leave cannot clear an ancestor's
    // hover while the pointer is still inside the ancestor.
    const bubblePath =
      event.type === "pointer" && (event.phase === "enter" || event.phase === "leave")
        ? path.slice(0, 1)
        : path;
    for (const node of bubblePath) {
      if (!routeIsCurrent())
        return genericPress
          ? strongerEventResponse(response, { type: "prevent-default" })
          : response;
      response = strongerEventResponse(
        response,
        node._dispatch(event, "bubble", genericPress ? routeIsCurrent : pathIsCurrent),
      );
      if (!routeIsCurrent())
        return genericPress
          ? strongerEventResponse(response, { type: "prevent-default" })
          : response;
      if (stopsPropagation(response)) return pressDefault();
    }
    if (event.type === "press") return pressDefault();
    // A text or widget link nobody handled opens through the desktop URL service.
    if (
      event.type === "link" &&
      response.type === "ignored" &&
      (widgetKernel(target).state.content.styledText?.links.some(
        (link) => link.href === event.href,
      ) ||
        widgetKernel(target).state.content.linkHref === event.href)
    ) {
      widgetKernel(target).environment?.services.links.open(event.href);
      return { type: "consume" };
    }
    return response;
  }

  textUserEdit(id: WidgetId): void {
    const target = this.#find(id);
    if (!target || target._root !== this) return;
    if (
      (target.kind !== "text-field" && target.kind !== "text-area") ||
      widgetKernel(target).state.interactions.textCommit !== true
    )
      return;
    const state = this.#textCommits.get(target);
    if (state) state.edited = true;
  }

  textProgramValue(id: WidgetId, value: string): void {
    const target = this.#find(id);
    if (!target || target._root !== this) return;
    const state = this.#textCommits.get(target);
    if (state) {
      state.baseline = value;
      state.edited = false;
    }
  }

  #observeTextCommit(target: WidgetNode, event: WidgetEvent): void {
    if (
      (target.kind !== "text-field" && target.kind !== "text-area") ||
      widgetKernel(target).state.interactions.textCommit !== true
    )
      return;
    if (event.type === "focus") {
      if (event.focused) {
        this.#textCommits.set(target, {
          baseline: widgetKernel(target).state.control.value ?? "",
          edited: false,
        });
      } else {
        const state = this.#textCommits.get(target);
        this.#commitText(target);
        if (state && this.#textCommits.get(target) === state) this.#textCommits.delete(target);
      }
    } else if (event.type === "input") {
      const state = this.#textCommits.get(target);
      if (state) state.edited = true;
    } else if (
      event.type === "key" &&
      event.kind === "down" &&
      !event.composing &&
      event.keyCode !== 229 &&
      !event.repeat
    ) {
      if (event.key === "Escape") {
        const state = this.#textCommits.get(target);
        if (state && target.kind === "text-field") {
          state.edited = false;
          if ((widgetKernel(target).state.control.value ?? "") !== state.baseline)
            widgetKernel(target).control({ value: state.baseline });
        }
      } else if (event.key === "Enter" && target.kind === "text-field") {
        this.#commitText(target);
      }
    }
  }

  #commitText(target: WidgetNode): void {
    const state = this.#textCommits.get(target);
    if (!state || !state.edited) return;
    const value = widgetKernel(target).state.control.value ?? "";
    if (value === state.baseline) return;
    state.baseline = value;
    state.edited = false;
    this.#dispatch({ type: "change", id: target.id, value, checked: null }, false);
    // A callback can synchronously normalize the committed value.
    if (this.#textCommits.get(target) === state)
      state.baseline = widgetKernel(target).state.control.value ?? "";
  }

  #userInteractionEligible(ownerId: WidgetId, targetWidgets: readonly WidgetId[]): boolean {
    const owner = this.#find(ownerId);
    if (
      !owner ||
      owner._root !== this ||
      owner.lifecycle !== "mounted" ||
      targetWidgets.length === 0
    )
      return false;
    let previous: WidgetNode | null = null;
    let containsOwner = false;
    const seen = new Set<WidgetId>();
    for (const id of targetWidgets) {
      if (seen.has(id)) return false;
      seen.add(id);
      const node = this.#find(id);
      if (!node || node._root !== this || node.lifecycle !== "mounted") return false;
      if (previous && previous.parent !== node) return false;
      if (
        !this.#eligible(node) ||
        !this.#realizedAvailable(id) ||
        widgetKernel(node).state.semantics.disabled === true ||
        widgetKernel(node).state.semantics.hidden === true
      )
        return false;
      if (node === owner) containsOwner = true;
      previous = node;
    }
    return containsOwner;
  }

  #captureRoute(id: WidgetId): { path: WidgetNode[]; isCurrent: () => boolean } {
    const target = this.#find(id);
    if (!target) return { path: [], isCurrent: () => false };
    const path: WidgetNode[] = [];
    for (let current: WidgetNode | null = target; current; current = current.parent)
      path.push(current);
    const attachmentGenerations = path.map((current) => current._attachmentGeneration);
    const isCurrent = (): boolean => {
      if (this.#stopped || target._root !== this || target.lifecycle !== "mounted") return false;
      let current: WidgetNode | null = target;
      for (let index = 0; index < path.length; index++) {
        const expected = path[index];
        if (current !== expected || current._root !== this || current.lifecycle !== "mounted")
          return false;
        if (current._attachmentGeneration !== attachmentGenerations[index]) return false;
        current = current.parent;
      }
      return current === null && path.at(-1) === this.node;
    };
    return { path, isCurrent };
  }

  prepareRetirement(): void {
    if (this.#stopped || this.#retirementPrepared) return;
    this.#retirementPrepared = true;
    this.#preparingRetirement = true;
    try {
      this.renderer[RENDERER_ROOT_RETIREMENT]?.(this.#tree);
    } finally {
      this.#preparingRetirement = false;
    }
  }

  unmount(): void {
    if (this.#stopped || this.#preparingRetirement || this.#unmounting) return;
    flagLog(PATCH_DEBUG, "gui-patch", "unmount", this.node.id, {
      coalesced: this.#coalesced.size,
      ordered: this.#ordered.length,
    });
    this.#unmounting = true;
    this.#sliderAdmissionPending = false;
    const failures: unknown[] = [];
    const attempt = (action: () => void): void => {
      try {
        action();
      } catch (error) {
        failures.push(error);
      }
    };
    attempt(() => {
      this.flush();
    });
    if (this.#isStopped()) {
      this.#unmounting = false;
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Mounted tree teardown failed");
      return;
    }
    attempt(() => {
      this.prepareRetirement();
    });
    this.#stopped = true;
    this.#cancelLeadRestore?.();
    this.#cancelLeadRestore = null;
    this.#releasedFocus = null;
    this.#dropRequestedFocus();
    this.#drags.clear();
    attempt(() => this.#inputScope?.removeOutsidePressRoute(this));
    attempt(() => this.#inputScope?.remove(this));
    this.#focusRequest = null;
    this.#focusRelease = null;
    for (const complete of this.#focusCompletions.values())
      attempt(() => {
        complete(false);
      });
    this.#focusCompletions.clear();
    for (const owner of this.#editors.values()) owner.session.dispose();
    this.#editors.clear();
    for (const id of this.#richEditors.keys())
      attempt(() => {
        this.#retireRichEditor(id);
      });
    this.#buttonStates.clear();
    this.#buttonKeyOperations.clear();
    for (const entry of this.#sliders.values())
      attempt(() => {
        entry.controller.cancel();
      });
    this.#sliders.clear();
    this.#sliderAuthoredRevisions.clear();
    this.#sliderProjectionRevisions.clear();
    this.#sliderInput.clear();
    attempt(() => {
      this.#checkController.detach(this.#checkContract);
    });
    attempt(() => {
      this.renderer.unmount(this.#tree);
    });
    forgetBudgetWindow(this.node.id);
    setRoot(this.node, null);
    this.#nodesById.clear();
    if (this.node.lifecycle !== "disposed")
      attempt(() => {
        setLifecycle(this.node, "detached");
      });
    this.#unmounting = false;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "Mounted tree teardown failed");
  }
}

/** A root's name in `yoreWindowBudget.dump()`: a window's name and title, or
 *  another root's element id or kind (the taskbar, the desktop, a menu). */
function budgetLabel(root: WidgetNode): string {
  const content = widgetKernel(root).state.content;
  let title = "";
  const visit = (node: WidgetNode): void => {
    if (title) return;
    title = widgetKernel(node).state.content.windowTitleLabel ?? "";
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  const name = content.windowFrame?.name ?? content.elementId ?? root.kind;
  return title && title !== name ? `${name} "${title}"` : name;
}

function checkRoute(input: CheckControlInput): "pointer" | "key" | "programmatic" {
  if (input.type === "check-pointer" || input.type === "check-native-pointer") return "pointer";
  if (input.type === "check-key") return "key";
  if (input.type === "check-native-provisional") {
    if (input.cause === "pointer") return "pointer";
    if (input.cause === "keyboard") return "key";
  }
  return "programmatic";
}

const isMigratedInputKind = (kind: WidgetKind | undefined): boolean =>
  kind === "button" || kind === "checkbox" || kind === "radio" || kind === "slider";

/** Capabilities whose renderer focuses them on a press itself (an editing
 *  session placing its caret, a terminal, a PDF page's text selection):
 *  shared press focus leaves them alone. */
const OWN_PRESS_FOCUS_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "code-editor",
  "rich-text-editor",
  "terminal-surface",
  "pdf-page",
]);

/** Widget kinds the user reaches with Tab by nature: controls that take input
 *  or act when activated. Shared policy for every renderer — semantics can
 *  still opt one out (`focusable: false`, a negative `tabIndex`). */
const NATURAL_TAB_STOP_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "button",
  "checkbox",
  "radio",
  "slider",
  "text-field",
  "text-area",
  "link",
  "web-view",
]);

/** The first Tab stop in a subtree that can take the focus: nothing hidden,
 *  inert or disabled. Its window's own state is not asked. */
export function firstTabStop(node: WidgetNode): WidgetNode | null {
  const { control, layout, paint, semantics } = widgetKernel(node).state;
  if (
    control.enabled === false ||
    layout.hidden === true ||
    paint.visibility === "hidden" ||
    semantics.disabled === true ||
    semantics.hidden === true ||
    semantics.inert === true
  )
    return null;
  if (sequentialTabStop(node)) return node;
  for (const child of node.childNodes) {
    const found = firstTabStop(child);
    if (found) return found;
  }
  return null;
}

/** Whether Tab stops on the widget by its own declaration — a natural stop
 *  or a declared one, not removed (`tabIndex < 0`, `focusable: false`) —
 *  whatever its window's state. */
function sequentialTabStop(node: WidgetNode): boolean {
  const { semantics } = widgetKernel(node).state;
  return (semantics.tabIndex ?? 0) >= 0 && semantics.focusable !== false && declaresTabStop(node);
}

/** Whether a widget declares itself a Tab stop: by its kind, by focusable or tab-index
 *  semantics, or as a capability with a private focusable peer. The caller
 *  applies the exclusions (eligibility, disabled, hidden, opt-outs). */
function declaresTabStop(node: WidgetNode): boolean {
  const { semantics, control } = widgetKernel(node).state;
  return (
    NATURAL_TAB_STOP_KINDS.has(node.kind) ||
    semantics.focusable === true ||
    semantics.tabIndex !== undefined ||
    control.focusStop === true
  );
}

/**
 * Attach a detached, unparented tree to a `WidgetRoot` that is not a
 * `MountedRoot` — the worker side of an app whose program runs off the main
 * thread (#1973). Every node in the subtree gets the root and becomes
 * "mounted"; `root.windowFrameState` must already answer for `node.id` if the
 * node is an application-window frame. Returns the detach.
 */
export function attachRemoteRoot(node: WidgetNode, root: WidgetRoot): Dispose {
  assertAlive(node);
  if (node.parent) throw new Error("only an unparented widget can be attached as a root");
  if (node._root) throw new Error("widget is already attached to a renderer");
  const services = root.hostServices;
  const pending: WidgetNode[] | undefined = services ? [] : undefined;
  setRoot(node, root, pending);
  // Before the root's first flush, so restored state crosses with the mount.
  if (pending?.length) {
    if (!services) throw new Error("Environment hooks require mounted host services");
    runEnvironmentHooks(pending, services);
  } else if (!services) reportHostAbsent(node);
  setLifecycle(node, "mounted");
  return () => {
    if (node._root !== root) return;
    setDetachedRoot(node, null);
    setLifecycle(node, "detached");
  };
}

export class MountedWidgetTree<TTarget, TTree> {
  constructor(
    private readonly root: Pick<
      MountedRoot<TTarget, TTree>,
      "flush" | "command" | "selectInputLead" | "unmount" | "prepareRetirement" | "node"
    >,
  ) {}

  flush(): void {
    this.root.flush();
  }

  command(command: RenderCommand): RenderResult {
    return this.root.command(command);
  }

  selectInputLead(selected: boolean): void {
    this.root.selectInputLead(selected);
  }

  unmount(): void {
    this.root.unmount();
  }

  dispose(): void {
    const failures: unknown[] = [];
    for (const operation of [
      () => {
        this.root.prepareRetirement();
      },
      () => {
        this.root.node.dispose();
      },
      () => {
        this.root.unmount();
      },
    ])
      try {
        operation();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Mounted widget tree disposal failed");
  }
}

export interface KeyedChild<T> {
  value: T;
  readonly node: WidgetNode;
  readonly dispose?: Dispose;
  readonly update?: (value: T) => void;
}

/** Detach sibling removals in one membership pass before disposing their trees. */
export function detachForDisposal(nodes: readonly WidgetNode[]): void {
  const byParent = new Map<WidgetNode, Set<WidgetNode>>();
  for (const node of nodes) {
    if (!node.parent) continue;
    const children = byParent.get(node.parent) ?? new Set<WidgetNode>();
    children.add(node);
    byParent.set(node.parent, children);
  }
  for (const [parent, children] of byParent) parent[DETACH_FOR_DISPOSAL](children);
}

export class KeyedChildren<T, K> {
  #records = new Map<K, KeyedChild<T>>();

  reconcile(
    values: readonly T[],
    key: (value: T) => K,
    create: (value: T) => Omit<KeyedChild<T>, "value">,
  ): readonly WidgetNode[] {
    const started = DISPOSE_DEBUG ? performance.now() : 0;
    const next = new Map<K, KeyedChild<T>>();
    for (const value of values) {
      const id = key(value);
      if (next.has(id)) throw new Error(`duplicate widget key: ${String(id)}`);
      const existing = this.#records.get(id);
      if (existing) {
        existing.value = value;
        existing.update?.(value);
        next.set(id, existing);
      } else {
        next.set(id, { value, ...create(value) });
      }
    }
    const disposalStarted = DISPOSE_DEBUG ? performance.now() : 0;
    const removedRecords: KeyedChild<T>[] = [];
    for (const [id, record] of this.#records) if (!next.has(id)) removedRecords.push(record);
    detachForDisposal(removedRecords.map((record) => record.node));
    for (const record of removedRecords) {
      record.dispose?.();
      record.node.dispose();
    }
    const disposalEnded = DISPOSE_DEBUG ? performance.now() : 0;
    this.#records = next;
    if (DISPOSE_DEBUG && removedRecords.length)
      console.info("[kernel-dispose] keyed reconcile", {
        removed: removedRecords.length,
        remaining: next.size,
        disposalMs: +(disposalEnded - disposalStarted).toFixed(1),
        reconcileMs: +(disposalEnded - started).toFixed(1),
      });
    return [...next.values()].map((record) => record.node);
  }

  dispose(): void {
    detachForDisposal([...this.#records.values()].map((record) => record.node));
    for (const record of this.#records.values()) {
      record.dispose?.();
      record.node.dispose();
    }
    this.#records.clear();
  }
}

export interface RecordingTree<TTarget = string> {
  readonly root: RenderSnapshot;
  readonly target: TTarget;
  readonly events: WidgetEventSink;
  readonly inputs: WidgetHostInputSink;
}

export class RecordingRenderer<TTarget = string> implements WidgetRenderer<
  TTarget,
  RecordingTree<TTarget>
> {
  constructor(
    readonly inputConfig: RendererInputConfig = {
      keyboardDelivery: "direct",
      tabExecutor: "shared",
      pressFocusExecutor: "shared",
      buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
      checkExecutor: {
        checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
        radio: {
          pointer: "shared",
          key: "shared",
          programmatic: "shared",
          arrows: "shared",
        },
      },
      sliderExecutor: { pointer: "shared", key: "shared" },
      editingExecutor: "shared",
      scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
    },
  ) {}
  readonly mounts: RecordingTree<TTarget>[] = [];
  readonly batches: RenderPatch[][] = [];
  readonly commands: RenderCommand[] = [];
  readonly commandResults: RenderResult[] = [];
  readonly unmounts: RecordingTree<TTarget>[] = [];
  readonly keyDefaults: Array<{ id: WidgetId; sample: KeyValueSample }> = [];
  readonly preparedButtonKeys: NativeButtonKeyCorrelation[] = [];
  readonly requestedButtonActivations: Array<{ id: WidgetId; operation: number }> = [];
  readonly projectedButtonPressed: Array<{ id: WidgetId; pressed: boolean }> = [];
  readonly focusRequests: HostFocusRequest[] = [];
  focusOutcome: HostFocusRequestResult = "pending";
  readonly checkProjections: Array<{ revision: number; values: readonly CheckProjectionValue[] }> =
    [];
  readonly projectedCheckPressed: Array<{ id: WidgetId; pressed: boolean }> = [];
  readonly preparedCheckKeys: NativeCheckKeyCorrelation[] = [];
  readonly requestedCheckActivations: Array<{ id: WidgetId; operation: number }> = [];
  readonly sliderProjections: Array<{ revision: number; value: SliderProjectionValue }> = [];
  readonly preparedSliderKeys: NativeSliderKeyCorrelation[] = [];
  readonly projectedSliderActive: Array<{ id: WidgetId; active: boolean }> = [];
  readonly releasedSliderCaptures: Array<{
    id: WidgetId;
    operation: number;
    pointerId: number;
  }> = [];
  readonly windowFrameProjections: WindowFrameProjectionInput[] = [];
  readonly publishedWindowFrameProjections: WindowFrameProjectionInput[] = [];
  readonly releasedWindowLegacyInput: Array<{ id: WidgetId; bodyOnly: boolean }> = [];
  readonly #windowFrames = new WeakMap<
    RecordingTree<TTarget>,
    Map<WidgetId, { issued: number; accepted: WindowFrameProjectionInput | null }>
  >();
  readonly #richTextHtml = new Map<WidgetId, string>();

  #recordRichText(snapshot: RenderSnapshot): void {
    if (snapshot.kind === "rich-text-editor")
      this.#richTextHtml.set(snapshot.id, snapshot.state.content.richTextHtml ?? "");
    for (const child of snapshot.children) this.#recordRichText(child);
  }

  mount(
    root: RenderSnapshot,
    target: TTarget,
    events: WidgetEventSink,
    inputs: WidgetHostInputSink,
  ): RecordingTree<TTarget> {
    const tree = { root, target, events, inputs };
    this.#recordRichText(root);
    this.mounts.push(tree);
    return tree;
  }

  apply(_tree: RecordingTree<TTarget>, patches: readonly RenderPatch[]): void {
    this.batches.push([...patches]);
    for (const patch of patches) {
      if (patch.type === "children") {
        for (const child of patch.children) this.#recordRichText(child);
      } else if (patch.type === "content" && patch.changes.richTextHtml !== undefined) {
        this.#richTextHtml.set(patch.id, patch.changes.richTextHtml);
      } else if (patch.type === "dispose") {
        this.#richTextHtml.delete(patch.id);
      }
    }
  }

  command(_tree: RecordingTree<TTarget>, command: RenderCommand): RenderResult {
    this.commands.push(command);
    const queued = this.commandResults.shift();
    if (queued) return queued;
    if (command.type === "rich-text") {
      const { id, action } = command;
      if (action.type === "set-html") this.#richTextHtml.set(id, action.html);
      if (action.type === "read-html")
        return {
          type: "rich-text",
          result: { type: "string", value: this.#richTextHtml.get(id) ?? "" },
        };
      if (action.type === "checkpoint-html")
        return {
          type: "rich-text",
          result: { type: "string-task", value: Promise.resolve(this.#richTextHtml.get(id) ?? "") },
        };
    }
    return { type: "none" };
  }

  keyDefault(
    _tree: RecordingTree<TTarget>,
    id: WidgetId,
    sample: KeyValueSample,
  ): { handled: boolean; nativeDefault: "allow" | "suppress" } {
    this.keyDefaults.push({ id, sample });
    return { handled: true, nativeDefault: "allow" };
  }

  prepareButtonKey(_tree: RecordingTree<TTarget>, correlation: NativeButtonKeyCorrelation): void {
    this.preparedButtonKeys.push(correlation);
  }

  requestButtonActivation(_tree: RecordingTree<TTarget>, id: WidgetId, operation: number): void {
    this.requestedButtonActivations.push({ id, operation });
  }

  projectButtonPressed(_tree: RecordingTree<TTarget>, id: WidgetId, pressed: boolean): void {
    this.projectedButtonPressed.push({ id, pressed });
  }

  requestFocus(_tree: RecordingTree<TTarget>, request: HostFocusRequest): HostFocusRequestResult {
    this.focusRequests.push(request);
    this.commands.push(
      request.id === null
        ? { type: "blur", id: this.rootId(_tree) }
        : {
            type: "focus",
            id: request.id,
            ...(request.preventScroll === undefined
              ? {}
              : { preventScroll: request.preventScroll }),
          },
    );
    return this.focusOutcome;
  }

  readInputAvailability(): { attached: true; displayed: true } {
    return { attached: true, displayed: true };
  }

  prepareCheckProjection(
    _tree: RecordingTree<TTarget>,
    revision: number,
    values: readonly CheckProjectionValue[],
  ): PreparedCheckProjection {
    return {
      commit: () => this.checkProjections.push({ revision, values }),
      rollback: () => {},
      publish: () => {},
    };
  }

  projectCheckPressed(_tree: RecordingTree<TTarget>, id: WidgetId, pressed: boolean): void {
    this.projectedCheckPressed.push({ id, pressed });
  }

  prepareCheckKey(_tree: RecordingTree<TTarget>, correlation: NativeCheckKeyCorrelation): void {
    this.preparedCheckKeys.push(correlation);
  }

  requestCheckActivation(_tree: RecordingTree<TTarget>, id: WidgetId, operation: number): void {
    this.requestedCheckActivations.push({ id, operation });
  }

  prepareSliderProjection(
    _tree: RecordingTree<TTarget>,
    revision: number,
    value: SliderProjectionValue,
  ): PreparedSliderProjection {
    return {
      commit: () => this.sliderProjections.push({ revision, value }),
      rollback: () => {},
      publish: () => {},
    };
  }

  prepareSliderKey(_tree: RecordingTree<TTarget>, correlation: NativeSliderKeyCorrelation): void {
    this.preparedSliderKeys.push(correlation);
  }

  projectSliderActive(_tree: RecordingTree<TTarget>, id: WidgetId, active: boolean): void {
    this.projectedSliderActive.push({ id, active });
  }

  releaseSliderCapture(
    _tree: RecordingTree<TTarget>,
    id: WidgetId,
    operation: number,
    pointerId: number,
  ): void {
    this.releasedSliderCaptures.push({ id, operation, pointerId });
  }

  prepareWindowFrameProjection(
    tree: RecordingTree<TTarget>,
    input: WindowFrameProjectionInput,
  ): PreparedWindowFrameProjection {
    let frames = this.#windowFrames.get(tree);
    if (!frames) {
      frames = new Map();
      this.#windowFrames.set(tree, frames);
    }
    const entry = frames.get(input.id) ?? { issued: 0, accepted: null };
    if (input.revision <= entry.issued) throw new Error("Window frame revision is not monotonic");
    if ((entry.accepted?.revision ?? 0) !== input.expectedAcceptedRevision)
      throw new Error("Window frame accepted revision mismatch");
    const previous = entry.accepted;
    entry.issued = input.revision;
    frames.set(input.id, entry);
    let committed = false;
    return {
      commit: () => {
        if (entry.issued !== input.revision) throw new Error("Window frame projection is stale");
        entry.accepted = input;
        committed = true;
        this.windowFrameProjections.push(input);
      },
      rollback: () => {
        if (committed && entry.accepted === input) entry.accepted = previous;
      },
      publish: () => {
        if (entry.accepted === input) this.publishedWindowFrameProjections.push(input);
      },
    };
  }

  releaseWindowLegacyInput(
    _tree: RecordingTree<TTarget>,
    input: { readonly id: WidgetId; readonly bodyOnly: boolean },
  ): void {
    this.releasedWindowLegacyInput.push(input);
  }

  private rootId(tree: RecordingTree<TTarget>): WidgetId {
    return tree.root.id;
  }

  unmount(tree: RecordingTree<TTarget>): void {
    this.unmounts.push(tree);
  }

  emit(
    event: WidgetEvent,
    tree: RecordingTree<TTarget> | undefined = this.mounts.at(-1),
  ): WidgetEventResponse {
    if (!tree) throw new Error("recording renderer has no mounted tree");
    return tree.events(event);
  }
}

export function resetWidgetIdsForTest(): void {
  nextWidgetId = 1;
}
