// The drag gesture every `onDrag` widget hears, recognized once in shared
// code from the pointer stream each renderer already reports.
//
// It used to live only in the DOM renderer (a `DragTrack` beside its
// pointer listeners), so the Skia renderer, which never grew a copy, sent no
// drag events at all: the desktop's rubber band, SplitView dividers, Tree
// and DataTable drags and SeekBar scrubbing were all dead there. Renderers
// now report pointers and realize capture; this module decides which widget
// a press drags, the start/move/end/cancel phases, their deltas, and the
// click a real drag swallows.

import type {
  EventModifiers,
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  WidgetId,
} from "../../platform/renderer/types.ts";

type PointerSample = Extract<WidgetEvent, { type: "pointer" }>;
export type DragSample = Extract<WidgetEvent, { type: "drag" }>;

/** One widget on a pointer's target path, nearest first. */
export interface DragPathNode {
  readonly id: WidgetId;
  /** The widget listens for drags. */
  readonly drag: boolean;
  /** The widget keeps drags from starting through it (`noDrag()`, controls
   *  that own the pointer). Its own drag is unaffected. */
  readonly dragBlock: boolean;
}

export interface DragGestureHost {
  /** The target's path, nearest first. */
  path(id: WidgetId): readonly DragPathNode[];
  /** The owner is still mounted in this root. */
  live(id: WidgetId): boolean;
  /** The owner's rectangle, for a sample that targets another widget. */
  bounds(id: WidgetId): Rect;
  /** Ask the renderer to keep this pointer's stream on the owner. */
  capture(id: WidgetId, pointerId: number): void;
  release(id: WidgetId, pointerId: number): void;
  dispatch(event: DragSample): WidgetEventResponse;
}

/** A release this far (px) from the press made a drag, so the click that
 *  follows it is swallowed. */
export const DRAG_CLICK_SLOP = 4;

interface Track {
  readonly owner: WidgetId;
  readonly pointerId: number;
  readonly pointerType: DragSample["pointerType"];
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
}

const NO_MODIFIERS: EventModifiers = { alt: false, ctrl: false, meta: false, shift: false };

/** The widget a press on `path` drags: the nearest one listening for drags,
 *  unless a drag-blocking widget sits between it and the target. */
export function dragOwner(path: readonly DragPathNode[]): WidgetId | null {
  for (const node of path) {
    if (node.drag) return node.id;
    if (node.dragBlock) return null;
  }
  return null;
}

export class DragGestures {
  readonly #tracks = new Map<number, Track>();
  #suppressed: WidgetId | null = null;

  constructor(private readonly host: DragGestureHost) {}

  /** Feed one pointer sample after it was dispatched. Returns the drag
   *  handlers' response, or "ignored" when no drag is involved. */
  pointer(sample: PointerSample): WidgetEventResponse {
    if (sample.phase === "enter" || sample.phase === "leave") return { type: "ignored" };
    if (sample.phase === "down") return this.#begin(sample);
    const track = this.#tracks.get(sample.pointerId);
    if (!track) return { type: "ignored" };
    const phase = sample.phase === "move" ? "move" : sample.phase === "up" ? "end" : "cancel";
    if (phase !== "move") this.#finish(sample.pointerId, track);
    if (!this.host.live(track.owner)) return { type: "ignored" };
    const response = this.host.dispatch(this.#event(track, phase, sample));
    track.lastX = sample.clientX;
    track.lastY = sample.clientY;
    if (
      phase === "end" &&
      Math.hypot(sample.clientX - track.startX, sample.clientY - track.startY) >= DRAG_CLICK_SLOP
    ) {
      // The click follows its release in the same input task (DOM) or call
      // (Skia); past that turn there is no click left to swallow.
      const owner = track.owner;
      this.#suppressed = owner;
      setTimeout(() => {
        if (this.#suppressed === owner) this.#suppressed = null;
      }, 0);
    }
    return response;
  }

  /** Whether the press on `path` is the click ending a drag, which it
   *  swallows. Asked once per press. */
  takeSuppressedPress(path: readonly WidgetId[]): boolean {
    const suppressed = this.#suppressed;
    this.#suppressed = null;
    return suppressed !== null && path.includes(suppressed);
  }

  /** End drags without a sample: the host lost the stream, or the owner's
   *  window became unavailable. `null` ends every drag. */
  cancel(pointerId: number | null, within?: (owner: WidgetId) => boolean): void {
    // A cancel handler may start another drag; walk a copy.
    for (const [id, track] of Array.from(this.#tracks)) {
      if (pointerId !== null && id !== pointerId) continue;
      if (within && !within(track.owner)) continue;
      this.#finish(id, track);
      if (!this.host.live(track.owner)) continue;
      this.host.dispatch(this.#event(track, "cancel", null));
    }
  }

  /** Forget every drag silently (the root is going away). */
  clear(): void {
    this.#tracks.clear();
    this.#suppressed = null;
  }

  #begin(sample: PointerSample): WidgetEventResponse {
    if (sample.button !== 0) return { type: "ignored" };
    this.#suppressed = null;
    const stale = this.#tracks.get(sample.pointerId);
    if (stale) this.#finish(sample.pointerId, stale);
    const owner = dragOwner(this.host.path(sample.id));
    if (owner === null) return { type: "ignored" };
    const track: Track = {
      owner,
      pointerId: sample.pointerId,
      pointerType: sample.pointerType,
      startX: sample.clientX,
      startY: sample.clientY,
      lastX: sample.clientX,
      lastY: sample.clientY,
    };
    this.#tracks.set(sample.pointerId, track);
    try {
      this.host.capture(owner, sample.pointerId);
    } catch {
      // A synthetic or already-ended stream cannot be captured; the drag
      // still follows the pointer while it stays over the owner.
    }
    return this.host.dispatch(this.#event(track, "start", sample));
  }

  #finish(pointerId: number, track: Track): void {
    if (this.#tracks.get(pointerId) !== track) return;
    this.#tracks.delete(pointerId);
    if (!this.host.live(track.owner)) return;
    try {
      this.host.release(track.owner, pointerId);
    } catch {
      // The renderer already let the stream go.
    }
  }

  #event(track: Track, phase: DragSample["phase"], sample: PointerSample | null): DragSample {
    const x = sample?.clientX ?? track.lastX;
    const y = sample?.clientY ?? track.lastY;
    return {
      type: "drag",
      id: track.owner,
      phase,
      pointerId: track.pointerId,
      pointerType: track.pointerType,
      startX: track.startX,
      startY: track.startY,
      clientX: x,
      clientY: y,
      deltaX: x - track.startX,
      deltaY: y - track.startY,
      stepX: x - track.lastX,
      stepY: y - track.lastY,
      bounds: sample && sample.id === track.owner ? sample.bounds : this.host.bounds(track.owner),
      modifiers: sample?.modifiers ?? NO_MODIFIERS,
    };
  }
}
