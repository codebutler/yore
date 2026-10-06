// What every Wren editor shows beyond the text: semantic colouring and the
// two kinds of inlay hint. One desktop-wide setting each (a Code submenu
// toggle in any Wren editor flips it in all of them, open ones included),
// kept in localStorage.
//
// The defaults are all on. Semantic colouring costs nothing to read.
// Parameter-name and type hints are the ones an editor usually ships off
// because they crowd the line; here the service already leaves out every
// hint the line says itself (./hints.ts: a same-named argument, a
// one-argument call, `Contact.new(…)`, a literal) and every one it is not
// sure of, so what is left is the information the text does not carry —
// what `true` means in `show(true, 3)`, what `Date.now()` returns.

import { signal, type Signal } from "../../std/signal.ts";
import type { TypingLevel } from "./types.ts";
import { readLocalStorage, writeLocalStorage } from "../../platform/storage.ts";

function flag(key: string): Signal<boolean> {
  let stored: string | null = null;
  try {
    stored = readLocalStorage(key);
  } catch {
    stored = null;
  }
  const s = signal(stored !== "0");
  return {
    get: () => s.get(),
    set(on: boolean) {
      s.set(on);
      try {
        writeLocalStorage(key, on ? "1" : "0");
      } catch {
        /* quota / private mode: the setting lasts this session */
      }
    },
  };
}

/** The desktop's type checking level (§ 5.3), for programs that do not
 *  carry their own (Scribe, Slide; a Wrench project has `typing`). */
function level(key: string): Signal<TypingLevel> {
  let stored: string | null = null;
  try {
    stored = readLocalStorage(key);
  } catch {
    stored = null;
  }
  const s = signal<TypingLevel>(stored === "strict" || stored === "off" ? stored : "standard");
  return {
    get: () => s.get(),
    set(value: TypingLevel) {
      s.set(value);
      try {
        writeLocalStorage(key, value);
      } catch {
        /* quota / private mode: the setting lasts this session */
      }
    },
  };
}

export interface WrenEditorPrefs {
  readonly semanticColors: Signal<boolean>;
  readonly parameterHints: Signal<boolean>;
  readonly typeHints: Signal<boolean>;
  readonly typing: Signal<TypingLevel>;
}

let prefs: WrenEditorPrefs | null = null;

/** The shared settings, read from storage on first use. */
export function wrenEditorPrefs(): WrenEditorPrefs {
  prefs ??= {
    semanticColors: flag("yore.wren.semanticColors"),
    parameterHints: flag("yore.wren.inlayParameterNames"),
    typeHints: flag("yore.wren.inlayTypes"),
    typing: level("yore.wren.typeChecking"),
  };
  return prefs;
}
