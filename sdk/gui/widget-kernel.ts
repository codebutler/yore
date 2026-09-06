// Renderer-independent widget kernel (#950).
//
// Widget identity, ownership, lifecycle, typed state, batching, and command
// ordering live here. This module has no DOM imports and no renderer-shaped
// string protocol.

import type {
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  PaintState,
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
  FileDragExport,
  FileDragSource,
  FileDropTarget,
} from "../platform/renderer/types.ts";

export type {
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  PaintState,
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
  FileDragExport,
  FileDragSource,
  FileDropTarget,
} from "../platform/renderer/types.ts";

export type WidgetLifecycle = "detached" | "mounted" | "disposed";
export type Dispose = () => void;
export type WidgetEventPhase = "capture" | "bubble";
export type WidgetEventHandler<E extends WidgetEvent = WidgetEvent> = (
  event: E,
) => WidgetEventResponse | void;

type PatchArea = "layout" | "paint" | "content" | "control" | "semantics" | "interactions";

let nextWidgetId = 1;

function widgetId(): WidgetId {
  return nextWidgetId++ as WidgetId;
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

function setRoot(node: WidgetNode, root: MountedRoot<unknown, unknown> | null): void {
  node._root = root;
  node._detachedRoot = null;
  for (const child of node.childNodes) setRoot(child, root);
}

function setDetachedRoot(node: WidgetNode, root: MountedRoot<unknown, unknown> | null): void {
  node._root = null;
  node._detachedRoot = root;
  for (const child of node.childNodes) setDetachedRoot(child, root);
}

function setLifecycle(node: WidgetNode, lifecycle: WidgetLifecycle): void {
  node._lifecycle = lifecycle;
  for (const child of node.childNodes) setLifecycle(child, lifecycle);
}

function assertAlive(node: WidgetNode): void {
  if (node.lifecycle === "disposed") throw new Error(`widget ${node.id} is disposed`);
}

function merge<T extends object>(target: T, changes: Partial<T>): void {
  for (const [key, value] of Object.entries(changes) as Array<[keyof T, T[keyof T] | undefined]>) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
}

function strongerEventResponse(
  current: WidgetEventResponse,
  next: WidgetEventResponse | void,
): WidgetEventResponse {
  // A contextually-void callback may still return an incidental expression
  // value at runtime (for example `() => calls.push("pressed")`). Only the
  // closed response objects participate in routing.
  if (!next || typeof next !== "object" || !("type" in next) || next.type === "ignored") {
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
  if (type === "window-title-label-edit") return "windowTitleLabelEdit";
  if (type === "rich-text-input") return "richTextInput";
  if (type === "rich-text-paste") return "richTextPaste";
  if (type === "rich-text-selection") return "richTextSelection";
  if (type === "rich-text-link") return "richTextLink";
  if (type === "rich-text-embed") return "richTextEmbed";
  if (type === "rich-text-embed-geometry") return "richTextEmbedGeometry";
  if (type === "rich-text-url-policy") return "richTextUrlPolicy";
  if (type === "code-editor-change") return "codeEditorChange";
  if (type === "code-editor-selection") return "codeEditorSelection";
  if (type === "code-editor-focus") return "codeEditorFocus";
  if (type === "web-view-navigation") return "webViewNavigation";
  if (type === "web-view-load") return "webViewLoad";
  if (type === "web-view-message") return "webViewMessage";
  if (type === "image-load") return "imageLoad";
  if (type === "image-error") return "imageError";
  if (type === "file-drop" || type === "file-drop-over") return "fileDropTarget";
  if (type === "file-drag-prepare" || type === "file-drag-start" || type === "file-drag-end")
    return "fileDragSource";
  if (type === "html-intent") return "htmlIntent";
  if (type === "html-word") return "htmlWord";
  if (type === "html-popover-dismiss") return "htmlPopoverDismiss";
  if (type === "engine-surface-status") return "engineSurfaceStatus";
  if (type === "engine-surface-location") return "engineSurfaceLocation";
  if (type === "engine-surface-title") return "engineSurfaceTitle";
  if (type === "engine-surface-new-window") return "engineSurfaceNewWindow";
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
  if (type === "terminal-key") return "terminalKey";
  if (type === "sheet-selection-change") return "sheetSelectionChange";
  if (type === "sheet-cell-commit") return "sheetCellCommit";
  if (type === "sheet-resize") return "sheetResize";
  if (type === "sheet-image-action") return "sheetImageAction";
  if (type === "sheet-clear") return "sheetClear";
  if (type === "sheet-fill") return "sheetFill";
  if (type === "sheet-history") return "sheetHistory";
  if (type === "slide-selection-change") return "slideSelectionChange";
  if (type === "slide-object-change") return "slideObjectChange";
  if (type === "slide-image-request") return "slideImageRequest";
  if (type === "slide-object-edit-request") return "slideObjectEditRequest";
  if (type === "slide-text-edit") return "slideTextEdit";
  if (type === "slide-paint-change") return "slidePaintChange";
  if (type === "slide-history") return "slideHistory";
  if (type === "slide-play-link") return "slidePlayLink";
  if (type === "slide-play-navigation") return "slidePlayNavigation";
  if (type === "slide-play-stop") return "slidePlayStop";
  if (type === "vector-canvas-pointer") return "vectorCanvasPointer";
  if (type === "vector-canvas-double-click") return "vectorCanvasDoubleClick";
  if (type === "vector-canvas-text-edit") return "vectorCanvasTextEdit";
  if (type === "media-loaded") return "mediaLoaded";
  if (type === "media-time") return "mediaTime";
  if (type === "media-playing") return "mediaPlaying";
  if (type === "media-play-result") return "mediaPlayResult";
  if (type === "camera-start-result") return "cameraStartResult";
  if (type === "wasm4-open-file") return "wasm4OpenFile";
  if (type === "flash-open-file") return "flashOpenFile";
  if (type === "flash-status") return "flashStatus";
  if (type === "flash-state") return "flashState";
  if (type === "canvas-pointer-lock") return "canvasPointerLock";
  return type;
}

export class WidgetNode {
  readonly id = widgetId();
  readonly childNodes: WidgetNode[] = [];
  readonly state = emptyState();
  parent: WidgetNode | null = null;
  _root: MountedRoot<unknown, unknown> | null = null;
  _detachedRoot: MountedRoot<unknown, unknown> | null = null;
  _lifecycle: WidgetLifecycle = "detached";
  #cleanups: Dispose[] = [];
  #fileDragSource: FileDragSource | null = null;
  #fileDropTarget: FileDropTarget | null = null;
  #fileDragExport: FileDragExport | null = null;
  #fileDragPrepared = false;
  #fileDragPreparing = false;
  #fileDragGeneration = 0;
  #handlers = new Map<
    WidgetEvent["type"],
    { capture: WidgetEventHandler[]; bubble: WidgetEventHandler[] }
  >();

  constructor(readonly kind: WidgetKind) {}

  get lifecycle(): WidgetLifecycle {
    return this._lifecycle;
  }

  snapshot(): RenderSnapshot {
    return {
      id: this.id,
      kind: this.kind,
      state: {
        layout: { ...this.state.layout },
        paint: { ...this.state.paint },
        content: { ...this.state.content },
        control: { ...this.state.control },
        semantics: { ...this.state.semantics },
        interactions: { ...this.state.interactions },
      },
      children: this.childNodes.map((child) => child.snapshot()),
    };
  }

  layout(changes: Partial<LayoutState>): this {
    return this.#update("layout", changes);
  }

  paint(changes: Partial<PaintState>): this {
    return this.#update("paint", changes);
  }

  content(changes: Partial<ContentState>): this {
    return this.#update("content", changes);
  }

  control(changes: Partial<ControlState>): this {
    return this.#update("control", changes);
  }

  semantics(changes: Partial<SemanticsState>): this {
    return this.#update("semantics", changes);
  }

  interactions(changes: Partial<InteractionState>): this {
    return this.#update("interactions", changes);
  }

  onPress(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("press", handler, phase);
  }

  onOutsidePress(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "outside-press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("outside-press", handler, phase);
  }

  onContextPress(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "context-press" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("context-press", handler, phase);
  }

  onInputEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "input" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("input", handler, phase);
  }

  onChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("change", handler, phase);
  }

  onSubmitEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "submit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("submit", handler, phase);
  }

  onKeyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "key" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("key", handler, phase);
  }

  onFocusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "focus" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("focus", handler, phase);
  }

  onWindowTitleLabelEditEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "window-title-label-edit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("window-title-label-edit", handler, phase);
  }

  onWindowFrameEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "window-frame" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("window-frame", handler, phase);
  }

  onLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("link", handler, phase);
  }

  onImageLoadEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "image-load" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("image-load", handler, phase);
  }

  onImageErrorEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "image-error" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("image-error", handler, phase);
  }

  onHtmlIntentEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "html-intent" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("html-intent", handler, phase);
  }

  onHtmlWordEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "html-word" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("html-word", handler, phase);
  }

  onHtmlPopoverDismissEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "html-popover-dismiss" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("html-popover-dismiss", handler, phase);
  }

  onRichTextInputEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-input" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-input", handler, phase);
  }

  onRichTextPasteEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-paste" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-paste", handler, phase);
  }

  onRichTextSelectionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-selection" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-selection", handler, phase);
  }

  onRichTextLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-link", handler, phase);
  }

  onRichTextEmbedEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-embed" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed", handler, phase);
  }

  onRichTextEmbedGeometryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-embed-geometry" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed-geometry", handler, phase);
  }

  onRichTextUrlPolicyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "rich-text-url-policy" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-url-policy", handler, phase);
  }

  onCodeEditorChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-change", handler, phase);
  }

  onCodeEditorSelectionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-selection" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-selection", handler, phase);
  }

  onCodeEditorFocusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "code-editor-focus" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-focus", handler, phase);
  }

  onWebViewNavigationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-navigation" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-navigation", handler, phase);
  }

  onWebViewLoadEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-load" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-load", handler, phase);
  }

  onWebViewMessageEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "web-view-message" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("web-view-message", handler, phase);
  }

  onEngineSurfaceStatusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "engine-surface-status" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-status", handler, phase);
  }

  onEngineSurfaceLocationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "engine-surface-location" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-location", handler, phase);
  }

  onEngineSurfaceTitleEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "engine-surface-title" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-title", handler, phase);
  }

  onEngineSurfaceNewWindowEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "engine-surface-new-window" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-new-window", handler, phase);
  }

  onTerminalDataEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-data" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-data", handler, phase);
  }

  onTerminalResizeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-resize" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-resize", handler, phase);
  }

  onTerminalReadyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-ready" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-ready", handler, phase);
  }

  onTerminalErrorEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-error" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-error", handler, phase);
  }

  onTerminalTitleEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-title" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-title", handler, phase);
  }

  onTerminalBellEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-bell" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-bell", handler, phase);
  }

  onTerminalCwdEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-cwd" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-cwd", handler, phase);
  }

  onTerminalClipboardEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-clipboard" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-clipboard", handler, phase);
  }

  onTerminalNotificationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-notification" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-notification", handler, phase);
  }

  onTerminalLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-link", handler, phase);
  }

  onTerminalMarksEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-marks" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-marks", handler, phase);
  }

  onTerminalViewportEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-viewport" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-viewport", handler, phase);
  }

  onTerminalKeyEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "terminal-key" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("terminal-key", handler, phase);
  }

  onMediaLoadedEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-loaded" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-loaded", handler, phase);
  }

  onMediaTimeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-time" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-time", handler, phase);
  }

  onMediaPlayingEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-playing" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-playing", handler, phase);
  }

  onMediaPlayResultEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "media-play-result" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("media-play-result", handler, phase);
  }

  onCameraStartResultEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "camera-start-result" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("camera-start-result", handler, phase);
  }

  onWasm4OpenFileEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "wasm4-open-file" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("wasm4-open-file", handler, phase);
  }

  onFlashOpenFileEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "flash-open-file" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("flash-open-file", handler, phase);
  }

  onFlashStatusEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "flash-status" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("flash-status", handler, phase);
  }

  onFlashStateEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "flash-state" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("flash-state", handler, phase);
  }

  onCanvasPointerLockEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "canvas-pointer-lock" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("canvas-pointer-lock", handler, phase);
  }

  onScrollEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "scroll" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("scroll", handler, phase);
  }

  onResizeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "resize" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("resize", handler, phase);
  }

  onVisibilityEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "visibility" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("visibility", handler, phase);
  }

  onPointerEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "pointer" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("pointer", handler, phase);
  }

  onWheelEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "wheel" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("wheel", handler, phase);
  }

  onDragEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "drag" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("drag", handler, phase);
  }

  onFileDropEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "file-drop" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("file-drop", handler, phase);
  }

  onSheetSelectionChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-selection-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-selection-change", handler, phase);
  }

  onSheetCellCommitEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-cell-commit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-cell-commit", handler, phase);
  }

  onSheetResizeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-resize" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-resize", handler, phase);
  }

  onSheetImageActionEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-image-action" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-image-action", handler, phase);
  }

  onSheetClearEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-clear" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-clear", handler, phase);
  }

  onSheetFillEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-fill" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-fill", handler, phase);
  }

  onSheetHistoryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "sheet-history" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("sheet-history", handler, phase);
  }

  onSlideSelectionChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-selection-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-selection-change", handler, phase);
  }

  onSlideObjectChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-object-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-object-change", handler, phase);
  }

  onSlideImageRequestEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-image-request" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-image-request", handler, phase);
  }

  onSlideObjectEditRequestEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-object-edit-request" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-object-edit-request", handler, phase);
  }

  onSlideTextEditEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-text-edit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-text-edit", handler, phase);
  }

  onSlidePaintChangeEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-paint-change" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-paint-change", handler, phase);
  }

  onSlideHistoryEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-history" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-history", handler, phase);
  }

  onSlidePlayLinkEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-play-link" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-play-link", handler, phase);
  }

  onSlidePlayNavigationEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-play-navigation" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-play-navigation", handler, phase);
  }

  onSlidePlayStopEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "slide-play-stop" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("slide-play-stop", handler, phase);
  }

  onVectorCanvasPointerEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "vector-canvas-pointer" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("vector-canvas-pointer", handler, phase);
  }

  onVectorCanvasDoubleClickEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "vector-canvas-double-click" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("vector-canvas-double-click", handler, phase);
  }

  onVectorCanvasTextEditEvent(
    handler: WidgetEventHandler<Extract<WidgetEvent, { type: "vector-canvas-text-edit" }>>,
    phase: WidgetEventPhase = "bubble",
  ): this {
    return this.#on("vector-canvas-text-edit", handler, phase);
  }

  fileDragSource(source: FileDragSource | null): this {
    assertAlive(this);
    this.#fileDragSource = source;
    this.#fileDragExport = null;
    this.#fileDragPrepared = false;
    this.#fileDragPreparing = false;
    this.#fileDragGeneration++;
    return this.interactions({ fileDragSource: source ? true : undefined });
  }

  fileDropTarget(target: FileDropTarget | null): this {
    assertAlive(this);
    this.#fileDropTarget = target;
    return this.interactions({ fileDropTarget: target ? true : undefined });
  }

  updateControlFromRenderer(changes: Partial<ControlState>): void {
    assertAlive(this);
    merge(this.state.control, changes);
  }

  append(child: WidgetNode): this {
    return this.insert(child, this.childNodes.length);
  }

  insert(child: WidgetNode, index: number): this {
    assertAlive(this);
    assertAlive(child);
    if (child === this || child.contains(this)) throw new Error("widget cycle");

    const oldParent = child.parent;
    const oldRoot = child._root ?? child._detachedRoot;
    if (oldParent) {
      const oldIndex = oldParent.childNodes.indexOf(child);
      if (oldIndex >= 0) oldParent.childNodes.splice(oldIndex, 1);
      oldParent.#queueChildren();
    }

    const existing = this.childNodes.indexOf(child);
    if (existing >= 0) this.childNodes.splice(existing, 1);
    const at = Math.max(0, Math.min(index, this.childNodes.length));
    this.childNodes.splice(at, 0, child);
    child.parent = this;

    const newRoot = this._root;
    if (newRoot) {
      if (oldRoot && oldRoot !== newRoot) {
        oldRoot.queue({ type: "release", id: child.id, preserve: true });
      }
      setRoot(child, newRoot);
      setLifecycle(child, this.lifecycle === "mounted" ? "mounted" : "detached");
    } else {
      setDetachedRoot(child, oldRoot);
      setLifecycle(child, "detached");
    }
    this.#queueChildren();
    return this;
  }

  replaceChildren(children: readonly WidgetNode[]): this {
    assertAlive(this);
    const keep = new Set(children);
    if (keep.size !== children.length) throw new Error("duplicate widget child");
    for (const child of this.childNodes.slice()) if (!keep.has(child)) this.remove(child);
    children.forEach((child, index) => this.insert(child, index));
    return this;
  }

  remove(child: WidgetNode): boolean {
    assertAlive(this);
    const index = this.childNodes.indexOf(child);
    if (index < 0) return false;
    this.childNodes.splice(index, 1);
    child.parent = null;
    setDetachedRoot(child, this._root ?? this._detachedRoot);
    setLifecycle(child, "detached");
    this.#queueChildren();
    return true;
  }

  clearChildren(): this {
    assertAlive(this);
    for (const child of this.childNodes) {
      child.parent = null;
      setDetachedRoot(child, this._root ?? this._detachedRoot);
      setLifecycle(child, "detached");
    }
    this.childNodes.length = 0;
    this.#queueChildren();
    return this;
  }

  contains(candidate: WidgetNode): boolean {
    for (let current: WidgetNode | null = candidate; current; current = current.parent) {
      if (current === this) return true;
    }
    return false;
  }

  own(dispose: Dispose): this {
    assertAlive(this);
    this.#cleanups.push(dispose);
    return this;
  }

  flush(): void {
    this._root?.flush();
  }

  whenReady(): Promise<void> {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.whenReady(this.id);
  }

  focus(preventScroll = false): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "focus", id: this.id, preventScroll });
    return this;
  }

  blur(): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "blur", id: this.id });
    return this;
  }

  activate(): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "activate", id: this.id });
    return this;
  }

  measure(): Rect {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "measure", id: this.id });
    if (result.type !== "rect") throw new Error("renderer returned no measurement");
    return result.rect;
  }

  measureLayout(): Rect {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "measure-layout", id: this.id });
    if (result.type !== "rect") throw new Error("renderer returned no layout measurement");
    return result.rect;
  }

  scrollIntoView(block: "nearest" | "start" | "center" | "end" = "nearest"): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-into-view", id: this.id, block });
    return this;
  }

  scrollTo(left: number, top: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-to", id: this.id, left, top });
    return this;
  }

  scrollToEnd(): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "scroll-to-end", id: this.id });
    return this;
  }

  textSelection(): TextSelection | null {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    const result = this._root.command({ type: "read-text-selection", id: this.id });
    if (result.type !== "text-selection") throw new Error("renderer returned no text selection");
    return result.selection;
  }

  setTextSelection(selection: TextSelection): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "set-text-selection", id: this.id, selection });
    return this;
  }

  capturePointer(pointerId: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "capture-pointer", id: this.id, pointerId });
    return this;
  }

  releasePointer(pointerId: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "release-pointer", id: this.id, pointerId });
    return this;
  }

  writeClipboard(text: string): this {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    this._root.command({ type: "write-clipboard", id: this.id, text });
    return this;
  }

  protected invokeRenderer(command: RenderCommand): RenderResult {
    assertAlive(this);
    if (!this._root) throw new Error("widget is not mounted");
    return this._root.command(command);
  }

  mount<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
  ): MountedWidgetTree<TTarget, TTree> {
    assertAlive(this);
    if (this.parent) throw new Error("only an unparented widget can be mounted as a root");
    if (this._root) throw new Error("widget is already attached to a renderer");
    const detachedRoot = this._detachedRoot;
    const root = new MountedRoot(renderer, target, this);
    root.start();
    if (detachedRoot) detachedRoot.queue({ type: "release", id: this.id, preserve: true });
    setRoot(this, root as MountedRoot<unknown, unknown>);
    setLifecycle(this, "mounted");
    return new MountedWidgetTree(root);
  }

  dispose(): void {
    if (this.lifecycle === "disposed") return;
    const root = this._root ?? this._detachedRoot;
    if (this.parent) {
      const parent = this.parent;
      this.parent = null;
      const index = parent.childNodes.indexOf(this);
      if (index >= 0) parent.childNodes.splice(index, 1);
      parent.#queueChildren();
    }
    while (this.childNodes.length) this.childNodes[0].dispose();
    this.#handlers.clear();
    for (const cleanup of this.#cleanups.splice(0).reverse()) cleanup();
    this._lifecycle = "disposed";
    if (root) root.queue({ type: "dispose", id: this.id });
    this._root = null;
    this._detachedRoot = null;
  }

  #update<A extends PatchArea>(area: A, changes: Partial<WidgetState[A]>): this {
    assertAlive(this);
    merge(this.state[area], changes);
    this._root?.queue({ type: area, id: this.id, changes } as RenderPatch);
    return this;
  }

  #on<E extends WidgetEvent>(
    type: E["type"],
    handler: WidgetEventHandler<E>,
    phase: WidgetEventPhase,
  ): this {
    assertAlive(this);
    let handlers = this.#handlers.get(type);
    if (!handlers) {
      handlers = { capture: [], bubble: [] };
      this.#handlers.set(type, handlers);
      const interaction = interactionFor(type);
      this.interactions({ [interaction]: true });
    }
    handlers[phase].push(handler as WidgetEventHandler);
    return this;
  }

  _dispatch(event: WidgetEvent, phase: WidgetEventPhase): WidgetEventResponse {
    let response: WidgetEventResponse = { type: "ignored" };
    const handlers = this.#handlers.get(event.type)?.[phase] ?? [];
    for (const handler of handlers) {
      response = strongerEventResponse(response, handler(event));
      if (response.type === "consume") break;
    }
    if (phase === "bubble") {
      if (event.type === "file-drag-prepare") {
        const source = this.#fileDragSource;
        if (source) {
          if (source.prepareExport && !this.#fileDragPrepared && !this.#fileDragPreparing) {
            const generation = this.#fileDragGeneration;
            this.#fileDragPreparing = true;
            void source
              .prepareExport()
              .then(
                (value) => {
                  if (this.#fileDragSource === source && this.#fileDragGeneration === generation) {
                    this.#fileDragExport = value;
                    this.#fileDragPrepared = true;
                  }
                },
                () => undefined,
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
          let paths: readonly string[] = [];
          try {
            paths = [...source.paths()];
          } catch {
            paths = [];
          }
          response = strongerEventResponse(response, {
            type: "file-drag-start",
            paths,
            export: this.#fileDragExport,
          });
          source.onStart?.(paths);
        }
      } else if (event.type === "file-drag-end") {
        if (this.#fileDragSource) {
          this.#fileDragSource.onEnd?.();
          this.#fileDragExport = null;
          this.#fileDragPrepared = false;
          this.#fileDragPreparing = false;
          this.#fileDragGeneration++;
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      } else if (event.type === "file-drop-over") {
        const target = this.#fileDropTarget;
        if (target) {
          const accepted = event.external
            ? Boolean(target.onExternalDrop)
            : (target.accepts?.(event.paths) ?? event.paths.length > 0);
          response = strongerEventResponse(response, {
            type: "file-drop-over",
            accepted,
            effect: accepted ? (target.dropEffect ?? "copy") : "none",
          });
        }
      } else if (event.type === "file-drop") {
        const target = this.#fileDropTarget;
        if (target) {
          const result =
            event.drop.type === "internal"
              ? target.onDrop(event.drop.paths)
              : target.onExternalDrop?.(event.drop.files);
          if (result instanceof Promise) void result.catch((error: unknown) => console.warn(error));
          response = strongerEventResponse(response, { type: "stop-propagation" });
        }
      }
    }
    return response;
  }

  #queueChildren(): void {
    this._root?.queue({
      type: "children",
      id: this.id,
      children: this.childNodes.map((child) => child.snapshot()),
    });
  }
}

class MountedRoot<TTarget, TTree> {
  #tree!: TTree;
  #started = false;
  #stopped = false;
  #scheduled = false;
  #coalesced = new Map<string, RenderPatch>();
  #ordered: RenderPatch[] = [];

  constructor(
    readonly renderer: WidgetRenderer<TTarget, TTree>,
    readonly target: TTarget,
    readonly node: WidgetNode,
  ) {}

  start(): void {
    if (this.#started) return;
    this.#tree = this.renderer.mount(this.node.snapshot(), this.target, (event) =>
      this.#dispatch(event),
    );
    this.#started = true;
  }

  queue(patch: RenderPatch): void {
    if (this.#stopped) return;
    if (patch.type === "dispose") {
      for (const key of this.#coalesced.keys()) {
        if (key.startsWith(`${patch.id}:`)) this.#coalesced.delete(key);
      }
      this.#ordered = this.#ordered.filter(
        (queued) => queued.id !== patch.id || queued.type === "dispose",
      );
      this.#ordered.push(patch);
    } else if (
      patch.type === "layout" ||
      patch.type === "paint" ||
      patch.type === "content" ||
      patch.type === "control" ||
      patch.type === "semantics" ||
      patch.type === "interactions"
    ) {
      const key = `${patch.id}:${patch.type}`;
      const previous = this.#coalesced.get(key);
      this.#coalesced.set(
        key,
        previous && previous.type === patch.type
          ? ({ ...patch, changes: { ...previous.changes, ...patch.changes } } as RenderPatch)
          : patch,
      );
    } else if (patch.type === "children") {
      this.#coalesced.set(`${patch.id}:children`, patch);
    } else {
      this.#ordered.push(patch);
    }
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => this.flush());
  }

  flush(): void {
    if (this.#stopped) return;
    this.#scheduled = false;
    const patches = [...this.#coalesced.values(), ...this.#ordered];
    if (!patches.length) return;
    this.renderer.apply(this.#tree, patches);
    this.#coalesced.clear();
    this.#ordered = [];
  }

  command(command: RenderCommand): RenderResult {
    this.flush();
    return this.renderer.command(this.#tree, command);
  }

  whenReady(id: WidgetId): Promise<void> {
    this.flush();
    return this.renderer.whenReady?.(this.#tree, id) ?? Promise.resolve();
  }

  #dispatch(event: WidgetEvent): WidgetEventResponse {
    const find = (node: WidgetNode): WidgetNode | null => {
      if (node.id === event.id) return node;
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const target = find(this.node);
    if (!target || target._root !== this) return { type: "ignored" };

    if (event.type === "input") target.updateControlFromRenderer({ value: event.value });
    if (event.type === "change") {
      target.updateControlFromRenderer({
        value: event.value,
        ...(event.checked === null ? {} : { checked: event.checked }),
      });
    }

    const path: WidgetNode[] = [];
    for (let node: WidgetNode | null = target; node; node = node.parent) path.push(node);
    let response: WidgetEventResponse = { type: "ignored" };
    for (let index = path.length - 1; index >= 0; index--) {
      response = strongerEventResponse(response, path[index]._dispatch(event, "capture"));
      if (stopsPropagation(response)) return response;
    }
    // pointerenter/pointerleave are boundary events: native DOM dispatches a
    // distinct event for each entered/left element, but they do not bubble.
    // Preserve that contract so a child's leave cannot clear an ancestor's
    // hover while the pointer is still inside the ancestor.
    const bubblePath =
      event.type === "pointer" && (event.phase === "enter" || event.phase === "leave")
        ? path.slice(0, 1)
        : path;
    for (const node of bubblePath) {
      response = strongerEventResponse(response, node._dispatch(event, "bubble"));
      if (stopsPropagation(response)) return response;
    }
    return response;
  }

  unmount(): void {
    if (this.#stopped) return;
    this.flush();
    this.#stopped = true;
    this.renderer.unmount(this.#tree);
    setRoot(this.node, null);
    if (this.node.lifecycle !== "disposed") setLifecycle(this.node, "detached");
  }
}

export class MountedWidgetTree<TTarget, TTree> {
  constructor(private readonly root: MountedRoot<TTarget, TTree>) {}

  flush(): void {
    this.root.flush();
  }

  command(command: RenderCommand): RenderResult {
    return this.root.command(command);
  }

  unmount(): void {
    this.root.unmount();
  }

  dispose(): void {
    this.root.node.dispose();
    this.root.unmount();
  }
}

export interface KeyedChild<T> {
  value: T;
  readonly node: WidgetNode;
  readonly dispose?: Dispose;
  readonly update?: (value: T) => void;
}

export class KeyedChildren<T, K> {
  #records = new Map<K, KeyedChild<T>>();

  reconcile(
    values: readonly T[],
    key: (value: T) => K,
    create: (value: T) => { node: WidgetNode; dispose?: Dispose },
  ): readonly WidgetNode[] {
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
    for (const [id, record] of this.#records) {
      if (!next.has(id)) {
        record.dispose?.();
        record.node.dispose();
      }
    }
    this.#records = next;
    return [...next.values()].map((record) => record.node);
  }

  dispose(): void {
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
}

export class RecordingRenderer<TTarget = string> implements WidgetRenderer<
  TTarget,
  RecordingTree<TTarget>
> {
  readonly mounts: RecordingTree<TTarget>[] = [];
  readonly batches: RenderPatch[][] = [];
  readonly commands: RenderCommand[] = [];
  readonly commandResults: RenderResult[] = [];
  readonly unmounts: RecordingTree<TTarget>[] = [];

  mount(root: RenderSnapshot, target: TTarget, events: WidgetEventSink): RecordingTree<TTarget> {
    const tree = { root, target, events };
    this.mounts.push(tree);
    return tree;
  }

  apply(_tree: RecordingTree<TTarget>, patches: readonly RenderPatch[]): void {
    this.batches.push([...patches]);
  }

  command(_tree: RecordingTree<TTarget>, command: RenderCommand): RenderResult {
    this.commands.push(command);
    return this.commandResults.shift() ?? { type: "none" };
  }

  unmount(tree: RecordingTree<TTarget>): void {
    this.unmounts.push(tree);
  }

  emit(event: WidgetEvent, tree = this.mounts.at(-1)): WidgetEventResponse {
    if (!tree) throw new Error("recording renderer has no mounted tree");
    return tree.events(event);
  }
}

export function resetWidgetIdsForTest(): void {
  nextWidgetId = 1;
}
