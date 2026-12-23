// Keeping the screen on: a program that plays a movie asks over D-Bus, by the
// old name most know (`org.freedesktop.ScreenSaver`) or through the portal.
// What it holds ends when it says so, or with it.
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { ScreenHolder } from "../../../sdk/platform/screen-holders.ts";
import { number, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";

const NAME = "org.freedesktop.ScreenSaver";
const PATHS = ["/org/freedesktop/ScreenSaver", "/ScreenSaver"];
const BUS = "org.freedesktop.DBus";

export interface StayAwake {
  /** Keeps the screen on for a program until released. */
  hold(by: ScreenHolder): () => void;
  lock(): void;
  /** Whether a saver plays, or the screen is locked. */
  active(): boolean;
}

export async function serveScreenSaver(bus: DBusConnection, screen: StayAwake) {
  const holds = new Map<number, { readonly of: string; readonly release: () => void }>();
  let last = 0;
  const end = (cookie: number) => {
    const held = holds.get(cookie);
    holds.delete(cookie);
    held?.release();
  };
  const iface: DBusInterface = {
    name: NAME,
    methods: {
      Inhibit: {
        in: "ss",
        out: "u",
        call([who, why], { sender }) {
          last = last >= 0x7fffffff ? 1 : last + 1;
          holds.set(last, {
            of: text(sender),
            release: screen.hold({ who: text(who), why: text(why) }),
          });
          return [last];
        },
      },
      UnInhibit: {
        in: "u",
        out: "",
        call([cookie], { sender }) {
          // Only who holds it lets it go.
          if (holds.get(number(cookie))?.of === sender) end(number(cookie));
          return undefined;
        },
      },
      GetActive: { in: "", out: "b", call: () => [screen.active()] },
      Lock: {
        in: "",
        out: "",
        call() {
          screen.lock();
          return undefined;
        },
      },
    },
  };
  const stops = PATHS.map((path) => bus.serve(path, [iface]));
  stops.push(
    bus.subscribe({ sender: BUS, interface: BUS, member: "NameOwnerChanged" }, ({ body }) => {
      const [name, , owner] = body ?? [];
      if (owner !== "") return;
      for (const [cookie, { of }] of holds) if (of === name) end(cookie);
    }),
  );
  const release = () => {
    for (const cookie of Array.from(holds.keys())) end(cookie);
    for (const stop of stops) stop();
  };
  if (!(await bus.own(NAME))) {
    release();
    throw new Error("Another program answers for the screen saver");
  }
  return () => {
    bus.disown(NAME);
    release();
  };
}
