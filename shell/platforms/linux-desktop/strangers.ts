// A device that came over Bluetooth and that nobody has said yes to. The
// display hears nothing of it but its digits (yore-native's strangers.rs), so
// what it may still do is show that it is in the user's hand: it types the
// number on the screen, which a thing in the next room cannot read. That is
// the way in for one whose only keyboard it is, at the login and at the lock
// as well as on the desktop.
//
// The login and the lock let a device in only for as long as they are up:
// whoever sits there is not known to be the user yet. The list is the
// user's own to add to, once inside.
import type { KeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { computed, signal, type ReadSignal } from "../../../sdk/std/signal.ts";
import { now as wallClock } from "../../../sdk/std/time.ts";
import { plainName } from "../../../sdk/system/nearby.ts";

/** The window's event of such a device, and what it says in the fifth value. */
const STRANGER = 41;
const LEFT = 1;
const TYPED = 2;
const DIGITS = 6;
/** A number that is wrong is a new one the next time, and after so many the
 *  device is not listened to until this starts again: going away and coming
 *  back gives it no more. */
const TRIES = 10;
/** Whoever stops in the middle starts from the first digit. */
const PAUSE_MS = 5000;

export interface Stranger {
  readonly address: string;
  readonly name: string;
  /** It can type the number; a mouse is let in from the desktop only. */
  readonly isKeyboard: boolean;
  /** Null: it was wrong too often. */
  readonly code: string | null;
  readonly typed: number;
  readonly wrong: boolean;
}

export interface Strangers {
  /** Whom to ask about. */
  readonly asked: ReadSignal<Stranger | null>;
  /** Those that can show it by typing, where nothing can be pressed. */
  readonly typing: ReadSignal<Stranger | null>;
  /** Tells the display who is let in: before anything is heard. */
  start(): void;
  /** Takes the display's event of one; false leaves it. */
  take(event: Pick<NativeSkiaEvent, "values" | "text">): boolean;
  /** The user says yes. */
  use(address: string): void;
  /** Not asked about again until it goes and comes back. */
  leave(address: string): void;
  /** Forgets who was let in for a while: they are asked about again. */
  forgetGuests(): void;
  dispose(): void;
}

/** Six digits nobody can guess. */
function randomCode(): string {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 10 ** DIGITS).padStart(DIGITS, "0");
}

export function createStrangers(options: {
  /** Tells the display; null lets everything in. */
  readonly letIn: (addresses: readonly string[] | null) => void;
  readonly list: KeyboardList;
  /** Whether a yes is the user's, and so kept. */
  readonly lasting: () => boolean;
  /** The number was typed, so somebody is there. A wrong one, or a part of
   *  one, is no sign of it: anything nearby could send digits all night. */
  readonly proven?: () => void;
  readonly code?: () => string;
  readonly now?: () => number;
}): Strangers {
  const { list, code = randomCode, now = wallClock } = options;
  const there = signal<readonly Stranger[]>([]);
  const guests = new Set<string>();
  const left = signal<ReadonlySet<string>>(new Set());
  const tries = new Map<string, number>();
  let digits = "";
  let typedAt = 0;
  let from = "";

  const tell = () => {
    const kept = list.addresses();
    options.letIn(kept && [...kept, ...guests]);
  };
  const change = (address: string, next: Partial<Stranger>) => {
    there.set(there.get().map((each) => (each.address === address ? { ...each, ...next } : each)));
  };
  const letIn = (address: string) => {
    if (options.lasting())
      try {
        list.add([address]);
      } catch (error) {
        console.warn("[bluetooth] the keyboard is not remembered:", String(error));
        guests.add(address);
      }
    else guests.add(address);
    tell();
  };
  const unfollow = list.follow(tell);

  const typed = (stranger: Stranger, digit: number) => {
    const { address } = stranger;
    if (stranger.code === null || left.get().has(address)) return;
    if (from !== address || now() - typedAt > PAUSE_MS) digits = "";
    from = address;
    typedAt = now();
    digits += String(digit);
    if (digits.length < DIGITS) {
      change(address, { typed: digits.length, wrong: false });
      return;
    }
    const isRight = digits === stranger.code;
    digits = "";
    if (isRight) {
      tries.delete(address);
      change(address, { typed: DIGITS, wrong: false });
      letIn(address);
      options.proven?.();
      return;
    }
    const count = (tries.get(address) ?? 0) + 1;
    tries.set(address, count);
    change(address, { typed: 0, wrong: true, code: count < TRIES ? code() : null });
  };

  const asked = computed(() => {
    const all = there.get().filter((each) => !left.get().has(each.address));
    return all.find((each) => each.isKeyboard) ?? all[0] ?? null;
  });
  return {
    asked,
    typing: computed(() => {
      const first = asked.get();
      return first?.isKeyboard ? first : null;
    }),
    start: tell,
    take({ values, text }) {
      if (values[0] !== STRANGER) return false;
      const [address = "", name = ""] = text.split("\n");
      const has = there.get().find((each) => each.address === address);
      if (values[4] === LEFT) {
        there.set(there.get().filter((each) => each.address !== address));
        left.set(new Set([...left.get()].filter((each) => each !== address)));
      } else if (!has) {
        const isKeyboard = values[6] === 1;
        there.set([
          ...there.get(),
          {
            address,
            name: plainName(name),
            isKeyboard,
            code: (tries.get(address) ?? 0) < TRIES ? code() : null,
            typed: 0,
            wrong: false,
          },
        ]);
        // Each part of a device comes on its own.
      } else if (values[6] === 1 && !has.isKeyboard) change(address, { isKeyboard: true });
      const stranger = there.get().find((each) => each.address === address);
      if (values[4] === TYPED && stranger) typed(stranger, values[5] ?? 0);
      return true;
    },
    use: letIn,
    leave(address) {
      left.set(new Set([...left.get(), address]));
    },
    forgetGuests() {
      if (!guests.size) return;
      guests.clear();
      tell();
    },
    dispose: unfollow,
  };
}
