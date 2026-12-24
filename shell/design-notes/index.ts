// The key that starts a design note from anywhere, over an open menu or dialog
// too. It does nothing until the Design Notes app was opened once on this
// computer, and the mode itself loads on the first press.
//
// The chord is Ctrl+Alt+Shift+Enter (⌃⌥⇧↩). Yore binds no chord with those
// three modifiers but the ⌃⌥⇧ arrows and W (window tiling and Close), and
// neither do Chrome, Safari, macOS, GNOME or KDE by default, as far as known;
// Firefox does only in its address bar, where a page hears no keys. Enter and
// not a letter: Ctrl+Alt is AltGr on many keyboards, where a letter with it
// types a character, and a shifted one another.

import type { KeyInput } from "../../sdk/platform/keyboard.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { designNotesEnabled, onTakeDesignNotes } from "../../sdk/system/design-notes.ts";

export function isDesignNoteChord(
  key: Pick<KeyInput, "code" | "ctrl" | "alt" | "shift" | "meta">,
): boolean {
  return key.code === "Enter" && key.ctrl && key.alt && key.shift && !key.meta;
}

const loadMode = () => import("./mode.ts");

export function initDesignNotes(): () => void {
  let mode: ReturnType<typeof loadMode> | null = null;
  let live = true;
  const start = (): void => {
    if (!designNotesEnabled()) return;
    mode ??= loadMode();
    mode
      .then((loaded) => {
        if (live) loaded.startDesignNotes();
      })
      .catch((error: unknown) => {
        mode = null;
        console.error("[design-notes] could not start", error);
      });
  };
  const releases = [onTakeDesignNotes(start)];
  try {
    releases.push(
      desktopEnvironment().services.keyboard.push(
        "design-note-key",
        (key) => {
          if (key.kind !== "down" || !isDesignNoteChord(key) || !designNotesEnabled()) return false;
          if (!key.repeat) start();
          return true;
        },
        { tier: "first" },
      ),
    );
  } catch (error) {
    // Without its key the desktop still starts, and the app still takes notes.
    console.error("[design-notes] no key", error);
  }
  return () => {
    live = false;
    for (const release of releases) release();
    void mode?.then(
      (loaded) => {
        loaded.stopDesignNotes();
      },
      () => {},
    );
  };
}
