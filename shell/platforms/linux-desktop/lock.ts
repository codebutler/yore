// The lock screen. While it is up every press and key is its own: the
// surface's loop asks `take` before anything else hears an event
// (surface.ts), so whatever the interface above does, no program and no part
// of the desktop gets one. What is on the screens is under a surface over
// them all.
//
// It fails closed: a file says the screen is locked, and a desktop that
// starts and finds it (yore-session starts it again after a crash) is locked
// before it shows anything. Only a new login removes it.
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";

const KEY_DOWN = 6;
const KEY_UP = 7;
const TEXT = 8;
const PRESS = 3;
const RELEASE = 4;
const FINGER = 39;
/** SDL's codes of the keys that edit a password. */
const ENTER = new Set([13, 0x40000058]);
const BACKSPACE = 8;
const ESCAPE = 27;
const CAPS_LOCK = 0x2000;
const LONGEST = 512;
/** How long a check goes on before it can be given up. PAM makes a wrong
 *  password wait, and counts it: one given up sooner would skip both. */
const HUNG_MS = 10_000;

export type LockMode = "waiting" | "checking" | "refused" | "failed";
export interface LockState {
  readonly mode: LockMode;
  /** How many characters are typed. */
  readonly typed: number;
  readonly message: string;
  readonly capsLock: boolean;
}

export interface LockScreen {
  show(state: LockState): void;
  close(): void;
}

export interface ScreenLock {
  locked(): boolean;
  lock(): void;
  /** Only for one the system itself has let in (`loginctl unlock-session`). */
  unlock(): void;
  /** Takes an event of the window's while locked; false leaves it. */
  take(event: Pick<NativeSkiaEvent, "values" | "text">): boolean;
  dispose(): void;
}

export function createScreenLock(options: {
  /** The file that says the screen is locked. */
  readonly marker: string;
  /** Puts the lock screen up, over everything. */
  readonly open: () => LockScreen;
  /** Whether `password` is the user's, or why it could not be asked. */
  readonly check: (
    password: string,
    signal: AbortSignal,
  ) => Promise<{ right: boolean; message?: string }>;
  readonly changed?: (locked: boolean) => void;
}): ScreenLock {
  let screen: LockScreen | null = null;
  let locked = false;
  let password = "";
  let state: LockState = { mode: "waiting", typed: 0, message: "", capsLock: false };
  /** Keys and buttons pressed here: their releases are the lock's too, even
   *  after it opens. Others were held when it closed, and whoever has them
   *  hears them let go. */
  const pressed = new Set<number>();
  const buttons = new Set<number>();
  const fingers = new Set<number>();
  let checking: AbortController | null = null;
  let hung = false;
  let hanging: ReturnType<typeof setTimeout> | undefined;

  const show = (next: Partial<LockState>) => {
    state = { ...state, typed: Array.from(password).length, ...next };
    screen?.show(state);
  };
  /** Its answer no longer counts. */
  const giveUp = () => {
    checking?.abort();
    checked();
  };
  const checked = () => {
    checking = null;
    hung = false;
    clearTimeout(hanging);
  };
  const unlock = () => {
    if (!locked) return;
    password = "";
    giveUp();
    // The file first: one that stays would lock a desktop started later.
    try {
      rmSync(options.marker, { force: true });
    } catch (error) {
      console.warn("[lock] the next desktop starts locked:", error);
    }
    locked = false;
    screen?.close();
    screen = null;
    options.changed?.(false);
  };
  const submit = () => {
    if (!password || state.mode === "checking") return;
    const given = password;
    password = "";
    show({ mode: "checking", message: "" });
    const mine = new AbortController();
    checking = mine;
    hanging = setTimeout(() => {
      hung = true;
      show({ message: "This is taking long. Press Escape to try again." });
    }, HUNG_MS);
    options.check(given, mine.signal).then(
      ({ right, message }) => {
        if (checking !== mine) return;
        checked();
        if (right) unlock();
        else show({ mode: "refused", message: message ?? "That password is not right." });
      },
      (error: unknown) => {
        if (checking !== mine) return;
        checked();
        show({ mode: "failed", message: error instanceof Error ? error.message : String(error) });
      },
    );
  };
  const type = (text: string) => {
    if (state.mode === "checking") return;
    password = (password + text).slice(0, LONGEST);
    show({ mode: "waiting", message: "" });
  };

  /** A finger put down here is the lock's until it is lifted; one that was
   *  down before moves nothing more, and its window hears it go. */
  const finger = (phase: number, id: number): boolean => {
    const ended = phase === 3 || phase === 4;
    if (ended && fingers.delete(id)) return true;
    if (!locked) return fingers.has(id);
    if (ended) return false;
    if (phase === 1) fingers.add(id);
    return true;
  };

  return {
    locked: () => locked,
    lock() {
      if (locked) return;
      locked = true;
      // Whatever comes of the file, the screen is locked: without it only a
      // desktop that starts again after a crash would not know.
      try {
        mkdirSync(dirname(options.marker), { recursive: true, mode: 0o700 });
        writeFileSync(options.marker, "");
      } catch (error) {
        console.warn("[lock] nothing says the screen is locked:", error);
      }
      password = "";
      state = { mode: "waiting", typed: 0, message: "", capsLock: false };
      screen = options.open();
      screen.show(state);
      options.changed?.(true);
    },
    unlock,
    take({ values, text }) {
      const kind = values[0] ?? 0;
      if (kind === FINGER) return finger(values[4] ?? 0, values[5] ?? 0);
      const code = values[6] ?? 0;
      const button = values[4] ?? 0;
      // The key's place on the keyboard: its letter may change under Shift.
      const key = values[7] ?? 0;
      if (kind === KEY_UP && pressed.delete(key)) return true;
      if (kind === RELEASE && buttons.delete(button)) return true;
      if (!locked) return false;
      if (kind === KEY_UP || kind === RELEASE) return false;
      if (kind < 2 || kind > 9) return false;
      if (kind === PRESS) buttons.add(button);
      if (kind === TEXT) type(text);
      if (kind === KEY_DOWN) {
        pressed.add(key);
        const capsLock = ((values[8] ?? 0) & CAPS_LOCK) !== 0;
        if (capsLock !== state.capsLock) show({ capsLock });
        if (ENTER.has(code)) submit();
        else if (code === BACKSPACE && state.mode !== "checking") {
          password = Array.from(password).slice(0, -1).join("");
          show({ mode: "waiting", message: "" });
        } else if (code === ESCAPE && (state.mode !== "checking" || hung)) {
          // A check can wait on a server that is not there.
          giveUp();
          password = "";
          show({ mode: "waiting", message: "" });
        }
      }
      return true;
    },
    dispose() {
      giveUp();
      // Still locked: the file stays for the desktop that starts next.
      screen?.close();
      screen = null;
    },
  };
}

/** Whether a desktop before this one was locked when it ended. */
export const wasLocked = (marker: string) => existsSync(marker);
