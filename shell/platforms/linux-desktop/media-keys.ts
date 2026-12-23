// The keyboard's play keys, for whichever player the user listens to
// (`org.mpris.MediaPlayer2.*`): one that plays, else the one that last did.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { list, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { Variant } from "../../../sdk/platform/native/linux/dbus/wire.ts";

const PLAYERS = "org.mpris.MediaPlayer2.";
const PLAYER = "org.mpris.MediaPlayer2.Player";
const PATH = "/org/mpris/MediaPlayer2";

/** The evdev codes of the keys, and what each asks of a player. */
export const PLAY_KEYS: ReadonlyMap<number, string> = new Map([
  [163, "Next"],
  [164, "PlayPause"],
  [165, "Previous"],
  [166, "Stop"],
  [200, "Play"],
  [201, "Pause"],
  [207, "Play"],
]);

export function createMediaKeys(bus: DBusConnection): (member: string) => Promise<void> {
  let last = "";
  const status = async (destination: string) => {
    const [value] = await bus.call({
      destination,
      path: PATH,
      interface: "org.freedesktop.DBus.Properties",
      member: "Get",
      signature: "ss",
      body: [PLAYER, "PlaybackStatus"],
      timeout: 1000,
    });
    return text(value instanceof Variant ? value.value : value);
  };
  return async (member) => {
    const [names] = await bus.call({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "ListNames",
    });
    const players = await Promise.all(
      list(names)
        .map(text)
        .filter((name) => name.startsWith(PLAYERS))
        .map(async (name) => ({ name, status: await status(name).catch(() => "") })),
    );
    const player =
      players.find((each) => each.status === "Playing") ??
      players.find((each) => each.name === last) ??
      players.find((each) => each.status === "Paused") ??
      players[0];
    if (!player) return;
    last = player.name;
    await bus.call({ destination: player.name, path: PATH, interface: PLAYER, member });
  };
}
