import { expect, test } from "bun:test";
import {
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { lazyBus } from "./bus.ts";

test("one connection is kept, but not one that failed", async () => {
  let tries = 0;
  let closed = 0;
  const bus = lazyBus(
    () => "",
    () =>
      ++tries === 1
        ? Promise.reject(new Error("no bus yet"))
        : Promise.resolve({ close: () => void closed++ } as unknown as DBusConnection),
  );
  expect(await bus.open().catch(String)).toContain("no bus yet");
  expect(await bus.open()).toBe(await bus.open());
  expect(tries).toBe(2);
  bus.close();
  await Promise.resolve();
  expect(closed).toBe(1);
});

test("where there is no session, who asks is told, and may ask again", async () => {
  const bus = lazyBus(() => sessionBusAddress({}));
  expect(await bus.open().catch(String)).toContain("no session bus");
  expect(await bus.open().catch(String)).toContain("no session bus");
  bus.close();
});
