import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createStrangers } from "../../../../shell/platforms/linux-desktop/strangers.ts";
import { openKeyboardList, openLoginKeyboardList } from "./bluetooth-keyboards.ts";

const MINE = "38:18:4C:AA:BB:CC";
const THEIRS = "11:22:33:44:55:66";
const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const { uid } = userInfo();

/** A computer with a home and the folder everybody may write to. */
function computer() {
  const at = mkdtempSync(join(tmpdir(), "yore-keyboards-"));
  made.push(at);
  const home = join(at, "home");
  const shared = join(at, "shared");
  mkdirSync(home);
  mkdirSync(shared);
  const file = join(home, ".config/yore/bluetooth-keyboards");
  // Whoever runs this stands in for the administrator.
  const options = { home, file, shared, administrators: join(at, "administrators"), root: uid };
  return {
    ...options,
    copy: join(shared, String(uid)),
    open: () => openKeyboardList(options),
    login: (users: readonly number[] | null = [uid]) =>
      openLoginKeyboardList({ ...options, users: () => users }),
  };
}

test("a yes is kept in the user's home, with a copy for the login screen", () => {
  const { open, login, file, copy } = computer();
  const list = open();
  expect([list.addresses(), login().addresses()]).toEqual([null, []]);
  list.add([]);
  // A list of nothing is a list.
  expect([list.addresses(), login().addresses()]).toEqual([[], []]);
  list.add([MINE.toLowerCase(), "../../etc/passwd"]);
  list.add([THEIRS]);
  expect([open().addresses(), login().addresses()]).toEqual([
    [THEIRS, MINE],
    [THEIRS, MINE],
  ]);
  list.remove(THEIRS.toLowerCase());
  expect([file, copy].map((each) => readFileSync(each, "utf8"))).toEqual([
    `${MINE}\n`,
    `${MINE}\n`,
  ]);
  expect([file, copy].map((each) => statSync(each).mode & 0o777)).toEqual([0o600, 0o644]);
});

test("nobody keeps a user's list from being written, or puts anything on it", () => {
  const { open, login, shared, copy, file } = computer();
  // The user's number was taken in the shared folder, by something that cannot
  // be replaced.
  mkdirSync(join(copy, "in the way"), { recursive: true });
  const list = open();
  // It is no list, and no sign that this user was asked.
  expect(list.addresses()).toBe(null);
  list.add([MINE]);
  expect(open().addresses()).toEqual([MINE]);
  expect(readdirSync(shared)).toEqual([String(uid)]);
  // The login screen lets nobody in by it.
  expect(login().addresses()).toEqual([]);
  rmSync(copy, { recursive: true });
  symlinkSync(file, copy);
  expect(login().addresses()).toEqual([]);
});

test("the login screen opens only the files of those who can log in", () => {
  const { login, shared, open } = computer();
  for (let each = 0; each < 200; each++) writeFileSync(join(shared, String(70_000 + each)), "");
  writeFileSync(join(shared, String(uid + 1)), `${THEIRS}\n`);
  expect(login().addresses()).toEqual([]);
  open().add([MINE]);
  expect(login().addresses()).toEqual([MINE]);
  // One that is another's file counts as a list of nothing.
  expect(login([uid, uid + 1]).addresses()).toEqual([MINE]);
  expect(login([uid + 1]).addresses()).toEqual([]);
  // Before they are known, and where they cannot be listed.
  expect([login(null).addresses(), login([]).addresses()]).toEqual([[], []]);
});

test("the administrator's list is one for everybody", () => {
  const { open, login, administrators, home } = computer();
  const list = open();
  expect(list.addresses()).toBe(null);
  writeFileSync(administrators, `${THEIRS}\n`);
  // A user without a list of their own was asked by it.
  expect(list.addresses()).toEqual([THEIRS]);
  expect([login().addresses(), login(null).addresses()]).toEqual([[THEIRS], [THEIRS]]);
  list.add([MINE]);
  expect([list.addresses(), login().addresses()]).toEqual([
    [THEIRS, MINE],
    [THEIRS, MINE],
  ]);
  rmSync(home, { recursive: true });
  expect(open().addresses()).toEqual([THEIRS]);
  // One that is not the administrator's lets nobody in, and is no missing one.
  expect(openKeyboardList({ ...computer(), administrators, root: uid + 1 }).addresses()).toEqual(
    [],
  );
});

