// The lock screen. While it is up every press and key is its own: the
// surface's loop asks `take` before anything else hears an event
// (surface.ts), so whatever the interface above does, no program and no part
// of the desktop gets one: a kind of event it does not know neither. What is
// on the screens is under a surface over them all, and a screen reader is told
// of that surface only (`root`).
//
// It fails closed: a file says the screen is locked, and a desktop that
// starts and finds it (yore-session starts it again after a crash) is locked
// before it shows anything. Only a new login removes it.
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { latinKey } from "../../../sdk/platform/native/latin-keys.ts";
import { nativeShortcutModifiers } from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import type { KeyInput } from "../../../sdk/platform/keyboard.ts";
import { EMPTY_LINE, editLine, selectAll, selected, typeInto } from "./typed-line.ts";
import type { Typing } from "./typing.ts";
import { LOCK_STATE, type LockControl, type LockScreen, type LockState } from "./lock-state.ts";

const KEY_DOWN = 6;
const KEY_UP = 7;
const TEXT = 8;
const PRESS = 3;
const RELEASE = 4;
const FINGER = 39;
/** A screen reader presses something, or gives it the focus. */
const READER_PRESS = 20;
const READER_FOCUS = 21;
/** What the desktop hears of the computer while it is locked too: that its
 *  window is closed (1, 37; one in another session has one), that the seat is
 *  another session's or its own again, that the screens changed, and of a
 *  keyboard that nobody has said yes to (strangers.ts), which types nothing. */
const OF_THE_COMPUTER = new Set([1, 10, 11, 12, 37, 41]);
/** SDL's codes of keys. */
const ENTER = new Set([13, 0x40000058]);
const TAB = 9;
const SPACE = 32;
const ESCAPE = 27;
/** Where a US keyboard has the A. */
const KEY_A = 4;
/** The space bar, wherever its layout has the space. */
const SPACE_BAR = 44;
/** The mouse's left button. */
const PRIMARY = 1;
/** What a finger does. */
const DOWN = 1;
const LIFTED = 3;
const CANCELLED = 4;
const LONGEST = 512;

/** Whether a key means A in a shortcut, by the layout it types. */
const isLetterA = (code: number, key: number) =>
  code <= 0x10ffff &&
  latinKey(String.fromCodePoint(code), key, key === KEY_A ? "KeyA" : "").toLowerCase() === "a";
/** How long a check goes on before it can be given up. PAM makes a wrong
 *  password wait, and counts it: one given up sooner would skip both. */
const HUNG_MS = 10_000;

const TAKES_LONG = "This is taking long. Press Escape to try again.";

/** What a check may need beside the password. */
export interface LockHelp {
  readonly signal: AbortSignal;
  /** Asks the user; null is no answer. */
  ask(question: string, secret: boolean): Promise<string | null>;
  /** Something for the user to read, or to do ("Place your finger on the
   *  reader"). */
  say(message: string): void;
}

export interface ScreenLock {
  locked(): boolean;
  /** The lock screen's root while it is up. */
  root(): number | null;
  lock(): void;
  /** Only for one the system itself has let in (`loginctl unlock-session`). */
  unlock(): void;
  /** Takes an event of the window's while locked; false leaves it. */
  take(event: Pick<NativeSkiaEvent, "values" | "text">): boolean;
  dispose(): void;
}

/** Super+L, which locks the screen on every desktop. A panel or launcher that
 *  has the keyboard to itself keeps it. */
export const isLockKey = (key: KeyInput): boolean =>
  key.kind === "down" &&
  !key.repeat &&
  key.meta &&
  !key.ctrl &&
  !key.alt &&
  !key.shift &&
  key.key.toLowerCase() === "l";

