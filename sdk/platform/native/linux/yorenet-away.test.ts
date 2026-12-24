import { expect, test } from "bun:test";
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";
import { goesOnAway, yoreNetAway } from "./yorenet-away.ts";

/** A user whose services are kept or not, and what is asked of systemd. */
function computer(start: { lingers: boolean; refuses?: string }) {
  let { lingers } = start;
  let enabled = false;
  let kept = false;
  const asked: string[] = [];
  const answers: Record<string, (body: readonly DBusValue[]) => readonly DBusValue[]> = {
    GetAll: () => [new Map([["Linger", lingers]])],
    GetUnitFileState: () => [enabled ? "enabled" : "disabled"],
    SetUserLinger: ([, on]) => {
      lingers = on === true;
      return [];
    },
    EnableUnitFiles: () => {
      enabled = true;
      return [];
    },
    DisableUnitFiles: () => {
      enabled = false;
      return [];
    },
    Reload: () => [],
  };
  const bus = {
    call({ member, body = [] }: { member: string; body?: readonly DBusValue[] }) {
      if (member !== "GetAll" && member !== "GetUnitFileState") asked.push(member);
      if (member === start.refuses) return Promise.reject(new Error("No."));
      return Promise.resolve(answers[member]?.(body) ?? []);
    },
  } as unknown as DBusConnection;
  const away = yoreNetAway({
    session: () => Promise.resolve(bus),
    system: () => Promise.resolve(bus),
    uid: 1000,
    kept: { get: () => kept, set: (on) => (kept = on) },
  });
  return { away, asked, bus, kept: () => kept, lingers: () => lingers };
}

test("the user's services are kept for it, and let go with it", async () => {
  const { away, lingers } = computer({ lingers: false });
  expect(await away.read()).toBe(false);
  await away.set(true);
  expect(await away.read()).toBe(true);
  expect(lingers()).toBe(true);
  await away.set(false);
  expect(await away.read()).toBe(false);
  expect(lingers()).toBe(false);
});

test("services that were kept before stay kept", async () => {
  const { away, asked, lingers } = computer({ lingers: true });
  await away.set(true);
  await away.set(false);
  expect(asked).not.toContain("SetUserLinger");
  expect(lingers()).toBe(true);
});

test("what cannot be switched on leaves nothing behind", async () => {
  const { away, lingers } = computer({ lingers: false, refuses: "EnableUnitFiles" });
  expect(await away.set(true).catch(String)).toContain("No.");
  expect(lingers()).toBe(false);
});

test("it is noted that they are kept before they are", async () => {
  const noted: boolean[] = [];
  const ada = computer({ lingers: false });
  const call = ada.bus.call.bind(ada.bus);
  ada.bus.call = (asked) => {
    if (asked.member === "SetUserLinger") noted.push(ada.kept());
    return call(asked);
  };
  await ada.away.set(true);
  expect(noted).toEqual([true]);
  // One that is refused is not noted.
  const eve = computer({ lingers: false, refuses: "SetUserLinger" });
  expect(await eve.away.set(true).catch(String)).toContain("No.");
  expect(eve.kept()).toBe(false);
});

test("off also ends one that runs, and the service itself hears whether it is on", async () => {
  const { away, asked, bus } = computer({ lingers: false });
  expect(await goesOnAway(bus)).toBe(false);
  await away.set(true);
  expect(await goesOnAway(bus)).toBe(true);
  await away.set(false);
  expect(asked).toContain("StopUnit");
  const { bus: broken } = computer({ lingers: true, refuses: "GetUnitFileState" });
  expect(await goesOnAway(broken)).toBe(false);
});
