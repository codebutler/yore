import { expect, test } from "bun:test";
import type { DBusConnection, DBusMatch } from "./dbus/connection.ts";
import { text } from "./dbus/objects.ts";
import type { DBusMessage, DBusValue } from "./dbus/wire.ts";
import { followLoginSession } from "./login-session.ts";

/** logind, knowing the sessions in `known` by the name each is asked by. */
function logind(known: Readonly<Record<string, string>>) {
  const listeners: { match: DBusMatch; listener: (message: DBusMessage) => void }[] = [];
  const hinted: string[] = [];
  const bus = {
    subscribe(match: DBusMatch, listener: (message: DBusMessage) => void) {
      listeners.push({ match, listener });
      return () => {};
    },
    call({ path, member, body = [] }: { path: string; member: string; body?: DBusValue[] }) {
      if (member === "SetLockedHint") {
        hinted.push(path);
        return Promise.resolve([]);
      }
      const found = known[text(body[0])];
      return found
        ? Promise.resolve([found])
        : Promise.reject(new Error("Caller does not belong to any known session"));
    },
  } as unknown as DBusConnection;
  return {
    bus,
    hinted,
    say: (member: string, path: string, ...body: DBusValue[]) => {
      for (const { match, listener } of listeners)
        if (match.member === member && (match.path ?? path) === path)
          listener({ body } as unknown as DBusMessage);
    },
  };
}

async function follow(id: string, known: Readonly<Record<string, string>>) {
  const { bus, hinted, say } = logind(known);
  const heard: string[] = [];
  const session = await followLoginSession(bus, {
    id,
    lock: () => void heard.push("lock"),
    unlock: () => void heard.push("unlock"),
    sleeping() {
      heard.push("sleep");
      return Promise.resolve();
    },
    awake: () => void heard.push("awake"),
  });
  session.setLocked(true);
  say("Lock", "/session/2");
  say("Lock", "/session/9");
  say("PrepareForSleep", "/org/freedesktop/login1", true);
  say("PrepareForSleep", "/org/freedesktop/login1", false);
  session.dispose();
  return { heard, hinted };
}

test("a desktop that is not told its session follows the one on the screen", async () => {
  const mine = { heard: ["lock", "sleep", "awake"], hinted: ["/session/2"] };
  expect(await follow("2", { "2": "/session/2" })).toEqual(mine);
  expect(await follow("", { auto: "/session/2" })).toEqual(mine);
  expect(await follow("gone", { auto: "/session/2" })).toEqual(mine);
});

test("one with no session at all still locks before the computer sleeps", async () => {
  expect(await follow("", {})).toEqual({ heard: ["sleep", "awake"], hinted: [] });
});