export function createScreenLock(options: {
  /** The file that says the screen is locked. */
  readonly marker: string;
  /** Puts the lock screen up, over everything. */
  readonly open: () => LockScreen;
  /** Whether `password` is the user's, or why it could not be asked. Empty,
   *  it is only asked for if it is needed: a finger may do. */
  readonly check: (
    password: string,
    help: LockHelp,
  ) => Promise<{ right: boolean; message?: string }>;
  /** Puts the computer to sleep, where it can be. */
  readonly sleep?: { offered(): boolean; act(): Promise<void> };
  /** The keyboard's layouts: a password is typed by the right one. */
  readonly keyboard?: Pick<Typing, "inUse" | "next" | "look">;
  readonly changed?: (locked: boolean) => void;
}): ScreenLock {
  let screen: LockScreen | null = null;
  let locked = false;
  let line = EMPTY_LINE;
  let state = LOCK_STATE;
  /** Keys and buttons pressed here: their releases are the lock's too, even
   *  after it opens. Others were held when it closed, and whoever has them
   *  hears them let go. */
  const pressed = new Set<number>();
  const buttons = new Set<number>();
  const fingers = new Set<number>();
  let checking: AbortController | null = null;
  let hung = false;
  let hanging: ReturnType<typeof setTimeout> | undefined;
  /** Hands the check the answer it waits for. */
  let reply: ((answer: string | null) => void) | null = null;
  /** The check has no password yet: what is typed meanwhile is for its
   *  question, as when a finger was asked for and a password is typed. */
  let early = false;

  const show = (next: Partial<LockState>) => {
    state = {
      ...state,
      canSleep: options.sleep?.offered() ?? false,
      keyboard: options.keyboard?.inUse() ?? null,
      ...next,
      typed: line.characters.length,
      caret: line.caret,
      selected: selected(line),
    };
    screen?.show({
      ...state,
      answer: state.question?.secret === false ? line.characters.join("") : "",
    });
  };
  /** Its answer no longer counts. */
  const giveUp = () => {
    checking?.abort();
    checked();
  };
  const checked = () => {
    checking = null;
    early = false;
    hung = false;
    clearTimeout(hanging);
    const waiting = reply;
    reply = null;
    waiting?.(null);
  };
  const beginWait = () => {
    hung = false;
    clearTimeout(hanging);
    hanging = setTimeout(() => {
      hung = true;
      show({ message: [state.message, TAKES_LONG].filter(Boolean).join(" ") });
    }, HUNG_MS);
  };
  const unlock = () => {
    if (!locked) return;
    line = EMPTY_LINE;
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
  /** Back to the password, with nothing typed. */
  const startOver = (next: Partial<LockState>) => {
    line = EMPTY_LINE;
    show({ mode: "waiting", question: null, message: "", ...next });
  };
  const submit = () => {
    if (state.mode === "checking") return;
    const given = line.characters.join("");
    if (reply) {
      // Nobody means to say nothing to a secret; "Touch the key, then press
      // Enter" is answered so.
      if (!given && state.question?.secret) return;
      const waiting = reply;
      reply = null;
      startOver({ mode: "checking", focus: "answer" });
      beginWait();
      waiting(given);
      return;
    }
    startOver({ mode: "checking", focus: "answer" });
    const mine = new AbortController();
    checking = mine;
    early = !given;
    beginWait();
    const help: LockHelp = {
      signal: mine.signal,
      ask(text, secret) {
        if (checking !== mine) return Promise.resolve(null);
        clearTimeout(hanging);
        return new Promise((resolve) => {
          reply = resolve;
          early = false;
          // What was meant for a secret is not shown.
          if (!secret) line = EMPTY_LINE;
          show({ mode: "waiting", question: { text, secret } });
        });
      },
      say(message) {
        if (checking === mine) show({ message });
      },
    };
    options.check(given, help).then(
      ({ right, message }) => {
        if (checking !== mine) return;
        checked();
        if (right) unlock();
        else startOver({ mode: "refused", message: message ?? "That password is not right." });
      },
      (error: unknown) => {
        if (checking !== mine) return;
        checked();
        startOver({
          mode: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };
  const edit = (next: typeof line) => {
    if (state.mode === "checking" && !early) return;
    const same = next.characters.join("") === line.characters.join("");
    line = next;
    // What is said of the last answer stays until there is another.
    show(early || same ? { focus: "answer" } : { mode: "waiting", message: "", focus: "answer" });
  };
  const press = (control: LockControl | null) => {
    if (control === "ok") submit();
    else if (control === "keyboard") {
      options.keyboard?.next();
      // On to the password, which is what it was for.
      show({ focus: "answer" });
    } else if (control === "sleep")
      options.sleep?.act().catch((error: unknown) => {
        if (locked)
          show({
            message: `The computer did not go to sleep. ${error instanceof Error ? error.message : String(error)}`,
          });
      });
  };
  /** Moves the focus as Tab does. */
  const move = (by: 1 | -1) => {
    const controls: LockControl[] = [
      "answer",
      ...(state.keyboard === null ? [] : ["keyboard" as const]),
      ...(state.canSleep ? ["sleep" as const] : []),
      "ok",
    ];
    const at = controls.indexOf(state.focus) + by + controls.length;
    show({ focus: controls[at % controls.length] ?? "answer" });
  };
  /** The pointer or a finger goes down, or is lifted. */
  const point = (x: number, y: number, down: boolean) => {
    const control = screen?.at(x, y) ?? null;
    const held = state.pressed;
    if (down) {
      if (control) show({ focus: control, pressed: control });
    } else if (held) {
      show({ pressed: null });
      if (control === held) press(held);
    }
  };

  /** A screen reader's press or focus is for the lock screen, or for nobody. */
  const read = (isPress: boolean, root: number, widget: number) => {
    const control = root === screen?.root ? screen.control(widget) : null;
    if (!control) return;
    show({ focus: control });
    if (isPress) press(control);
  };

  /** A finger put down here is the lock's until it is lifted; one that was
   *  down before moves nothing more, and its window hears it go. */
  const finger = (phase: number, id: number): boolean => {
    const ended = phase === LIFTED || phase === CANCELLED;
    if (ended && fingers.delete(id)) return true;
    if (!locked) return fingers.has(id);
    if (ended) return false;
    if (phase === DOWN) fingers.add(id);
    return true;
  };

  return {
    locked: () => locked,
    root: () => screen?.root ?? null,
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
      line = EMPTY_LINE;
      state = LOCK_STATE;
      screen = options.open();
      options.changed?.(true);
      show({});
    },
    unlock,
    take({ values, text }) {
      const kind = values[0] ?? 0;
      const x = values[2] ?? 0;
      const y = values[3] ?? 0;
      if (kind === FINGER) {
        const phase = values[4] ?? 0;
        const taken = finger(phase, values[5] ?? 0);
        if (taken && locked) {
          if (phase === DOWN || phase === LIFTED) point(x, y, phase === DOWN);
          else if (phase === CANCELLED && state.pressed) show({ pressed: null });
        }
        return taken;
      }
      const code = values[6] ?? 0;
      const button = values[4] ?? 0;
      // The key's place on the keyboard: its letter may change under Shift.
      const key = values[7] ?? 0;
      if (kind === KEY_UP && pressed.delete(key)) return true;
      if (kind === RELEASE && buttons.delete(button)) {
        if (locked && button === PRIMARY) point(x, y, false);
        return true;
      }
      if (!locked) return false;
      if (kind === KEY_UP || kind === RELEASE) return false;
      if (OF_THE_COMPUTER.has(kind)) return false;
      if (kind === READER_PRESS || kind === READER_FOCUS)
        read(kind === READER_PRESS, values[1] ?? 0, values[2] ?? 0);
      if (kind === PRESS) {
        buttons.add(button);
        if (button === PRIMARY) point(x, y, true);
      }
      // Space presses the button it is on.
      if (kind === TEXT && !(text === " " && state.focus !== "answer"))
        edit(typeInto(line, text, LONGEST));
      if (kind === KEY_DOWN) {
        pressed.add(key);
        const { shift, ctrl, alt, meta, capsLock } = nativeShortcutModifiers(values[8] ?? 0);
        // The layouts' own shortcut, which is not the check's to wait for.
        if (key === SPACE_BAR && ctrl && alt && !shift && !meta) {
          if (!values[9]) options.keyboard?.next();
          show({});
          return true;
        }
        // The key may have switched it by itself (xkb's options).
        options.keyboard?.look();
        if (capsLock !== state.capsLock || state.keyboard !== (options.keyboard?.inUse() ?? null))
          show({ capsLock });
        const onButton = state.focus !== "answer";
        if (code === TAB) move(shift ? -1 : 1);
        else if (ENTER.has(code) || (code === SPACE && onButton)) {
          // One that is held does it once.
          if (!values[9]) press(onButton ? state.focus : "ok");
        } else if (code === ESCAPE && (state.mode !== "checking" || hung)) {
          // A check can wait on a server that is not there.
          giveUp();
          startOver({ focus: "answer" });
        } else if (!alt && !meta) {
          const next =
            ctrl && isLetterA(code, key) ? selectAll(line) : editLine(line, { code, shift, ctrl });
          if (next) edit(next);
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
