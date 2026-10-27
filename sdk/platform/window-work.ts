// Window-system decisions consumed by renderers. This module chooses no
// budget, streak, backoff or recovery policy.
import type { WidgetId } from "./renderer/types.ts";
const deferred = new Map<WidgetId, { value: boolean }>();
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
