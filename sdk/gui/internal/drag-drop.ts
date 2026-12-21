// Drag and drop between widgets, and files dropped on them — one live drag
// per UI environment (drag-rules.ts says what each step raises). A draggable
// widget's press-and-move becomes a drag. It follows the window's own
// pointer reports (one listener on the window's root), never a pointer
// capture, which would take a list row's own press away; a move with no
// button held means it was let go outside the window, which cancels. The
// targets are the widgets that allow drops of its kind in the same window,
// hit-tested against the boxes they had when it began. The click the
// releasing press makes is part of the drag (swallowsClick). A dashed outline follows the pointer: accent over a target, dim
// elsewhere. Files dragged in from Filer or the desktop drop on a widget
// whose filter takes files (the renderer's file-drop target): Drop only.
// Files from outside Yore land the same way once the host has imported
// them (its `externalFiles`, host-services.ts).
//
// Nothing here waits for a handler: acceptance is allowDrop + dropFilter, so
// a script's handler (a worker VM's) may run after the step that raised it.
// The session is per window today (candidates share the source's root); a
// drag that crosses a program's windows changes only which candidates are
// gathered and how the pointer is followed across frames.

import type { JsonValue } from "../../std/json-value.ts";
import { flagLog } from "../../platform/perf-debug.ts";
import type { Rect } from "../../platform/renderer/types.ts";
import type { Widget } from "./widgets/widget.ts";
import {
  dragEndSteps,
  dragMoveSteps,
  pastThreshold,
  takes,
  targetAt,
  type DragKind,
  type DragState,
  type DragStep,
  type DropCandidate,
  type DropFilter,
} from "./drag-rules.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import type { UiHostServices } from "./host-services.ts";
import { subscribed } from "./listeners.ts";

/** `localStorage["yore.gui.dragDebug"]="1"` traces every drag: the press
 *  that arms it, each pointer report it follows, the targets it gathered,
 *  and every event it raises (`[gui-drag]`). */
export const DRAG_DEBUG = "yore.gui.dragDebug";
const dbg = (...values: unknown[]) => {
  flagLog(DRAG_DEBUG, "gui-drag", ...values);
};
const who = (w: Widget | null) => (w ? `${w.kind}#${String(w.id)}` : "null");

/** A drag of the widget began (it was pressed and moved). */
export interface DragStartSample {
  /** Where the press was, in pixels from the widget's left edge. */
  readonly x: number;
  /** Where the press was, in pixels from the widget's top edge. */
  readonly y: number;
  /**
   * Stops the drag. From Wren, whether a handler or a block calls it, it
   * stops the drag by the widget's `cancelDrag()`.
   *
   * @wren-local source.cancelDrag
   */
  preventDefault(): void;
}

/** A drag is over the widget. */
export interface DragOverSample {
  /** "enter" as the drag arrives, "over" as it moves, "leave" as it goes. */
  readonly state: DragState;
  /** Where the pointer is, in pixels from the widget's left edge. */
  readonly x: number;
  /** Where the pointer is, in pixels from the widget's top edge. */
  readonly y: number;
  /** The widget being dragged. */
  readonly dragSource: Widget | null;
  /** What the drag carries: the dragged widget's dragData. */
  readonly data: JsonValue;
}

/** Something was dropped on the widget. */
export interface DropSample {
  /** Where it was dropped, in pixels from the widget's left edge. */
  readonly x: number;
  /** Where it was dropped, in pixels from the widget's top edge. */
  readonly y: number;
  /** The widget dragged here (null for files). */
  readonly dragSource: Widget | null;
  /** What the drag carried: the dragged widget's dragData when it dropped
   *  (read `dragSource.dragData` for what it holds now). */
  readonly data: JsonValue;
  /** Files dropped from Filer or the desktop: their full paths (empty for a
   *  widget's drag). */
  readonly paths: string[];
}

/** A drag of the widget ended. */
export interface DragEndSample {
  /** Whether it was dropped on something that allows drops of it. */
  readonly dropped: boolean;
  /** The widget it was dropped on (null when nothing took it). */
  readonly target: Widget | null;
}

