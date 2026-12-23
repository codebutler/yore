// The login screen without a look: what a view shows and does. Beside the
// login itself (login.ts) it holds what there is to choose, remembers what was
// chosen, and tells its script (scripts/native/linux/session/yore-greeter) how
// it goes, by files in the folder it was given.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Greetd } from "../../../sdk/platform/native/linux/greetd.ts";
import type { ComputerAction } from "../../../sdk/platform/session.ts";
import type { ReadSignal } from "../../../sdk/std/signal.ts";
import { sessionStart, YORE, type LoginDesktop } from "./desktops.ts";
import type { KeyboardLayout } from "../../../sdk/platform/native/linux/keyboard-layouts.ts";
import { createLogin, type Login } from "./login.ts";
import type { LoginUser } from "./users.ts";

export type KeyboardChoice = Pick<KeyboardLayout, "layout" | "variant">;

/** How it ends: the session starts, the screen starts again with another
 *  keyboard, the user wants to log in in text, or it cannot go on. */
export type GreeterEnd = "started" | "again" | "text" | "fault";

export interface GreeterChoices {
  /** Null until they are read; none where they cannot be listed. */
  readonly users: readonly LoginUser[] | null;
  readonly desktops: readonly LoginDesktop[];
  readonly layouts: readonly KeyboardLayout[];
  /** What the computer can do and may from here. */
  readonly actions: readonly ComputerAction[];
}

export interface Greeter {
  readonly login: Login;
  readonly choices: ReadSignal<GreeterChoices>;
  /** Who logged in last, or was typing when the keyboard changed. */
  readonly lastUser: string | null;
  /** The keyboard in use. */
  readonly keyboard: KeyboardChoice;
  readonly capsLock: ReadSignal<boolean>;
  /** The desktop `user` gets: the one they had last. */
  desktopOf(user: string): LoginDesktop;
  setDesktop(user: string, desktop: string): void;
  /** Starts this screen again with another keyboard. */
  setKeyboard(keyboard: KeyboardChoice): void;
  act(action: ComputerAction): Promise<void>;
  /** Leaves for the login in text. */
  leaveForText(): void;
}

interface Remembered {
  readonly user: string | null;
  /** Desktops by user. */
  readonly desktops: Readonly<Record<string, string>>;
}

export function parseRemembered(text: string): Remembered {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    read = null;
  }
  const kept = (typeof read === "object" && read !== null ? read : {}) as Record<string, unknown>;
  const { user, desktops } = kept;
  return {
    user: typeof user === "string" ? user : null,
    desktops: Object.fromEntries(
      Object.entries(typeof desktops === "object" && desktops !== null ? desktops : {}).filter(
        (each): each is [string, string] => typeof each[1] === "string",
      ),
    ),
  };
}

/** Whether xkb's names are only names: the script takes no others. */
export const isKeyboard = ({ layout, variant }: KeyboardChoice): boolean =>
  /^[\w,-]+$/.test(layout) && /^[\w,-]*$/.test(variant);

export function createGreeter(options: {
  readonly greetd: Greetd;
  /** The script's folder. */
  readonly run: string;
  /** What is remembered; it may be lost. */
  readonly memory: string;
  readonly choices: ReadSignal<GreeterChoices>;
  readonly keyboard: KeyboardChoice & { readonly model?: string; readonly options?: string };
  readonly capsLock: ReadSignal<boolean>;
  readonly act: (action: ComputerAction) => Promise<void>;
  readonly end: (how: GreeterEnd) => void;
}): Greeter {
  const { choices, run, memory } = options;
  let remembered: Remembered;
  try {
    remembered = parseRemembered(readFileSync(memory, "utf8"));
  } catch {
    remembered = { user: null, desktops: {} };
  }
  const remember = (next: Partial<Remembered>) => {
    remembered = { ...remembered, ...next };
    try {
      mkdirSync(dirname(memory), { recursive: true });
      writeFileSync(`${memory}.new`, JSON.stringify(remembered));
      renameSync(`${memory}.new`, memory);
    } catch (error) {
      console.warn("[login] what was chosen is not remembered:", String(error));
    }
  };
  /** The keyboard chosen here, if any: a session takes it over. */
  const chosen = () => {
    try {
      const [layout = "", variant = ""] = readFileSync(join(run, "keyboard"), "utf8").split("\n");
      return isKeyboard({ layout, variant }) ? { ...options.keyboard, layout, variant } : null;
    } catch {
      return null;
    }
  };
  /** One of the computer's people. Another name is only remembered once let in:
   *  it may be a password typed in the wrong field. */
  const isKnown = (user: string) =>
    choices.get().users?.some((each) => each.name === user) ?? false;
  /** Who was chosen before the keyboard was; for this start only. */
  const handedOn = () => {
    const file = join(run, "user");
    try {
      const user = readFileSync(file, "utf8");
      rmSync(file);
      return user;
    } catch {
      return null;
    }
  };
  /** The desktops chosen here, by user. */
  const picked = new Map<string, string>();
  let ended = false;
  const end = (how: GreeterEnd) => {
    if (ended) return;
    ended = true;
    options.end(how);
  };
  const desktopOf = (user: string) => {
    const { desktops } = choices.get();
    // One may be chosen before the name is typed.
    const wanted = picked.get(user) ?? picked.get("") ?? remembered.desktops[user];
    return (
      desktops.find((each) => each.id === wanted) ??
      desktops.find((each) => each.id === YORE.id) ??
      YORE
    );
  };
  const login = createLogin({
    greetd: options.greetd,
    session: (user) => sessionStart(desktopOf(user), chosen()),
    started(user) {
      // Before anything else: the script lets the session begin by it.
      try {
        writeFileSync(join(run, "started"), "");
      } finally {
        const desktop = picked.get(user);
        remember({
          user,
          ...(desktop ? { desktops: { ...remembered.desktops, [user]: desktop } } : {}),
        });
        end("started");
      }
    },
    broken(error) {
      console.error("[login] nobody can be logged in from here:", error);
      end("fault");
    },
  });
  return {
    login,
    choices,
    lastUser: handedOn() ?? remembered.user,
    keyboard: options.keyboard,
    capsLock: options.capsLock,
    desktopOf,
    setDesktop(user, desktop) {
      picked.set(user, desktop);
      if (isKnown(user)) remember({ desktops: { ...remembered.desktops, [user]: desktop } });
    },
    setKeyboard(keyboard) {
      const { layouts } = choices.get();
      const isListed = layouts.some(
        (each) => each.layout === keyboard.layout && each.variant === keyboard.variant,
      );
      if (!isKeyboard(keyboard) || !isListed)
        throw new Error(`This is no keyboard layout: ${keyboard.layout}`);
      writeFileSync(join(run, "keyboard"), `${keyboard.layout}\n${keyboard.variant}\n`);
      const { user } = login.state.get();
      if (user !== null && isKnown(user)) writeFileSync(join(run, "user"), user);
      end("again");
    },
    act: (action) => options.act(action),
    leaveForText() {
      end("text");
    },
  };
}
