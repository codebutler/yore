import { setWindowGeometryKey } from "../window-frame/geometry-key.ts";
import type {
  Dispose,
  MountedWidgetTree,
  WidgetId,
  WidgetMountOptions,
} from "../../widget-kernel.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import type { WidgetRenderer } from "../../../platform/renderer/types.ts";
import { computed, signal, type ReadSignal } from "../../../std/signal.ts";
import {
  buildApplicationWindow,
  applyWindowGroupPresentation,
} from "../window-frame/application-window.ts";
import type { WindowFrameNode } from "../window-frame/frame-node.ts";
import { WindowFramePolicyController } from "../window-frame/policy-controller.ts";
import {
  normalizeWindowFrameGeometry,
  copyWindowFramePaperAppearance,
  validateWindowFrameBodySize,
  validateWindowFrameInitialGeometry,
} from "../../../platform/renderer/window-frame-contract.ts";
import type {
  WindowFrameBooleanSource,
  WindowFrameAppearance,
  WindowFrameAuthoredGeometry,
  WindowFrameCommand,
  WindowFrameCommandResult,
  WindowFrameEventSink,
  WindowFrameGeometry,
  WindowFrameIdentity,
  WindowFrameRect,
  WindowFrameKeyHandler,
  WindowFrameOptions,
  WindowFramePaperAppearance,
  WindowFrameContextSample,
  WindowFramePositionClamp,
  WindowFrameProjectionState,
  WindowFrameTitleEdit,
} from "../../../platform/renderer/window-frame-contract.ts";
import type { Rect } from "../../../platform/renderer/types.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { WindowTitleLabel } from "../window-frame/title-label.ts";
import { WindowBody } from "./window-body.ts";
import { windowColor, type Widget } from "./widget.ts";
import { contentFitted, nextFrameSizeForContent } from "../window-content-fit.ts";
import { windowPresenter } from "../window-presenter.ts";

/** Frame names for windows built in code: unique within the page. */
let codeWindows = 0;

export interface WindowOptions {
  readonly frame: WindowFrameOptions;
}

export interface WindowFrameTransition {
  readonly state: Readonly<WindowFrameProjectionState>;
  readonly revision: number;
  current(): boolean;
}

export interface DeferredWindowReveal {
  current(): boolean;
  reveal(sheetOwnsAppear: boolean): boolean;
}

/**
 * The semantic application window: the program-facing content root, plus the
 * typed frame API for its renderer-realized chrome.
 *
 * A Window IS its own content host, so ordinary fluent composition reads as one
 * chain — `window.flexCol().fill().bg(windowColor()).child(toolbar)` styles and
 * fills the content, exactly like any other widget. The frame around it
 * (titlebar, resize grip) is renderer-owned and private; app code reaches it
 * only through the named frame methods below.
 *
 * That split is the one sharp edge worth knowing: inherited widget methods act
 * on CONTENT (`hidden()`, `bindVisible()`, `opacity()`, `onPointerEvent()`,
 * `measure()`), while the named frame methods act on the WINDOW
 * (`setVisibility()`, `rect()`, `setGeometry()`, `onFramePointerEvent()`).
 */
export class Window extends WindowBody {
  readonly #frame: WindowFrameNode;
  readonly visible: ReadSignal<boolean>;
  /**
   * Nobody can see this window: minimized, on another virtual desktop, hidden,
   * or not mounted. The toolkit's version of xdg-toplevel's `suspended` state.
   * It is for work the DISPLAY does not already pace — a simulation tick, a
   * poll, a self-paced render worker. A display-paced worker surface needs
   * nothing here: its frame callbacks simply stop (`Canvas.onWorkerFrameDue`).
   */
  readonly suspended: ReadSignal<boolean>;
  readonly #policy: WindowFramePolicyController;
  #name: string;
  #label: string;
  #app: string | null = null;
  #instanceKey: string | number | null = null;
  readonly #frameOptions: WindowFrameOptions;
  #groupLead: boolean;
  #independentClose: boolean;
  #independentStack = false;
  #groupDetached = false;
  #icon: string | null = null;
  #iconImage: string | null = null;
  #iconPixels: CanvasPixels | null = null;
  #taskLabel: string | null = null;
  // Bumped when the title or an icon changes, so a reader in an effect (a
  // taskbar button) follows them.
  readonly #presentation = signal(0);
  readonly #frameStateTick = signal(0);
  #frameStatePublication = 0;
  #lifecyclePublication = 0;
  #disposingFrame = false;
  #deferredReveal: { active: boolean } | null = null;

