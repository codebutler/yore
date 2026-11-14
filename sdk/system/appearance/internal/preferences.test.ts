import { expect, test } from "bun:test";
import { createAppearancePreferences } from "./preferences.ts";
import { COLOR_SCHEME_KEY } from "./color-scheme-prefs.ts";

test("color scheme follows the OS until a choice overrides it, then resumes following", () => {
  const values = new Map<string, string>();
  let changed: (change: { key: string; origin: "local" }) => void = () => {};
  const preferences = createAppearancePreferences(
    {
      local: {
        get: (key) => values.get(key) ?? null,
        set: (key, value) => void values.set(key, value),
        delete: (key) => void values.delete(key),
        clear: () => {
          values.clear();
        },
        entries: () => [...values],
      },
      onLocalChange: (listener) => {
        changed = listener;
        return () => {};
      },
    },
    { dark: false, reducedMotion: false },
  );
  const schemes: string[] = [];
  preferences.subscribe(() => schemes.push(preferences.read().colorScheme));

  expect(preferences.read().colorScheme).toBe("light");
  preferences.updateOs({ dark: true, reducedMotion: false });
  preferences.updateOs({ dark: false, reducedMotion: false });
  values.set(COLOR_SCHEME_KEY, "dark");
  changed({ key: COLOR_SCHEME_KEY, origin: "local" });
  preferences.updateOs({ dark: true, reducedMotion: false });
  preferences.updateOs({ dark: false, reducedMotion: false });
  expect(preferences.read().colorScheme).toBe("dark");
  values.set(COLOR_SCHEME_KEY, "light");
  changed({ key: COLOR_SCHEME_KEY, origin: "local" });
  expect(preferences.read().colorScheme).toBe("light");
  values.set(COLOR_SCHEME_KEY, "automatic");
  changed({ key: COLOR_SCHEME_KEY, origin: "local" });
  expect(preferences.read().colorScheme).toBe("light");
  preferences.updateOs({ dark: true, reducedMotion: false });
  expect(preferences.read().colorScheme).toBe("dark");
  expect(schemes).toEqual(["dark", "light", "dark", "light", "light", "dark"]);
  preferences.dispose();
});
