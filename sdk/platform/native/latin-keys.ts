// What a key is called in a shortcut when its layout has no Latin letter for
// it: Ctrl with the key that types "с" in Russian is Ctrl+C, as GTK and Qt have
// it. The first of the user's layouts that has a letter there says which; the
// Linux desktop writes them down, for its own keys and those of every program.
// Where nobody did, it is the letter of a US keyboard.
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from "../storage.ts";
import { systemPreference } from "../system-preferences.ts";

const LETTERS = systemPreference("yore.keyboard.letters");

/** Says what each key types in the first layout that has an ASCII character
 *  for it: one character by scancode, a space for none. */
export function publishLatinKeys(letters: string | null): void {
  if (readLocalStorage(LETTERS) === letters) return;
  if (letters === null) removeLocalStorage(LETTERS);
  else writeLocalStorage(LETTERS, letters);
}

const US: Readonly<Record<string, string>> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

const LETTER_OF_ANOTHER_SCRIPT = /^(?!\p{Script=Latin})[\p{L}\p{M}]$/u;

/** `key`, or the Latin one a shortcut means by it. */
export function latinKey(key: string, scancode: number, code: string): string {
  if (!LETTER_OF_ANOTHER_SCRIPT.test(key)) return key;
  const own = readLocalStorage(LETTERS)?.[scancode]?.trim();
  const latin = own || (US[code] ?? /^(?:Key|Digit)(.)$/.exec(code)?.[1]?.toLowerCase());
  if (!latin) return key;
  return key === key.toLowerCase() ? latin : latin.toUpperCase();
}
