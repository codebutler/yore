// What a program does with the mouse, the keyboard and the touch screen, as the
// portal says it (the kernel's numbers of keys and buttons, xkb's symbols, how
// far the pointer goes), in the words the desktop has for a visitor's
// (remote-input.ts).
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { DesktopRemoteInput } from "../../../sdk/platform/desktop-remote-input.ts";
import type { LinuxKeyboard } from "../../../sdk/platform/native/linux/keyboard.ts";
import { screenOf } from "../../../sdk/platform/screens.ts";
import { EVDEV_CODES } from "./evdev-codes.ts";
import { toldSize } from "./remote-input.ts";

const CODES: ReadonlyMap<number, string> = new Map(
  Array.from(EVDEV_CODES, ([code, evdev]): [number, string] => [evdev, code]),
);
const LEFT_SHIFT = 42;
const RIGHT_ALT = 100;
/** Caps, Num and Scroll Lock, which have lamps on the keyboard here. */
const LOCKS: ReadonlySet<number> = new Set([58, 69, 70]);
/** The kernel's numbers of the buttons, by the browser's bits. */
const BUTTONS: ReadonlyMap<number, number> = new Map([
  [0x110, 1],
  [0x111, 2],
  [0x112, 4],
  [0x113, 8],
  [0x114, 16],
  [0x115, 16],
  [0x116, 8],
]);
/** Not the number of a visitor's finger. */
const FIRST_FINGER = 32;
const MOST_FINGERS = 16;
const NONE = { shift: false, alt: false, ctrl: false, meta: false };

interface Place {
  readonly x: number;
  readonly y: number;
}

export interface ProgramInput {
  /** The pointer goes on by so much. */
  move(dx: number, dy: number): void;
  /** The pointer goes to a place on the desktop. */
  moveTo(at: Place): void;
  /** A button, by the kernel's number. */
  button(button: number, down: boolean): void;
  /** A touchpad's way, in pixels; down and right are positive. */
  scroll(dx: number, dy: number): void;
  /** Clicks of a wheel; down and right are positive. */
  wheel(across: number, down: number): void;
  /** A key, by the kernel's number. */
  key(evdev: number, down: boolean): void;
  /** A key, by what it types (xkb's symbol). */
  symbol(symbol: number, down: boolean): void;
  /** A finger, by the program's number of it; going up it is where it was. */
  finger(slot: number, at: Place | null): void;
  /** What it holds goes up, after all it did before. */
  letGo(): void;
  /** The pointer was moved by the user: it goes on from there. */
  forgetPlace(): void;
  /** Nothing is held any more. */
  released(): void;
}

/** What holds every screen: the places a program's input is given in. */
export function areaOf(screens: readonly DesktopRect[]): DesktopRect {
  const left = Math.min(...screens.map((each) => each.left));
  const top = Math.min(...screens.map((each) => each.top));
  return {
    left,
    top,
    width: Math.max(...screens.map((each) => each.left + each.width)) - left,
    height: Math.max(...screens.map((each) => each.top + each.height)) - top,
  };
}