  /**
   * Makes a window. With no options it is a window built in code: give it a
   * title and content, then `show()` it.
   */
  constructor(options?: WindowOptions) {
    super();
    // Built in code: a window's own background, like any app window's.
    if (!options) this.bg(windowColor());
    options ??= { frame: { name: `window-${++codeWindows}` } };
    validateWindowFrameInitialGeometry(options.frame);
    const frame = Object.freeze({ ...options.frame });
    validateWindowFrameInitialGeometry(frame);
    this.#frameOptions = frame;
    this.#name = frame.name;
    this.#label = frame.label ?? frame.name;
    this.#identityGroup = frame.group ?? null;
    this.#groupLead = frame.groupLead ?? false;
    this.#independentClose = frame.independentClose ?? false;
    this.#frame = buildApplicationWindow(this, frame, {
      publishState: () => this.#frameStateTick.set(++this.#frameStatePublication),
    });
    this.visible = computed(() => {
      this.#frameStateTick.get();
      return this.lifecycle === "mounted" ? this.frameState().visible : false;
    });
    this.suspended = computed(() => {
      this.#frameStateTick.get();
      if (this.lifecycle !== "mounted") return true;
      const state = this.frameState();
      return !state.visible || state.closed || state.minimized || state.offDesktop;
    });
    this.#policy = new WindowFramePolicyController({
      command: (command) => this.#frame.sendCommand(command),
    });
    this.#frame.onWindowFrameEvent(({ event }) => this.#policy.emit(event));
  }

  /** The renderer mounts the frame; the Window itself is its content child. */
  override mount<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options: WidgetMountOptions = {},
  ): MountedWidgetTree<TTarget, TTree> {
    return this.#frame.mount(renderer, target, environment, options);
  }

  override _mountableAsRoot(): boolean {
    return this.#frame._mountableAsRoot();
  }

  /** @internal Input/focus admission ends before the frame detaches its body. */
  _presentationAlive(): boolean {
    return !this.#disposingFrame && this.lifecycle !== "disposed";
  }

  /** Disposing a window disposes its frame, which cascades back into content. */
  override dispose(): void {
    if (this.#frame.lifecycle !== "disposed" && !this.#disposingFrame) {
      this.#disposingFrame = true;
      this.#frame.dispose();
      return;
    }
    super.dispose();
  }

  /**
   * Renderer identity of the realized frame.
   *
   * `id` stays the content root's, like any widget; only host code that looks a
   * window up in a renderer's frame registry needs this one.
   */
  frameId(): WidgetId {
    return this.#frame.id;
  }

  /** Observe pointers anywhere on the window, titlebar and resize grip included. */
  onFramePointerEvent(...args: Parameters<WindowFrameNode["onPointerEvent"]>): this {
    this.#frame.onPointerEvent(...args);
    return this;
  }

  /** Sets the title in the window's titlebar (null: its name). */
  title(value: string | null): this {
    if (value !== null && value !== this.#label) {
      this.#label = value;
      this.#presentation.set(this.#presentation.get() + 1);
    }
    const nodes = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node instanceof WindowTitleLabel) node.setLabel(value ?? this.#name);
      else nodes.push(...node.childNodes);
    }
    // Before it is shown the title waits for the frame (show() carries it).
    if (this.#frame.lifecycle !== "detached") this.#command({ type: "set-title", title: value });
    return this;
  }

  /** The title in the window's titlebar. */
  getTitle(): string {
    return this.#label;
  }

  /**
   * Shows the window. The first time, it goes on the desktop as a window of
   * the program `owner` belongs to (a script's own window, supplied for it);
   * after that it comes back where it was.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Window, Label
   * Window.new().title("Hello").setBodySize(240, 80).children([Label.new("Hi!")]).show()
   * ```
   */
  show(owner: Window | null = null): this {
    if (this.#frame.lifecycle === "mounted") return this.setVisibility(true).activate();
    if (this.#frame.lifecycle === "disposed") throw new Error("the window was closed");
    const presenter = windowPresenter();
    if (!presenter) throw new Error("there is no desktop to show the window on");
    presenter.present(this, { owner, title: this.#label, bodySize: this.#pendingBodySize });
    return this;
  }

  #pendingBodySize: { width: number; height: number } | null = null;

  /** Semantic identity helpers used by application policy code. */
  name(): string {
    return this.#name;
  }

  label(): string {
    this.#presentation.get();
    return this.#label;
  }

  app(): string | null {
    return this.#app;
  }

  group(): string | null {
    return this.#identityGroup;
  }

  isGroupLead(): boolean {
    return this.#groupLead;
  }

  /** Immutable stacking band selected when this semantic Window was built. */
  isAlwaysOnTop(): boolean {
    return this.#frameOptions.alwaysOnTop === true;
  }

  /** Free-floating group members are excluded from shared dock placement. */
  isGroupDetached(): boolean {
    return this.#groupDetached;
  }

  /** Whether this cluster member currently requests independent raise order. */
  usesIndependentStack(): boolean {
    return this.#independentStack;
  }

  showsInTaskbar(): boolean {
    return !this.frameState().taskButtonHidden && !this.frameState().pinned;
  }

  canClose(): boolean {
    return !this.#frameOptions.noClose;
  }

  /** Mounted with the shared document-window chrome (a file-backed editor). */
  isDocument(): boolean {
    return this.#frameOptions.document === true;
  }

  canMinimize(): boolean {
    return !this.#frameOptions.noMinimize;
  }

  canMaximize(): boolean {
    return !this.#frameOptions.noMaximize;
  }

  icon(): string | null {
    this.#presentation.get();
    return this.#icon;
  }

  iconImage(): string | null {
    this.#presentation.get();
    return this.#iconImage;
  }

  /** The window's own icon as pixels, when a program supplied one. */
  iconPixels(): CanvasPixels | null {
    this.#presentation.get();
    return this.#iconPixels;
  }

  taskLabel(): string | null {
    this.#presentation.get();
    return this.#taskLabel;
  }

  attention(): boolean {
    return this.frameState().attention ?? false;
  }

  isMaximized(): boolean {
    return this.frameState().maximized ?? false;
  }

  isOnCurrentWorkspace(): boolean {
    return !(this.frameState().offDesktop ?? false);
  }

  instanceKey(): string | number | null {
    return this.#instanceKey;
  }

  #identityGroup: string | null = null;

  #keyHandler: WindowFrameKeyHandler | null = null;

  onKey(handler: WindowFrameKeyHandler | null): this {
    this.#keyHandler = handler;
    this.#command({ type: "set-key-handler", handler });
    return this;
  }

  /** A content generation on a window also covers the window key handler:
   * disposing it puts back whichever handler was installed at the mark (none
   * for the outermost generation, an enclosing view's handler for a nested
   * one). The frame — title, geometry, stacking, visibility, close wiring — is
   * untouched, so a new generation can be built into the same live window
   * (the dev-loop hot rebuild in sdk/system/windows/toolkit-app.ts). */
  override _contentGenerationMark(): unknown {
    return this.#keyHandler;
  }

  override _contentGenerationDisposed(mark: unknown): void {
    const handler = mark as WindowFrameKeyHandler | null;
    if (handler !== this.#keyHandler) this.onKey(handler);
  }

  /** Host window/group policy selects which semantic root receives shortcuts. */
  selectInputLead(selected: boolean): this {
    this.#frame.setInputRouteLead(selected);
    return this;
  }

  override activate(): this {
    this.#command({ type: "activate" });
    return this;
  }

  /** Read the authored frame rectangle through the renderer contract. */
  frame(): WindowFrameRect {
    const result = this.#command({ type: "read-frame" });
    if (result.type !== "frame") throw new Error("window frame returned no frame");
    return result.frame;
  }

  /** Read the renderer's complete authored geometry without resolving percentages. */
  authoredGeometry(): WindowFrameAuthoredGeometry {
    const result = this.#command({ type: "read-authored-geometry" });
    if (result.type !== "authored-geometry")
      throw new Error("window frame returned no authored geometry");
    return result.geometry;
  }

  /** Select the identity used by the host's persisted geometry store. */
  setGeometryPersistenceKey(key: string | null): this {
    setWindowGeometryKey(this, key);
    return this;
  }

  /** Whether this is the window the user is working in. */
  isActive(): boolean {
    return this.frameState().active;
  }

  isClosed(): boolean {
    return this.frameState().closed;
  }

  /** Whether the window is minimized to the taskbar. */
  isMinimized(): boolean {
    return this.frameState().minimized;
  }

  /** Whether the window is showing. */
  isVisible(): boolean {
    return this.frameState().visible;
  }

  onGeometryChange(handler: (frame: WindowFrameRect) => void): Dispose {
    return this.onFrameEvent((event) => {
      if (event.type === "geometry-settled") handler(event.frame);
    });
  }

  override rect(): Rect {
    const result = this.#command({ type: "read-frame" });
    if (result.type !== "frame") throw new Error("window frame returned no frame");
    const { left, top, width, height } = result.frame;
    return { left, top, right: left + width, bottom: top + height, width, height };
  }

  setHeight(height: number): this {
    return this.setGeometry({ height });
  }

  /** Run a renderer-owned geometry effect without exposing transition syntax. */
  moveTo(left: number, top: number, durationMs = 0): Promise<void> {
    const result = this.#command({ type: "move-to", left, top, durationMs });
    return result.type === "completion" ? result.completion : Promise.resolve();
  }

  beginTitleEdit(edit: WindowFrameTitleEdit): Dispose {
    const nodes = [...this.#frame.childNodes];
    for (const node of nodes) {
      if (node instanceof WindowTitleLabel) return node.beginEdit(edit);
      nodes.push(...node.childNodes);
    }
    return () => {};
  }

  onFrameEvent(event: WindowFrameEventSink): Dispose {
    return this.#policy.onEvent(event);
  }

  configure(identity: WindowFrameIdentity): this {
    this.#app = identity.app;
    this.#instanceKey = identity.instanceKey ?? null;
    if (identity.startClosed) this.applyFrameState({ closed: true, visible: false });
    this.#command({ type: "configure", identity });
    return this;
  }

  /** Apply renderer-owned chrome/stacking policy without exposing its host. */
  appearance(appearance: WindowFrameAppearance): this {
    if (appearance.independentStack !== undefined)
      this.#independentStack = appearance.independentStack;
    if (appearance.group !== undefined) this.#identityGroup = appearance.group;
    if (appearance.groupLead !== undefined) this.#groupLead = appearance.groupLead;
    if (appearance.icon !== undefined) this.#icon = appearance.icon;
    if (appearance.iconImage !== undefined) this.#iconImage = appearance.iconImage;
    if (appearance.iconPixels !== undefined) this.#iconPixels = appearance.iconPixels;
    if (appearance.taskLabel !== undefined) this.#taskLabel = appearance.taskLabel;
    if (
      appearance.icon !== undefined ||
      appearance.iconImage !== undefined ||
      appearance.iconPixels !== undefined ||
      appearance.taskLabel !== undefined
    )
      this.#presentation.set(this.#presentation.get() + 1);
    this.#command({ type: "set-appearance", appearance });
    if (appearance.detached !== undefined) this.#groupDetached = appearance.detached;
    if (appearance.independentClose !== undefined)
      this.#independentClose = appearance.independentClose;
    if (
      appearance.group !== undefined ||
      appearance.groupLead !== undefined ||
      appearance.independentClose !== undefined
    ) {
      applyWindowGroupPresentation(this.#frame, {
        ...this.#frameOptions,
        group: this.#identityGroup ?? undefined,
        groupLead: this.#groupLead,
        independentClose: this.#independentClose,
      });
    }
    return this;
  }

  setIcon(icon: string | null): this {
    return this.appearance({ icon });
  }

  setIconImage(imageUrl: string | null | undefined): this {
    return this.appearance({ iconImage: imageUrl ?? null });
  }

  /** Show these pixels as the window's icon (its taskbar button); null restores the app's. */
  setIconPixels(pixels: CanvasPixels | null): this {
    return this.appearance({ iconPixels: pixels });
  }

  setTaskLabel(label: string | null): this {
    return this.appearance({ taskLabel: label });
  }

  /** Associate this window with another semantic window for owner stacking. */
  owner(owner: Window | null): this {
    this.#command({ type: "set-owner", ownerId: owner?.frameId() ?? null });
    return this;
  }

  /** Remove this window through the renderer's lifecycle boundary. */
  detach(): this {
    this.#command({ type: "detach" });
    return this;
  }

  /** Read frame state as values; native classes/attributes remain renderer-private. */
  frameState(): Readonly<WindowFrameProjectionState> {
    return this.#frame.readState();
  }

  frameStateRevision(): number {
    return this.#frame.stateRevision();
  }

  /** Apply accepted semantic state. onCommitted runs after semantic and renderer
   * commits, before reactive publication/input suspension, and may reenter or throw. */
  applyFrameState(
    patch: Partial<WindowFrameProjectionState>,
    onCommitted?: (receipt: WindowFrameTransition) => void,
  ): WindowFrameTransition {
    return this.#applyFrameState(patch, true, onCommitted);
  }

  /** Capture one deferred reveal for this exact mounted lifetime. Explicit
   * accepted availability writes cancel it; appearance/state refinements do not. */
  deferReveal(): DeferredWindowReveal {
    const lifetime = this.#lifecyclePublication;
    const intent = { active: true };
    if (this.#deferredReveal) this.#deferredReveal.active = false;
    this.#deferredReveal = intent;
    const current = () =>
      intent.active &&
      this.#deferredReveal === intent &&
      this.lifecycle === "mounted" &&
      this.#lifecyclePublication === lifetime;
    return {
      current,
      reveal: (sheetOwnsAppear) => {
        if (!current()) return false;
        this.#frame.reviseState({ visible: true }, () => {
          if (this.#deferredReveal === intent) {
            intent.active = false;
            this.#deferredReveal = null;
          }
        });
        void sheetOwnsAppear;
        return true;
      },
    };
  }

  captureFrameTransition(): WindowFrameTransition {
    return this.#frame.captureState();
  }

  /** Store one coherent concrete paper appearance in retained Window state. */
  setPaperAppearance(appearance: WindowFramePaperAppearance | undefined): this {
    this.#frame.content({
      windowPaper:
        appearance === undefined ? undefined : copyWindowFramePaperAppearance(appearance),
    });
    return this;
  }

  paperColorId(): string | undefined {
    return this.#frame.state.content.windowPaper?.colorId ?? undefined;
  }

  isPinned(): boolean {
    return this.frameState().pinned;
  }

  setPinned(pinned: boolean): this {
    this.applyFrameState({ pinned });
    return this;
  }

  onContextMenu(handler: (sample: WindowFrameContextSample) => void): Dispose {
    const result = this.#command({ type: "on-context-menu", handler });
    return result.type === "dispose" ? result.dispose : () => {};
  }

  /** Shows (true) or hides (false) the window, keeping it. */
  setVisibility(visible: boolean): this {
    this.applyFrameState({ visible });
    return this;
  }

  reveal(sheetOwnsAppear: boolean): this {
    void sheetOwnsAppear;
    this.applyFrameState({ visible: true });
    return this;
  }

  setGeometry(geometry: WindowFrameGeometry): this {
    this.#command({ type: "set-geometry", geometry: normalizeWindowFrameGeometry(geometry) });
    return this;
  }

  /** Size the frame so this window's BODY content box is exactly width × height.
   *  The window system measures its own chrome; callers never add an allowance. */
  /** Sizes the window so its content area is width × height pixels. */
  setBodySize(width: number, height: number): this {
    validateWindowFrameBodySize(width, height);
    // Before it is shown the size waits for the frame (show() carries it).
    // (Its frame, not its content: content can leave a mounted frame.)
    if (this.#frame.lifecycle === "detached") this.#pendingBodySize = { width, height };
    else this.#command({ type: "set-body-size", width, height });
    return this;
  }

  /**
   * Size the frame so `target` — a descendant widget of this window — measures
   * exactly width × height.
   *
   * `setBodySize` is the special case where the target is the whole body. Use
   * this one when a fixed-size picture lives BELOW the body root, under bands
   * the app itself composes (a play bar, a toolbar + statusbar): everything
   * between the frame edge and the target — window chrome AND those sibling
   * bands — is measured here, never assumed. Hand-added `+16`/`+44` allowances
   * are what this replaces; they silently rot when either side changes.
   *
   * Best effort: converges in one pass for the usual "fixed bands + one
   * flexible target" layout, and settles at the closest realizable frame when
   * a resize floor or the target's own minimum prevents an exact fit.
   */
  sizeToContent(target: Widget, width: number, height: number): this {
    validateWindowFrameBodySize(width, height);
    for (let pass = 0; pass < 4; pass++) {
      // Layout metrics, not a visual box: a window mid-reveal carries a scale
      // transform, and getBoundingClientRect would feed that scale straight
      // back into the frame size. `frame()` reads authored geometry for the
      // same reason, so both sides of the delta are transform-free.
      const box = target.measureLayout();
      if (contentFitted(box, { width, height })) return this;
      const frame = this.frame();
      const next = nextFrameSizeForContent(frame, box, { width, height });
      if (!next) return this;
      this.setGeometry(next);
      const settled = this.frame();
      if (settled.width === frame.width && settled.height === frame.height) return this;
    }
    return this;
  }

  setActive(active: boolean): this {
    this.applyFrameState({ active });
    return this;
  }

  toggleCollapse(): this {
    if (this.lifecycle === "disposed") {
      this.applyFrameState({ collapsed: false });
      return this;
    }
    this.applyFrameState({ collapsed: !this.frameState().collapsed });
    return this;
  }

  setDragClamp(clamp: WindowFramePositionClamp | null): this {
    this.#command({ type: "set-drag-clamp", clamp });
    return this;
  }

  setSnapToGrid(source: WindowFrameBooleanSource | null): this {
    this.#command({ type: "set-snap-to-grid", source });
    return this;
  }

  paperSkin(): this {
    this.#frame.paint({ recipe: "paper-window" });
    return this;
  }

  #command(command: WindowFrameCommand): WindowFrameCommandResult {
    return this.#policy.command(command);
  }

  override _publishLifecycle(): void {
    this.#lifecyclePublication++;
    this.#frameStateTick.set(++this.#frameStatePublication);
  }

  #applyFrameState(
    patch: Partial<WindowFrameProjectionState>,
    cancelDeferredReveal: boolean,
    onCommitted?: (receipt: WindowFrameTransition) => void,
  ): WindowFrameTransition {
    const availabilityWrite =
      patch.visible !== undefined ||
      patch.minimized !== undefined ||
      patch.closed !== undefined ||
      patch.offDesktop !== undefined;
    const pending = cancelDeferredReveal && availabilityWrite ? this.#deferredReveal : null;
    return this.#frame.reviseState(
      patch,
      () => {
        if (pending && this.#deferredReveal === pending) {
          pending.active = false;
          this.#deferredReveal = null;
        }
      },
      onCommitted,
    );
  }
}
