import { expect, test } from "bun:test";
import type { SecretQuestion } from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { askAtLogin } from "./keyring-login.ts";

const LOGIN = {
  path: "/login",
  label: "Login",
  locked: true,
  isDefault: true,
  temporary: false,
  size: 3,
};
const OO7 = { name: ":1.7", still: () => Promise.resolve(true), isOo7: true };
const string = (value: Uint8Array | null) => value && new TextDecoder().decode(value);

/** A keyring locked with "old", a user whose login password is "new", and
 *  what they type; null is the button that says no. */
async function login(options: {
  typed: Array<string | null>;
  gavePassword?: boolean | null;
  open?: boolean;
  /** Where a change stops: before the file has it, or after. "unsaved" is one
   *  that oo7 takes for a success. */
  breaks?: "before" | "after" | "gone" | "unsaved";
  /** "behind": something is in oo7's memory alone, and cannot be written.
   *  "empty": all of it is, since the file has nothing. */
  disk?: "full" | "broken" | "behind" | "empty";
}) {
  const { breaks } = options;
  const asked: SecretQuestion[] = [];
  const onlyLocked: boolean[] = [];
  const told: string[] = [];
  const checked: string[] = [];
  const given: Array<string | null> = [];
  // As oo7 has it: in memory, read from the file when it starts.
  let file = "old";
  let memory = "old";
  let gone = false;
  let renewals = 0;
  let changes = 0;
  let current = OO7;
  const now = await askAtLogin({
    locked: () => Promise.resolve(options.open ? null : LOGIN),
    keyring: OO7,
    renewed() {
      memory = file;
      renewals++;
      current = { ...OO7, name: ":1.8" };
      return Promise.resolve(gone ? null : current);
    },
    gavePassword: options.gavePassword === undefined ? false : options.gavePassword,
    secrets: {
      lock: () => Promise.resolve(true),
      unlockWith(keyring, _path, password) {
        given.push(string(password));
        if (keyring !== current) return Promise.reject(new Error("it is gone"));
        return Promise.resolve(string(password) === memory);
      },
      changeWith(_keyring, _path, from, to) {
        changes++;
        if (string(from) !== memory) return Promise.reject(new Error("not that one"));
        gone = breaks === "gone";
        memory = string(to) ?? "";
        if (breaks !== "before" && breaks !== "unsaved") file = memory;
        return breaks && breaks !== "unsaved"
          ? Promise.reject(new Error("org.x.Error.Failed: org.x.Error: The disk is full"))
          : Promise.resolve();
      },
      collections: () => Promise.resolve([{ ...LOGIN, locked: false }]),
      items: () => Promise.resolve([]),
      rename: () => Promise.resolve(),
    },
    files: {
      room() {
        if (options.disk === "full") throw new Error("The disk is full.");
      },
      settle() {
        if (options.disk === "full") return Promise.reject(new Error("The disk is full."));
        if (options.disk === "behind") return Promise.reject(new Error("This wasn’t saved."));
        return Promise.resolve(true);
      },
      wouldLose(_path, _started, password) {
        if (options.disk === "empty") return Promise.resolve("unknown");
        const isWrong = options.disk === "behind" && string(password) !== file;
        return Promise.resolve(isWrong ? "wrong" : "nothing");
      },
      saving: (work) => work(),
      mend: () => Promise.resolve(options.disk !== "broken"),
      opens: (_path, given) => Promise.resolve(string(given) === file),
      forgetOlder: () => {},
    },
    ask(question, whenLocked) {
      asked.push(question);
      onlyLocked.push(whenLocked);
      const typed = options.typed.shift();
      if (typed === undefined) throw new Error("asked too often");
      return Promise.resolve(
        typed === null ? null : { password: new TextEncoder().encode(typed), chosen: false },
      );
    },
    checkLogin(given) {
      checked.push(string(given) ?? "");
      return Promise.resolve(
        string(given) === "new"
          ? { right: true }
          : { right: false, message: "Two tries are left." },
      );
    },
    tell: (message) => void told.push(message),
  });
  return {
    now: string(now),
    file,
    renewals,
    changes,
    checked,
    given,
    asked,
    onlyLocked,
    told,
    warnings: asked.map(({ warning }) => warning),
  };
}

