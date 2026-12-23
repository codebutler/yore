import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { openKeyboardList } from "./bluetooth-keyboards.ts";

const MINE = "38:18:4C:AA:BB:CC";
const THEIRS = "11:22:33:44:55:66";
const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const at = mkdtempSync(join(tmpdir(), "yore-keyboards-"));
  made.push(at);
  return at;
};
const { uid } = userInfo();

test("a yes is kept, and a list of nothing is a list", () => {
  const at = folder();
  const list = openKeyboardList({ folder: at });
  expect(list.addresses()).toBe(null);
  list.add([]);
  expect(list.addresses()).toEqual([]);
  list.add([MINE.toLowerCase(), "../../etc/passwd"]);
  list.add([THEIRS]);
  expect(list.addresses()).toEqual([THEIRS, MINE]);
  list.remove(THEIRS.toLowerCase());
  expect(readFileSync(join(at, String(uid)), "utf8")).toBe(`${MINE}\n`);
  // No folder: nothing is held back, and nothing can be kept.
  const nowhere = openKeyboardList({ folder: join(at, "none") });
  expect(nowhere.addresses()).toBe(null);
  expect(() => {
    nowhere.add([MINE]);
  }).toThrow();
});

test("a file counts only when it is its owner's", () => {
  const at = folder();
  // One put there for another user, or as a link to a file of theirs.
  writeFileSync(join(at, String(uid + 1)), `${THEIRS}\n`);
  writeFileSync(join(at, "elsewhere"), `${THEIRS}\n`);
  symlinkSync(join(at, "elsewhere"), join(at, String(uid)));
  expect(openKeyboardList({ folder: at }).addresses()).toBe(null);
});

test("a list that cannot be made out allows nothing", () => {
  const at = folder();
  writeFileSync(join(at, String(uid)), "\u0000garbage\n");
  expect(openKeyboardList({ folder: at }).addresses()).toEqual([]);
  writeFileSync(join(at, String(uid)), `${MINE}\n`.repeat(5000));
  expect(openKeyboardList({ folder: at }).addresses()).toEqual([]);
});

test("another program's yes is heard", async () => {
  const at = folder();
  let stop = () => {};
  const heard = new Promise<boolean>((resolve) => {
    stop = openKeyboardList({ folder: at }).follow(() => {
      resolve(true);
    });
  });
  await Bun.sleep(50);
  openKeyboardList({ folder: at }).add([MINE]);
  expect(await heard).toBe(true);
  stop();
});
