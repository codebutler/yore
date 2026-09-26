// Concrete-pixel consumers track their selected environment; widget paint uses tokens.
import type { UiEnvironment } from "../platform/ui-environment.ts";
import { signal, type Signal } from "../std/signal.ts";

const schemes = new WeakMap<UiEnvironment, Signal<boolean>>();

export function prefersDark(environment: UiEnvironment): boolean {
  if (environment.disposed) throw new Error("UI environment is disposed");
  let dark = schemes.get(environment);
  if (!dark) {
    const value = signal(environment.services.preferences.read().colorScheme === "dark");
    const unsubscribe = environment.services.preferences.subscribe(() => {
      value.set(environment.services.preferences.read().colorScheme === "dark");
    });
    environment.own(() => {
      try {
        unsubscribe();
      } finally {
        schemes.delete(environment);
      }
    });
    schemes.set(environment, value);
    dark = value;
  }
  return dark.get();
}
