import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createStrangers } from "../../../../shell/platforms/linux-desktop/strangers.ts";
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
});

test("a file counts only when it is its owner's", () => {
  const at = folder();
  // One put there for another user, or as a link to a file of theirs. It is no
  // empty folder either: nothing is let in by it.
  writeFileSync(join(at, String(uid + 1)), `${THEIRS}\n`);
  writeFileSync(join(at, "elsewhere"), `${THEIRS}\n`);
  symlinkSync(join(at, "elsewhere"), join(at, String(uid)));
  expect(openKeyboardList({ folder: at, everybodys: true }).addresses()).toEqual([]);
});

test("a session goes by its user's own list, the login screen by everybody's", () => {
  const at = folder();
  openKeyboardList({ folder: at }).add([MINE]);
  // Another user of the computer, whose files these cannot be here.
  const other = openKeyboardList({ folder: at, uid: uid + 1 });
  expect(other.addresses()).toEqual([]);
  expect(openKeyboardList({ folder: at }).addresses()).toEqual([MINE]);
  expect(openKeyboardList({ folder: at, uid: uid + 1, everybodys: true }).addresses()).toEqual([
    MINE,
  ]);
});

test("a list that cannot be read is not one that was never made", () => {
  const at = folder();
  const own = join(at, String(uid));
  writeFileSync(own, `${MINE}\n`);
  const list = openKeyboardList({ folder: at });
  expect(list.addresses()).toEqual([MINE]);
  for (const broken of ["\u0000garbage\n", `${THEIRS}\n`.repeat(5000)]) {
    writeFileSync(own, broken);
    // What was read before holds, and who starts now knows nobody.
    expect(list.addresses()).toEqual([MINE]);
    expect(openKeyboardList({ folder: at }).addresses()).toEqual([]);
  }
  // The next yes makes it whole.
  list.add([]);
  expect(readFileSync(own, "utf8")).toBe(`${MINE}\n`);
  // One that is gone was taken away by its user.
  rmSync(own);
  expect(list.addresses()).toEqual([]);
  expect(list.addresses()).toEqual([]);
  list.add([MINE]);
  rmSync(at, { recursive: true });
  expect(list.addresses()).toEqual([MINE]);
  expect(openKeyboardList({ folder: at }).addresses()).toEqual([]);
});

test("with no folder the number on the screen is still a way in", () => {
  const at = join(folder(), "none");
  const list = openKeyboardList({ folder: at, everybodys: true });
  // As the login screen has it, and the desktop, which cannot keep the answer.
  for (const lasting of [false, true]) {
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
    expect(said).toEqual([[], [MINE]]);
    strangers.dispose();
  }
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
