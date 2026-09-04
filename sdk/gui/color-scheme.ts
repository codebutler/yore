// Reactive color-scheme capability for GUI code that must choose concrete
// pixels (canvas scenes, vendor surfaces). Ordinary widget paint should use
// theme tokens instead. Browser observation stays in sdk/platform/preferences.ts.

import { onColorSchemeChange, prefersDarkMode } from "../platform/preferences.ts";
import { signal, type Signal } from "./reactive.ts";

let dark: Signal<boolean> | null = null;

export function prefersDark(): boolean {
  if (!dark) {
    dark = signal(prefersDarkMode());
    onColorSchemeChange(() => dark?.set(prefersDarkMode()));
  }
  return dark.get();
}
