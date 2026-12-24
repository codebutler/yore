// What the computer's keyboards type (yore-native's src/linux/keyboard.rs):
// xkb's layouts, and how a held key repeats. For the desktop and the login
// screen: it changes at once, in the desktop and in every program that runs.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  ys_keyboard_configure: { args: ["buffer", "buffer_length", "buffer"], returns: "i32" },
  ys_keyboard_layout: { args: ["i32"], returns: "i32" },
  ys_keyboard_reader: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_keyboard_types: { args: ["buffer", "buffer_length", "u32"], returns: "i32" },
  ys_keyboard_place: { args: ["u32"], returns: "i32" },
  ys_keyboard_keymap: { args: ["buffer", "buffer_length"], returns: "i32" },
  ys_error: { args: [], returns: "cstring" },
} as const;

interface Calls {
  ys_keyboard_configure(json: Uint8Array, bytes: Uint8Array, letters: Uint8Array): number;
  ys_keyboard_layout(index: number): number;
  ys_keyboard_reader(symbols: Uint32Array, bytes: Uint32Array): number;
  ys_keyboard_types(held: Uint32Array, bytes: Uint32Array, evdev: number): number;
  ys_keyboard_place(symbol: number): number;
  ys_keyboard_keymap(text: Uint8Array, bytes: Uint8Array): number;
  ys_error(): unknown;
}

/** What a key types in the layout in use. */
export interface TypedKey {
  /** "" for a key that types nothing, or only with the next one. */
  readonly text: string;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
}

/** `evdev` 0: the layout has no key for it. Then `text` is the character it
 *  is, "" for one that is none. */
export interface KeyPlace {
  readonly evdev: number;
  readonly shift: boolean;
  readonly altGr: boolean;
  readonly text: string;
}

/** One of xkb's layouts by its names: `de`, `nodeadkeys` (no variant is ""). */
export interface XkbLayout {
  readonly layout: string;
  readonly variant: string;
}

export interface KeyboardSetup {
  /** At most four, which is what xkb has room for; with none it is the
   *  `XKB_DEFAULT_*` of the environment, or a US keyboard. */
  readonly layouts: readonly XkbLayout[];
  /** Which of them is used, from 0. */
  readonly active: number;
  readonly model: string;
  /** xkb's options with commas between them (`ctrl:nocaps`). */
  readonly options: string;
  /** Milliseconds before a held key repeats. */
  readonly delay: number;
  /** How often a second it does then; 0 for never. */
  readonly rate: number;
}

export interface LinuxKeyboard {
  /** Keys that are held, Caps Lock and Num Lock stay as they are. Throws,
   *  changing nothing, for a layout that there is not. Answers what each key
   *  types in the first layout that has an ASCII character for it
   *  (`publishLatinKeys`). */
  configure(setup: KeyboardSetup): string;
  /** The layout in use, from 0. A key may have changed it, where an option
   *  says so (`grp:alt_shift_toggle`). */
  layout(): number;
  /** Uses another of the layouts that are set. */
  choose(index: number): void;
  /** Has the keys that type these xkb symbols be a screen reader's own, or
   *  with none nobody's: pressed once they change nothing, and their events
   *  say that they are the reader's; pressed twice they are what they are. */
  giveReader(symbols: readonly number[]): void;
  /** What the key `evdev` (the kernel's number) types with `held` down before
   *  it, and which modifiers those are. */
  types(evdev: number, held: readonly number[]): TypedKey;
  /** Where the layout has an xkb symbol, and what has to be held for it. */
  place(symbol: number): KeyPlace;
  /** All the layouts that are set, as xkb's own text of them. */
  keymap(): string;
}

/** The keyboards of the display this program has open (`openLinuxDisplay`) and
 *  of the programs it serves (`startWaylandServer`): of either, or both. */
export function openLinuxKeyboard(library: string): LinuxKeyboard {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen(library, symbols).symbols;
  const checked = (value: number): number => {
    if (value < 0) throw new Error(`Keyboard: ${String(calls.ys_error())}`);
    return value;
  };
  return {
    configure({ layouts, active, model, options, delay, rate }) {
      const json = new TextEncoder().encode(
        JSON.stringify({
          layout: layouts.map((each) => each.layout).join(","),
          variant: layouts.map((each) => each.variant).join(","),
          active,
          model,
          options,
          delay,
          rate,
        }),
      );
      const letters = new Uint8Array(64);
      checked(calls.ys_keyboard_configure(json, json, letters));
      return new TextDecoder().decode(letters);
    },
    layout: () => checked(calls.ys_keyboard_layout(-1)),
    choose(index) {
      checked(calls.ys_keyboard_layout(index));
    },
    giveReader(given) {
      // An empty buffer has no address to pass, and 0 is no symbol.
      const symbols = Uint32Array.from([...given, 0]);
      checked(calls.ys_keyboard_reader(symbols, symbols));
    },
    types(evdev, held) {
      const keys = Uint32Array.from([...held, 0]);
      const said = checked(calls.ys_keyboard_types(keys, keys, evdev));
      const character = said & 0xffffff;
      const has = (bit: number) => (said & (1 << bit)) !== 0;
      return {
        text: character ? String.fromCodePoint(character) : "",
        shift: has(24),
        alt: has(25),
        ctrl: has(26),
        meta: has(27),
      };
    },
    place(symbol) {
      const said = checked(calls.ys_keyboard_place(symbol));
      if (said >= 1 << 30) {
        const character = said & 0x1fffff;
        const text = character >= 32 ? String.fromCodePoint(character) : "";
        return { evdev: 0, shift: false, altGr: false, text };
      }
      const level = said >> 16;
      return {
        evdev: said & 0xffff,
        shift: (level & 1) !== 0,
        altGr: (level & 2) !== 0,
        text: "",
      };
    },
    keymap() {
      const none = new Uint8Array(1);
      const text = new Uint8Array(checked(calls.ys_keyboard_keymap(none, none)));
      checked(calls.ys_keyboard_keymap(text, text));
      return new TextDecoder().decode(text);
    },
  };
}
