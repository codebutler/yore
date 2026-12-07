// When Atlas's map engine (map-canvas.ts) may reuse the paths its worker
// already built, and how its draws queue behind the frames in flight. Pure
// and headless: the engine supplies the clock and does the drawing.

import type { DrawTrigger } from "./perf.ts";

/** The view a full frame was built for, and everything else that went into
 *  it (`signature`: the loaded tiles, the edition, pins and route). */
export interface BuiltView {
  readonly scale: number;
  readonly cx: number;
  readonly cy: number;
  readonly W: number;
  readonly H: number;
  readonly signature: string;
  /** How far past the edges the build reaches, a fraction of the size. */
  readonly margin: number;
}

/** The current view, world coordinates at the centre. */
export interface View {
  readonly scale: number;
  readonly cx: number;
  readonly cy: number;
}

/** How far into its margin a build is reused (a fraction of the margin).
 *  A pan rebuilds halfway, so the next build reaches the worker while the
 *  map's layer (map-worker.ts) still covers the screen with room to spare,
 *  and the worker draws the next layer from it in the background. */
export const REUSE_REACH = 0.5;

/**
 * The screen offset that moves `built` to `view`, or null when it must be
 * rebuilt: only a pan reuses, and only at the same scale and size, with the
 * same signature, within REUSE_REACH of the margin the build covered.
 */
export function canReuse(
  trigger: DrawTrigger,
  built: BuiltView | null,
  view: View,
  W: number,
  H: number,
  signature: string,
): [number, number] | null {
  if (trigger !== "pan" || !built) return null;
  if (built.scale !== view.scale || built.W !== W || built.H !== H) return null;
  if (built.signature !== signature) return null;
  const dx = (built.cx - view.cx) * view.scale;
  const dy = (built.cy - view.cy) * view.scale;
  const reuse = built.margin * REUSE_REACH;
  if (Math.abs(dx) >= W * reuse || Math.abs(dy) >= H * reuse) return null;
  return [dx, dy];
}

/**
 * Whether an interactive zoom step can preview by scaling the last build's
 * offscreen layer rather than re-projecting and re-stroking every feature.
 */
export function canPreviewZoom(
  built: BuiltView | null,
  view: View,
  W: number,
  H: number,
  signature: string,
): boolean {
  if (!built || built.W !== W || built.H !== H || W <= 0 || H <= 0) return false;
  if (built.signature !== signature) return false;
  const ratio = view.scale / built.scale;
  if (!(ratio >= 0.45 && ratio <= 2.2)) return false;
  const reach = built.margin > 0 ? Math.max(W, H) * 0.25 : 0;
  const padX = Math.min(reach, W * built.margin) * 0.9;
  const padY = Math.min(reach, H * built.margin) * 0.9;
  const invRatio = built.scale / view.scale;
  const cx = W / 2 + (view.cx - built.cx) * built.scale;
  const cy = H / 2 + (view.cy - built.cy) * built.scale;
  const halfW = (W / 2) * invRatio;
  const halfH = (H / 2) * invRatio;
  return (
    cx - halfW >= -padX + 1 &&
    cx + halfW <= W + padX - 1 &&
    cy - halfH >= -padY + 1 &&
    cy + halfH <= H + padY - 1
  );
}

/** Why `canReuse` refused (for `[atlas-perf]`): a trigger other than a pan,
 *  no build yet, a new scale or size, changed content, or a pan past the
 *  margin. Null when the build may be reused. */
export type RebuildReason = "trigger" | "first" | "scale" | "size" | "content" | "margin";

/** The reason a draw must rebuild, or null when `canReuse` would reuse it. */
export function rebuildReason(
  trigger: DrawTrigger,
  built: BuiltView | null,
  view: View,
  W: number,
  H: number,
  signature: string,
): RebuildReason | null {
  if (trigger !== "pan") return "trigger";
  if (!built) return "first";
  if (built.scale !== view.scale) return "scale";
  if (built.W !== W || built.H !== H) return "size";
  if (built.signature !== signature) return "content";
  return canReuse(trigger, built, view, W, H, signature) ? null : "margin";
}

/** What one draw does: move the last build by `offset`, or rebuild. */
export type DrawPlan =
  | { readonly kind: "reuse"; readonly offset: [number, number] }
  | {
      readonly kind: "rebuild";
      readonly reason: RebuildReason;
      /** The signature the rebuild draws: read again when a held answer was adopted. */
      readonly signature: string;
    };

/**
 * The engine's choice for one draw. A draw that may reuse the last build
 * never touches a held answer (the street source holds answers while the
 * shown one covers the screen); a draw that rebuilds anyway first lets the
 * held answer in (`adoptHeld`), then reads the signature again, so the
 * build records what it really draws and the next pan can reuse it.
 */
export function planDraw(
  trigger: DrawTrigger,
  built: BuiltView | null,
  view: View,
  W: number,
  H: number,
  signature: () => string,
  adoptHeld?: () => boolean,
): DrawPlan {
  const before = signature();
  const offset = canReuse(trigger, built, view, W, H, before);
  if (offset) return { kind: "reuse", offset };
  const reason = rebuildReason(trigger, built, view, W, H, before) ?? "trigger";
  return { kind: "rebuild", reason, signature: adoptHeld?.() ? signature() : before };
}

/** Two waiting draws folded into one: anything but a pan wins, since a pan
 *  may reuse the last build and the other trigger means something changed. */
export function mergeTriggers(waiting: DrawTrigger | null, next: DrawTrigger): DrawTrigger {
  if (!waiting) return next;
  if (next === "pan") return waiting;
  return waiting === "pan" ? next : waiting;
}

/** A draw the queue lets through: its trigger and when it was first asked. */
export interface QueuedDraw {
  readonly trigger: DrawTrigger;
  readonly askedAt: number;
}

export interface DrawQueue {
  /** A draw is wanted. Returns it when it may run now; otherwise it waits
   *  (folded into any draw already waiting) and null is returned. */
  ask(trigger: DrawTrigger, now: number): QueuedDraw | null;
  /** The engine posted a frame; returns its seq. */
  posted(): number;
  /** The worker answered with the frame it drew. Returns the waiting draw
   *  when there is now room for it. */
  painted(seq: number): QueuedDraw | null;
  /** Frames posted and not yet answered. */
  outstanding(): number;
  /** The seq of the last frame posted. */
  last(): number;
}

/** A queue that lets `limit` frames be in flight at once. */
export function createDrawQueue(limit: number): DrawQueue {
  let posted = 0;
  let drawn = 0;
  let waiting: QueuedDraw | null = null;
  return {
    ask(trigger, now) {
      if (posted - drawn < limit && !waiting) return { trigger, askedAt: now };
      waiting = {
        trigger: mergeTriggers(waiting?.trigger ?? null, trigger),
        askedAt: waiting?.askedAt ?? now,
      };
      if (posted - drawn < limit) {
        const next = waiting;
        waiting = null;
        return next;
      }
      return null;
    },
    posted: () => ++posted,
    painted(seq) {
      drawn = Math.min(posted, Math.max(drawn, seq));
      if (!waiting || posted - drawn >= limit) return null;
      const next = waiting;
      waiting = null;
      return next;
    },
    outstanding: () => posted - drawn,
    last: () => posted,
  };
}
