// What someone at another computer does with this desktop, as events of its
// own: the same ones a mouse, a screen and a keyboard here make, so that the
// lock, the desktop's shortcuts and every program hear them no other way.
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../../sdk/platform/desktop-input-routing.ts";
import type { DesktopRemoteInput } from "../../../sdk/platform/desktop-remote-input.ts";
import { sdlKeyOf } from "../../../sdk/platform/native/native-sdl-shortcut-key.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { MAX_DISPLAY_WIDTH } from "../../../sdk/net/remote-desktop/internal/protocol.ts";
import { EVDEV_CODES } from "./evdev-codes.ts";
import type { VisitorGate } from "./visitor-gate.ts";

const SLOTS = 20;
const [MOTION, PRESS, RELEASE, WHEEL, KEY_DOWN, KEY_UP, TEXT, PREEDIT] = [2, 3, 4, 5, 6, 7, 8, 9];
const FINGER = 39;
/** Where a text says that no key made it. */
const COMPOSED = 4;
/** Not the number of a finger on a screen here. */
const FIRST_FINGER = 100;
const FINGER_PHASES = { down: 1, move: 2, up: 3, cancel: 4 } as const;
/** Pixels in a line of the wheel, as the desktop reads one. */
const LINE = 16;
/** The buttons the desktop knows: the browser's bit, and SDL's number. */
const BUTTONS = [
  [1, 1],
  [4, 2],
  [2, 3],
  [8, 4],
  [16, 5],
] as const;
/** Caps, Num and Scroll Lock. Each keyboard has its own: the one here has
 *  lamps for them, which a visitor's key would leave wrong. */
const LOCKS: ReadonlySet<number> = new Set([58, 69, 70]);

/** Whether an event is text that no key of the visitor's made: an accent put
 *  together, an emoji. A program hears the keys, and never this. */
export const isComposed = ({ values }: Pick<NativeSkiaEvent, "values">): boolean =>
  values[0] === TEXT && values[COMPOSED] === 1;

/** What a key types, when it is a sign: a visitor's keyboard may have another
 *  there than the one here, and it is theirs that is meant. Not of a shortcut,
 *  which goes by the key. Alt is one too, but for the signs a Mac or AltGr
 *  makes with it (`@`, `[`); a Mac's other ones are its Alt+letters. */
