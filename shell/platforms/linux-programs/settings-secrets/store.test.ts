import { expect, test } from "bun:test";
import type {
  Secret,
  SecretCollection,
  SecretItem,
  Secrets,
} from "../../../../sdk/platform/secrets.ts";
import { createSecretsStore, detailsOf, secretText } from "./store.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const settle = () => Bun.sleep(1);

const saved = (path: string, label: string, attributes: Record<string, string> = {}) =>
  ({
    path,
    collection: "/login",
    label,
    locked: false,
    attributes,
    created: 0,
    modified: 0,
  }) satisfies SecretItem;

/** A keyring whose password is "key", for a user who logs in with "me". */
async function panel(options: { locked?: boolean; forgets?: boolean; seconds?: number } = {}) {
  let locked = options.locked === true;
  let changed = () => {};
  const items = [
    saved("/login/1", "Mail", { server: "mail.example", user: "ada" }),
    saved("/login/2", "", { "xdg:schema": "org.x" }),
    saved("/login/3", "Chat", { user: "ada" }),
  ];
  const given: Secret[] = [];
  const copied: string[] = [];
  /** What the keyring was given as its password, to change it. */
  const tried: string[] = [];
  const hidden: boolean[] = [];
  let takenBack = 0;
  const login = (): SecretCollection => ({
    path: "/login",
    label: "Login",
    locked,
    isDefault: true,
    temporary: false,
    size: items.length,
  });
  const session = { ...login(), path: "/session", isDefault: false, temporary: true, size: 0 };
  const secrets: Secrets = {
    collections: () => Promise.resolve([login(), session]),
    items: (path) => Promise.resolve(path === "/login" ? [...items] : []),
    search: () => Promise.resolve([]),
    read(path) {
      const value = path === "/login/3" ? new Uint8Array([0xff, 0, 1]) : bytes("hunter2");
      const secret = { value, contentType: "text/plain" };
      given.push(secret);
      return Promise.resolve(secret);
    },
    create: () => Promise.resolve(null),
    write: () => Promise.resolve(),
    rename(path, label) {
      const at = items.findIndex((item) => item.path === path);
      const item = items[at];
      if (item) items[at] = { ...item, label };
      return Promise.resolve();
    },
    setAttributes: () => Promise.resolve(),
    remove(path) {
      items.splice(
        items.findIndex((item) => item.path === path),
        1,
      );
      return Promise.resolve(true);
    },
    unlock: () => Promise.resolve(false),
    lock() {
      locked = true;
      return Promise.resolve(true);
    },
    dispose: () => {},
    takesPasswords: () => Promise.resolve(true),
    unlockWith(_path, password) {
      const right = new TextDecoder().decode(password) === "key";
      if (right) locked = false;
      return Promise.resolve(right);
    },
    changePassword(_path, from) {
      tried.push(new TextDecoder().decode(from));
      locked = tried.at(-1) !== "key";
      return Promise.resolve(locked ? "The current password is not right." : "");
    },
    checkLogin: (password) => Promise.resolve({ right: password === "me" }),
    forgetCopied: () => Promise.resolve(options.forgets !== false),
    keepPrivate(on) {
      hidden.push(on);
      return Promise.resolve();
    },
  };
  const store = createSecretsStore({
    host: {
      open(told) {
        changed = told;
        return Promise.resolve(secrets);
      },
    },
    copy(text) {
      copied.push(text);
      return Promise.resolve(true);
    },
    forget() {
      takenBack++;
      return Promise.resolve();
    },
    ...(options.seconds === undefined ? {} : { seconds: options.seconds }),
  });
  await settle();
  const names = () => store.found.get().map(({ label }) => label);
  return {
    store,
    items,
    given,
    copied,
    tried,
    hidden,
    takenBack: () => takenBack,
    names,
    changed: () => {
      changed();
    },
  };
}

test("what is saved is listed by name, and found by what it is for", async () => {
  const { store, names, items, changed } = await panel();
  expect(names()).toEqual(["Chat", "Mail", ""]);
  // An empty one that nobody made is not shown.
  expect(store.keyrings.get().map(({ label }) => label)).toEqual(["Login"]);
  store.query.set("ada EXAMPLE");
  expect(names()).toEqual(["Mail"]);
  store.query.set("");
  items.pop();
  changed();
  await settle();
  expect(names()).toEqual(["Mail", ""]);
  expect(detailsOf(saved("", "", { "xdg:schema": "org.x", user: "ada", at: "" }))).toEqual([
    ["user", "ada"],
  ]);
  store.dispose();
});