type Handlers = {
  start: ((e: DragStartSample) => void)[];
  over: ((e: DragOverSample) => void)[];
  drop: ((e: DropSample) => void)[];
  end: ((e: DragEndSample) => void)[];
};

const handlers = new WeakMap<Widget, Handlers>();
function handlersOf(widget: Widget): Handlers {
  let h = handlers.get(widget);
  if (!h) handlers.set(widget, (h = { start: [], over: [], drop: [], end: [] }));
  return h;
}

/** Subscribe to one of a widget's drag events. */
export function onDragHandler<K extends keyof Handlers>(
  widget: Widget,
  kind: K,
  handler: Handlers[K][number],
): void {
  const list = handlersOf(widget)[kind] as Handlers[K][number][];
  list.push(handler);
  subscribed(() => {
    const index = list.lastIndexOf(handler);
    if (index >= 0) list.splice(index, 1);
  });
}

/** Each widget that allows drops now, with its filter. A drag finds its
 *  targets by walking its own window's widgets, so nothing here outlives a
 *  widget, or lets a drag see another window's (or environment's). */
const targets = new WeakMap<Widget, DropFilter>();

/** The widget takes drops of `filter`'s kinds, or (null) none. */
export function setDropTarget(widget: Widget, filter: DropFilter | null): void {
  if (filter === null) targets.delete(widget);
  else targets.set(widget, filter);
  const kernel = widgetKernel(widget);
  const services = kernel.hostServices;
  applyFileDrop(widget, services);
  // Not on a host yet: whether it takes files from outside is the host's
  // (its `externalFiles`), so ask again once it joins one.
  if (!services && filter !== null)
    kernel.whenHostServices((joined) => {
      applyFileDrop(widget, joined);
    });
}

/** The widget's file-drop target, as its filter and its host say: files
 *  from outside are taken only where the host can import them (its
 *  `externalFiles`); elsewhere the drop shows it is refused. */
function applyFileDrop(widget: Widget, services: UiHostServices | null): void {
  const filter = targets.get(widget) ?? null;
  const outside = services?.externalFiles ?? null;
  dbg("file drop", who(widget), filter, outside ? "externalFiles present" : "externalFiles absent");
  widgetKernel(widget).fileDropTarget(
    filter !== null && takes(filter, "files")
      ? {
          dropEffect: "copy",
          onDrop: (paths, point) => {
            dropFiles(widget, paths, point);
          },
          ...(outside
            ? {
                onExternalDrop: async (files, point) => {
                  // The host it is on when the files land.
                  const host = widgetKernel(widget).hostServices?.externalFiles;
                  if (!host) return;
                  const paths = await host.import(files);
                  dbg("outside files", who(widget), paths);
                  if (paths.length && targets.has(widget)) dropFiles(widget, paths, point);
                },
                onExternalDropError: (error) =>
                  widgetKernel(widget).hostServices?.externalFiles?.reportError(error),
              }
            : {}),
        }
      : null,
  );
}

/** Forget a disposed widget. */
export function forgetDragWidget(widget: Widget): void {
  targets.delete(widget);
  ownFeedback.delete(widget);
  cancelDragOf(widget);
}

// ── The live drag ────────────────────────────────────────────────────────

interface Session {
  /** Where it runs (`scopeOf`): one drag per scope. */
  readonly scope: object;
  readonly source: Widget;
  readonly pointerId: number;
  readonly start: { readonly x: number; readonly y: number };
  /** Where in the source the press was (the outline keeps its place). */
  readonly grab: { readonly x: number; readonly y: number };
  readonly size: { readonly width: number; readonly height: number };
  /** False until the press moves past the threshold. */
  begun: boolean;
  candidates: DropCandidate<Widget>[];
  target: Widget | null;
  at: { x: number; y: number };
  ghost: Ghost | null;
}

interface Ghost {
  move(left: number, top: number, over: boolean, hidden: boolean): void;
  close(): void;
}

/** The drag running in each scope: a UI environment, or (a tree mounted
 *  with none) its root. A press in one environment never ends another's
 *  drag, and a drag only gathers targets in its own window. */
