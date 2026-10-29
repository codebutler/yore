import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import {
  beginKeyHold,
  deferKeyDefault,
  setKeyHoldCeilingForTest,
  withKeyHold,
} from "./key-hold.ts";

const key = (name = "a", over: Partial<KeyInput> = {}): KeyInput => ({
  kind: "down",
  key: name,
  code: `Key${name.toUpperCase()}`,
  keyCode: name.charCodeAt(0),
  location: 0,
  repeat: false,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  inText: true,
  composing: false,
  preventDefault() {},
  consume() {},
  ...over,
});

test("an explicit held key replays only after its answer", () => {
  const replayed: string[] = [];
  const hold = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  const answer = withKeyHold(hold, () => deferKeyDefault({ origin: "widget" }))!;
  expect(hold.commit()).toEqual({ held: true, prevented: false });
  expect(replayed).toEqual([]);
  answer.answer("default");
  expect(replayed).toEqual(["a"]);
  answer.answer("prevent");
  expect(replayed).toEqual(["a"]);
});

test("holds on one root replay in keydown order even when answered out of order", () => {
  const scope = {};
  const replayed: string[] = [];
  const make = (name: string) => {
    const hold = beginKeyHold({
      scope,
      sample: key(name),
      control: "replay",
      replay: () => replayed.push(name),
    });
    const answer = hold.defer("widget");
    expect(hold.commit().held).toBe(true);
    return answer;
  };
  const a = make("a");
  const b = make("b");
  b.answer("default");
  expect(replayed).toEqual([]);
  a.answer("default");
  expect(replayed).toEqual(["a", "b"]);
});

test("a window handler does not hold typing, but holds its command chord", () => {
  const replayed: string[] = [];
  const plain = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  plain.defer("window");
  expect(plain.commit().held).toBe(false);
  const chord = beginKeyHold({
    scope: {},
    sample: key("s", { ctrl: true }),
    control: "none",
    replay: () => replayed.push("s"),
  });
  const answer = chord.defer("window");
  expect(chord.commit().held).toBe(true);
  answer.answer("prevent");
  expect(replayed).toEqual([]);
});

test("a synchronous answer or TypeScript consume leaves no pending hold", () => {
  const replayed: string[] = [];
  const sync = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  sync.defer("widget").answer("default");
  expect(sync.commit().held).toBe(false);
  const consumed = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  consumed.defer("widget");
  expect(consumed.commit(true).held).toBe(false);
  expect(replayed).toEqual([]);
});

test("the ceiling replays a waiting key and ignores a late prevent; debugger pause suspends it", async () => {
  const restore = setKeyHoldCeilingForTest(20);
  const warn = console.warn;
  console.warn = () => {};
  try {
    let paused = true;
    const replayed: string[] = [];
    const hold = beginKeyHold({
      scope: {},
      sample: key(),
      control: "replay",
      replay: () => replayed.push("a"),
    });
    const answer = hold.defer("widget", () => paused);
    expect(hold.commit().held).toBe(true);
    await Bun.sleep(35);
    expect(replayed).toEqual([]);
    paused = false;
    await Bun.sleep(35);
    expect(replayed).toEqual(["a"]);
    answer.answer("prevent");
    expect(replayed).toEqual(["a"]);
  } finally {
    console.warn = warn;
    restore();
  }
});
