import type { Dispose, WidgetNode } from "../widget-kernel.ts";
import { computed, signal, type ReadSignal } from "../reactive.ts";
import { buildApplicationWindow } from "../internal/window-frame/application-window.ts";
import { WindowFramePolicyController } from "../internal/window-frame/policy-controller.ts";
import {
  normalizeWindowFrameGeometry,
  copyWindowFramePaperAppearance,
  validateWindowFrameBodySize,
  validateWindowFrameInitialGeometry,
} from "../../platform/renderer/window-frame-contract.ts";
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
} from "../../platform/renderer/window-frame-contract.ts";
import type { Rect } from "../../platform/renderer/types.ts";
import type { WindowBody } from "./window-body.ts";
import { Widget } from "./widget.ts";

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

/** The semantic application-window root and its typed frame API. */
export class Window extends Widget {
  readonly body: WindowBody;
  readonly visible: ReadSignal<boolean>;
  readonly #policy: WindowFramePolicyController;
  #name: string;
  #label: string;
  #app: string | null = null;
  #instanceKey: string | number | null = null;
  readonly #frameOptions: WindowFrameOptions;
  #groupLead: boolean;
  #icon: string | null = null;
  #iconImage: string | null = null;
  #taskLabel: string | null = null;
  readonly #frameStateTick = signal(0);
  #frameStatePublication = 0;
  #lifecyclePublication = 0;
  #deferredReveal: { active: boolean } | null = null;

  constructor(options: WindowOptions) {
    super("application-window", "window");
    validateWindowFrameInitialGeometry(options.frame);
    const frame = Object.freeze({ ...options.frame });
    validateWindowFrameInitialGeometry(frame);
    this.#frameOptions = frame;
    this.#name = frame.name;
    this.#label = frame.label ?? frame.name;
    this.#identityGroup = frame.group ?? null;
    this.#groupLead = frame.groupLead ?? false;
    const parts = buildApplicationWindow(this, frame);
    this.body = parts.body;
    this.visible = computed(() => {
      this.#frameStateTick.get();
      return this.lifecycle === "mounted" ? this.frameState().visible : false;
    });
    this.#policy = new WindowFramePolicyController({
      command: (command) => this.#rendererCommand(command),
    });
    this.onWindowFrameEvent(({ event }) => this.#policy.emit(event));
  }

  /** Ordinary fluent composition always appends to the isolated body. */
  override child(child: WidgetNode): this {
    this.body.child(child);
    return this;
  }

  override addChildren(children: readonly WidgetNode[]): this {
    for (const child of children) this.body.child(child);
    return this;
  }

  override children(children: readonly WidgetNode[]): this {
    return this.addChildren(children);
  }

  title(value: string | null): this {
    if (value !== null) this.#label = value;
    this.#command({ type: "set-title", title: value });
    return this;
  }

  /** Semantic identity helpers used by application policy code. */
  name(): string {
    return this.#name;
  }

  label(): string {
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

  showsInTaskbar(): boolean {
    return !this.frameState().taskButtonHidden && !this.frameState().pinned;
  }

  canClose(): boolean {
    return !this.#frameOptions.noClose;
  }

  canMinimize(): boolean {
    return !this.#frameOptions.noMinimize;
  }

  canMaximize(): boolean {
    return !this.#frameOptions.noMaximize;
  }

  icon(): string | null {
    return this.#icon;
  }

  iconImage(): string | null {
    return this.#iconImage;
  }

  taskLabel(): string | null {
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

  onKey(handler: WindowFrameKeyHandler | null): this {
    this.#command({ type: "set-key-handler", handler });
    return this;
  }

  /** Host window/group policy selects which semantic root receives shortcuts. */
  selectInputLead(selected: boolean): this {
    this.setInputRouteLead(selected);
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
    this.#command({ type: "set-geometry-persistence-key", key });
    return this;
  }

  isActive(): boolean {
    return this.frameState().active;
  }

  isClosed(): boolean {
    return this.frameState().closed;
  }

  isMinimized(): boolean {
    return this.frameState().minimized;
  }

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
    const result = this.#command({ type: "begin-title-edit", edit });
    return result.type === "title-edit" ? result.dispose : () => {};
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
    if (appearance.group !== undefined) this.#identityGroup = appearance.group;
    if (appearance.groupLead !== undefined) this.#groupLead = appearance.groupLead;
    if (appearance.icon !== undefined) this.#icon = appearance.icon;
    if (appearance.iconImage !== undefined) this.#iconImage = appearance.iconImage;
    if (appearance.taskLabel !== undefined) this.#taskLabel = appearance.taskLabel;
    this.#command({ type: "set-appearance", appearance });
    return this;
  }

  setIcon(icon: string | null): this {
    return this.appearance({ icon });
  }

  setIconImage(imageUrl: string | null | undefined): this {
    return this.appearance({ iconImage: imageUrl ?? null });
  }

  setTaskLabel(label: string | null): this {
    return this.appearance({ taskLabel: label });
  }

  /** Associate this window with another semantic window for owner stacking. */
  owner(owner: Window | null): this {
    this.#command({ type: "set-owner", ownerId: owner?.id ?? null });
    return this;
  }

  /** Remove this window through the renderer's lifecycle boundary. */
  detach(): this {
    this.#command({ type: "detach" });
    return this;
  }

  /** Read frame state as values; native classes/attributes remain renderer-private. */
  frameState(): Readonly<WindowFrameProjectionState> {
    return this.readMountedWindowState();
  }

  frameStateRevision(): number {
    return this.mountedWindowStateRevision();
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
        this.reviseMountedWindowState({ visible: true }, () => {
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
    return this.captureMountedWindowState();
  }

  /** Store one coherent concrete paper appearance in retained Window state. */
  setPaperAppearance(appearance: WindowFramePaperAppearance | undefined): this {
    this.content({
      windowPaper:
        appearance === undefined ? undefined : copyWindowFramePaperAppearance(appearance),
    });
    return this;
  }

  paperColorId(): string | undefined {
    return this.state.content.windowPaper?.colorId ?? undefined;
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

  setBodySize(width: number, height: number): this {
    validateWindowFrameBodySize(width, height);
    this.#command({ type: "set-body-size", width, height });
    return this;
  }

  setActive(active: boolean): this {
    this.applyFrameState({ active });
    return this;
  }

  toggleCollapse(): this {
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
    return this.paint({ recipe: "paper-window" });
  }

  #command(command: WindowFrameCommand): WindowFrameCommandResult {
    return this.#policy.command(command);
  }

  #rendererCommand(command: WindowFrameCommand): WindowFrameCommandResult {
    const result = this.invokeRenderer({ type: "window-frame", id: this.id, command });
    if (result.type === "none") return result;
    if (result.type !== "window-frame") throw new Error("renderer returned no window-frame result");
    return result.result;
  }

  override _publishWindowFrameState(_revision: number): void {
    this.#frameStateTick.set(++this.#frameStatePublication);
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
    return this.reviseMountedWindowState(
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
