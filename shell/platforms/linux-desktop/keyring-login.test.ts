import { expect, test } from "bun:test";
import type { SecretQuestion } from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { askAtLogin } from "./keyring-login.ts";

const LOGIN = { path: "/login", label: "Login", locked: true, isDefault: true, size: 3 };

/** A keyring locked with "old", a user whose login password is "new", and
 *  what they type; null is the button that says no. */
async function login(options: {
  typed: Array<string | null>;
  gavePassword?: boolean;
  open?: boolean;
}) {
  const asked: SecretQuestion[] = [];
  let password = "old";
  const checked: string[] = [];
  const now = await askAtLogin({
    locked: () => Promise.resolve(options.open ? null : LOGIN),
    gavePassword: options.gavePassword ?? false,
    secrets: {
      unlockWith: (path, given) => Promise.resolve(path === "/login" && given === password),
      changeWith(_path, from, to) {
        if (from !== password) return Promise.reject(new Error("not that one"));
        password = to;
        return Promise.resolve();
      },
    },
    ask(question) {
      asked.push(question);
      const typed = options.typed.shift();
      if (typed === undefined) throw new Error("asked too often");
      return Promise.resolve(typed === null ? null : { password: typed, chosen: false });
    },
    checkLogin(given) {
      checked.push(given);
      return Promise.resolve(
        given === "new" ? { right: true } : { right: false, message: "Two tries are left." },
      );
    },
  });
  return { now, password, checked, asked, warnings: asked.map(({ warning }) => warning) };
}

test("an unlocked keyring is not asked about", async () => {
  expect(await login({ open: true, typed: [] })).toMatchObject({ now: null, asked: [] });
});

test("after a login without a password, its password unlocks it", async () => {
  const { now, warnings, password, checked } = await login({ typed: ["bad", "old"] });
  expect(now).toBe("old");
  expect(warnings).toEqual(["", "That is not the keyring’s password."]);
  expect([password, checked]).toEqual(["old", []]);
});

test("no is an answer", async () => {
  const { now, asked } = await login({ typed: ["bad", null] });
  expect([now, asked.length]).toEqual([null, 2]);
});

test("a changed login password can be the keyring's from then on", async () => {
  const all = await login({ gavePassword: true, typed: ["old", "bad", "new"] });
  expect([all.now, all.password]).toEqual(["new", "new"]);
  expect(all.warnings).toEqual(["", "", "Two tries are left."]);
  expect(all.asked[0]?.message).toContain("login password does not open");
  const kept = await login({ gavePassword: true, typed: ["old", null] });
  expect([kept.now, kept.password]).toEqual(["old", "old"]);
});