const live = new WeakMap<object, Session>();
/** Each source's drag, while it runs. */
const bySource = new WeakMap<Widget, Session>();
/** Until when (`performance.now()`) a click in each scope is the release
 *  that ended its drag. */
const swallowUntil = new WeakMap<object, number>();

/** The scope a widget's drags run in (see `live`). */
function scopeOf(widget: Widget): object {
  return widgetKernel(widget).environment ?? rootOf(widget);
}

type PointerReport = {
  readonly phase: "down" | "move" | "up" | "cancel" | "enter" | "leave";
  readonly pointerId: number;
  readonly button: number;
  readonly buttons: number;
  readonly clientX: number;
  readonly clientY: number;
};

/** A press on the draggable `source` (or inside it) arms a drag. */
export function pressOnDraggable(
  source: Widget,
  e: PointerReport & { readonly bounds: Rect },
): void {
  if (e.phase !== "down" || e.button !== 0) return;
  const scope = scopeOf(source);
  const running = live.get(scope);
  if (running) finish(running, false);
  // Its box, not a descendant's (the report may come up from a list row).
  const box = measure(source) ?? e.bounds;
  dbg("press", who(source), { pointer: e.pointerId, x: e.clientX, y: e.clientY, box });
  followRoot(rootOf(source));
  const session: Session = {
    scope,
    source,
    pointerId: e.pointerId,
    start: { x: e.clientX, y: e.clientY },
    grab: { x: e.clientX - box.left, y: e.clientY - box.top },
    size: { width: box.width, height: box.height },
    begun: false,
    candidates: [],
    target: null,
    at: { x: e.clientX, y: e.clientY },
    ghost: null,
  };
  live.set(scope, session);
  bySource.set(source, session);
}

/** Roots with the listener that follows a drag across their window. */
const followed = new WeakSet<Widget>();
function followRoot(root: Widget): void {
  if (followed.has(root)) return;
  followed.add(root);
  widgetKernel(root).onPointerEvent((e) => {
    pointerInWindow(scopeOf(root), e);
  }, "capture");
}

function pointerInWindow(scope: object, e: PointerReport): void {
  const s = live.get(scope);
  if (!s) return;
  if (e.pointerId !== s.pointerId) {
    dbg("other pointer", e.phase, e.pointerId, "≠", s.pointerId);
    return;
  }
  if (e.phase === "enter" || e.phase === "leave" || e.phase === "down") return;
  if (!s.begun || e.phase !== "move")
    dbg("report", e.phase, { buttons: e.buttons, x: e.clientX, y: e.clientY });
  // A move with no button held: it was let go where the window could not see.
  if (e.phase === "cancel" || (e.phase === "move" && e.buttons === 0)) {
    if (!s.begun) endSession(s);
    else finish(s, false);
    return;
  }
  s.at = { x: e.clientX, y: e.clientY };
  if (e.phase === "move") {
    if (!s.begun) {
      if (pastThreshold(s.start, s.at)) begin(s);
      return;
    }
    move(s);
    return;
  }
  // Up.
  if (!s.begun) {
    endSession(s);
    return;
  }
  move(s);
  finish(s, true);
}

/** Whether a click on `on` now is the one the release that ended a drag
 *  in its scope makes (it is part of the drag, not a click). */
export function swallowsClick(on: Widget | null): boolean {
  if (!on) return false;
  const until = swallowUntil.get(scopeOf(on)) ?? 0;
  return until > 0 && performance.now() <= until;
}

/** Whether a drag is running in `on`'s scope now (its window's Mouse events
 *  are the drag's). */
export function dragging(on: Widget | null): boolean {
  return !!on && live.get(scopeOf(on))?.begun === true;
}

/** Stop the drag `source` started, if one runs: its target hears leave, and
 *  it hears DragEnd (not dropped). */
export function cancelDragOf(source: Widget): void {
  const s = bySource.get(source);
  if (s && live.get(s.scope) === s) finish(s, false);
}

/** `s` is over: it is nobody's drag any more. */
function endSession(s: Session): void {
  if (live.get(s.scope) === s) live.delete(s.scope);
  if (bySource.get(s.source) === s) bySource.delete(s.source);
}