const signOf = ({ key, modifiers }: Pick<DesktopKeySample, "key" | "modifiers">): string => {
  if (Array.from(key).length !== 1 || modifiers?.ctrl || modifiers?.meta) return "";
  return !modifiers?.alt || /[!-/:-@[-`{-~]/.test(key) ? key : "";
};

/** The size of the desktop as a visitor is told it, and gives places in: whole
 *  numbers, and no more than the protocol takes. */
export function toldSize({ width, height }: { readonly width: number; readonly height: number }) {
  const less = Math.min(1, MAX_DISPLAY_WIDTH / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * less)),
    height: Math.max(1, Math.round(height * less)),
  };
}

/** An event, and whether a person made it: somebody at another computer, and no
 *  program. */
export type SentEvent = NativeSkiaEvent & { readonly person?: boolean };
/** An event; or null, for a press that is taken back. */
export type RemoteEvent = SentEvent | null;
type Sample =
  | { readonly type: "pointer"; readonly sample: DesktopPointerSample }
  | { readonly type: "wheel"; readonly sample: DesktopWheelSample }
  | { readonly type: "key"; readonly sample: DesktopKeySample }
  | { readonly type: "event"; readonly event: NativeSkiaEvent };

export interface RemoteInput {
  readonly input: DesktopRemoteInput;
  /** From now on the visitor uses the desktop. */
  start(): void;
  /** Ends it, and lets go of what the visitor holds. */
  stop(): void;
  /** Ends it from here, and whoever let the visitor in hears so. */
  end(): void;
  active(): boolean;
  /** Something was done at the computer itself: a key, a press or the wheel
   *  takes the desktop back. */
  here(event: Pick<NativeSkiaEvent, "values">): void;
  /** How long ago that was, in milliseconds. */
  sinceHere(): number;
  /** What the visitor did since, each asked for once the last was heard. */
  events(): Iterable<RemoteEvent>;
  dispose(): void;
}

/** A number in an event or a place; what is none ends the visit, before it is
 *  the pointer's. */
function sound(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError("a visitor's input is no number");
  return value;
}

/** A key pressed has the sign it types as its text. */
function event(kind: number, slots: Readonly<Record<number, number>> = {}, text = "") {
  const values = new Float64Array(SLOTS);
  values[0] = kind;
  for (const [slot, value] of Object.entries(slots)) values[Number(slot)] = sound(value);
  return { values, text };
}

const maskOf = (modifiers: DesktopPointerSample["modifiers"]) =>
  (modifiers?.shift ? 1 : 0) |
  (modifiers?.alt ? 2 : 0) |
  (modifiers?.ctrl ? 4 : 0) |
  (modifiers?.meta ? 8 : 0);

export function createRemoteInput(options: {
  readonly gate: Pick<VisitorGate, "visiting" | "onChange">;
  /** The part of the desktop the visitor sees. */
  area(): { left: number; top: number; width: number; height: number };
  /** There is something to ask `events` for. */
  wake(): void;
  /** It ended here: the screen was locked, or taken back. */
  ended(): void;
  /** It is a program that works beside whoever sits here: what they do takes
   *  from it what it holds, and does not end it. */
  readonly beside?: boolean;
  /** What was held is let go. */
  released?(): void;
}): RemoteInput {
  const { gate } = options;
  let started = false;
  let lastHere = -Infinity;
  let lettingGo = false;
  let queue: Sample[] = [];
  /** The held keys, by the kernel's numbers. */
  const keys = new Map<number, { readonly code: string; readonly slots: Record<number, number> }>();
  const fingers = new Map<number, { x: number; y: number }>();
  /** What the last key pressed types, until it is heard as text. */
  let typed = "";
  let buttons = 0;
  let pointer: { x: number; y: number } | null = null;

  const letGo = () => {
    queue = [];
    lettingGo = true;
    options.released?.();
    options.wake();
  };
  const stop = () => {
    if (!started) return;
    started = false;
    letGo();
  };
  const end = () => {
    if (!started) return;
    stop();
    options.ended();
  };
  const add = (sample: Sample): boolean => {
    if (!started || gate.visiting() !== "yes") return false;
    queue.push(sample);
    options.wake();
    return true;
  };
  const place = ({ x, y }: { readonly x: number; readonly y: number }) => {
    const area = options.area();
    const { left, top, width, height } = area;
    const told = toldSize(area);
    const within = (at: number, size: number, is: number) =>
      sound(Math.min(Math.max((at * size) / is, 0), size - 1));
    return { x: left + within(x, width, told.width), y: top + within(y, height, told.height) };
  };

  function* move(sample: Pick<DesktopPointerSample, "x" | "y" | "modifiers">) {
    const at = place(sample);
    const last = pointer ?? at;
    if (pointer && at.x === last.x && at.y === last.y) return at;
    pointer = at;
    const held = BUTTONS.reduce((all, [, n]) => all | (buttons & (1 << (n - 1))), 0);
    yield event(MOTION, {
      2: at.x,
      3: at.y,
      5: held,
      6: at.x - last.x,
      7: at.y - last.y,
      8: maskOf(sample.modifiers),
    });
    return at;
  }

  function* touched(sample: DesktopPointerSample, id: number) {
    if (sample.type === "down" ? fingers.has(id) : !fingers.has(id)) return;
    const at = place(sample);
    if (sample.type === "down" || sample.type === "move") fingers.set(id, at);
    else fingers.delete(id);
    yield event(FINGER, {
      2: at.x,
      3: at.y,
      4: FINGER_PHASES[sample.type],
      5: id,
      6: sample.pressure ?? 1,
    });
  }

  function* pointed(sample: DesktopPointerSample): Generator<RemoteEvent, void, undefined> {
    if (sample.pointerType === "touch") {
      yield* touched(sample, FIRST_FINGER + (sample.pointerId ?? 0));
      return;
    }
    if (sample.type === "cancel") {
      if (buttons) yield null;
      buttons = 0;
      return;
    }
    const at = yield* move(sample);
    // A button pressed or let go beside another comes as a move, and one let
    // go where nobody heard it is missing from the next.
    for (const [bit, number] of BUTTONS) {
      const mask = 1 << (number - 1);
      const down = ((sample.buttons ?? 0) & bit) !== 0;
      if (down === ((buttons & mask) !== 0)) continue;
      buttons ^= mask;
      yield event(down ? PRESS : RELEASE, {
        2: at.x,
        3: at.y,
        4: number,
        8: maskOf(sample.modifiers),
      });
    }
  }

  function* turned(sample: DesktopWheelSample): Generator<RemoteEvent, void, undefined> {
    const at = yield* move(sample);
    const slots = { 2: at.x, 3: at.y, 8: maskOf(sample.modifiers) };
    if (sample.pinch) {
      yield event(WHEEL, { ...slots, 11: sample.deltaY, 14: 1 });
      return;
    }
    // A browser gives a click of a mouse's wheel as 100 or 120 pixels.
    const click = [100, 120].find(
      (size) => sample.deltaX % size === 0 && sample.deltaY % size === 0,
    );
    const lines = (delta: number) =>
      -(sample.unit === "line"
        ? (delta * (sample.lineStep ?? LINE)) / LINE
        : sample.unit === "page"
          ? (delta * options.area().height) / LINE
          : delta / (click ?? LINE));
    yield event(WHEEL, { ...slots, 10: lines(sample.deltaX), 11: lines(sample.deltaY) });
  }

  function* released(evdev: number, modifiers = 0) {
    const held = keys.get(evdev);
    if (!held) return;
    keys.delete(evdev);
    yield event(KEY_UP, { ...held.slots, 8: modifiers, 9: 0 });
  }

  function* keyed(sample: DesktopKeySample): Generator<RemoteEvent, void, undefined> {
    // A keyboard on a screen says what its key is, not where: Enter and
    // Backspace are the names of places too.
    const code = sample.code || sample.key;
    const evdev = EVDEV_CODES.get(code);
    if (evdev === undefined || LOCKS.has(evdev)) return;
    const modifiers = maskOf(sample.modifiers);
    if (sample.kind === "up") {
      yield* released(evdev, modifiers);
      // A Mac does not say that a key went up while Command was held.
      if (code.startsWith("Meta"))
        for (const [other, { code: held }] of Array.from(keys))
          if (!/^(Meta|Shift|Control|Alt)/.test(held)) yield* released(other, modifiers);
      return;
    }
    // What is being composed there comes as text once it is done; an accent
    // that waits for its letter is part of it.
    if (sample.composing || sample.key === "Dead" || sample.key === "Process") return;
    const key = sdlKeyOf(code, sample.key);
    const slots = {
      6: key?.keycode ?? 0,
      7: key?.scancode ?? 0,
      13: evdev,
      14: key?.location ?? 0,
    };
    typed = sample.key === "Enter" ? "\n" : sample.key;
    const again = keys.has(evdev);
    keys.set(evdev, { code, slots });
    yield event(KEY_DOWN, { ...slots, 8: modifiers, 9: again ? 1 : 0 }, signOf(sample));
  }

  function* made(next: Sample): Generator<RemoteEvent, void, undefined> {
    if (next.type === "pointer") yield* pointed(next.sample);
    else if (next.type === "wheel") yield* turned(next.sample);
    else if (next.type === "key") yield* keyed(next.sample);
    else if (next.event.values[0] === TEXT) {
      const { text } = next.event;
      yield event(TEXT, { [COMPOSED]: text === typed ? 0 : 1 }, text);
      typed = "";
    } else yield next.event;
  }

  function* everythingUp(): Generator<RemoteEvent, void, undefined> {
    lettingGo = false;
    for (const evdev of Array.from(keys.keys()).reverse()) yield* released(evdev);
    for (const [id, at] of Array.from(fingers)) {
      fingers.delete(id);
      yield event(FINGER, { 2: at.x, 3: at.y, 4: FINGER_PHASES.cancel, 5: id });
    }
    if (buttons) {
      buttons = 0;
      yield null;
    }
  }

  const unfollow = gate.onChange((visiting) => {
    if (visiting === "no") end();
    else if (visiting === "waits") letGo();
  });

  return {
    input: {
      pointer: (sample) => add({ type: "pointer", sample }),
      wheel: (sample) => add({ type: "wheel", sample }),
      key(sample) {
        add({ type: "key", sample });
      },
      text(value) {
        add({ type: "event", event: event(TEXT, {}, value) });
      },
      preedit(value, start, length) {
        const count = (units: number) => Array.from(value.slice(0, units)).length;
        const from = count(start);
        const slots = { 13: from, 14: count(start + length) - from };
        add({ type: "event", event: event(PREEDIT, slots, value) });
      },
      cancelComposition() {
        add({ type: "event", event: event(PREEDIT) });
      },
      cancel: letGo,
    },
    start() {
      if (gate.visiting() !== "no") started = true;
    },
    stop,
    end,
    active: () => started,
    here({ values }) {
      if (options.beside && !started) return;
      const kind = values[0];
      const does =
        kind === PRESS ||
        kind === WHEEL ||
        (kind === KEY_DOWN && !values[9]) ||
        (kind === FINGER && values[4] === FINGER_PHASES.down);
      if (!does) return;
      lastHere = performance.now();
      // Then they answer the question the visitor cannot.
      if (gate.visiting() === "waits") return;
      if (options.beside) letGo();
      else end();
    },
    sinceHere: () => performance.now() - lastHere,
    *events() {
      for (;;) {
        if (lettingGo) yield* everythingUp();
        // Each may have locked the screen, or brought up a question.
        if (gate.visiting() !== "yes") queue = [];
        const next = queue.shift();
        if (!next) return;
        try {
          for (const each of made(next)) yield each && { ...each, person: !options.beside };
        } catch (error) {
          // It ends their visit, never the desktop.
          console.error("[linux-desktop] what a visitor did:", error);
          end();
        }
      }
    },
    dispose() {
      unfollow();
      stop();
    },
  };
}

/** What the desktop hears a visitor by. */
export type VisitorInput = Pick<RemoteInput, "here" | "events" | "end" | "active">;

/** Two that use the desktop at once, as one. */
export const together = (first: VisitorInput, second: VisitorInput): VisitorInput => ({
  here(event) {
    first.here(event);
    second.here(event);
  },
  *events() {
    yield* first.events();
    yield* second.events();
  },
  end() {
    first.end();
    second.end();
  },
  active: () => first.active() || second.active(),
});

/** What was done here and by the visitor, in the order the desktop is to hear
 *  it. What takes the desktop back is heard once the visitor holds nothing any
 *  more: a key here would otherwise come with the Control they hold. */
export function* bothInputs(
  here: Iterable<NativeSkiaEvent>,
  visitor: Pick<RemoteInput, "here" | "events">,
): Generator<
  | { readonly from: "here"; readonly event: NativeSkiaEvent }
  | { readonly from: "visitor"; readonly event: RemoteEvent },
  void,
  undefined
> {
  function* theirs() {
    for (const event of visitor.events()) yield { from: "visitor", event } as const;
  }
  for (const event of here) {
    visitor.here(event);
    yield* theirs();
    yield { from: "here", event };
  }
  yield* theirs();
}
