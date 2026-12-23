import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DBusCall, DBusConnection } from "./dbus/connection.ts";
import { Variant } from "./dbus/wire.ts";
import {
  asksForFirstPassword,
  identifyAsker,
  lockedAfterLogin,
  lockedLogin,
  loginGavePassword,
  startKeyring,
} from "./keyring.ts";
import { SECRETS } from "./secret-service.ts";

const OO7 = { keyring: true, program: "/usr/lib/oo7-daemon", process: "7@1" };

let data = "";
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "yore-keyring-"));
});
afterEach(() => {
  rmSync(data, { recursive: true, force: true });
});
const put = (name: string) => {
  mkdirSync(dirname(join(data, name)), { recursive: true });
  writeFileSync(join(data, name), "");
};

function session(options: {
  owned?: boolean;
  activatable?: string[];
  collections?: Record<string, boolean>;
}) {
  const started: DBusCall[] = [];
  const bus = {
    call(call: DBusCall) {
      if (call.member === "NameHasOwner") return Promise.resolve([options.owned === true]);
      if (call.member === "ListActivatableNames")
        return Promise.resolve([options.activatable ?? []]);
      if (call.member === "GetAll") {
        const collections = options.collections ?? {};
        const locked = collections[call.path];
        return Promise.resolve([
          new Map(
            locked === undefined
              ? [["Collections", new Variant("ao", Object.keys(collections))]]
              : [["Locked", new Variant("b", locked)]],
          ),
        ]);
      }
      started.push(call);
      return Promise.resolve(["/job"]);
    },
  } as unknown as DBusConnection;
  return { bus, started };
}

test("oo7 is started where nothing else keeps passwords", async () => {
  const { bus, started } = session({});
  put("keyrings/v1/login.keyring");
  expect(await startKeyring(bus, data)).toBe("started");
  expect(started).toMatchObject([{ member: "StartUnit", body: ["oo7-daemon.service", "replace"] }]);
});

test("another keyring is left alone, running or not", async () => {
  const running = session({ owned: true });
  expect(await startKeyring(running.bus, data)).toBe("running");
  const waiting = session({ activatable: ["org.x", SECRETS] });
  expect(await startKeyring(waiting.bus, data)).toBe("another");
  expect([...running.started, ...waiting.started]).toEqual([]);
});

test("what another keyring kept is not copied unasked", async () => {
  put("keyrings/login.keyring");
  put("kwalletd/kdewallet.kwl");
  const { bus, started } = session({});
  expect(await startKeyring(bus, data)).toEqual({
    others: [join(data, "keyrings/login.keyring"), join(data, "kwalletd/kdewallet.kwl")],
  });
  expect(started).toEqual([]);
  // The user had it copied: oo7 leaves this beside each.
  put("keyrings/login.keyring.migrated");
  put("kwalletd/kdewallet.kwl.migrated");
  expect(await startKeyring(bus, data)).toBe("started");
});

test("the first password of all is told from one that is known", async () => {
  const path = "/org/freedesktop/secrets/collection";
  const fresh = session({ collections: { [`${path}/login`]: true, [`${path}/session`]: false } });
  expect(await asksForFirstPassword(fresh.bus, data, OO7)).toBe(true);
  const two = session({ collections: { [`${path}/login`]: true, [`${path}/work`]: true } });
  expect(await asksForFirstPassword(two.bus, data, OO7)).toBe(false);
  const open = session({ collections: { [`${path}/login`]: false, [`${path}/work`]: true } });
  expect(await asksForFirstPassword(open.bus, data, OO7)).toBe(false);
  for (const other of [
    { ...OO7, keyring: false },
    { ...OO7, program: "/usr/bin/gnome-keyring-daemon" },
  ])
    expect(await asksForFirstPassword(fresh.bus, data, other)).toBe(false);
  put("keyrings/v1/login.keyring");
  expect(await asksForFirstPassword(fresh.bus, data, OO7)).toBe(false);
});

test("a program that has the keyring's names is not the keyring", async () => {
  const bus = {
    call: ({ member }: DBusCall) => Promise.resolve([member === "GetNameOwner" ? ":1.7" : 7]),
  } as unknown as DBusConnection;
  // A file of the user's own, by the name of the real one.
  put("oo7-daemon");
  put("proc/7/stat");
  writeFileSync(join(data, "proc/7/stat"), `7 (oo7) S${" 0".repeat(18)} 42 0`);
  symlinkSync(join(data, "oo7-daemon"), join(data, "proc/7/exe"));
  expect(await identifyAsker(bus, ":1.7", join(data, "proc"))).toEqual({
    keyring: false,
    program: join(data, "oo7-daemon"),
    process: "7@42",
  });
});

test("a login keyring is asked about when it is locked and holds something", async () => {
  let looks = 0;
  const bus = {
    call: () => Promise.reject(new Error("no owner")),
  } as unknown as DBusConnection;
  const waits: number[] = [];
  const wait = (ms: number) => {
    waits.push(ms);
    return Promise.resolve();
  };
  const collections = () => {
    looks++;
    return Promise.resolve([]);
  };
  expect(await lockedAfterLogin(bus, { collections }, { wait })).toBeNull();
  expect([looks, waits.length > 10]).toEqual([0, true]);
  const login = {
    path: "/org/freedesktop/secrets/collection/login",
    label: "Login",
    locked: true,
    isDefault: true,
    size: 1,
  };
  const of = (...all: object[]) => ({
    collections: () => Promise.resolve(all as (typeof login)[]),
  });
  expect(await lockedLogin(of(login))).toEqual(login);
  expect(await lockedLogin(of({ ...login, size: 0 }))).toBeNull();
  expect(await lockedLogin(of({ ...login, locked: false }))).toBeNull();
  expect(await lockedLogin(of({ ...login, path: "/other" }))).toBeNull();
});

test("a login says whether it gave a password", () => {
  expect(loginGavePassword(data)).toBe(false);
  put("oo7-daemon-login.sock");
  expect(loginGavePassword(data)).toBe(true);
});
