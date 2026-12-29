import { expect, test } from "bun:test";
import type { DBusConnection } from "./dbus/connection.ts";
import { Variant } from "./dbus/wire.ts";
import { holdPowerKey, type PowerKey } from "./power-key.ts";

const logind = (does: string) =>
  ({
    call: () => Promise.resolve([new Map([["HandlePowerKey", new Variant("s", does)]])]),
  }) as unknown as DBusConnection;

const until = async (key: PowerKey, held: boolean) => {
  for (let i = 0; i < 600 && key.held() !== held; i++) await Bun.sleep(10);
  expect(key.held()).toBe(held);
};

test("the key is the desktop's while it says that it runs", async () => {
  const key = holdPowerKey(logind("poweroff"), { inhibit: [], beatMs: 100, silenceSec: 3 });
  expect(key.held()).toBe(false);
  await until(key, true);
  // Longer than one that says nothing would keep it.
  await Bun.sleep(4000);
  expect(key.held()).toBe(true);
  key.dispose();
  expect(key.held()).toBe(false);
});

test("a desktop that says nothing for a while loses it, and takes it again", async () => {
  const againMs = { ended: 50, refused: 60_000 };
  const options = { inhibit: [], beatMs: 60_000, silenceSec: 1, againMs };
  const key = holdPowerKey(logind("poweroff"), options);
  await until(key, true);
  await until(key, false);
  await until(key, true);
  key.dispose();
});

test("it stays with logind where that refuses, or was told to do something else", async () => {
  const refused = holdPowerKey(logind("poweroff"), { inhibit: ["false"] });
  const missing = holdPowerKey(logind("poweroff"), { inhibit: ["/no/such/program"] });
  const other = holdPowerKey(logind("suspend"), { inhibit: [] });
  await Bun.sleep(300);
  for (const key of [refused, missing, other]) {
    expect(key.held()).toBe(false);
    key.dispose();
  }
});
