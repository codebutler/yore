// A value that stays with a piece of work: with what it awaits, the timers it
// sets and the callbacks it hands over, while other work goes on beside it.
import { AsyncLocalStorage } from "node:async_hooks";

export function createWorkContext<T extends object>() {
  const storage = new AsyncLocalStorage<T | null>();
  return {
    run: <R>(value: T | null, call: () => R): R => storage.run(value, call),
    current: (): T | null => storage.getStore() ?? null,
  };
}