export function createProgramInput(options: {
  readonly input: Pick<DesktopRemoteInput, "pointer" | "wheel" | "key" | "text">;
  readonly keyboard: Pick<LinuxKeyboard, "types" | "place">;
  screens(): readonly DesktopRect[];
  /** Where the pointer is now; null while there is none. */
  pointer(): Place | null;
}): ProgramInput {
  const { input, keyboard } = options;
  /** The keys that are down, in the order they were pressed. */
  const keys = new Set<number>();
  /** Which key each symbol that is down was. */
  const symbols = new Map<number, number>();
  const fingers = new Map<number, Place>();
  let buttons = 0;
  /** Where the last thing it did has the pointer, before the desktop heard. */
  let at: Place | null = null;

  const held = () => {
    if (!keys.size) return NONE;
    const { shift, alt, ctrl, meta } = keyboard.types(0, [...keys]);
    return { shift, alt, ctrl, meta };
  };
  const onScreen = ({ x, y }: Place): Place => {
    const screen = screenOf({ left: x, top: y, width: 0, height: 0 }, options.screens());
    return {
      x: Math.min(Math.max(x, screen.left), screen.left + screen.width - 1),
      y: Math.min(Math.max(y, screen.top), screen.top + screen.height - 1),
    };
  };
  /** A place as it is told: of the whole desktop, as a visitor is told it. */
  const told = ({ x, y }: Place): Place => {
    const all = areaOf(options.screens());
    const size = toldSize(all);
    return {
      x: ((x - all.left) * size.width) / all.width,
      y: ((y - all.top) * size.height) / all.height,
    };
  };
  const here = (): Place => {
    if (at) return at;
    const now = options.pointer();
    if (now) return now;
    const { left, top, width, height } = screenOf(areaOf(options.screens()), options.screens());
    return { x: left + width / 2, y: top + height / 2 };
  };
  const point = (to: Place, type: "move" | "down" | "up" = "move") => {
    at = onScreen(to);
    input.pointer({ type, ...told(at), buttons, pointerType: "mouse", modifiers: held() });
  };
  const turn = (deltaX: number, deltaY: number, lineStep: number) => {
    at = onScreen(here());
    input.wheel({ ...told(at), deltaX, deltaY, unit: "line", lineStep, modifiers: held() });
  };

  const key = (evdev: number, down: boolean) => {
    const code = CODES.get(evdev);
    if (!code || LOCKS.has(evdev)) return;
    if (down) keys.add(evdev);
    else if (!keys.delete(evdev)) return;
    const { text, ...modifiers } = keyboard.types(evdev, [...keys]);
    input.key({
      kind: down ? "down" : "up",
      key: text || code,
      code,
      keyCode: 0,
      location: 0,
      repeat: false,
      composing: false,
      modifiers,
    });
    const types = text && !modifiers.ctrl && !modifiers.alt && !modifiers.meta;
    if (down && types) input.text(text);
  };

  return {
    move(dx, dy) {
      const from = here();
      point({ x: from.x + dx, y: from.y + dy });
    },
    moveTo(to) {
      point(to);
    },
    button(button, down) {
      const bit = BUTTONS.get(button);
      if (!bit || down === ((buttons & bit) !== 0)) return;
      buttons ^= bit;
      point(here(), down ? "down" : "up");
    },
    scroll(dx, dy) {
      turn(dx, dy, 1);
    },
    wheel(across, down) {
      turn(across, down, 16);
    },
    key,
    symbol(symbol, down) {
      if (!down) {
        const evdev = symbols.get(symbol);
        symbols.delete(symbol);
        if (evdev !== undefined) key(evdev, false);
        return;
      }
      const { evdev, shift, altGr, text } = keyboard.place(symbol);
      if (!evdev) {
        // No key here makes it: it is written.
        if (text) input.text(text);
        return;
      }
      // What it is typed with, when the program did not press that itself.
      const modifiers = [
        ...(shift && !held().shift ? [LEFT_SHIFT] : []),
        ...(altGr && !keys.has(RIGHT_ALT) ? [RIGHT_ALT] : []),
      ];
      for (const each of modifiers) key(each, true);
      symbols.set(symbol, evdev);
      key(evdev, true);
      for (const each of modifiers.reverse()) key(each, false);
    },
    finger(slot, to) {
      if (slot >= MOST_FINGERS) return;
      const before = fingers.get(slot);
      if (to) fingers.set(slot, to);
      else fingers.delete(slot);
      const place = to ?? before;
      if (!place) return;
      input.pointer({
        type: to ? (before ? "move" : "down") : "up",
        ...told(place),
        pointerType: "touch",
        pointerId: FIRST_FINGER + slot,
        pressure: 1,
      });
    },
    letGo() {
      for (const evdev of Array.from(keys).reverse()) key(evdev, false);
      symbols.clear();
      for (const [slot, place] of Array.from(fingers)) {
        fingers.delete(slot);
        const pointerId = FIRST_FINGER + slot;
        input.pointer({ type: "cancel", ...told(place), pointerType: "touch", pointerId });
      }
      if (!buttons) return;
      buttons = 0;
      input.pointer({ type: "cancel", ...told(onScreen(here())), pointerType: "mouse" });
    },
    forgetPlace() {
      at = null;
    },
    released() {
      keys.clear();
      symbols.clear();
      fingers.clear();
      buttons = 0;
    },
  };
}
