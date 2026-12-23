import { expect, test } from "bun:test";
import {
  actOnComputer,
  blockersOf,
  computerActions,
  idleHolders,
  isAtTheScreen,
  wantsPassword,
} from "./computer-power.ts";
import type { DBusCall, DBusConnection } from "./dbus/connection.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";

/** logind, giving `answers` by the method that is called. */
function logind(answers: Readonly<Record<string, DBusValue>>) {
  const calls: DBusCall[] = [];
  const bus = {
    call(call: DBusCall) {
      calls.push(call);
      const answer = answers[call.member];
      return Promise.resolve(answer === undefined ? [] : [answer]);
    },
  } as unknown as DBusConnection;
  return { bus, calls };
}

test("what the hardware cannot do or the user may not is not offered; what needs leave is", async () => {
  const can = (CanPowerOff: string, CanReboot: string, CanSuspend: string) =>
    computerActions(logind({ CanPowerOff, CanReboot, CanSuspend }).bus);
  expect(await can("yes", "challenge", "na")).toEqual(["shutdown", "reboot"]);
  expect(await can("inhibitor-blocked", "no", "inhibited")).toEqual(["shutdown", "sleep"]);
});

test("those that stand against it are named once, and those that only delay it are not", async () => {
  const { bus } = logind({
    ListInhibitors: [
      ["shutdown:sleep", "pacman", "Installing packages", "block", 0, 10],
      ["shutdown", "pacman", "Installing packages", "block", 0, 11],
      ["sleep", "Yore", "Locking the screen", "delay", 1000, 12],
      ["sleep", "Backup", "", "block-weak", 1000, 13],
      ["handle-lid-switch", "Dock", "A screen is plugged in", "block", 1000, 14],
    ],
  });
  const pacman = { who: "pacman", why: "Installing packages" };
  expect(await blockersOf(bus, "reboot")).toEqual([pacman]);
  expect(await blockersOf(bus, "sleep")).toEqual([pacman, { who: "Backup", why: "" }]);
});

test("they are passed over only when the user said so, and nobody is asked when nobody is there", async () => {
  const { bus, calls } = logind({});
  await actOnComputer(bus, "shutdown");
  await actOnComputer(bus, "reboot", { despite: true });
  await actOnComputer(bus, "sleep", { alone: true });
  expect(calls.map(({ member, body, interactive }) => [member, body?.[0], interactive])).toEqual([
    ["PowerOffWithFlags", 0n, true],
    ["RebootWithFlags", 16n, true],
    ["SuspendWithFlags", 0n, undefined],
  ]);
});

test("another user's program has no say over this one's screen", async () => {
  const { bus } = logind({
    ListInhibitors: [
      ["idle", "Theirs", "", "block", 1001, 10],
      ["sleep:idle", "Backup", "Copying", "block", 0, 11],
      ["idle", "Mine", "", "block-weak", 1000, 12],
      ["idle", "Later", "", "delay", 1000, 13],
      ["sleep", "Awake", "", "block", 1000, 14],
    ],
  });
  expect(await idleHolders(bus, 1000)).toEqual([
    { who: "Backup", why: "Copying" },
    { who: "Mine", why: "" },
  ]);
});

test("a password the system will want is known before", async () => {
  const wants = (CanPowerOff: string) => wantsPassword(logind({ CanPowerOff }).bus, "shutdown");
  expect([await wants("challenge"), await wants("yes")]).toEqual([true, false]);
});

test("a login whose user switched away is not at the screen", async () => {
  const of = (active: boolean) =>
    isAtTheScreen(logind({ GetAll: new Map([["Active", new Variant("b", active)]]) }).bus);
  expect([await of(true), await of(false)]).toEqual([true, false]);
});
