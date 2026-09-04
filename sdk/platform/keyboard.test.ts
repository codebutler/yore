import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  registerKeyboardBroker,
  pushKeyboardHandler,
  resetKeyboardBrokerForTest,
  type KeyInput,
} from "./keyboard.ts";

const key: KeyInput = {
  kind: "down",
  key: "Escape",
  code: "Escape",
  keyCode: 27,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault: () => {},
  consume: () => {},
};

beforeEach(() => resetKeyboardBrokerForTest());
afterEach(() => resetKeyboardBrokerForTest());

test("keyboard handlers queue, can be cancelled, and bind when a broker arrives", () => {
  const calls: string[] = [];
  const cancelled = pushKeyboardHandler("cancelled", () => {
    calls.push("cancelled");
  });
  cancelled();
  pushKeyboardHandler("overlay", (event) => {
    calls.push(event.key);
    return true;
  });

  const brokerDisposals: (() => void)[] = [];
  registerKeyboardBroker((name, handler) => {
    calls.push(`register:${name}`);
    const dispose = () => calls.push(`dispose:${name}`);
    brokerDisposals.push(dispose);
    const result = handler(key);
    if (name === "overlay") expect(result).toBe(true);
    return dispose;
  });

  expect(calls).toEqual(["register:overlay", "Escape"]);
  const immediate = pushKeyboardHandler("menu", () => calls.push("menu"));
  expect(calls).toEqual(["register:overlay", "Escape", "register:menu", "menu"]);
  immediate();
  expect(calls).toContain("dispose:menu");

  for (const dispose of brokerDisposals) dispose();
  registerKeyboardBroker((_name, _handler) => () => {});
});
