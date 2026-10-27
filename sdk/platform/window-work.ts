// Window-system decisions consumed by renderers. This module chooses no
// budget, streak, backoff or recovery policy.
import type { WidgetId } from "./renderer/types.ts";
const deferred = new Map<WidgetId, { value: boolean }>();
const presentationHolds = new Map<WidgetId, Set<object>>();
const presentationResumed = new Map<WidgetId, Set<() => void>>();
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
export function windowPresentationHeld(id: WidgetId): boolean {
  return (presentationHolds.get(id)?.size ?? 0) > 0;
}

export function holdWindowPresentation(id: WidgetId): () => void {
  let holds = presentationHolds.get(id);
  if (!holds) presentationHolds.set(id, (holds = new Set()));
  const token = {};
  holds.add(token);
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
