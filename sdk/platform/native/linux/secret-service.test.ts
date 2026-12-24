import { expect, test } from "bun:test";
import {
  DBusError,
  type DBusCall,
  type DBusConnection,
  type DBusMatch,
} from "./dbus/connection.ts";
import { list, text } from "./dbus/objects.ts";
import { Variant, type DBusMessage, type DBusValue } from "./dbus/wire.ts";
import { beginAgreement, seal, unseal } from "./secret-exchange.ts";
import { openSecretService, SECRETS } from "./secret-service.ts";

const LOGIN = "/org/freedesktop/secrets/collection/login";
const bytes = (value: string) => new TextEncoder().encode(value);
const string = (value: Uint8Array) => new TextDecoder().decode(value);

interface Held {
  label: string;
  attributes: ReadonlyMap<DBusValue, DBusValue>;
  value: Uint8Array;
}

/** A program that keeps passwords, over a bus of its own. */
function keeper() {
  const sessions = new Map<string, Uint8Array>();
  const items = new Map<string, Held>();
  const subscriptions = new Set<{ match: DBusMatch; listener: (message: DBusMessage) => void }>();
  let locked = false;
  let password = "old";
  let fault = "";
  let made = 0;
  let opened = 0;
  const prompts = new Map<string, () => DBusValue>();
  const calls: string[] = [];
  /** Who was told a password. */
  const told: string[][] = [];
  const signal = (path: string, iface: string, member: string, body: readonly DBusValue[]) => {
    for (const { match, listener } of subscriptions)
      if (
        match.interface === iface &&
        (match.path ?? path) === path &&
        path.startsWith(match.pathNamespace ?? "")
      )
        listener({ type: 4, serial: 1, path, interface: iface, member, body });
  };
  const ask = (then: () => DBusValue) => {
    const path = `/org/freedesktop/secrets/prompt/p${String(++made)}`;
    prompts.set(path, then);
    return path;
  };
  const keyOf = (path: DBusValue | undefined) => {
    const key = sessions.get(text(path));
    if (!key) throw new DBusError("org.freedesktop.Secret.Error.NoSession", "It is over");
    return key;
  };
  const open = ([session, iv, data]: readonly DBusValue[]) =>
    unseal(keyOf(session), { iv: iv as Uint8Array, data: data as Uint8Array });
  const all = (values: Record<string, Variant>) => [new Map(Object.entries(values))];

  const answer = ({ path, member, body = [] }: DBusCall): readonly DBusValue[] => {
    const [first, second] = body;
    const item = items.get(path);
    switch (member) {
      case "OpenSession": {
        const mine = beginAgreement("modp1024");
        const session = `/org/freedesktop/secrets/session/s${String(++opened)}`;
        sessions.set(session, mine.agree((second as Variant).value as Uint8Array));
        return [new Variant("ay", mine.publicKey), session];
      }
      case "ReadAlias":
        return [LOGIN];
      case "GetAll":
        if (text(first).endsWith(".Service"))
          return all({ Collections: new Variant("ao", [LOGIN, "/gone"]) });
        if (path === LOGIN)
          return all({
            Label: new Variant("s", "Login"),
            Locked: new Variant("b", locked),
            Items: new Variant("ao", [...items.keys(), `${LOGIN}/gone`]),
          });
        if (!item) throw new DBusError("org.freedesktop.DBus.Error.UnknownObject", path);
        return all({
          Label: new Variant("s", item.label),
          Locked: new Variant("b", locked),
          Attributes: new Variant("a{ss}", item.attributes),
          Created: new Variant("t", 1_700_000_000n),
        });
      case "SearchItems": {
        const wanted = [...(first as ReadonlyMap<DBusValue, DBusValue>)];
        const found = [...items].filter(([, held]) =>
          wanted.every(([name, value]) => held.attributes.get(name) === value),
        );
        return [found.map(([at]) => at), []];
      }
      case "CreateItem": {
        const given = first as ReadonlyMap<DBusValue, DBusValue>;
        const add = () => {
          const at = `${LOGIN}/${String(++made)}`;
          items.set(at, {
            label: text((given.get("org.freedesktop.Secret.Item.Label") as Variant).value),
            attributes: (given.get("org.freedesktop.Secret.Item.Attributes") as Variant)
              .value as ReadonlyMap<DBusValue, DBusValue>,
            value: open(list(second)),
          });
          signal(LOGIN, "org.freedesktop.Secret.Collection", "ItemCreated", [at]);
          return at;
        };
        return locked ? ["/", ask(add)] : [add(), "/"];
      }
      case "GetSecret": {
        const { iv, data } = seal(keyOf(first), item?.value ?? new Uint8Array());
        return [[text(first), iv, data, "text/plain"]];
      }
      case "SetSecret":
        if (item) item.value = open(list(first));
        return [];
      case "Set":
        calls.push(`${path} ${text(first)} ${text(second)}`);
        return [];
      case "Delete":
        items.delete(path);
        return ["/"];
      case "Lock":
        locked = true;
        return [first ?? [], "/"];
      case "Unlock":
        return [
          [],
          ask(() => {
            locked = false;
            return first ?? [];
          }),
        ];
      case "UnlockWithMasterPassword":
        if (fault) throw new DBusError("org.freedesktop.zbus.Error", fault);
        if (string(open(list(second))) !== password)
          throw new DBusError(
            "org.freedesktop.zbus.Error",
            "org.freedesktop.DBus.Error.Failed: Failed to unlock keyring: Incorrect secret",
          );
        locked = false;
        return [];
      case "ChangeWithMasterPassword":
        password = string(open(list(body[2])));
        return [];
      case "Prompt":
        return [];
      default:
        return [];
    }
  };
  const bus = {
    call: (call: DBusCall) =>
      Promise.resolve().then(() => {
        if (call.member.endsWith("WithMasterPassword")) told.push([call.destination, call.member]);
        else if (call.destination !== SECRETS) return [];
        return answer(call);
      }),
    subscribe(match: DBusMatch, listener: (message: DBusMessage) => void) {
      const entry = { match, listener };
      subscriptions.add(entry);
      return () => subscriptions.delete(entry);
    },
  } as unknown as DBusConnection;
  return {
    bus,
    items,
    calls,
    told,
    sessions,
    opened: () => opened,
    breakIt: (how: string) => void (fault = how),
    listening: () => subscriptions.size,
    /** The user answers what is asked. */
    async answer(yes: boolean) {
      while (!prompts.size) await Bun.sleep(1);
      await Bun.sleep(1);
      for (const [path, then] of prompts) {
        prompts.delete(path);
        signal(path, "org.freedesktop.Secret.Prompt", "Completed", [
          !yes,
          new Variant("v", yes ? then() : "/"),
        ]);
      }
    },
    leave: () => {
      signal("/org/freedesktop/DBus", "org.freedesktop.DBus", "NameOwnerChanged", [SECRETS]);
    },
  };
}

