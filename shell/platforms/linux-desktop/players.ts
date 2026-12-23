// The programs that play something (`org.mpris.MediaPlayer2.*`: a browser, a
// music player, a video), and which of them the user listens to: the one that
// began last of those that play, else the one that played last.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  list,
  properties,
  readProperties,
  text,
  type Properties,
} from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { signal, type ReadSignal } from "../../../sdk/std/signal.ts";

const NAMES = "org.mpris.MediaPlayer2.";
const ROOT = "org.mpris.MediaPlayer2";
const PLAYER = "org.mpris.MediaPlayer2.Player";
const PATH = "/org/mpris/MediaPlayer2";
const BUS = "org.freedesktop.DBus";
const PROPERTIES = "org.freedesktop.DBus.Properties";

export interface Player {
  /** Its name on the bus. */
  readonly name: string;
  /** What the program calls itself, and its desktop entry. */
  readonly program: string;
  readonly entry: string;
  readonly state: "playing" | "paused" | "stopped";
  /** What it plays; "" where it does not say. */
  readonly title: string;
  readonly artist: string;
  readonly canPause: boolean;
  readonly canNext: boolean;
  readonly canPrevious: boolean;
  readonly canRaise: boolean;
}

/** What the program says of itself (`root`) and of what it plays (`about`). */
export function readPlayer(name: string, root: Properties, about: Properties): Player {
  const piece = properties(about["Metadata"]);
  const status = text(about["PlaybackStatus"]);
  // An address is no title: a player that knows none may give one.
  const title = text(piece["xesam:title"]);
  const steers = about["CanControl"] !== false;
  return {
    name,
    program: text(root["Identity"]) || (name.slice(NAMES.length).split(".")[0] ?? ""),
    entry: text(root["DesktopEntry"]).replace(/\.desktop$/, ""),
    state: status === "Playing" ? "playing" : status === "Paused" ? "paused" : "stopped",
    title,
    artist: list(piece["xesam:artist"]).map(text).filter(Boolean).join(", "),
    canPause: steers && about["CanPause"] !== false,
    canNext: steers && about["CanGoNext"] !== false,
    canPrevious: steers && about["CanGoPrevious"] !== false,
    canRaise: root["CanRaise"] === true,
  };
}

export interface Players {
  /** The one the user listens to; null: none has played since they logged in. */
  readonly current: ReadSignal<Player | null>;
  /** Asks the one a play key is for. */
  tell(member: string): Promise<void>;
  /** Shows the player's window. */
  raise(player: Player): Promise<void>;
  dispose(): void;
}

export function followPlayers(bus: DBusConnection): Players {
  const players = new Map<string, Player>();
  /** Those that have played, the last to begin at the end. */
  let heard: readonly string[] = [];
  const current = signal<Player | null>(null);
  let disposed = false;

  const choose = () => {
    const known = heard.flatMap((name) => players.get(name) ?? []);
    const next = known.filter((each) => each.state === "playing").at(-1) ?? known.at(-1) ?? null;
    if (JSON.stringify(next) !== JSON.stringify(current.get())) current.set(next);
  };
  const forget = (name: string) => {
    players.delete(name);
    heard = heard.filter((each) => each !== name);
  };
  /** One reading at a time for each, and one more for what changed meanwhile. */
  const reading = new Map<string, boolean>();
  const read = async (name: string): Promise<void> => {
    if (reading.has(name)) {
      reading.set(name, true);
      return;
    }
    reading.set(name, false);
    try {
      const [root, about] = await Promise.all([
        readProperties(bus, name, PATH, ROOT),
        readProperties(bus, name, PATH, PLAYER),
      ]);
      if (disposed || !reading.has(name)) return;
      const now = readPlayer(name, root, about);
      const began = now.state === "playing" && players.get(name)?.state !== "playing";
      players.set(name, now);
      if (began) heard = [...heard.filter((each) => each !== name), name];
    } catch {
      // It just ended, or does not answer: what is known of it stays.
    }
    const again = reading.get(name) === true;
    reading.delete(name);
    choose();
    if (again && !disposed) await read(name);
  };

  const ready = bus
    .call({ destination: BUS, path: "/org/freedesktop/DBus", interface: BUS, member: "ListNames" })
    .then(([names]) =>
      Promise.all(
        list(names)
          .map(text)
          .filter((name) => name.startsWith(NAMES))
          .map(read),
      ),
    );
  ready.catch((error: unknown) => {
    if (!disposed) console.warn("[linux-desktop] who plays is not known:", String(error));
  });
  const stops = [
    bus.subscribe(
      { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
      ({ body = [] }) => {
        const [name, , owner] = body.map(text);
        if (!name?.startsWith(NAMES)) return;
        if (owner) void read(name);
        else {
          reading.delete(name);
          forget(name);
          choose();
        }
      },
    ),
    // The sender is a number, not the name: whichever it was, few are asked.
    bus.subscribe({ path: PATH, interface: PROPERTIES, member: "PropertiesChanged" }, () => {
      for (const name of new Set([...players.keys(), ...reading.keys()])) void read(name);
    }),
  ];

  const ask = async (name: string, iface: string, member: string) => {
    await bus.call({ destination: name, path: PATH, interface: iface, member });
  };
  return {
    current,
    async tell(member) {
      await ready;
      // One that has not played yet is started by the key.
      const player =
        current.get() ?? [...players.values()].find((each) => each.state === "paused") ??
        [...players.values()][0];
      if (player) await ask(player.name, PLAYER, member);
    },
    raise: (player) => ask(player.name, ROOT, "Raise"),
    dispose() {
      disposed = true;
      for (const stop of stops) stop();
    },
  };
}
