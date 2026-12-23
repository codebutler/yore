// Devices that came over Bluetooth and that nobody has said yes to. The
// display hears nothing of them but their digits (yore-native's strangers.rs),
// so what one may still do is show that it is in the user's hand: it types its
// number on the screen, which a thing in the next room cannot read. That is
// the way in for one whose only keyboard it is, at the login and at the lock
// as well as on the desktop.
//
// Each has a number and tries of its own, and what one types is nothing to
// another: a second one must not keep the user's out.
//
// The login and the lock let a device in only for as long as they are up:
// whoever sits there is not known to be the user yet. The list is the
// user's own to add to, once inside.
import type { KeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";
import { computed, signal, type ReadSignal } from "../../../sdk/std/signal.ts";
import { plainName } from "../../../sdk/system/nearby.ts";

/** The window's event of such a device, and what it says in the fifth value. */
const STRANGER = 41;
const LEFT = 1;
const TYPED = 2;
const DIGITS = 6;
/** A number that is wrong is a new one the next time. After so many there is
 *  one more every few minutes: whoever has no other keyboard is not shut out,
 *  and one that guesses gets nowhere. Going away and coming back gives none. */
const TRIES = 10;
const REST_MS = 5 * 60_000;
/** Whoever stops in the middle starts from the first digit. */
const PAUSE_MS = 5000;

export interface Stranger {
  readonly address: string;
  readonly name: string;
  /** It can type the number; a mouse is let in from the desktop only. */
  readonly isKeyboard: boolean;
  /** Null while it has no try. */
  readonly code: string | null;
  readonly typed: number;
  readonly wrong: boolean;
}

export interface Strangers {
  /** Whom to ask about on the desktop, the newest first. */
  readonly asked: ReadSignal<readonly Stranger[]>;
  /** Those that can show it by typing, where nothing can be pressed: also what
   *  was turned down on the desktop, since it may be all there is. */
  readonly typing: ReadSignal<readonly Stranger[]>;
  /** Tells the display who is let in: before anything is heard. */
  start(): void;
  /** Takes the display's event of one; false leaves it. */
  take(event: Pick<NativeSkiaEvent, "values" | "text">): boolean;
  /** The user says yes. */
  use(address: string): void;
  /** Not asked about again as long as this runs. */
  leave(address: string): void;
  /** Forgets who was let in for a while: they are asked about again. */
  forgetGuests(): void;
  dispose(): void;
}

/** What is kept of one also while it is away. */
interface Tries {
  digits: string;
  typedAt: number;
  wrong: number;
  /** Until it has another try. */
  rest: ReturnType<typeof setTimeout> | null;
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
  readonly restMs?: number;
}): Strangers {
  const {
    list,
    code = randomCode,
    now = () => performance.now(),
    restMs = REST_MS,
    proven,
  } = options;
  const there = signal<readonly Stranger[]>([]);
  const guests = new Set<string>();
  const left = signal<ReadonlySet<string>>(new Set());
  const tries = new Map<string, Tries>();

  const tell = () => {
    const kept = list.addresses();
    options.letIn(kept && [...kept, ...guests]);
  };
  const triesOf = (address: string): Tries => {
    const has = tries.get(address) ?? { digits: "", typedAt: 0, wrong: 0, rest: null };
    tries.set(address, has);
    return has;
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

  const typed = ({ address, code: wanted }: Stranger, digit: number) => {
    if (wanted === null) return;
    const its = triesOf(address);
    if (now() - its.typedAt > PAUSE_MS) its.digits = "";
    its.typedAt = now();
    its.digits += String(digit);
    if (its.digits.length < DIGITS) {
      change(address, { typed: its.digits.length, wrong: false });
      return;
    }
    const isRight = its.digits === wanted;
    its.digits = "";
    if (isRight) {
      tries.delete(address);
      change(address, { typed: DIGITS, wrong: false });
      letIn(address);
      proven?.();
      return;
    }
    its.wrong++;
    if (its.wrong >= TRIES)
      its.rest = setTimeout(() => {
        its.rest = null;
        change(address, { code: code(), wrong: false });
      }, restMs);
    change(address, { typed: 0, wrong: true, code: its.rest ? null : code() });
  };

  return {
    asked: computed(() => there.get().filter((each) => !left.get().has(each.address))),
    typing: computed(() => there.get().filter((each) => each.isKeyboard)),
    start: tell,
    take({ values, text }) {
      if (values[0] !== STRANGER) return false;
      const [address = "", name = ""] = text.split("\n");
      if (values[4] === LEFT) {
        const its = tries.get(address);
        if (its) its.digits = "";
        there.set(there.get().filter((each) => each.address !== address));
        return true;
      }
      const has = there.get().find((each) => each.address === address);
      if (!has)
        there.set([
          {
            address,
            name: plainName(name),
            isKeyboard: values[6] === 1,
            code: tries.get(address)?.rest ? null : code(),
            typed: 0,
            wrong: false,
          },
          ...there.get(),
        ]);
      // Each part of a device comes on its own.
      else if (values[6] === 1 && !has.isKeyboard) change(address, { isKeyboard: true });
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
    dispose() {
      unfollow();
      for (const { rest } of tries.values()) if (rest) clearTimeout(rest);
      tries.clear();
    },
  };
}