const MAIL = {
  label: "Mail",
  attributes: { service: "mail", user: "ada" },
  secret: { value: bytes("pässword"), contentType: "text/plain" },
};

test("a password is kept, found, read, changed and removed", async () => {
  const it = keeper();
  const secrets = openSecretService(it.bus);
  expect(await secrets.collections()).toEqual([
    { path: LOGIN, label: "Login", locked: false, isDefault: true, temporary: false, size: 1 },
  ]);
  // Unless all are asked for: one that cannot be read may still be there.
  expect(await secrets.collections({ all: true }).then(() => "", String)).toContain("/gone");
  const item = await secrets.create(LOGIN, MAIL);
  if (item === null) throw new Error("not made");
  expect(string(it.items.get(item)?.value ?? new Uint8Array())).toBe("pässword");
  const [found] = await secrets.search({ service: "mail" });
  expect(found).toEqual({
    path: item,
    collection: LOGIN,
    label: "Mail",
    locked: false,
    attributes: { service: "mail", user: "ada" },
    created: 1_700_000_000,
    modified: 0,
  });
  expect(await secrets.search({ service: "chat" })).toEqual([]);
  // One that went while the others were read is left out.
  expect((await secrets.items(LOGIN)).map(({ path }) => path)).toEqual([item]);
  const read = await secrets.read(item);
  expect([string(read.value), read.contentType]).toEqual(["pässword", "text/plain"]);
  await secrets.write(item, { value: bytes("another"), contentType: "text/plain" });
  expect(string((await secrets.read(item)).value)).toBe("another");
  await secrets.rename(item, "Post");
  await secrets.rename(LOGIN, "Mine");
  await secrets.setAttributes(item, { service: "post" });
  expect(it.calls).toEqual([
    `${item} org.freedesktop.Secret.Item Label`,
    `${LOGIN} org.freedesktop.Secret.Collection Label`,
    `${item} org.freedesktop.Secret.Item Attributes`,
  ]);
  expect(await secrets.remove(item)).toBe(true);
  expect(it.items.size).toBe(0);
  expect(it.opened()).toBe(1);
  secrets.dispose();
  expect(it.listening()).toBe(0);
});

