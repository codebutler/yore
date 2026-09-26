import { expect, test } from "bun:test";
import { keySequenceKey } from "./keyboard.ts";

test("keyboard contract stays value-only without an ambient broker or pending registrations", async () => {
  const source = await Bun.file(new URL("./keyboard.ts", import.meta.url)).text();

  expect(source).not.toContain("registerKeyboardBroker");
  expect(source).not.toContain("pushKeyboardHandler");
  expect(source).not.toContain("resetKeyboardBrokerForTest");
  expect(source).not.toMatch(/\blet broker\b|\bconst pending\b/);
});

test("sequence identity remains a pure finite value after removing the broker singleton", () => {
  expect(keySequenceKey({ code: "ShiftLeft", key: "Shift", keyCode: 16, location: 1 })).toBe(
    '["code","ShiftLeft",1]',
  );
  expect(keySequenceKey({ code: "", key: "Unidentified", keyCode: 0, location: 2 })).toBe(
    '["fallback","Unidentified",0,2]',
  );
});
