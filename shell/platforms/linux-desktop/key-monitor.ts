// The keyboard as a screen reader has it (org.freedesktop.a11y.KeyboardMonitor,
// what Orca asks of a Wayland desktop): it has keys of its own, says letters as
// they are typed, and stops talking at the press of one. So it hears every key,
// which nobody else may: only Orca can ask, only while the user has it on
// (`isOn`), and what it hears goes to it alone. While a password is typed it
// hears the keys it has for its own and no other.
import {
  DBusError,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, number, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import type { NativeSkiaEvent } from "../../../sdk/platform/native/skia/objects.ts";

const NAME = "org.freedesktop.a11y.Manager";
const PATH = "/org/freedesktop/a11y/Manager";
const MONITOR = "org.freedesktop.a11y.KeyboardMonitor";
/** The name Orca takes before it asks. */
const ORCA = "org.gnome.Orca.KeyboardMonitor";
const BUS = "org.freedesktop.DBus";
const KEY_DOWN = 6;
const KEY_UP = 7;

/** A key as xkb has it, and what was held before it. */
interface Key {
  readonly evdev: number;
  readonly down: boolean;
  readonly symbol: number;
  readonly held: number;
  readonly character: number;
}

interface Asked {
  readonly by: string;
  /** Every key is the reader's, and no program's. */
  all: boolean;
  /** It hears every key. */
  hears: boolean;
  /** The symbols of its own modifiers: with one held, every key is its own. */
  own: readonly number[];
  /** Its shortcuts: a symbol, and what is held with it. */
  shortcuts: readonly { readonly symbol: number; readonly held: number }[];
}

export interface KeyMonitor {
  /** Tells the reader of a key; true: it is the reader's and nobody else's. */
  take(event: Pick<NativeSkiaEvent, "values">): boolean;
  /** Answers Orca on the session bus; resolves with the stop. */
  serve(bus: DBusConnection): Promise<() => void>;
  /** The user turned the reader on or off. */
  changed(): void;
}

export function createKeyMonitor(options: {
  /** Whether the user has the screen reader on. */
  isOn(): boolean;
  /** Whether what is typed now is nobody's to hear. */
  isSecret(): boolean;
  /** Has the keys that type these symbols do nothing by themselves. */
  give(symbols: readonly number[]): void;
}): KeyMonitor {
  let asked: Asked | null = null;
  let tell: ((key: Key, to: string) => void) | null = null;
  /** The reader's keys that are down, with the symbol each had. */
  const taken = new Map<number, number>();
  let given = "";

  const give = () => {
    const symbols = asked && options.isOn() ? asked.own : [];
    if (given === symbols.join()) return;
    given = symbols.join();
    options.give(symbols);
  };
  const forget = () => {
    asked = null;
    give();
  };
  const isItsOwn = ({ own, shortcuts }: Asked, { symbol, held }: Key) =>
    [...taken.values()].some((each) => own.includes(each)) ||
    shortcuts.some((each) => each.symbol === symbol && each.held === held);

  return {
    changed: give,
    take({ values }) {
      const kind = values[0] ?? 0;
      if (kind !== KEY_DOWN && kind !== KEY_UP) return false;
      const key: Key = {
        evdev: values[13] ?? 0,
        down: kind === KEY_DOWN,
        symbol: values[10] ?? 0,
        held: values[11] ?? 0,
        character: values[4] ?? 0,
      };
      /** It did nothing here: whatever becomes of the reader, nobody else gets
       *  it. */
      const isGiven = values[5] === 1;
      const was = taken.has(key.evdev);
      if (!key.down) taken.delete(key.evdev);
      const to = options.isOn() ? asked : null;
      if (!to) return isGiven || was;
      const secret = options.isSecret();
      // Its modifier pressed twice is the key itself.
      const itself = !isGiven && to.own.includes(key.symbol);
      const mine =
        isGiven || was || (key.down && !itself && (isItsOwn(to, key) || (to.all && !secret)));
      // Someone at another computer has keys without a symbol here.
      if (key.symbol && (mine || (to.hears && !secret))) tell?.(key, to.by);
      if (mine && key.down) taken.set(key.evdev, key.symbol);
      return mine;
    },
    async serve(bus) {
      const ownerOf = (name: string) =>
        bus
          .call({
            destination: BUS,
            path: "/org/freedesktop/DBus",
            interface: BUS,
            member: "GetNameOwner",
            signature: "s",
            body: [name],
          })
          .then(
            ([owner]) => text(owner),
            () => "",
          );
      /** What `sender` asks from now on; refused to all but Orca. */
      const from = async (sender: string | undefined): Promise<Asked> => {
        if (!sender || !options.isOn() || (await ownerOf(ORCA)) !== sender)
          throw new DBusError(`${BUS}.Error.AccessDenied`, "Only for the screen reader in use");
        if (asked?.by !== sender)
          asked = { by: sender, all: false, hears: false, own: [], shortcuts: [] };
        return asked;
      };
      const method = (set: (asked: Asked) => void) => ({
        in: "",
        out: "",
        async call(_args: unknown, { sender }: { readonly sender?: string }) {
          set(await from(sender));
          return undefined;
        },
      });
      tell = ({ down, held, symbol, character, evdev }, to) => {
        bus.emit(
          PATH,
          MONITOR,
          "KeyEvent",
          // xkb's numbers of keys are evdev's and 8.
          { signature: "buuuq", body: [!down, held, symbol, character, evdev + 8] },
          to,
        );
      };
      const unserve = bus.serve(PATH, [
        {
          name: MONITOR,
          signals: { KeyEvent: "buuuq" },
          methods: {
            GrabKeyboard: method((mine) => {
              mine.all = true;
            }),
            UngrabKeyboard: method((mine) => {
              mine.all = false;
            }),
            WatchKeyboard: method((mine) => {
              mine.hears = true;
            }),
            UnwatchKeyboard: method((mine) => {
              mine.hears = false;
            }),
            SetKeyGrabs: {
              in: "aua(uu)",
              out: "",
              async call([own, shortcuts], { sender }) {
                const mine = await from(sender);
                mine.own = list(own).map(number);
                mine.shortcuts = list(shortcuts).map((each) => {
                  const [symbol, held] = list(each);
                  return { symbol: number(symbol), held: number(held) };
                });
                give();
                return undefined;
              },
            },
          },
        },
      ]);
      const unfollow = bus.subscribe(
        { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
        ({ body = [] }) => {
          const [name, , after] = body.map(text);
          if (asked && ((name === ORCA && after !== asked.by) || (name === asked.by && !after)))
            forget();
        },
      );
      const stop = () => {
        unserve();
        unfollow();
        tell = null;
        forget();
      };
      if (!(await bus.own(NAME))) {
        stop();
        throw new Error(`Another program answers as ${NAME}`);
      }
      return () => {
        bus.disown(NAME);
        stop();
      };
    },
  };
}