function begin(s: Session): void {
  s.begun = true;
  let stopped = false;
  const wasStopped = () => stopped;
  const sample: DragStartSample = {
    x: s.grab.x,
    y: s.grab.y,
    preventDefault: () => void (stopped = true),
  };
  for (const fn of handlersOf(s.source).start.slice()) fn(sample);
  if (wasStopped() || live.get(s.scope) !== s) {
    dbg("start stopped", who(s.source), { stopped, replaced: live.get(s.scope) !== s });
    endSession(s);
    return;
  }
  s.candidates = candidatesFor(s.source, "widgets");
  s.target = targetAt(s.candidates, s.at.x, s.at.y);
  dbg(
    "begin",
    who(s.source),
    { data: s.source.getDragData(), target: who(s.target) },
    s.candidates.map((c) => [who(c.target), c.rect]),
  );
  raise(s, dragMoveSteps<Widget>(null, s.target));
  void openGhost(s);
}

function move(s: Session): void {
  const target = targetAt(s.candidates, s.at.x, s.at.y);
  const steps = dragMoveSteps(s.target, target);
  s.target = target;
  // The target hears it first: one that draws where the drop lands
  // (`showDropFeedback`) hides the outline while the drag is over it.
  raise(s, steps);
  placeGhost(s);
}

function placeGhost(s: Session): void {
  const target = s.target;
  s.ghost?.move(
    s.at.x - s.grab.x,
    s.at.y - s.grab.y,
    target !== null,
    target !== null && ownFeedback.has(target),
  );
}

/** Drop targets drawing their own drop feedback now (`showDropFeedback`). */
const ownFeedback = new WeakSet<Widget>();

/**
 * The drop target shows where a drop would land itself (a designer's
 * landing box), so while a drag is over it the toolkit's outline is hidden;
 * false shows the outline again. A target sets it as it starts and stops
 * drawing its own.
 */
export function showDropFeedback(target: Widget, on: boolean): void {
  if (on === ownFeedback.has(target)) return;
  if (on) ownFeedback.add(target);
  else ownFeedback.delete(target);
  const s = live.get(scopeOf(target));
  if (s?.begun && s.target === target) placeGhost(s);
}

function finish(s: Session, drop: boolean): void {
  endSession(s);
  if (!s.begun) return;
  // The release's click comes in this same turn, or the next.
  if (drop) swallowUntil.set(s.scope, performance.now() + 50);
  s.ghost?.close();
  s.ghost = null;
  const target = s.target;
  dbg("finish", who(s.source), { drop, target: who(target) });
  raise(s, dragEndSteps(target, drop));
  const end: DragEndSample = {
    dropped: drop && target !== null,
    target: drop ? target : null,
  };
  for (const fn of handlersOf(s.source).end.slice()) fn(end);
}

function raise(s: Session, steps: readonly DragStep<Widget>[]): void {
  const data = s.source.getDragData();
  for (const step of steps) {
    const at = local(s, step.target);
    if (step.event === "Drop" || step.state !== "over")
      dbg("raise", step.event === "Drop" ? "Drop" : step.state, who(step.target), at, { data });
    if (step.event === "Drop") {
      const sample: DropSample = { ...at, dragSource: s.source, data, paths: [] };
      for (const fn of handlersOf(step.target).drop.slice()) fn(sample);
    } else {
      const sample: DragOverSample = { state: step.state, ...at, dragSource: s.source, data };
      for (const fn of handlersOf(step.target).over.slice()) fn(sample);
    }
  }
}

/** The pointer in `target`'s coordinates (its box when the drag began). */
function local(s: Session, target: Widget): { x: number; y: number } {
  const rect = s.candidates.find((c) => c.target === target)?.rect;
  return {
    x: Math.round(s.at.x - (rect?.left ?? 0)),
    y: Math.round(s.at.y - (rect?.top ?? 0)),
  };
}

