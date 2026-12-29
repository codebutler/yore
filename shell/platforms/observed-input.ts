// The input of a whole desktop, or of an app's own windows, as those who only
// watch it hear it (sdk/platform/input.ts): the screen saver's timer, a
// wallpaper that follows the pointer, the away status, a guest's drag that
// leaves its canvas. What the input does is the router's.
import {
  pointerButtonBit,
  pointerButtonOfSdl,
  pointerButtonsOfSdl,
} from "../../sdk/platform/pointer-buttons.ts";
import type { InputObservers, KeySample, RawInputSample } from "../../sdk/platform/input.ts";
import {
  mapSdlShortcutKey,
  nativeShortcutModifiers,
} from "../../sdk/platform/native/native-sdl-shortcut-key.ts";
import type { NativeSkiaEvent } from "../../sdk/platform/native/skia/objects.ts";

/** How far a press may stray and still be a click. */
const CLICK_REACH = 4;
const nothing = () => {};
const FINGER_PHASES = ["down", "move", "up", "cancel"] as const;

export interface ObservedInput {
  readonly observers: InputObservers;
  /** Tells the watchers of one of the window's events. `byProgram`: no user
   *  made it. */
  event(event: Pick<NativeSkiaEvent, "values">, byProgram?: boolean): void;
  /** Tells them only that the user did something. */
  touched(): void;
}

/** `background`: whether a place is the bare desktop. */
export function observeInput(options: {
  background(x: number, y: number): boolean;
  /** Whether a text field has the keyboard. */
  inText(): boolean;
}): ObservedInput {
  const callbacks = new Set<(sample: RawInputSample) => void>();
  /** Of the event that is told now. */
  let byProgram = false;
  const tell = (sample: RawInputSample) => {
    const told = byProgram ? { ...sample, byProgram } : sample;
    for (const callback of Array.from(callbacks)) callback(told);
  };
  let buttons = 0;
  let down: { x: number; y: number } | null = null;

  function pointer(kind: number, value: (slot: number) => number) {
    const x = value(2);
    const y = value(3);
    const button = pointerButtonOfSdl(value(4));
    const bit = pointerButtonBit(button);
    if (kind === 2) buttons = pointerButtonsOfSdl(value(5));
    else if (kind === 3) buttons |= bit;
    else buttons &= ~bit;
    const strayed = down && Math.abs(x - down.x) + Math.abs(y - down.y) > CLICK_REACH;
    if (strayed) down = null;
    if (kind === 3 && button === 0) down = { x, y };
    const input = {
      movementX: kind === 2 ? value(6) : 0,
      movementY: kind === 2 ? value(7) : 0,
      sample: {
        phase: kind === 2 ? "move" : kind === 3 ? "down" : "up",
        x,
        y,
        button: kind === 2 ? -1 : button,
        buttons,
        pointerId: 1,
        pointerType: "mouse",
        detail: 0,
        overChrome: !options.background(x, y),
        ...nativeShortcutModifiers(value(8)),
      },
    } as const;
    tell({ type: "pointer", ...input });
    tell({ type: "mouse-pointer", ...input });
    if (kind !== 4 || button !== 0) return;
    if (down)
      tell({ type: "pointer", ...input, sample: { ...input.sample, phase: "click", detail: 1 } });
    down = null;
  }

  /** Where each finger is. */
  const fingers = new Map<number, { x: number; y: number }>();
  function finger(value: (slot: number) => number) {
    const phase = FINGER_PHASES[value(4) - 1];
    if (!phase) return;
    const [x, y, id] = [value(2), value(3), value(5)];
    const last = phase === "move" ? fingers.get(id) : undefined;
    const held = phase === "down" || phase === "move";
    if (held) fingers.set(id, { x, y });
    else fingers.delete(id);
    if (phase === "down") tell({ type: "touch-start" });
    tell({
      type: "pointer",
      movementX: last ? x - last.x : 0,
      movementY: last ? y - last.y : 0,
      sample: {
        phase,
        x,
        y,
        button: phase === "move" ? -1 : 0,
        buttons: held ? 1 : 0,
        pointerId: id,
        pointerType: "touch",
        detail: 0,
        overChrome: !options.background(x, y),
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
      },
    });
  }

  function key(kind: number, value: (slot: number) => number) {
    const mapped = mapSdlShortcutKey({
      phase: kind === 6 ? 1 : 2,
      location: value(14) as 0 | 1 | 2 | 3,
      scancode: value(7),
      keycode: value(6),
      raw: value(13),
      modifiers: value(8),
      repeat: value(9) !== 0,
    });
    if (mapped.status !== "mapped") return;
    const { modifiers, ...named } = mapped.value;
    const sample: KeySample = {
      ...named,
      ...modifiers,
      inText: options.inText(),
      composing: false,
      preventDefault: nothing,
      consume: nothing,
    };
    tell({ type: "key", sample });
  }

  return {
    observers: {
      onInput(callback) {
        callbacks.add(callback);
        return () => {
          callbacks.delete(callback);
        };
      },
      isAppInputCaptured: () => false,
    },
    touched() {
      byProgram = false;
      tell({ type: "touch-start" });
    },
    event({ values }, made = false) {
      if (!callbacks.size) return;
      byProgram = made;
      const value = (slot: number) => values[slot] ?? 0;
      const kind = value(0);
      if (kind >= 2 && kind <= 4) pointer(kind, value);
      else if (kind === 5) tell({ type: "wheel" });
      else if (kind === 6 || kind === 7) key(kind, value);
      else if (kind === 39) finger(value);
      else if (kind === 10) {
        buttons = 0;
        down = null;
        fingers.clear();
        tell({ type: "blur" });
      }
    },
  };
}