test("all that changes a keyring is guarded, and nothing else", async () => {
  const it = keeper();
  let guarded = 0;
  const secrets = openSecretService(it.bus, undefined, (work) => {
    guarded++;
    return work();
  });
  const item = await secrets.create(LOGIN, MAIL);
  if (item === null) throw new Error("not made");
  await secrets.write(item, MAIL.secret);
  await secrets.rename(item, "Post");
  await secrets.setAttributes(item, {});
  await secrets.remove(item);
  expect(guarded).toBe(5);
  await secrets.collections();
  await secrets.search({});
  await secrets.lock([LOGIN]);
  expect(guarded).toBe(5);
});

test("what is locked is the user's to unlock, or not", async () => {
  const it = keeper();
  const secrets = openSecretService(it.bus);
  expect(await secrets.lock([LOGIN])).toBe(true);
  const refused = secrets.create(LOGIN, MAIL);
  await it.answer(false);
  expect(await refused).toBeNull();
  const made = secrets.create(LOGIN, MAIL);
  await it.answer(true);
  expect(it.items.has((await made) ?? "")).toBe(true);
  const unlocked = secrets.unlock([LOGIN]);
  await it.answer(false);
  expect(await unlocked).toBe(false);
  secrets.dispose();
});

test("a password unlocks a collection, and another does after it", async () => {
  const it = keeper();
  const secrets = openSecretService(it.bus);
  const oo7 = { name: ":1.7", still: () => Promise.resolve(true) };
  await secrets.create(LOGIN, MAIL);
  await secrets.lock([LOGIN]);
  // What else goes wrong is not a wrong password.
  it.breakIt("Failed to unlock keyring: No space left on device");
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("old")).then(() => "", String)).toContain(
    "No space",
  );
  it.breakIt("");
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("bad"))).toBe(false);
  // Its session ended, which is not a wrong password.
  it.sessions.clear();
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("old"))).toBe(true);
  await secrets.changeWith(oo7, LOGIN, bytes("old"), bytes("pässword"));
  await secrets.lock([LOGIN]);
  expect((await secrets.collections())[0]).toMatchObject({ locked: true, size: 2 });
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("old"))).toBe(false);
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("pässword"))).toBe(true);
  secrets.dispose();
});

test("a password goes to the keyring it was typed for, and to no other", async () => {
  const it = keeper();
  const secrets = openSecretService(it.bus);
  await secrets.lock([LOGIN]);
  let same = true;
  const oo7 = { name: ":1.7", still: () => Promise.resolve(same) };
  expect(await secrets.unlockWith(oo7, LOGIN, bytes("old"))).toBe(true);
  // Another program has its name now: a new session is agreed on with it.
  it.leave();
  same = false;
  const told = await secrets
    .changeWith(oo7, LOGIN, bytes("old"), bytes("mine"))
    .then(() => "", String);
  expect(told).toContain("not the one it was");
  // One that takes the name in the last moment is not whom the call is for.
  expect(it.told).toEqual([[":1.7", "UnlockWithMasterPassword"]]);
  secrets.dispose();
});

test("a keeper that starts again is a new one", async () => {
  const it = keeper();
  let changes = 0;
  const secrets = openSecretService(it.bus, () => changes++);
  const item = (await secrets.create(LOGIN, MAIL)) ?? "";
  // Its sessions ended, and nobody said so.
  it.sessions.clear();
  expect(string((await secrets.read(item)).value)).toBe("pässword");
  expect(it.opened()).toBe(2);
  const unlocking = secrets.unlock([LOGIN]);
  await Bun.sleep(5);
  it.leave();
  expect(await unlocking.then(() => "", String)).toContain("The keyring was closed");
  await secrets.read(item);
  expect(it.opened()).toBe(3);
  await Bun.sleep(120);
  expect(changes).toBeGreaterThan(0);
  secrets.dispose();
});
