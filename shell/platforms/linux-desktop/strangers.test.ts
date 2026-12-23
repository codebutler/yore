import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  openKeyboardList,
  openLoginKeyboardList,
  type KeyboardList,
} from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import { createStrangers } from "./strangers.ts";

const KEYS = "38:18:4C:AA:BB:CC";
const OLD = "11:22:33:44:55:66";
const PAD = "AA:00:00:00:00:01";
const CAME = 0;
const LEFT = 1;
const TYPED = 2;

/** The display with a list that has OLD on it, inside or at the login. */
function display(options: { lasting?: boolean; kept?: string[] | null; full?: boolean } = {}) {
  const { kept = [OLD], full = false } = options;
  const inside = { is: options.lasting ?? true };
  let addresses: string[] | null = kept;
  let changed = () => {};
  const list: KeyboardList = {
    addresses: () => addresses,
    add(more) {
      if (full) throw new Error("no space left on device");
      addresses = [...(addresses ?? []), ...more];
    },
    remove(address) {
      addresses = addresses?.filter((each) => each !== address) ?? null;
      changed();
    },
    follow(listener) {
      changed = listener;
      return () => {};
    },
  };
  const said: (readonly string[] | null)[] = [];
  const proofs: number[] = [];
  let codes = 100_000;
  let time = 0;
  const strangers = createStrangers({
    letIn: (each) => said.push(each),
    list,
    lasting: () => inside.is,
    proven: () => proofs.push(codes),
    code: () => String(codes++),
    now: () => time,
    restMs: 20,
  });
  strangers.start();
  const tell = (what: number, digit = 0, address = KEYS, isKeyboard = true) =>
    strangers.take({
      values: Float64Array.from([41, 0, 0, 0, what, digit, Number(isKeyboard)]),
      text: `${address}\nField\u202e Keys`,
    });
  return {
    strangers,
    said,
    list,
    proofs,
    tell,
    inside,
    wait: (ms: number) => (time += ms),
    type: (number: string, address = KEYS) => {
      for (const digit of number) tell(TYPED, Number(digit), address);
    },
    shown: () => strangers.typing.get().map((each) => [each.address, each.code]),
  };
}

test("the number on the screen lets a keyboard in, and it is remembered", () => {
  const { strangers, said, tell, type, list, proofs } = display();
  expect(said).toEqual([[OLD]]);
  expect(tell(CAME)).toBe(true);
  // Its second part is no second device.
  tell(CAME);
  expect(strangers.typing.get()).toMatchObject([{ name: "Field Keys", code: "100000", typed: 0 }]);
  type("100");
  expect(strangers.asked.get()[0]?.typed).toBe(3);
  // So far it could be anybody.
  expect(proofs).toEqual([]);
  type("000");
  expect(proofs).toHaveLength(1);
  expect(list.addresses()).toEqual([OLD, KEYS]);
  expect(said.at(-1)).toEqual([OLD, KEYS]);
  // The display says that it is none any more.
  tell(LEFT);
  expect(strangers.asked.get()).toEqual([]);
  expect(strangers.take({ values: Float64Array.from([6]), text: "" })).toBe(false);
});

test("one that guesses gets a new number each time, and after ten one every few minutes", async () => {
  const { strangers, said, type, tell, proofs, shown } = display();
  tell(CAME);
  // Six at a time: the right number in the middle of others is none.
  type("310000");
  expect(strangers.asked.get()).toMatchObject([{ code: "100001", typed: 0, wrong: true }]);
  type("010000");
  expect(shown()).toEqual([[KEYS, "100002"]]);
  for (let tries = 0; tries < 20; tries++) type("999999");
  expect(strangers.asked.get()).toMatchObject([{ code: null, wrong: true }]);
  // Coming back gives it no more.
  tell(LEFT);
  tell(CAME);
  expect(shown()).toEqual([[KEYS, null]]);
  type("100009");
  await Bun.sleep(40);
  // One more, and then it waits again.
  const [[, next] = []] = shown();
  expect(next).toMatch(/^\d{6}$/);
  type("999999");
  expect(shown()).toEqual([[KEYS, null]]);
  expect([proofs, said]).toEqual([[], [[OLD]]]);
  await Bun.sleep(40);
  // Nobody is shut out by their own mistakes.
  type(String(shown()[0]?.[1]));
  expect(said.at(-1)).toEqual([OLD, KEYS]);
  strangers.dispose();
});

