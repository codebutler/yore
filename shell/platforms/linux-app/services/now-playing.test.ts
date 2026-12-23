import { expect, test } from "bun:test";
import type { DBusInterface } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import type {
  DBusMessage,
  DBusValue,
  Variant,
} from "../../../../sdk/platform/native/linux/dbus/wire.ts";
import type { NowPlaying } from "../../../../sdk/platform/now-playing.ts";
import { servePlayer } from "./now-playing.ts";

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

function rig(taken: readonly string[] = []) {
  const calls: string[] = [];
  const told: { member: string; body: readonly DBusValue[] }[] = [];
  let served: readonly DBusInterface[] = [];
  const names = new Set<string>();
  const bus = {
    serve(_path: string, interfaces: readonly DBusInterface[]) {
      served = interfaces;
      return () => {
        served = [];
      };
    },
    own(name: string) {
      if (taken.includes(name)) return Promise.resolve(false);
      names.add(name);
      return Promise.resolve(true);
    },
    disown: (name: string) => void names.delete(name),
    emit: (_p: string, _i: string, member: string, answer?: { body: readonly DBusValue[] }) =>
      void told.push({ member, body: answer?.body ?? [] }),
  };
  const note = (what: string) => () => void calls.push(what);
  const first: NowPlaying = { title: "Canon", state: "playing", duration: 100 };
  const player = servePlayer(
    bus,
    { id: "amp", label: "Amp", raise: note("raise"), quit: note("quit") },
    {
      play: note("play"),
      pause: note("pause"),
      stop: note("stop"),
      next: note("next"),
      previous: note("previous"),
      seek: (seconds) => void calls.push(`seek ${String(seconds)}`),
      position: () => 30,
    },
    first,
    7,
  );
  const call = (member: string, ...args: DBusValue[]) => {
    for (const each of served) {
      const method = each.methods?.[member];
      if (method) return method.call(args, {} as DBusMessage);
    }
    throw new Error(`No ${member}`);
  };
  const read = (name: string) =>
    served.find((each) => each.properties?.[name])?.properties?.[name]?.read();
  return { player, calls, told, names, call, read, first };
}

test("a player says what it plays, and does what it is asked", async () => {
  const { player, calls, told, names, call, read, first } = rig();
  await settled();
  expect([...names]).toEqual(["org.mpris.MediaPlayer2.yore.amp"]);
  expect(read("PlaybackStatus")).toBe("Playing");
  expect(read("Position")).toBe(30_000_000n);
  const about = read("Metadata") as Map<string, Variant>;
  expect(about.get("xesam:title")?.value).toBe("Canon");
  expect(about.get("mpris:length")?.value).toBe(100_000_000n);

  void call("PlayPause");
  player.update({ ...first, state: "paused" });
  expect(told[0]?.member).toBe("PropertiesChanged");
  void call("PlayPause");
  void call("Next");
  expect(calls).toEqual(["pause", "play", "next"]);

  player.dispose();
  expect(names.size).toBe(0);
});

test("a jump stays within the piece it was meant for", () => {
  const { player, calls, call, read, first } = rig();
  void call("Seek", 5_000_000n);
  void call("Seek", -90_000_000n);
  void call("Seek", 90_000_000n);
  expect(calls).toEqual(["seek 35", "seek 0", "next"]);
  calls.length = 0;
  const of = (read("Metadata") as Map<string, Variant>).get("mpris:trackid")?.value ?? "";
  void call("SetPosition", of, 12_000_000n);
  void call("SetPosition", of, 101_000_000n);
  player.update({ ...first, title: "Another" });
  void call("SetPosition", of, 12_000_000n);
  expect(calls).toEqual(["seek 12"]);
});

test("a second player of the same app has a name of its own", async () => {
  const { names } = rig(["org.mpris.MediaPlayer2.yore.amp"]);
  await settled();
  expect([...names]).toEqual(["org.mpris.MediaPlayer2.yore.amp.instance7"]);
});
