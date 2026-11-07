import type { StorageHost } from "../../../platform/storage-host.ts";
import { themeAccent, themePreferences } from "../../../platform/theme-palette.ts";
import { ACCENT_KEY } from "./accent-prefs.ts";
import { COLOR_SCHEME_KEY, parseColorSchemeChoice } from "./color-scheme-prefs.ts";
import { TEXT_CARET_STYLE_KEY } from "./text-caret-prefs.ts";
import { parseTextCaretStyle } from "../../../platform/renderer/text-caret.ts";

export interface OsPreferences {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
}

/** Preference reads occur for every painted color. Only actual host/storage
 * notifications perform I/O; painting reads the current immutable snapshot. */
export function createAppearancePreferences(
  storage: Pick<StorageHost, "local" | "onLocalChange">,
  initial: OsPreferences,
) {
  const listeners = new Set<() => void>();
  let disposed = false;
  let osDark = initial.dark;
  let reducedMotion = initial.reducedMotion;
  const readAccent = () => themeAccent(storage.local.get(ACCENT_KEY));
  const readChoice = () => parseColorSchemeChoice(storage.local.get(COLOR_SCHEME_KEY));
  const readCaret = () => parseTextCaretStyle(storage.local.get(TEXT_CARET_STYLE_KEY));
  let accent = readAccent();
  let choice = readChoice();
  let textCaretStyle = readCaret();
  const snapshot = () => ({
    ...themePreferences(choice === "automatic" ? osDark : choice === "dark", reducedMotion, accent),
    accent,
    textCaretStyle,
  });
  let current = snapshot();
  const publish = () => {
    current = snapshot();
    // New subscriptions created by a callback begin with the next change.
    const callbacks = [...listeners];
    for (const callback of callbacks) {
      if (disposed) break;
      if (listeners.has(callback)) callback();
    }
  };
  const stop = storage.onLocalChange(({ key }) => {
    if (
      disposed ||
      (key !== null &&
        key !== ACCENT_KEY &&
        key !== COLOR_SCHEME_KEY &&
        key !== TEXT_CARET_STYLE_KEY)
    )
      return;
    const nextAccent = key === null || key === ACCENT_KEY ? readAccent() : accent;
    const nextChoice = key === null || key === COLOR_SCHEME_KEY ? readChoice() : choice;
    const nextCaret = key === null || key === TEXT_CARET_STYLE_KEY ? readCaret() : textCaretStyle;
    if (nextAccent === accent && nextChoice === choice && nextCaret === textCaretStyle) return;
    accent = nextAccent;
    choice = nextChoice;
    textCaretStyle = nextCaret;
    publish();
  });
  return {
    read() {
      if (disposed) throw new Error("Appearance preferences disposed");
      return current;
    },
    subscribe(callback: () => void) {
      if (disposed) throw new Error("Appearance preferences disposed");
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    updateOs(next: OsPreferences) {
      if (disposed) throw new Error("Appearance preferences disposed");
      if (next.dark === osDark && next.reducedMotion === reducedMotion) return;
      const schemeChanges = choice === "automatic" && next.dark !== osDark;
      const motionChanges = next.reducedMotion !== reducedMotion;
      osDark = next.dark;
      reducedMotion = next.reducedMotion;
      if (schemeChanges || motionChanges) publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}
