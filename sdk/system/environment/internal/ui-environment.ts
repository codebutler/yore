import type { UiEnvironment } from "../../../platform/ui-environment.ts";

// The shell owns one selected environment. Standalone program surfaces receive
// it explicitly; child widgets use their mounted owner's environment instead.
let selected: UiEnvironment | null = null;

export function desktopEnvironment(): UiEnvironment {
  if (!selected || selected.disposed) throw new Error("Desktop UI has not been initialized");
  return selected;
}

export function installDesktopEnvironment(environment: UiEnvironment): () => void {
  if (selected) throw new Error("Desktop UI is already initialized");
  if (environment.disposed) throw new Error("Cannot install a disposed UI environment");
  selected = environment;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === environment) selected = null;
  };
}
