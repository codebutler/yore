import type { Dispose } from "../widget-kernel.ts";
import type { Window, WindowSystem } from "./widgets/window.ts";

interface Entry {
  readonly system: WindowSystem;
}

const adapters = new WeakMap<Window, Entry>();

/** Explicit adapters for structural Window fixtures; real Windows keep their private facade. */
export function registeredWindowSystemAdapter(window: Window): WindowSystem | undefined {
  return adapters.get(window)?.system;
}

/** The caller owns the adapter until its final window-policy reads have completed. */
export function registerWindowSystemAdapter(window: Window, system: WindowSystem): Dispose {
  if (adapters.has(window)) throw new Error("Window system adapter is already registered");
  const entry: Entry = { system };
  adapters.set(window, entry);
  return () => {
    if (adapters.get(window) === entry) adapters.delete(window);
  };
}