/** The widgets in `source`'s window that take a drag of `kind` and show. */
function candidatesFor(source: Widget, kind: DragKind): DropCandidate<Widget>[] {
  const out: DropCandidate<Widget>[] = [];
  for (const widget of widgetsIn(rootOf(source))) {
    const filter = targets.get(widget);
    if (!filter || !takes(filter, kind) || !showing(widget)) continue;
    const rect = measure(widget);
    if (rect) out.push({ target: widget, rect, path: pathOf(widget) });
  }
  return out;
}

/** `root` and everything inside it, depth first. */
function* widgetsIn(root: Widget): Generator<Widget> {
  yield root;
  for (const child of root.childNodes) yield* widgetsIn(child as Widget);
}

function rootOf(widget: Widget): Widget {
  let at = widget;
  // Stop at the Window itself (`window-body`): its parent is the internal
  // `application-window` frame node, which RemoteRoot does not include in
  // worker event routes or interaction patches.
  while (at.parent && at.kind !== "window-body") at = at.parent as Widget;
  return at;
}

/** Whether the widget can take a drop now: shown, and neither it nor an
 *  ancestor is inert or disabled (those take no pointer, so no drop). */
function showing(widget: Widget): boolean {
  for (let at: Widget | null = widget; at; at = at.parent as Widget | null) {
    if (!at.isVisible()) return false;
    const state = widgetKernel(at).state;
    if (state.semantics.inert === true || state.control.enabled === false) return false;
  }
  return true;
}

function pathOf(widget: Widget): number[] {
  const path: number[] = [];
  for (let at: Widget = widget; at.parent; at = at.parent as Widget)
    path.unshift(at.parent.childNodes.indexOf(at));
  return path;
}

function measure(widget: Widget): Rect | null {
  if (widget.lifecycle !== "mounted") return null;
  try {
    return widget.measure();
  } catch {
    return null;
  }
}

async function openGhost(s: Session): Promise<void> {
  const [{ Surface }, { Box }, { accentColor, foregroundColor }, { Z_BANDS }] = await Promise.all([
    import("./widgets/surface.ts"),
    import("./widgets/box.ts"),
    import("./widgets/widget.ts"),
    import("./floating-layer.ts"),
  ]);
  if (live.get(s.scope) !== s || s.source.lifecycle !== "mounted") return;
  const outline = new Box().absolute().w(s.size.width).h(s.size.height);
  const surface = new Surface()
    .fixed()
    .inset(0)
    .noPointer()
    .z(Z_BANDS.dockGuide)
    .ariaHidden()
    .children([outline]);
  surface.open(widgetKernel(s.source).requireEnvironment());
  s.ghost = {
    move(left, top, over, hidden) {
      outline
        .hidden(hidden)
        .left(Math.round(left))
        .top(Math.round(top))
        // Accent over something that takes it; dim otherwise.
        .border(over ? accentColor(0.9) : foregroundColor(0.45), 2, "dashed");
    },
    close: () => {
      surface.close();
    },
  };
  placeGhost(s);
}

/** Files landed on `widget` (the renderer found it, innermost first). */
function dropFiles(
  widget: Widget,
  paths: readonly string[],
  point: { readonly x: number; readonly y: number },
): void {
  const rect = measure(widget);
  dbg("files", who(widget), paths);
  const sample: DropSample = {
    x: Math.round(point.x - (rect?.left ?? 0)),
    y: Math.round(point.y - (rect?.top ?? 0)),
    dragSource: null,
    data: null,
    paths: [...paths],
  };
  for (const fn of handlersOf(widget).drop.slice()) fn(sample);
}

/** Test seam: raise one drag event on a widget as a live drag would. */
export const fireDrag = {
  start(widget: Widget, sample: DragStartSample): void {
    for (const fn of handlersOf(widget).start.slice()) fn(sample);
  },
  over(widget: Widget, sample: DragOverSample): void {
    for (const fn of handlersOf(widget).over.slice()) fn(sample);
  },
  drop(widget: Widget, sample: DropSample): void {
    for (const fn of handlersOf(widget).drop.slice()) fn(sample);
  },
  end(widget: Widget, sample: DragEndSample): void {
    for (const fn of handlersOf(widget).end.slice()) fn(sample);
  },
};
