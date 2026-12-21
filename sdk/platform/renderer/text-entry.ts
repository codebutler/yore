// How a host's text input treats what is typed into the focused editor: a
// closed value every host reads the same way. A touch keyboard autocorrects
// and capitalizes prose; in code, a command line or a password it must not,
// or `ls` arrives as `Lses`. Shared code decides it from what is focused
// (`textEntryForControl`, and the verbatim editors below); a host only
// realizes it — the DOM as `autocorrect`/`autocapitalize`/`spellcheck`
// attributes, a native host as its OS keyboard's options (SDL's text input
// properties).

import type { ControlState } from "./types.ts";

/** What capitalization a keyboard applies as you type. */
export type TextEntryCapitalization = "none" | "sentences" | "words" | "characters";

/** How a host's text input treats what is typed. */
export interface TextEntryTraits {
  /** Whether the keyboard may replace words it thinks are misspelled. */
  readonly autocorrect: boolean;
  /** What the keyboard capitalizes on its own. */
  readonly autocapitalize: TextEntryCapitalization;
  /** Whether misspellings are marked. */
  readonly spellcheck: boolean;
  /** A secret: the keyboard neither learns nor shows it. */
  readonly secure: boolean;
}

/** Prose: what a keyboard does when nothing says otherwise. */
export const PROSE_TEXT_ENTRY: TextEntryTraits = Object.freeze({
  autocorrect: true,
  autocapitalize: "sentences",
  spellcheck: true,
  secure: false,
});

/** Typed exactly as keyed: code, a terminal, a command line. */
export const VERBATIM_TEXT_ENTRY: TextEntryTraits = Object.freeze({
  autocorrect: false,
  autocapitalize: "none",
  spellcheck: false,
  secure: false,
});

/** A password field: verbatim, and a secret. */
export const SECRET_TEXT_ENTRY: TextEntryTraits = Object.freeze({
  ...VERBATIM_TEXT_ENTRY,
  secure: true,
});

/** A text field's or text area's traits, from its declared control state. A
 *  password field is a secret whatever else it declares; otherwise each
 *  trait it leaves out is prose's. */
export function textEntryForControl(control: ControlState): TextEntryTraits {
  if (control.inputType === "password") return SECRET_TEXT_ENTRY;
  return {
    autocorrect: control.autocorrect ?? PROSE_TEXT_ENTRY.autocorrect,
    autocapitalize: control.autocapitalize ?? PROSE_TEXT_ENTRY.autocapitalize,
    spellcheck: control.spellcheck ?? PROSE_TEXT_ENTRY.spellcheck,
    secure: false,
  };
}

/** The traits packed into the native text-input call's `enabled` word
 *  (`ys_host_text_input` in `native/skia/abi.h`): bit 0 enabled, bit 1
 *  autocorrect off, bits 2–3 capitalization (0 sentences, 1 none, 2 words,
 *  3 characters), bit 4 secure. Prose packs to plain 1, the word a host
 *  without traits always sent. Spellcheck has no native counterpart. */
export function packTextEntry(traits: TextEntryTraits): number {
  const capitalization = { sentences: 0, none: 1, words: 2, characters: 3 }[traits.autocapitalize];
  return 1 | (traits.autocorrect ? 0 : 2) | (capitalization << 2) | (traits.secure ? 16 : 0);
}
