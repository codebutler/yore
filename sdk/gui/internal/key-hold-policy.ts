import type { Command } from "../commands.ts";
import type { KeyInput } from "../../platform/keyboard.ts";
import { availableShortcuts, chordMatches, parseChord, type ChordSample } from "../shortcuts.ts";

export interface KeySample {
  readonly kind: KeyInput["kind"];
  readonly key: string;
  readonly code: string;
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** What the focused control does with a key on its own, before the
 *  window-level defaults: "replay" — something its keyDefault can re-apply
 *  after a handler (a TextBox typing a character, a Button's Space);
 *  "native" — something only the browser control can do (moving the caret,
 *  a list's arrows, the clipboard chords), so the key is never held; "none"
 *  — nothing. */
export type ControlKeyDefault = "replay" | "native" | "none";

/** Keys that move the focus or the caret: the control (or the desktop) does
 *  them natively and nothing can re-apply them, so they are never held. */
const NAVIGATION = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** A key the window gives a meaning at the window level: a menu
 *  shortcut (a Ctrl/⌘ chord, an F-key), an access key (Alt+letter), the
 *  Default button (Enter) or the Cancel button (Escape). */
export function windowKey(sample: KeySample): boolean {
  if (sample.ctrl || sample.meta) return true;
  if (sample.alt && /^(?:Key[A-Z]|Digit[0-9])$/.test(sample.code)) return true;
  if (sample.key === "Enter" || sample.key === "Escape") return true;
  return /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(sample.key);
}

/** A key a control with no keyDefault of its own leaves alone: its native
 *  typing (a list's type-ahead, a Space that ticks) is not replayable. */
export function genericKeyDefault(sample: KeySample): ControlKeyDefault {
  if (NAVIGATION.has(sample.key)) return "native";
  if (sample.ctrl || sample.meta || sample.alt) return "none";
  if (sample.key === "Enter" || sample.key === "Escape") return "none";
  return "native";
}

/** Whether a KeyDown can be held while its handlers answer. Only defaults
 *  that the toolkit can replay are held; native defaults pass through.
 *  `controlListens` and `formListens` identify widget and window deferrals. */
export function holdKey(
  sample: KeySample,
  control: ControlKeyDefault | null,
  controlListens: boolean,
  formListens: boolean,
): boolean {
  if (sample.kind !== "down" || sample.composing) return false;
  if (NAVIGATION.has(sample.key) || control === "native") return false;
  if (control === "replay") return controlListens;
  return windowKey(sample) && (controlListens || formListens);
}

/** A live command chord is replayable through the window after KeyDown, even
 *  when the key is normally native to a control or is a navigation key. */
export function holdForCommandKey(
  sample: KeySample,
  control: ControlKeyDefault | null,
  controlListens: boolean,
  formListens: boolean,
  commandChord: boolean,
): boolean {
  return (
    holdKey(sample, control, controlListens, formListens) ||
    (sample.kind === "down" && !sample.composing && (controlListens || formListens) && commandChord)
  );
}

/** A live command chord, including shortcuts assigned after construction. */
export function matchesLiveCommandKey(commands: readonly Command[], sample: ChordSample): boolean {
  return commands.some(
    (command) =>
      command.isEnabled() &&
      availableShortcuts(command.getShortcuts()).some((chord) =>
        chordMatches(parseChord(chord), sample),
      ),
  );
}
