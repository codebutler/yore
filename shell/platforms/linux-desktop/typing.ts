// The keyboards as the user set them: their layouts and repeat, one layout
// for another with Ctrl+Alt+Space, and what is in use, said for Settings and
// the tray.
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import type { LinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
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
  dispose(): void;
}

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
  const say = () => {
    publishKeyboard({
      layouts: layouts.map((id) => ({
        ...id,
        name:
          names.find((each) => same(each, id))?.name ??
          [id.layout, id.variant].filter(Boolean).join(" "),
      })),
      active,
    });
  };
  const configure = (wanted: readonly KeyboardLayoutId[]) => {
    const { delay, rate } = keyboardSettings();
    const last = activeLayout();
    const at = Math.max(0, last ? wanted.findIndex((each) => same(each, last)) : 0);
    keyboard.configure({
      layouts: wanted,
      active: at,
      model: own.model,
      options: own.options,
      delay,
      rate,
    });
    layouts = wanted;
    active = at;
    say();
  };
  let applied = "";
  const apply = () => {
    const settings = keyboardSettings();
    // It is heard of at a change of any setting.
    const wanted = JSON.stringify(settings);
    if (wanted === applied) return;
    applied = wanted;
    const chosen = settings.layouts;
    try {
      configure(chosen.length ? chosen : own.layouts);
    } catch (error) {
      // One that is no longer there: whoever chose it can still type.
      console.error("[linux-desktop] the keyboard is not as it was chosen:", String(error));
      if (chosen.length)
        try {
          configure(own.layouts);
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
  return {
    key(key) {
      if (key.code !== "Space" || !key.ctrl || !key.alt || key.meta || key.shift) return false;
      if (layouts.length < 2) return false;
      if (key.kind === "down" && !key.repeat) switchTo((active + 1) % layouts.length);
      return true;
    },
    look() {
      if (layouts.length > 1) switchTo(keyboard.layout());
    },
    dispose() {
      disposed = true;
      for (const release of releases) release();
      publishKeyboard(null);
    },
  };
}
