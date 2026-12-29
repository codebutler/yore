import { expect, test } from "bun:test";
import type { DBusConnection } from "./dbus/connection.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { followOnBattery, readBattery } from "./power.ts";

test("the computer runs on its battery only when UPower says so", async () => {
  let says: DBusValue | undefined = false;
  let changed = () => {};
  const bus = {
    subscribe(_match: unknown, listener: () => void) {
      changed = listener;
      return () => {};
    },
    call: () =>
      says === undefined
        ? Promise.reject(new Error("The name is not activatable"))
        : Promise.resolve([new Map([["OnBattery", new Variant("b", says)]])]),
  } as unknown as DBusConnection;
  const heard: boolean[] = [];
  const stop = followOnBattery(bus, (on) => heard.push(on));
  for (const next of [true, undefined]) {
    await Bun.sleep(0);
    says = next;
    changed();
  }
  await Bun.sleep(0);
  stop();
  expect(heard).toEqual([false, true, false]);
  // A battery that does not say what it does is still shown.
  expect(readBattery({ IsPresent: true, State: 0, Percentage: 40 })?.charging).toBe(false);
});