test("what is taken off is off the login screen's copy too, or the user is told", () => {
  const { open, login, file, copy, shared } = computer();
  const list = open();
  list.add([MINE, THEIRS]);
  // Another program took it off the list and could not get at the copy.
  writeFileSync(file, `${MINE}\n`);
  list.remove(THEIRS);
  expect(login().addresses()).toEqual([MINE]);
  // What is in the way there is no list, so there is nothing to tell.
  rmSync(copy);
  mkdirSync(copy);
  list.remove(MINE);
  expect([list.addresses(), login().addresses()]).toEqual([[], []]);
  rmSync(copy, { recursive: true });
  // Neither can be done.
  list.add([MINE]);
  chmodSync(shared, 0o500);
  expect(() => {
    list.remove(MINE);
  }).toThrow("out of date");
  expect([list.addresses(), login().addresses()]).toEqual([[], [MINE]]);
  // Again it is no better, though the list itself says nothing of it.
  expect(() => {
    list.remove(MINE);
  }).toThrow("out of date");
  // To add one is no reason to stop.
  list.add([THEIRS]);
  chmodSync(shared, 0o700);
  list.remove(MINE);
  expect([list.addresses(), login().addresses()]).toEqual([[THEIRS], [THEIRS]]);
});

test("a list that cannot be read is not one that was never made", () => {
  const { open, login, file, home, shared } = computer();
  const list = open();
  list.add([MINE]);
  for (const broken of ["\u0000garbage\n", `${THEIRS}\n`.repeat(5000)]) {
    writeFileSync(file, broken);
    // What was read before holds, and who starts now knows nobody.
    expect(list.addresses()).toEqual([MINE]);
    expect(open().addresses()).toEqual([]);
  }
  // One that is gone was taken away by its user.
  rmSync(file);
  expect([list.addresses(), list.addresses()]).toEqual([[], []]);
  list.add([MINE]);
  expect(list.addresses()).toEqual([MINE]);
  rmSync(home, { recursive: true });
  expect(list.addresses()).toEqual([MINE]);
  expect(open().addresses()).toEqual([]);
  rmSync(shared, { recursive: true });
  expect(login().addresses()).toEqual([]);
});

test("where nothing can be kept the number on the screen is still a way in", () => {
  const { open, login, shared, home } = computer();
  rmSync(shared, { recursive: true });
  mkdirSync(join(home, ".config"));
  chmodSync(join(home, ".config"), 0o500);
  // As the login screen has it, and a desktop that cannot keep the answer.
  for (const [list, lasting, first] of [
    [login(), false, []],
    [open(), true, null],
  ] as const) {
    const said: (readonly string[] | null)[] = [];
    const strangers = createStrangers({
      letIn: (each) => said.push(each),
      list,
      lasting: () => lasting,
      code: () => "482913",
    });
    strangers.start();
    const tell = (what: number, digit: number) =>
      strangers.take({
        values: Float64Array.from([41, 0, 0, 0, what, digit, 1]),
        text: `${MINE}\nTravel`,
      });
    tell(0, 0);
    for (const digit of [4, 8, 2, 9, 1, 3]) tell(2, digit);
    // With no list at all everything is heard, and goes on being so.
    expect(said).toEqual([first, first && [MINE]]);
    strangers.dispose();
  }
  chmodSync(join(home, ".config"), 0o700);
});

test("a list changed by hand is heard and copied, also when there was no folder for it", async () => {
  const { open, login, file, copy, home } = computer();
  writeFileSync(copy, `${THEIRS}\n`);
  let stop = () => {};
  const heard = new Promise<boolean>((resolve) => {
    stop = open().follow(() => {
      resolve(true);
    });
  });
  // It was taken away while nobody followed it.
  expect(login().addresses()).toEqual([]);
  await Bun.sleep(50);
  writeFileSync(file, `${MINE}\n`);
  expect(await heard).toBe(true);
  expect(login().addresses()).toEqual([MINE]);
  stop();
  // A home that is not there says nothing about its list.
  rmSync(home, { recursive: true });
  open().follow(() => {})();
  expect(login().addresses()).toEqual([MINE]);
});
