// Renderer-independent retained widget kernel (#950).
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
  RetainedEvent,
  RetainedEventResponse,
  RetainedEventSink,
  RenderCommand,
  RenderPatch,
  RenderResult,
  RetainedRenderer,
  RetainedSnapshot,
  RetainedState,
  SemanticsState,
  TextSelection,
  WidgetId,
  WidgetKind,
} from "../platform/renderer/types.ts";

export type {
  ContentState,
  ControlState,
  InteractionState,
  LayoutState,
  PaintState,
  Rect,
  RetainedEvent,
  RetainedEventResponse,
  RetainedEventSink,
  RenderCommand,
  RenderPatch,
  RenderResult,
  RetainedRenderer,
  RetainedSnapshot,
  RetainedState,
  SemanticsState,
  TextSelection,
  WidgetId,
  WidgetKind,
} from "../platform/renderer/types.ts";

export type RetainedLifecycle = "detached" | "mounted" | "disposed";
export type Dispose = () => void;
export type RetainedEventPhase = "capture" | "bubble";
export type RetainedEventHandler<E extends RetainedEvent = RetainedEvent> = (
  event: E,
) => RetainedEventResponse | void;

type PatchArea = "layout" | "paint" | "content" | "control" | "semantics" | "interactions";

let nextWidgetId = 1;

function widgetId(): WidgetId {
  return nextWidgetId++ as WidgetId;
}

function emptyState(): RetainedState {
  return {
    layout: {},
    paint: {},
    content: {},
    control: {},
    semantics: {},
    interactions: {},
  };
}

function setRoot(node: RetainedNode, root: MountedRoot<unknown, unknown> | null): void {
  node._root = root;
  for (const child of node.childNodes) setRoot(child, root);
}

function setLifecycle(node: RetainedNode, lifecycle: RetainedLifecycle): void {
  node._lifecycle = lifecycle;
  for (const child of node.childNodes) setLifecycle(child, lifecycle);
}

function assertAlive(node: RetainedNode): void {
  if (node.lifecycle === "disposed") throw new Error(`retained widget ${node.id} is disposed`);
}

function merge<T extends object>(target: T, changes: Partial<T>): void {
  for (const [key, value] of Object.entries(changes) as Array<[keyof T, T[keyof T] | undefined]>) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
}

function strongerEventResponse(
  current: RetainedEventResponse,
  next: RetainedEventResponse | void,
): RetainedEventResponse {
  // A contextually-void callback may still return an incidental expression
  // value at runtime (for example `() => calls.push("pressed")`). Only the
  // closed response objects participate in routing.
  if (!next || typeof next !== "object" || !("type" in next) || next.type === "ignored") {
    return current;
  }
  if (next.type === "rich-text-paste" || next.type === "rich-text-url-policy") return next;
  if (current.type === "rich-text-paste" || current.type === "rich-text-url-policy") return current;
  if (current.type === "ignored") return next;
  if (current.type === next.type) return current;
  if (current.type === "consume" || next.type === "consume") return { type: "consume" };
  return { type: "consume" };
}

const stopsPropagation = (response: RetainedEventResponse): boolean =>
  response.type === "stop-propagation" ||
  response.type === "consume" ||
  response.type === "rich-text-paste" ||
  response.type === "rich-text-url-policy";

