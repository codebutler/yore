import { expect, test } from "bun:test";
import type { KeyboardList } from "../../../sdk/platform/native/linux/bluetooth-keyboards.ts";
import { createStrangers } from "./strangers.ts";

const KEYS = "38:18:4C:AA:BB:CC";
const OLD = "11:22:33:44:55:66";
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
    type: (number: string) => {
      for (const digit of number) tell(TYPED, Number(digit));
    },
  };
}

test("the number on the screen lets a keyboard in, and it is remembered", () => {
  const { strangers, said, tell, type, list, proofs } = display();
  expect(said).toEqual([[OLD]]);
  expect(tell(CAME)).toBe(true);
  // Its second part is no second device.
  tell(CAME);
  expect(strangers.typing.get()).toMatchObject({ name: "Field Keys", code: "100000", typed: 0 });
  type("100");
  expect(strangers.asked.get()?.typed).toBe(3);
  // So far it could be anybody.
  expect(proofs).toEqual([]);
  type("000");
  expect(proofs).toHaveLength(1);
  expect(list.addresses()).toEqual([OLD, KEYS]);
  expect(said.at(-1)).toEqual([OLD, KEYS]);
  // The display says that it is none any more.
  tell(LEFT);
  expect(strangers.asked.get()).toBe(null);
  expect(strangers.take({ values: Float64Array.from([6]), text: "" })).toBe(false);
});

test("one that guesses gets a new number each time, and few of them", () => {
  const { strangers, said, type, tell, proofs } = display();
  tell(CAME);
  // Six at a time: the right number in the middle of others is none.
  type("310000");
  expect(strangers.asked.get()).toMatchObject({ code: "100001", typed: 0, wrong: true });
  type("010000");
  expect(strangers.asked.get()?.code).toBe("100002");
  for (let tries = 0; tries < 20; tries++) type("999999");
  expect(strangers.asked.get()).toMatchObject({ code: null, wrong: true });
  // Coming back gives it no more.
  tell(LEFT);
  tell(CAME);
  expect(strangers.asked.get()?.code).toBe(null);
  type("100009");
  expect(proofs).toEqual([]);
  expect(said).toEqual([[OLD]]);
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

test("a mouse is asked about where it can be answered", () => {
  const { strangers, tell } = display();
  tell(CAME, 0, KEYS, false);
  expect(strangers.typing.get()).toBe(null);
  expect(strangers.asked.get()?.isKeyboard).toBe(false);
  strangers.leave(KEYS);
  expect(strangers.asked.get()).toBe(null);
  tell(LEFT);
  tell(CAME, 0, KEYS, false);
  expect(strangers.asked.get()?.address).toBe(KEYS);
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
