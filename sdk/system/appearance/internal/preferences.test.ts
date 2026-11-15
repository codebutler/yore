import { expect, test } from "bun:test";
import { createAppearancePreferences } from "./preferences.ts";
import { COLOR_SCHEME_KEY } from "./color-scheme-prefs.ts";
import { TEXT_CARET_STYLE_KEY } from "./text-caret-prefs.ts";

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
  expect(preferences.read().textCaretStyle).toBe("block");
  values.set(TEXT_CARET_STYLE_KEY, "underline");
  changed({ key: TEXT_CARET_STYLE_KEY, origin: "local" });
  expect(preferences.read().textCaretStyle).toBe("underline");
  const snapshot = preferences.read();
  changed({ key: TEXT_CARET_STYLE_KEY, origin: "local" });
  expect(preferences.read()).toBe(snapshot);
  values.set(TEXT_CARET_STYLE_KEY, "bar");
  changed({ key: TEXT_CARET_STYLE_KEY, origin: "local" });
  expect(preferences.read().textCaretStyle).toBe("bar");
  values.delete(TEXT_CARET_STYLE_KEY);
  changed({ key: TEXT_CARET_STYLE_KEY, origin: "local" });
  expect(preferences.read().textCaretStyle).toBe("block");
  preferences.dispose();
});
