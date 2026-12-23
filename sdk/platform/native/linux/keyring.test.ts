import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DBusCall, DBusConnection } from "./dbus/connection.ts";
import { Variant } from "./dbus/wire.ts";
import { asksForFirstPassword, startKeyring } from "./keyring.ts";
import { SECRETS } from "./secret-service.ts";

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
  expect(await asksForFirstPassword(fresh.bus, data)).toBe(true);
  const two = session({ collections: { [`${path}/login`]: true, [`${path}/work`]: true } });
  expect(await asksForFirstPassword(two.bus, data)).toBe(false);
  const open = session({ collections: { [`${path}/login`]: false, [`${path}/work`]: true } });
  expect(await asksForFirstPassword(open.bus, data)).toBe(false);
  put("keyrings/v1/login.keyring");
  expect(await asksForFirstPassword(fresh.bus, data)).toBe(false);
});
