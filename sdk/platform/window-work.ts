// Window-system decisions consumed by renderers. This module chooses no
// budget, streak, backoff or recovery policy.
import type { WidgetId } from "./renderer/types.ts";
const deferred = new Map<WidgetId, { value: boolean }>();
const presentationHolds = new Map<WidgetId, Map<object, number>>();
const presentationResumed = new Map<WidgetId, Set<() => void>>();
const frameEndPatchDrains = new Map<WidgetId, { drain: () => boolean; pending: () => boolean }>();
const framePatchCapable = new Set<WidgetId>();
/** A mounted Skia root can accept a worker patch during composition. */
export function setFramePatchDrainCapable(id: WidgetId, capable: boolean): void {
  if (capable) framePatchCapable.add(id);
  else framePatchCapable.delete(id);
}
export function canDrainHeldWindowPatch(id: WidgetId): boolean {
  return framePatchCapable.has(id);
}
export function windowWorkDeferred(id: WidgetId): boolean {
  return deferred.get(id)?.value ?? false;
}
export function ownWindowWork(id: WidgetId): { set(value: boolean): void; dispose(): void } {
  if (deferred.has(id)) throw new Error("Window work already has an owner");
  const record = { value: false };
  deferred.set(id, record);
  return {
    set: (value) => {
      if (deferred.get(id) === record) record.value = value;
    },
    dispose: () => {
      if (deferred.get(id) === record) deferred.delete(id);
    },
  };
}

/** A short-lived input round may reuse a window's last complete picture.
 * Policy and timeout belong to the owner; renderers only read this state. */
export function windowPresentationHeld(id: WidgetId, now = performance.now()): boolean {
  for (const expiresAt of presentationHolds.get(id)?.values() ?? [])
    if (now < expiresAt) return true;
  return false;
}

export function holdWindowPresentation(id: WidgetId, expiresAt: number): () => void {
  let holds = presentationHolds.get(id);
  if (!holds) presentationHolds.set(id, (holds = new Map()));
  const token = {};
  holds.set(token, expiresAt);
  return () => {
    if (!holds.delete(token)) return;
    if (holds.size) return;
    if (presentationHolds.get(id) === holds) presentationHolds.delete(id);
    for (const notify of presentationResumed.get(id) ?? []) notify();
  };
}

/** A renderer asks for one new frame when the final hold ends, including a
 * timeout with no worker patch to invalidate its picture. */
export function onWindowPresentationResumed(id: WidgetId, notify: () => void): () => void {
  let listeners = presentationResumed.get(id);
  if (!listeners) presentationResumed.set(id, (listeners = new Set()));
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size && presentationResumed.get(id) === listeners)
      presentationResumed.delete(id);
  };
}

/** The worker owner can supply one synchronous, ordered patch read for a
 * held window. Renderers call it before presenting, never while hit testing. */
export function ownFrameEndPatchDrain(
  id: WidgetId,
  drain: () => boolean,
  pending: () => boolean = () => false,
): () => void {
  if (frameEndPatchDrains.has(id)) throw new Error("Window patch drain already has an owner");
  const owner = { drain, pending };
  frameEndPatchDrains.set(id, owner);
  return () => {
    if (frameEndPatchDrains.get(id) === owner) frameEndPatchDrains.delete(id);
  };
}

export function drainHeldWindowPatch(id: WidgetId): boolean {
  return windowPresentationHeld(id) && (frameEndPatchDrains.get(id)?.drain() ?? false);
}

/** Read an in-order worker patch at frame end even if its short hold expired. */
export function drainWindowFramePatch(id: WidgetId): boolean {
  return frameEndPatchDrains.get(id)?.drain() ?? false;
}

/** Non-consuming peek; only an in-order bundle for this window counts. */
export function windowFramePatchPending(id: WidgetId): boolean {
  return frameEndPatchDrains.get(id)?.pending() ?? false;
}
