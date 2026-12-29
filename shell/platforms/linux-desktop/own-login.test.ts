import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLogin } from "./own-login.ts";

let runtime = "";
const quiet = () => spyOn(console, "warn").mockImplementation(() => {});
let warned: ReturnType<typeof quiet>;
beforeEach(() => {
  runtime = mkdtempSync(join(tmpdir(), "yore-own-login-"));
  warned = quiet();
});
afterEach(() => {
  warned.mockRestore();
  rmSync(runtime, { recursive: true, force: true });
});

/** The folder of a new login, as yore-session makes it. */
function login(id: string): string {
  const folder = join(runtime, "yore", `session-${id}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "locked"), "open\n");
  return folder;
}

test("each login has its own lock", () => {
  const [one, two] = [login("2-100"), login("5-200")];
  openLogin(runtime, one).lock.set(true);
  // As the desktops started next find it.
  expect(openLogin(runtime, one).lock.wasLocked()).toBe(true);
  expect(openLogin(runtime, two).lock.wasLocked()).toBe(false);
  openLogin(runtime, two).lock.set(true);
  openLogin(runtime, two).lock.set(false);
  expect(openLogin(runtime, two).lock.wasLocked()).toBe(false);
  expect(openLogin(runtime, one).lock.wasLocked()).toBe(true);
});

test("a desktop that cannot tell whether it was locked is locked", () => {
  const folder = login("2-100");
  const mark = join(folder, "locked");
  const { lock } = openLogin(runtime, folder);
  expect(lock.wasLocked()).toBe(false);
  // It crashed while it wrote.
  writeFileSync(mark, "");
  expect(lock.wasLocked()).toBe(true);
  rmSync(mark);
  expect(lock.wasLocked()).toBe(true);
  mkdirSync(mark);
  expect(lock.wasLocked()).toBe(true);
  rmSync(folder, { recursive: true });
  expect(lock.wasLocked()).toBe(true);
});

test("a desktop nobody made a folder for goes by the mark alone", () => {
  const { lock } = openLogin(runtime, undefined);
  expect(lock.wasLocked()).toBe(false);
  lock.set(true);
  expect(openLogin(runtime, undefined).lock.wasLocked()).toBe(true);
  lock.set(false);
  expect(existsSync(join(runtime, "yore/locked"))).toBe(false);
  // The mark of the version before was an empty file.
  writeFileSync(join(runtime, "yore/locked"), "");
  expect(lock.wasLocked()).toBe(true);
});

test("a login's programs start once, and again when they were ended", () => {
  const one = openLogin(runtime, login("2-100"));
  expect(one.begin()).toBe(true);
  expect(one.begin()).toBe(false);
  // Another login has its own, a desktop started by hand beside them has not.
  expect(openLogin(runtime, login("5-200")).begin()).toBe(true);
  expect(openLogin(runtime, undefined).begin()).toBe(false);
  one.programsEnded();
  expect(one.begin()).toBe(true);
});

test("a login hears that another one ended, and nothing else", async () => {
  const one = login("2-100");
  const two = login("5-200");
  let left = 0;
  const stop = openLogin(runtime, one).onOtherLeft(() => (left += 1));
  login("7-300");
  writeFileSync(join(runtime, "yore/sessions"), "");
  await Bun.sleep(100);
  expect(left).toBe(0);
  rmSync(two, { recursive: true });
  while (!left) await Bun.sleep(5);
  stop();
});
