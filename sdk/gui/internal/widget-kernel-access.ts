// widget-kernel-access.ts — the kernel half of a widget: the raw renderer
// event hooks a widget's own implementation subscribes with. They are
// protected on WidgetNode, so programs (and Wren) never see them; the
// toolkit's composite widgets, the window system, the shell and the engine
// hosts reach another widget's hooks through `widgetKernel(node)`.
// Programs use Widget's sample-shaped events (onKeyStroke, onFocusChange,
// onPointer, onWheel, onScroll).

import type {
  ContentState,
  ControlState,
  FileDragSource,
  FileDropTarget,
  InteractionState,
  LayoutState,
  NamedPaintStates,
  PaintState,
  PrintOptions,
  RenderSnapshot,
  SemanticsState,
  WidgetEvent,
  WidgetEventResponse,
  WidgetRenderer,
} from "../../platform/renderer/types.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type { UiHostServices } from "./host-services.ts";
import type {
  Dispose,
  MountedWidgetTree,
  WidgetEventHandler,
  WidgetEventPhase,
  WidgetMountOptions,
  WidgetNode,
} from "../widget-kernel.ts";
import type { WidgetSizing } from "../sizing.ts";

type Hook<K extends WidgetEvent["type"], N> = (
  handler: WidgetEventHandler<Extract<WidgetEvent, { type: K }>>,
  phase?: WidgetEventPhase,
) => N;

/**
 * A widget's kernel half (see the file comment): its raw event hooks, its
 * retained state and the slot setters widgets are built from, mounting, and
 * the renderer's hand-backs. Each setter returns the widget.
 */
export interface WidgetKernel<N extends WidgetNode = WidgetNode> {
  readonly state: RenderSnapshot["state"];
  readonly environment: UiEnvironment | null;
  requireEnvironment(): UiEnvironment;
  /** The host services of the root the widget is in now; null while detached. */
  readonly hostServices: UiHostServices | null;
  /** Run `fn` once with the host services of the first root the widget joins
   *  that has them (now, if it is in one); `absent` runs when it joins a root
   *  that has none. */
  whenHostServices(fn: (services: UiHostServices) => void, absent?: () => void): void;
  snapshot(): RenderSnapshot;
  layout(changes: Partial<LayoutState>): N;
  sizing(value: WidgetSizing): N;
  readonly sizingValue: WidgetSizing | null;
  paint(changes: Partial<PaintState>): N;
  /** The widget's own state styles (`state.paint.states` is them with the
   *  overrides laid over them). */
  readonly ownStates: NamedPaintStates;
  /** The looks laid over the widget's own state styles. */
  readonly stateOverrides: NamedPaintStates;
  /** Replaces the looks laid over the widget's own state styles (a state
   *  left out shows the widget's own); its own restyling keeps them. */
  setStateOverrides(states: NamedPaintStates): N;
  content(changes: Partial<ContentState>): N;
  control(changes: Partial<ControlState>): N;
  semantics(changes: Partial<SemanticsState>): N;
  interactions(changes: Partial<InteractionState>): N;
  fileDragSource(source: FileDragSource | null): N;
  fileDropTarget(target: FileDropTarget | null): N;
  updateControlFromRenderer(changes: Partial<ControlState>): void;
  /** Dispatch host-supplied input through the mounted kernel route. */
  dispatchEvent(event: WidgetEvent): WidgetEventResponse;
  beginContentGeneration(): Dispose;
  setInputRouteLead(selected: boolean, fallback?: WidgetNode): N;
  noteWindowPressActivation(pointerId: number, activated: boolean): void;
  releaseInputRouteFocus(): N;
  whenReady(): Promise<void>;
  /** `print()`, and when the print has ended (the live UI restored); null
   *  when the renderer cannot tell. */
  printTask(options?: PrintOptions): Promise<void> | null;
  mount<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options?: WidgetMountOptions,
  ): MountedWidgetTree<TTarget, TTree>;
  onKeyEvent: Hook<"key", N>;
  onFocusEvent: Hook<"focus", N>;
  onPointerEvent: Hook<"pointer", N>;
  onWheelEvent: Hook<"wheel", N>;
  onScrollEvent: Hook<"scroll", N>;
  onWindowFrameEvent: Hook<"window-frame", N>;
  onPressEvent: Hook<"press", N>;
  onOutsidePressEvent: Hook<"outside-press", N>;
  onContextPressEvent: Hook<"context-press", N>;
  /** Hear one event type by name (the shadow of a worker's tree relays every
   *  type its nodes declare). */
  onEvent(
    type: WidgetEvent["type"],
    handler: WidgetEventHandler,
    phase?: WidgetEventPhase,
    options?: { declare?: boolean },
  ): N;
}

let access: ((node: WidgetNode) => WidgetKernel) | null = null;

/** WidgetNode installs the route to its protected hooks once it loads. */
export function installWidgetKernelAccess(route: (node: WidgetNode) => WidgetKernel): void {
  access = route;
}

/** A widget's kernel half (see the file comment). Not for programs. */
export function widgetKernel<N extends WidgetNode>(node: N): WidgetKernel<N> {
  if (!access) throw new Error("WidgetNode is not loaded");
  // Every hook returns `node` itself, so it is the caller's type.
  return access(node) as WidgetKernel as WidgetKernel<N>;
}