test("a second device keeps nobody out, whichever came first", () => {
  for (const [first, second] of [
    [PAD, KEYS],
    [KEYS, PAD],
  ] as const) {
    const { said, type, tell, shown, strangers } = display({ lasting: false });
    tell(CAME, 0, first);
    tell(CAME, 0, second);
    // Each has its number on the screen, the newest first.
    expect(shown()).toEqual([
      [second, "100001"],
      [first, "100000"],
    ]);
    // The other one is worn out, sleeps and wakes: the user's stays.
    for (let tries = 0; tries < 12; tries++) type("999999", PAD);
    const mine = String(shown().find(([address]) => address === KEYS)?.[1]);
    expect(mine).toMatch(/^\d{6}$/);
    // What it types between the user's digits is its own.
    type(mine.slice(0, 5));
    tell(LEFT, 0, PAD);
    tell(CAME, 0, PAD);
    type("9", PAD);
    type(mine.slice(5));
    expect(said.at(-1)).toEqual([OLD, KEYS]);
    strangers.dispose();
  }
});

test("two that type in turn each get their own number done", () => {
  const { said, type, tell, strangers } = display();
  tell(CAME);
  tell(CAME, 0, PAD);
  for (let at = 0; at < 6; at++) {
    type("100000".charAt(at));
    type("100001".charAt(at), PAD);
  }
  expect(said.at(-1)).toEqual([OLD, KEYS, PAD]);
  strangers.dispose();
});

test("one who stops in the middle starts from the first digit", () => {
  const { said, type, tell, wait } = display();
  tell(CAME);
  type("99");
  wait(6000);
  type("100000");
  expect(said.at(-1)).toEqual([OLD, KEYS]);
});

test("at the login and the lock it is let in for as long as they are up", () => {
  const { strangers, said, type, tell, inside, list } = display({ lasting: false });
  tell(CAME);
  type("100000");
  expect(said.at(-1)).toEqual([OLD, KEYS]);
  expect(list.addresses()).toEqual([OLD]);
  inside.is = true;
  strangers.forgetGuests();
  expect(said.at(-1)).toEqual([OLD]);
  // And is asked about by the desktop, where the answer is kept.
  tell(CAME);
  strangers.use(KEYS);
  expect(list.addresses()).toEqual([OLD, KEYS]);
});

test("a mouse is asked about where it can be answered, and once", () => {
  const { strangers, tell, type, said, shown } = display();
  tell(CAME, 0, PAD, false);
  expect(strangers.typing.get()).toEqual([]);
  expect(strangers.asked.get()).toMatchObject([{ address: PAD, isKeyboard: false }]);
  strangers.leave(PAD);
  tell(LEFT, 0, PAD);
  tell(CAME, 0, PAD, false);
  expect(strangers.asked.get()).toEqual([]);
  // A keyboard turned down is still a way into a locked screen.
  tell(CAME);
  strangers.leave(KEYS);
  expect(strangers.asked.get()).toEqual([]);
  type(String(shown()[0]?.[1]));
  expect(said.at(-1)).toEqual([OLD, KEYS]);
});

test("with no list everything is let in, and one that cannot be written keeps nobody out", () => {
  expect(display({ kept: null }).said).toEqual([null]);
  const { said, type, tell } = display({ full: true });
  tell(CAME);
  type("100000");
  expect(said.at(-1)).toEqual([OLD, KEYS]);
});

test("what another program lets in or forgets counts at once", () => {
  const { said, list } = display();
  list.remove(OLD);
  expect(said.at(-1)).toEqual([]);
});

test("where nothing can be kept the number on the screen is still a way in", () => {
  const home = mkdtempSync(join(tmpdir(), "yore-keyboards-"));
  const settings = join(home, ".config");
  mkdirSync(settings);
  chmodSync(settings, 0o500);
  const { uid } = userInfo();
  const options = {
    home,
    file: join(settings, "yore/bluetooth-keyboards"),
    shared: join(home, "none"),
    administrators: join(home, "administrators"),
    root: uid,
  };
  // As the login screen has it, and a desktop that cannot keep the answer.
  for (const [list, lasting, first] of [
    [openLoginKeyboardList({ ...options, users: () => [uid] }), false, []],
    [openKeyboardList(options), true, null],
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
        text: `${KEYS}\nTravel`,
      });
    tell(0, 0);
    for (const digit of [4, 8, 2, 9, 1, 3]) tell(2, digit);
    // With no list at all everything is heard, and goes on being so.
    expect(said).toEqual([first, first && [KEYS]]);
    strangers.dispose();
  }
  chmodSync(settings, 0o700);
  rmSync(home, { recursive: true });
});