test("a password is seen and copied only after the login's", async () => {
  const { store, given, copied } = await panel();
  store.pick("/login/1");
  expect(await store.show().then(() => "", String)).toContain("not given");
  expect(given).toEqual([]);
  expect(await store.trust("guess")).toBe("That is not your login password.");
  expect(store.trusted()).toBe(false);
  expect(await store.trust("me")).toBe("");
  await store.show();
  expect(store.shown.get()).toEqual({ text: "hunter2", bytes: 7 });
  await store.copy();
  expect(copied).toEqual(["hunter2"]);
  expect(store.status.get()).toContain("forgets it in 45 seconds");
  // Nothing of it stays behind.
  expect(given.every(({ value }) => value.every((byte) => byte === 0))).toBe(true);
  store.pick("/login/2");
  expect(store.shown.get()).toBeNull();
  await store.show();
  await store.lock();
  expect([store.shown.get(), store.trusted(), store.current.get()]).toEqual([null, false, null]);
  store.dispose();
});

test("what is no text is said to be none, and not copied", async () => {
  const { store, copied } = await panel();
  await store.trust("me");
  store.pick("/login/3");
  await store.show();
  expect(store.shown.get()).toEqual({ text: null, bytes: 3 });
  expect(await store.copy().then(() => "", String)).toContain("not text");
  expect(copied).toEqual([]);
  expect(secretText({ value: bytes("a\tb\nç"), contentType: "" })).toBe("a\tb\nç");
  expect(secretText({ value: bytes("a\u0000b"), contentType: "" })).toBeNull();
  store.dispose();
});

test("what was copied is taken back, whatever the desktop does", async () => {
  // Nobody but the panel sees to it here.
  const { store, takenBack } = await panel({ forgets: false, seconds: 0.02 });
  await store.trust("me");
  store.pick("/login/1");
  await store.copy();
  expect(store.status.get()).toContain("unless this desktop keeps a copy");
  expect(takenBack()).toBe(0);
  await Bun.sleep(40);
  expect(takenBack()).toBe(1);
  store.dispose();

  // Closed before that: at once.
  const other = await panel();
  await other.store.trust("me");
  other.store.pick("/login/1");
  await other.store.copy();
  other.store.dispose();
  expect(other.takenBack()).toBe(1);
  const unused = await panel();
  unused.store.dispose();
  expect(unused.takenBack()).toBe(0);
});

test("a locked keyring shows nothing until its password is given", async () => {
  const { store, names } = await panel({ locked: true });
  expect([names(), store.missing.get()]).toEqual([[], ""]);
  expect(await store.unlockWith("/login", "me")).toContain("not the keyring’s");
  expect(await store.unlockWith("/login", "key")).toBe("");
  expect(names().length).toBe(3);
  store.dispose();
});

test("a typing error does not lock the keyring that the login unlocks", async () => {
  const { store, tried } = await panel();
  const locked = () => store.keyrings.get().map((ring) => ring.locked);
  expect(await store.changePassword("/login", "mee", "new")).toEqual({
    wrong: "That is not your login password.",
    notLogin: true,
  });
  expect([tried, locked()]).toEqual([[], [false]]);
  // The user says that the two differ: only the keyring knows.
  expect(await store.changePassword("/login", "kee", "new", true)).toEqual({
    wrong: "The current password is not right.",
  });
  expect(locked()).toEqual([true]);
  // Locked, there is nothing more to lose: the right one opens it and goes on.
  expect(await store.changePassword("/login", "key", "new")).toEqual({ wrong: "" });
  expect([tried, locked()]).toEqual([["kee", "key"], [false]]);
  store.dispose();
});

test("one is renamed and removed", async () => {
  const { store, names } = await panel();
  store.pick("/login/1");
  await store.rename("Work mail");
  expect(names()).toContain("Work mail");
  await store.remove();
  expect([names().includes("Work mail"), store.current.get()]).toEqual([false, null]);
  store.dispose();
});

test("without a keyring, the panel says so", () => {
  const store = createSecretsStore({
    host: null,
    copy: () => Promise.resolve(false),
    forget: () => Promise.resolve(),
  });
  expect(store.missing.get()).toContain("no password keyring");
  store.dispose();
});

test("nobody sees a password from another computer, nor what is asked for it", async () => {
  const { store, hidden } = await panel();
  const asked = await store.keepPrivate();
  expect(hidden).toEqual([true]);
  await store.trust("me");
  asked();
  asked();
  await settle();
  expect(hidden).toEqual([true, false]);
  store.pick("/login/1");
  await store.show();
  expect(hidden).toEqual([true, false, true]);
  // Asked for something while it shows: one stays, the other goes.
  const second = await store.keepPrivate();
  store.hide();
  await settle();
  expect(hidden).toHaveLength(3);
  second();
  await settle();
  expect(hidden).toEqual([true, false, true, false]);
});
