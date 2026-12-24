import { expect, test } from "bun:test";
import type { SecretQuestion } from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { askAtLogin, whileLocked } from "./keyring-login.ts";

const LOGIN = {
  path: "/login",
  label: "Login",
  locked: true,
  isDefault: true,
  temporary: false,
  size: 3,
};
const OO7 = { name: ":1.7", still: () => Promise.resolve(true) };
const string = (value: Uint8Array | null) => value && new TextDecoder().decode(value);

/** A keyring locked with "old", a user whose login password is "new", and
 *  what they type; null is the button that says no. */
async function login(options: {
  typed: Array<string | null>;
  gavePassword?: boolean | null;
  open?: boolean;
  /** Where a change stops: before the file has it, or after. */
  breaks?: "before" | "after" | "gone";
}) {
  const { breaks } = options;
  const asked: SecretQuestion[] = [];
  const onlyLocked: boolean[] = [];
  const told: string[] = [];
  const checked: string[] = [];
  // As oo7 has it: in memory, read from the file when it starts.
  let file = "old";
  let memory = "old";
  let gone = false;
  let current = OO7;
  const now = await askAtLogin({
    locked: () => Promise.resolve(options.open ? null : LOGIN),
    keyring: OO7,
    renewed() {
      memory = file;
      current = { ...OO7, name: ":1.8" };
      return Promise.resolve(gone ? null : current);
    },
    gavePassword: options.gavePassword === undefined ? false : options.gavePassword,
    secrets: {
      lock: () => Promise.resolve(true),
      unlockWith(keyring, _path, given) {
        if (keyring !== current) return Promise.reject(new Error("it is gone"));
        return Promise.resolve(string(given) === memory);
      },
      changeWith(_keyring, _path, from, to) {
        if (string(from) !== memory) return Promise.reject(new Error("not that one"));
        gone = breaks === "gone";
        memory = string(to) ?? "";
        if (breaks !== "before") file = memory;
        return breaks
          ? Promise.reject(new Error("org.x.Error.Failed: org.x.Error: The disk is full"))
          : Promise.resolve();
      },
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
    checked,
    asked,
    onlyLocked,
    told,
    warnings: asked.map(({ warning }) => warning),
  };
}

test("the question goes when the keyring opens by another way", async () => {
  let locked = true;
  const shown = whileLocked(
    () => Promise.resolve(locked),
    (gone) =>
      new Promise<string>((resolve) => {
        gone.addEventListener("abort", () => {
          resolve("gone");
        });
      }),
    1,
  );
  expect(await Promise.race([shown, new Promise((r) => setTimeout(r, 20, "there"))])).toBe("there");
  locked = false;
  expect(await shown).toBe("gone");
  // Only the question for the password that opens it: the next one is asked of
  // an open keyring.
  const { onlyLocked } = await login({ gavePassword: true, typed: ["old", "new"] });
  expect(onlyLocked).toEqual([true, false]);
});

test("an unlocked keyring is not asked about", async () => {
  expect(await login({ open: true, typed: [] })).toMatchObject({ now: null, asked: [] });
});

test("after a login without a password, its password unlocks it", async () => {
  const { now, warnings, file, checked } = await login({ typed: ["bad", "old"] });
  expect(now).toBe("old");
  expect(warnings).toEqual(["", "That is not the keyring’s password."]);
  expect([file, checked]).toEqual(["old", []]);
});

test("no is an answer", async () => {
  const { now, asked } = await login({ typed: ["bad", null] });
  expect([now, asked.length]).toEqual([null, 2]);
});

test("a changed login password can be the keyring's from then on", async () => {
  const all = await login({ gavePassword: true, typed: ["old", "bad", "new"] });
  expect([all.now, all.file, all.told]).toEqual(["new", "new", []]);
  expect(all.warnings).toEqual(["", "", "Two tries are left."]);
  expect(all.asked[0]?.message).toContain("login password does not open");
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
  expect(before.told).toEqual([
    "The password could not be changed. The old one still opens the keyring. The disk is full",
  ]);
  const after = await login({ gavePassword: true, typed: ["old", "new"], breaks: "after" });
  expect([after.now, after.told[0]?.includes("The new one opens")]).toEqual(["new", true]);
  const gone = await login({ gavePassword: true, typed: ["old", "new"], breaks: "gone" });
  expect([gone.now, gone.told[0]?.includes("It is not known which")]).toEqual([null, true]);
});