function interactionFor(type: RetainedEvent["type"]): keyof InteractionState {
  if (type === "outside-press") return "outsidePress";
  if (type === "context-press") return "contextPress";
  if (type === "key") return "keyboard";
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
  if (type === "html-intent") return "htmlIntent";
  if (type === "html-word") return "htmlWord";
  if (type === "html-popover-dismiss") return "htmlPopoverDismiss";
  if (type === "engine-surface-status") return "engineSurfaceStatus";
  if (type === "engine-surface-location") return "engineSurfaceLocation";
  if (type === "engine-surface-title") return "engineSurfaceTitle";
  if (type === "engine-surface-new-window") return "engineSurfaceNewWindow";
  if (type === "terminal-data") return "terminalData";
  if (type === "terminal-resize") return "terminalResize";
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

export class RetainedNode {
  readonly id = widgetId();
  readonly childNodes: RetainedNode[] = [];
  readonly state = emptyState();
  parent: RetainedNode | null = null;
  _root: MountedRoot<unknown, unknown> | null = null;
  _lifecycle: RetainedLifecycle = "detached";
  #cleanups: Dispose[] = [];
  #handlers = new Map<
    RetainedEvent["type"],
    { capture: RetainedEventHandler[]; bubble: RetainedEventHandler[] }
  >();

  constructor(readonly kind: WidgetKind) {}

  get lifecycle(): RetainedLifecycle {
    return this._lifecycle;
  }

  snapshot(): RetainedSnapshot {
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
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "press" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("press", handler, phase);
  }

  onOutsidePress(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "outside-press" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("outside-press", handler, phase);
  }

  onContextPress(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "context-press" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("context-press", handler, phase);
  }

  onInputEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "input" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("input", handler, phase);
  }

  onChangeEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "change" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("change", handler, phase);
  }

  onSubmitEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "submit" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("submit", handler, phase);
  }

  onKeyEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "key" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("key", handler, phase);
  }

  onFocusEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "focus" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("focus", handler, phase);
  }

  onLinkEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "link" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("link", handler, phase);
  }

  onImageLoadEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "image-load" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("image-load", handler, phase);
  }

  onImageErrorEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "image-error" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("image-error", handler, phase);
  }

  onHtmlIntentEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "html-intent" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("html-intent", handler, phase);
  }

  onHtmlWordEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "html-word" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("html-word", handler, phase);
  }

  onHtmlPopoverDismissEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "html-popover-dismiss" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("html-popover-dismiss", handler, phase);
  }

  onRichTextInputEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-input" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-input", handler, phase);
  }

  onRichTextPasteEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-paste" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-paste", handler, phase);
  }

  onRichTextSelectionEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-selection" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-selection", handler, phase);
  }

  onRichTextLinkEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-link" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-link", handler, phase);
  }

  onRichTextEmbedEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-embed" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed", handler, phase);
  }

  onRichTextEmbedGeometryEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-embed-geometry" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-embed-geometry", handler, phase);
  }

  onRichTextUrlPolicyEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "rich-text-url-policy" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("rich-text-url-policy", handler, phase);
  }

  onCodeEditorChangeEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "code-editor-change" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-change", handler, phase);
  }

  onCodeEditorSelectionEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "code-editor-selection" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-selection", handler, phase);
  }

  onCodeEditorFocusEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "code-editor-focus" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("code-editor-focus", handler, phase);
  }

  onWebViewNavigationEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "web-view-navigation" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("web-view-navigation", handler, phase);
  }

  onWebViewLoadEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "web-view-load" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("web-view-load", handler, phase);
  }

  onWebViewMessageEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "web-view-message" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("web-view-message", handler, phase);
  }

  onEngineSurfaceStatusEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "engine-surface-status" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-status", handler, phase);
  }

  onEngineSurfaceLocationEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "engine-surface-location" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-location", handler, phase);
  }

  onEngineSurfaceTitleEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "engine-surface-title" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-title", handler, phase);
  }

  onEngineSurfaceNewWindowEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "engine-surface-new-window" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("engine-surface-new-window", handler, phase);
  }

  onTerminalDataEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "terminal-data" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("terminal-data", handler, phase);
  }

  onTerminalResizeEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "terminal-resize" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("terminal-resize", handler, phase);
  }

  onMediaLoadedEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "media-loaded" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("media-loaded", handler, phase);
  }

  onMediaTimeEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "media-time" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("media-time", handler, phase);
  }

  onMediaPlayingEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "media-playing" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("media-playing", handler, phase);
  }

  onMediaPlayResultEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "media-play-result" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("media-play-result", handler, phase);
  }

  onCameraStartResultEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "camera-start-result" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("camera-start-result", handler, phase);
  }

  onWasm4OpenFileEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "wasm4-open-file" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("wasm4-open-file", handler, phase);
  }

  onFlashOpenFileEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "flash-open-file" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("flash-open-file", handler, phase);
  }

  onFlashStatusEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "flash-status" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("flash-status", handler, phase);
  }

  onFlashStateEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "flash-state" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("flash-state", handler, phase);
  }

  onCanvasPointerLockEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "canvas-pointer-lock" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("canvas-pointer-lock", handler, phase);
  }

  onScrollEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "scroll" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("scroll", handler, phase);
  }

  onResizeEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "resize" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("resize", handler, phase);
  }

  onVisibilityEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "visibility" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("visibility", handler, phase);
  }

  onPointerEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "pointer" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("pointer", handler, phase);
  }

  onWheelEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "wheel" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("wheel", handler, phase);
  }

  onDragEvent(
    handler: RetainedEventHandler<Extract<RetainedEvent, { type: "drag" }>>,
    phase: RetainedEventPhase = "bubble",
  ): this {
    return this.#on("drag", handler, phase);
  }

  updateControlFromRenderer(changes: Partial<ControlState>): void {
    assertAlive(this);
    merge(this.state.control, changes);
  }

  append(child: RetainedNode): this {
    return this.insert(child, this.childNodes.length);
  }

  insert(child: RetainedNode, index: number): this {
    assertAlive(this);
    assertAlive(child);
    if (child === this || child.contains(this)) throw new Error("retained widget cycle");

    const oldParent = child.parent;
    const oldRoot = child._root;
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
    if (oldRoot && oldRoot !== newRoot) {
      oldRoot.queue({ type: "release", id: child.id });
      setRoot(child, null);
      setLifecycle(child, "detached");
    }
    if (newRoot && child._root !== newRoot) {
      setRoot(child, newRoot);
      setLifecycle(child, this.lifecycle === "mounted" ? "mounted" : "detached");
    } else if (newRoot && this.lifecycle === "mounted") {
      setLifecycle(child, "mounted");
    }
    this.#queueChildren();
    return this;
  }

  replaceChildren(children: readonly RetainedNode[]): this {
    assertAlive(this);
    const keep = new Set(children);
    if (keep.size !== children.length) throw new Error("duplicate retained child");
    for (const child of this.childNodes.slice()) if (!keep.has(child)) this.remove(child);
    children.forEach((child, index) => this.insert(child, index));
    return this;
  }

  remove(child: RetainedNode): boolean {
    assertAlive(this);
    const index = this.childNodes.indexOf(child);
    if (index < 0) return false;
    this.childNodes.splice(index, 1);
    child.parent = null;
    setRoot(child, null);
    setLifecycle(child, "detached");
    this.#queueChildren();
    return true;
  }

  clearChildren(): this {
    assertAlive(this);
    for (const child of this.childNodes) {
      child.parent = null;
      setRoot(child, null);
      setLifecycle(child, "detached");
    }
    this.childNodes.length = 0;
    this.#queueChildren();
    return this;
  }

  contains(candidate: RetainedNode): boolean {
    for (let current: RetainedNode | null = candidate; current; current = current.parent) {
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

  focus(preventScroll = false): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "focus", id: this.id, preventScroll });
    return this;
  }

  blur(): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "blur", id: this.id });
    return this;
  }

  activate(): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "activate", id: this.id });
    return this;
  }

  measure(): Rect {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    const result = this._root.command({ type: "measure", id: this.id });
    if (result.type !== "rect") throw new Error("renderer returned no measurement");
    return result.rect;
  }

  scrollIntoView(block: "nearest" | "start" | "center" | "end" = "nearest"): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "scroll-into-view", id: this.id, block });
    return this;
  }

  scrollTo(left: number, top: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "scroll-to", id: this.id, left, top });
    return this;
  }

  scrollToEnd(): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "scroll-to-end", id: this.id });
    return this;
  }

  textSelection(): TextSelection | null {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    const result = this._root.command({ type: "read-text-selection", id: this.id });
    if (result.type !== "text-selection") throw new Error("renderer returned no text selection");
    return result.selection;
  }

  setTextSelection(selection: TextSelection): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "set-text-selection", id: this.id, selection });
    return this;
  }

  capturePointer(pointerId: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "capture-pointer", id: this.id, pointerId });
    return this;
  }

  releasePointer(pointerId: number): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "release-pointer", id: this.id, pointerId });
    return this;
  }

  writeClipboard(text: string): this {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    this._root.command({ type: "write-clipboard", id: this.id, text });
    return this;
  }

  protected invokeRenderer(command: RenderCommand): RenderResult {
    assertAlive(this);
    if (!this._root) throw new Error("retained widget is not mounted");
    return this._root.command(command);
  }

  mount<TTarget, TTree>(
    renderer: RetainedRenderer<TTarget, TTree>,
    target: TTarget,
  ): MountedTree<TTarget, TTree> {
    assertAlive(this);
    if (this.parent) throw new Error("only an unparented retained widget can be mounted as a root");
    if (this._root) throw new Error("retained widget is already attached to a renderer");
    const root = new MountedRoot(renderer, target, this);
    root.start();
    setRoot(this, root as MountedRoot<unknown, unknown>);
    setLifecycle(this, "mounted");
    return new MountedTree(root);
  }

  dispose(): void {
    if (this.lifecycle === "disposed") return;
    const root = this._root;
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
  }

  #update<A extends PatchArea>(area: A, changes: Partial<RetainedState[A]>): this {
    assertAlive(this);
    merge(this.state[area], changes);
    this._root?.queue({ type: area, id: this.id, changes } as RenderPatch);
    return this;
  }

  #on<E extends RetainedEvent>(
    type: E["type"],
    handler: RetainedEventHandler<E>,
    phase: RetainedEventPhase,
  ): this {
    assertAlive(this);
    let handlers = this.#handlers.get(type);
    if (!handlers) {
      handlers = { capture: [], bubble: [] };
      this.#handlers.set(type, handlers);
      const interaction = interactionFor(type);
      this.interactions({ [interaction]: true });
    }
    handlers[phase].push(handler as RetainedEventHandler);
    return this;
  }

  _dispatch(event: RetainedEvent, phase: RetainedEventPhase): RetainedEventResponse {
    let response: RetainedEventResponse = { type: "ignored" };
    const handlers = this.#handlers.get(event.type)?.[phase] ?? [];
    for (const handler of handlers) {
      response = strongerEventResponse(response, handler(event));
      if (response.type === "consume") break;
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
    readonly renderer: RetainedRenderer<TTarget, TTree>,
    readonly target: TTarget,
    readonly node: RetainedNode,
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

  #dispatch(event: RetainedEvent): RetainedEventResponse {
    const find = (node: RetainedNode): RetainedNode | null => {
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

    const path: RetainedNode[] = [];
    for (let node: RetainedNode | null = target; node; node = node.parent) path.push(node);
    let response: RetainedEventResponse = { type: "ignored" };
    for (let index = path.length - 1; index >= 0; index--) {
      response = strongerEventResponse(response, path[index]._dispatch(event, "capture"));
      if (stopsPropagation(response)) return response;
    }
    for (const node of path) {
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

export class MountedTree<TTarget, TTree> {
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
  readonly node: RetainedNode;
  readonly dispose?: Dispose;
  readonly update?: (value: T) => void;
}

export class RetainedKeyedChildren<T, K> {
  #records = new Map<K, KeyedChild<T>>();

  reconcile(
    values: readonly T[],
    key: (value: T) => K,
    create: (value: T) => { node: RetainedNode; dispose?: Dispose },
  ): readonly RetainedNode[] {
    const next = new Map<K, KeyedChild<T>>();
    for (const value of values) {
      const id = key(value);
      if (next.has(id)) throw new Error(`duplicate retained key: ${String(id)}`);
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
  readonly root: RetainedSnapshot;
  readonly target: TTarget;
  readonly events: RetainedEventSink;
}

export class RecordingRenderer<TTarget = string> implements RetainedRenderer<
  TTarget,
  RecordingTree<TTarget>
> {
  readonly mounts: RecordingTree<TTarget>[] = [];
  readonly batches: RenderPatch[][] = [];
  readonly commands: RenderCommand[] = [];
  readonly commandResults: RenderResult[] = [];
  readonly unmounts: RecordingTree<TTarget>[] = [];

  mount(
    root: RetainedSnapshot,
    target: TTarget,
    events: RetainedEventSink,
  ): RecordingTree<TTarget> {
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

  emit(event: RetainedEvent, tree = this.mounts.at(-1)): RetainedEventResponse {
    if (!tree) throw new Error("recording renderer has no mounted tree");
    return tree.events(event);
  }
}

export function resetRetainedIdsForTest(): void {
  nextWidgetId = 1;
}
