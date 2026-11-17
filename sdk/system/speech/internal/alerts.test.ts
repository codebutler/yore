import { expect, test } from "bun:test";
import { isAlertPrefsPatch } from "./alerts.ts";

test("saved alert preferences admit sparse settings and preserve valid records", () => {
  expect(isAlertPrefsPatch({})).toBe(true);
  const saved = {
    phraseOn: true,
    textOn: false,
    phrase: "random",
    delaySeconds: 2.5,
    extra: "legacy",
  };
  expect(isAlertPrefsPatch(saved)).toBe(true);
  expect(saved).toEqual({
    phraseOn: true,
    textOn: false,
    phrase: "random",
    delaySeconds: 2.5,
    extra: "legacy",
  });
});

test("malformed stored alert preferences never become trusted setting fields", () => {
  for (const value of [
    null,
    [],
    "saved",
    { phraseOn: "false" },
    { textOn: 1 },
    { phrase: {} },
    { delaySeconds: "later" },
  ]) {
    expect(isAlertPrefsPatch(value)).toBe(false);
  }
});
