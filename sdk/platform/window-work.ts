// Window-system decisions consumed by renderers. This module chooses no
// budget, streak, backoff or recovery policy.
import type { WidgetId } from "./renderer/types.ts";
const deferred = new Map<WidgetId, { value: boolean }>();
const presentationHolds = new Map<WidgetId, Map<object, number>>();
const presentationResumed = new Map<WidgetId, Set<() => void>>();
let applyingWorkerPatchFor: WidgetId | null = null;

/** Identify a synchronous renderer apply that came from a native app worker. */
export function withWorkerWindowPatch<T>(id: WidgetId, apply: () => T): T {
  const previous = applyingWorkerPatchFor;
  applyingWorkerPatchFor = id;
  try {
    return apply();
  } finally {
    applyingWorkerPatchFor = previous;
  }
}

export function workerWindowPatchSource(): WidgetId | null {
  return applyingWorkerPatchFor;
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
