// The keyboards as the user set them: their layouts and repeat, one layout
// for another with Ctrl+Alt+Space, and what is in use, said for Settings, the
// tray and the lock screen. While the screen is locked the login's are always
// among them, and one that has Latin letters: a password may be made of them.
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import type { LinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
import { publishLatinKeys } from "../../../sdk/platform/native/latin-keys.ts";
import type { KeyboardLayout } from "../../../sdk/platform/input-devices.ts";
import {
  activeLayout,
  keyboardSettings,
  MOST_LAYOUTS,
  onActiveLayoutChange,
  onKeyboardSettingsChange,
  publishKeyboard,
  useLayout,
  type KeyboardLayoutId,
} from "../../../sdk/system/input.ts";

/** What the session was started with. */
export interface OwnKeyboard {
  readonly layouts: readonly KeyboardLayoutId[];
  readonly model: string;
  readonly options: string;
}

/** The computer's own keyboard, as the login gave it (`XKB_DEFAULT_*`). */
export function ownKeyboard(
  environment: Readonly<Record<string, string | undefined>>,
): OwnKeyboard {
  const read = (name: string) => environment[`XKB_DEFAULT_${name}`] ?? "";
  const variants = read("VARIANT").split(",");
  const layouts = read("LAYOUT")
    .split(",")
    .map((layout, index) => ({ layout: layout.trim(), variant: variants[index]?.trim() ?? "" }))
    .filter(({ layout }) => layout)
    .slice(0, MOST_LAYOUTS);
  return {
    layouts: layouts.length ? layouts : [{ layout: "us", variant: "" }],
    model: read("MODEL"),
    options: read("OPTIONS"),
  };
}

const same = (a: KeyboardLayoutId, b: KeyboardLayoutId) =>
  a.layout === b.layout && a.variant === b.variant;

export interface Typing {
  /** One of the desktop's own keys: whether it was the one that switches. */
  key(key: KeyInput): boolean;
  /** After any key: one may have switched the layout itself (xkb's
   *  `grp:alt_shift_toggle`). */
  look(): void;
  /** The layout in use, by name, where there are several; null for one. */
  inUse(): string | null;
  /** Uses the next one. */
  next(): void;
  /** The screen is locked, or no more. */
  lockChanged(locked: boolean): void;
  dispose(): void;
}

const US: KeyboardLayoutId = { layout: "us", variant: "" };

export function followKeyboard(options: {
  readonly keyboard: LinuxKeyboard;
  readonly own: OwnKeyboard;
  /** The names of all layouts, once they are read. */
  readonly names: Promise<readonly KeyboardLayout[]>;
}): Typing {
  const { keyboard, own } = options;
  let names: readonly KeyboardLayout[] = [];
  let layouts: readonly KeyboardLayoutId[] = own.layouts;
  let active = 0;
  let disposed = false;
  const nameOf = (id: KeyboardLayoutId) =>
    names.find((each) => same(each, id))?.name ?? [id.layout, id.variant].filter(Boolean).join(" ");
  const say = () => {
    publishKeyboard({ layouts: layouts.map((id) => ({ ...id, name: nameOf(id) })), active });
  };
  let locked = false;
  /** Uses them; whether one of them has Latin letters. */
  const configure = (wanted: readonly KeyboardLayoutId[]): boolean => {
    const { delay, rate } = keyboardSettings();
    const last = activeLayout();
    const at = Math.max(0, last ? wanted.findIndex((each) => same(each, last)) : 0);
    const letters = keyboard.configure({
      layouts: wanted,
      active: at,
      model: own.model,
      options: own.options,
      delay,
      rate,
    });
    publishLatinKeys(letters);
    layouts = wanted;
    active = at;
    say();
    return /[a-z]/.test(letters);
  };
  const use = (wanted: readonly KeyboardLayoutId[]) => {
    if (!locked) {
      configure(wanted);
      return;
    }
    // The password was typed at the login, by its keyboard.
    const login = own.layouts
      .filter((each) => !wanted.some((one) => same(one, each)))
      .slice(0, MOST_LAYOUTS - 1);
    const all = [...wanted.slice(0, MOST_LAYOUTS - login.length), ...login];
    const refused: unknown[] = [];
    const withUs = (some: readonly KeyboardLayoutId[]) => [...some.slice(0, MOST_LAYOUTS - 1), US];
    // The last two are for a list xkb refuses one of.
    for (const some of [all, withUs(all), withUs(wanted), withUs(login)])
      try {
        if (configure(some)) return;
      } catch (error) {
        refused.push(error);
      }
    if (refused.length) throw refused[0];
  };
  let applied = "";
  const apply = () => {
    const settings = keyboardSettings();
    // It is heard of at a change of any setting.
    const wanted = JSON.stringify([settings, locked]);
    if (wanted === applied) return;
    applied = wanted;
    const chosen = settings.layouts;
    try {
      use(chosen.length ? chosen : own.layouts);
    } catch (error) {
      // One that is no longer there: whoever chose it can still type.
      console.error("[linux-desktop] the keyboard is not as it was chosen:", String(error));
      if (chosen.length)
        try {
          use(own.layouts);
        } catch (alas) {
          console.error("[linux-desktop] nor as the computer has it:", String(alas));
        }
    }
  };
  const take = (index: number) => {
    if (index === active || !layouts[index]) return;
    keyboard.choose(index);
    active = index;
    say();
  };
  apply();
  const releases = [
    onKeyboardSettingsChange(apply),
    onActiveLayoutChange(() => {
      const wanted = activeLayout();
      if (wanted) take(layouts.findIndex((each) => same(each, wanted)));
    }),
  ];
  options.names.then(
    (all) => {
      names = all;
      if (!disposed) say();
    },
    (error: unknown) => {
      console.warn("[linux-desktop] the layouts have no names:", String(error));
    },
  );
  const switchTo = (index: number) => {
    const wanted = layouts[index];
    if (!wanted || index === active) return;
    // The other keyboard, programs' or the desktop's, may not have heard it.
    take(index);
    useLayout(wanted);
  };
  const next = () => {
    switchTo((active + 1) % layouts.length);
  };
  return {
    key(key) {
      if (key.code !== "Space" || !key.ctrl || !key.alt || key.meta || key.shift) return false;
      if (layouts.length < 2) return false;
      if (key.kind === "down" && !key.repeat) next();
      return true;
    },
    look() {
      if (layouts.length > 1) switchTo(keyboard.layout());
    },
    inUse() {
      const [now] = layouts.slice(active);
      return layouts.length > 1 && now ? nameOf(now) : null;
    },
    next,
    lockChanged(now) {
      locked = now;
      apply();
    },
    dispose() {
      disposed = true;
      for (const release of releases) release();
      publishKeyboard(null);
      publishLatinKeys(null);
    },
  };
}
