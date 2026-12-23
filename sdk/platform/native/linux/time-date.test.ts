import { expect, test } from "bun:test";
import { DBusError, type DBusCall, type DBusConnection } from "./dbus/connection.ts";
import { readClock, systemClock } from "./time-date.ts";

function bus(answer: (call: DBusCall) => Promise<readonly never[]>) {
  const calls: DBusCall[] = [];
  const connection = {
    subscribe: () => () => {},
    call(call: DBusCall) {
      calls.push(call);
      return answer(call);
    },
  } as unknown as DBusConnection;
  return { calls, host: systemClock(() => Promise.resolve(connection)) };
}

test("a computer with nothing that asks the network says so", () => {
  const all = { Timezone: "Europe/Berlin", CanNTP: true, NTP: true, NTPSynchronized: true };
  expect(readClock(all)).toEqual({ zone: "Europe/Berlin", network: true, synchronized: true });
  expect(readClock({ ...all, NTP: false }).network).toBe(false);
  expect(readClock({ Timezone: "", CanNTP: false }).network).toBeNull();
});

test("the time is set in microseconds, and the user may be asked first", async () => {
  const { calls, host } = bus(() => Promise.resolve([]));
  expect(await host.setTime(new Date(1_800_000_000_123))).toBe(true);
  expect(calls[0]).toMatchObject({
    member: "SetTime",
    signature: "xbb",
    body: [1_800_000_000_123_000n, false, true],
    timeout: 0,
    interactive: true,
  });
});

test("what the user did not allow is no error; anything else is", async () => {
  const refused = bus(() =>
    Promise.reject(new DBusError("org.freedesktop.DBus.Error.AccessDenied", "Permission denied")),
  );
  expect(await refused.host.setZone("Asia/Tokyo")).toBe(false);
  const wrong = bus(() =>
    Promise.reject(new DBusError("org.freedesktop.DBus.Error.InvalidArgs", "Invalid time zone")),
  );
  await expect(wrong.host.setZone("Moon/Base")).rejects.toThrow("Invalid time zone");
});
