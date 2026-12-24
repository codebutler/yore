import { expect, test } from "bun:test";
import type {
  DBusCall,
  DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import type { DBusMessage, DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { playingLook } from "./playing-tray.ts";
import { followPlayers, readPlayer } from "./players.ts";

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const NAME = "org.mpris.MediaPlayer2.";

/** A bus with players on it, each only its state. */
function rig(states: Record<string, string>) {
  const calls: string[] = [];
  const listeners = new Map<string, (message: DBusMessage) => void>();
  const bus = {
    call({ destination, member, body = [] }: DBusCall): Promise<readonly DBusValue[]> {
      if (member === "ListNames")
        return Promise.resolve([["org.other", ...Object.keys(states).map((each) => NAME + each)]]);
      const player = destination.slice(NAME.length);
      if (member === "GetAll") {
        const about: [string, DBusValue][] =
          body[0] === "org.mpris.MediaPlayer2"
            ? [["Identity", player]]
            : [["PlaybackStatus", states[player] ?? ""]];
        return Promise.resolve([new Map(about)]);
      }
      calls.push(`${player} ${member}`);
      return Promise.resolve([]);
    },
    subscribe({ member = "" }: { member?: string }, listener: (message: DBusMessage) => void) {
      listeners.set(member, listener);
      return () => listeners.delete(member);
    },
  };
  const tell = async (member: string, ...body: DBusValue[]) => {
    listeners.get(member)?.({ body } as unknown as DBusMessage);
    await settled();
  };
  return {
    calls,
    players: followPlayers(bus as unknown as DBusConnection),
    set: (player: string, state: string) => {
      states[player] = state;
      return tell("PropertiesChanged");
    },
    gone: (player: string) => {
      Reflect.deleteProperty(states, player);
      return tell("NameOwnerChanged", NAME + player, ":1.2", "");
    },
  };
}

test("the keys and the tray are for the player that began last, then for the one heard last", async () => {
  const { players, set, gone, calls } = rig({ web: "Paused", music: "Playing" });
  await settled();
  const now = () => players.current.get()?.name.slice(NAME.length) ?? null;
  expect(now()).toBe("music");
  await set("web", "Playing");
  expect(now()).toBe("web");
  await set("web", "Paused");
  expect(now()).toBe("music");
  await set("music", "Paused");
  expect(now()).toBe("web");
  await players.tell("PlayPause");
  await gone("web");
  expect(now()).toBe("music");
  await gone("music");
  expect(now()).toBeNull();
  expect(calls).toEqual(["web PlayPause"]);
  players.dispose();
});

test("one that has not played yet is started by the key, and is not in the tray", async () => {
  const { players, calls } = rig({ music: "Stopped", web: "Paused" });
  await settled();
  expect(players.current.get()).toBeNull();
  await players.tell("Play");
  expect(calls).toEqual(["web Play"]);
  players.dispose();
});

test("the tray says what plays, and a program's long names stay on their line", () => {
  const ask = { tell() {}, raise() {} };
  const of = (about: Record<string, DBusValue>, root: Record<string, DBusValue> = {}) =>
    playingLook(readPlayer(`${NAME}tune.instance7`, root, about), ask);
  const piece = new Map<string, DBusValue>([
    ["xesam:title", "Canon\nin D"],
    ["xesam:artist", ["A", "B"]],
  ]);
  expect(of({ PlaybackStatus: "Playing", Metadata: piece })).toMatchObject({
    icon: "px-music",
    label: "Canon in D — A, B (tune)",
  });
  expect(of({ PlaybackStatus: "Paused" }, { Identity: "Tune" })).toMatchObject({
    icon: "px-pause",
    label: "Tune, paused",
  });
  expect(of({ PlaybackStatus: "Stopped" })).toBeNull();
  // Amp and the like have an icon of their own.
  expect(of({ PlaybackStatus: "Playing" }, { DesktopEntry: "computer.yore.amp" })).toBeNull();
});