test("only the question for the password that opens the keyring goes once it is open", async () => {
  const { onlyLocked } = await login({ gavePassword: true, typed: ["old", "new"] });
  expect(onlyLocked).toEqual([true, false]);
});

test("an unlocked keyring is not asked about", async () => {
  expect(await login({ open: true, typed: [] })).toMatchObject({ now: null, asked: [] });
});

test("after a login without a password, its password unlocks it", async () => {
  const { now, warnings, file, checked } = await login({ typed: ["bad", "old"] });
  expect(now).toBe("old");
  expect(warnings).toEqual([
    "",
    "Wrong password. If you changed your login password, enter the old one.",
  ]);
  expect([file, checked]).toEqual(["old", []]);
});

test("the keyring is given no wrong password while something is in its memory alone", async () => {
  const behind = await login({ typed: ["bad", "old"], disk: "behind" });
  expect([behind.now, behind.given, behind.asked.length]).toEqual(["old", ["old"], 2]);
  // Where that cannot be told it is given none at all.
  const empty = await login({ typed: ["bad"], disk: "empty" });
  expect([empty.now, empty.given]).toEqual([null, []]);
  expect(empty.told).toEqual([
    "Couldn’t unlock your saved passwords. Try again in Settings ▸ Secrets.",
  ]);
});

test("no is an answer", async () => {
  const { now, asked } = await login({ typed: ["bad", null] });
  expect([now, asked.length]).toEqual([null, 2]);
});

test("a changed login password can be the keyring's from then on", async () => {
  const all = await login({ gavePassword: true, typed: ["old", "bad", "new"] });
  expect([all.now, all.file, all.told]).toEqual(["new", "new", []]);
  expect(all.warnings).toEqual(["", "", "Two tries are left."]);
  expect(all.asked[0]?.message).toContain("old password of your saved passwords");
  const kept = await login({ gavePassword: true, typed: ["old", null] });
  expect([kept.now, kept.file]).toEqual(["old", "old"]);
});

test("where it is not known what the login gave, the right answer tells", async () => {
  const changed = await login({ gavePassword: null, typed: ["old", "new"] });
  expect([changed.now, changed.checked]).toEqual(["new", ["old", "new"]]);
});

test("a change that fails says which password opens it now", async () => {
  const before = await login({ gavePassword: true, typed: ["old", "new"], breaks: "before" });
  expect(before.now).toBe("old");
  expect(before.told).toEqual(["The password wasn’t changed. Use the old one. The disk is full"]);
  const after = await login({ gavePassword: true, typed: ["old", "new"], breaks: "after" });
  expect([after.now, after.told[0]?.includes("Use the new one")]).toEqual(["new", true]);
  const gone = await login({ gavePassword: true, typed: ["old", "new"], breaks: "gone" });
  expect([gone.now, gone.told[0]?.includes("may not have changed")]).toEqual([null, true]);
});

test("a change is one only when the keyring's file has it", async () => {
  const typed = () => ["old", "new"];
  const unsaved = await login({ gavePassword: true, typed: typed(), breaks: "unsaved" });
  expect([unsaved.now, unsaved.told]).toEqual([
    "old",
    ["The password wasn’t changed. Use the old one."],
  ]);
  const full = await login({ gavePassword: true, typed: typed(), disk: "full" });
  expect([full.now, full.file, full.renewals]).toEqual(["old", "old", 0]);
  expect(full.told).toEqual(["The disk is full."]);
  // A change that fails would have oo7 started again, without what is new.
  const behind = await login({ gavePassword: true, typed: typed(), disk: "behind" });
  expect([behind.now, behind.changes, behind.renewals]).toEqual(["old", 0, 0]);
  expect(behind.told).toEqual(["This wasn’t saved."]);
  // Started again, oo7 would lose what no file has.
  const broken = await login({
    gavePassword: true,
    typed: typed(),
    breaks: "unsaved",
    disk: "broken",
  });
  expect([broken.now, broken.renewals]).toEqual([null, 0]);
});
