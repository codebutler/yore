// The login screen without a look: what a view shows and does. Beside the
// login itself (login.ts) it holds what there is to choose, remembers what was
// chosen, and tells its script (scripts/native/linux/session/yore-greeter) how
// it goes, by files in the folder it was given.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Greetd } from "../../../sdk/platform/native/linux/greetd.ts";
import type { ComputerAction } from "../../../sdk/platform/session.ts";
import { signal, type ReadSignal } from "../../../sdk/std/signal.ts";
import { sessionStart, YORE, type LoginDesktop } from "./desktops.ts";
import type { KeyboardLayout } from "../../../sdk/platform/input-devices.ts";
import { createLogin, type Login } from "./login.ts";
import type { LoginUser } from "../../../sdk/platform/native/linux/passwd.ts";

export type KeyboardChoice = Pick<KeyboardLayout, "layout" | "variant">;

/** How it ends: the session starts, the user wants to log in in text, or it
 *  cannot go on. */
export type GreeterEnd = "started" | "text" | "fault";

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
  /** Who logged in last. */
  readonly lastUser: string | null;
  /** The keyboard in use. */
  readonly keyboard: ReadSignal<KeyboardChoice>;
  readonly capsLock: ReadSignal<boolean>;
  /** The desktop `user` gets: the one they had last. */
  desktopOf(user: string): LoginDesktop;
  setDesktop(user: string, desktop: string): void;
  /** Types by another layout from now on, here and in the session. Throws,
   *  changing nothing, for one that there is not. */
  setKeyboard(keyboard: KeyboardChoice): void;
  act(action: ComputerAction): Promise<void>;
  /** Leaves for the login in text. */
  leaveForText(): void;
}

interface Remembered {
  readonly user: string | null;
  /** Their number, where the computer lists them. */
  readonly uid: number | null;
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
  const { user, uid, desktops } = kept;
  return {
    user: typeof user === "string" ? user : null,
    uid: typeof uid === "number" && Number.isSafeInteger(uid) && uid >= 0 ? uid : null,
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
  /** Makes the keys type by it; it may throw. */
  readonly typeBy: (keyboard: KeyboardChoice) => void;
  readonly capsLock: ReadSignal<boolean>;
  readonly act: (action: ComputerAction) => Promise<void>;
  readonly end: (how: GreeterEnd) => void;
}): Greeter {
  const { choices, run, memory } = options;
  let remembered: Remembered;
  try {
    remembered = parseRemembered(readFileSync(memory, "utf8"));
  } catch {
    remembered = parseRemembered("");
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
  const keyboard = signal<KeyboardChoice>(options.keyboard);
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
          uid: choices.get().users?.find((each) => each.name === user)?.uid ?? null,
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
    lastUser: remembered.user,
    keyboard,
    capsLock: options.capsLock,
    desktopOf,
    setDesktop(user, desktop) {
      picked.set(user, desktop);
      if (isKnown(user)) remember({ desktops: { ...remembered.desktops, [user]: desktop } });
    },
    setKeyboard({ layout, variant }) {
      const { layouts } = choices.get();
      const isListed = layouts.some((each) => each.layout === layout && each.variant === variant);
      if (!isKeyboard({ layout, variant }) || !isListed)
        throw new Error(`This is no keyboard layout: ${layout}`);
      options.typeBy({ layout, variant });
      keyboard.set({ layout, variant });
      try {
        writeFileSync(join(run, "keyboard"), `${layout}\n${variant}\n`);
      } catch (error) {
        console.warn("[login] the session starts with another layout:", String(error));
      }
    },
    act: (action) => options.act(action),
    leaveForText() {
      end("text");
    },
  };
}
