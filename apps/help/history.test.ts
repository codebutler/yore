import { expect, test } from "bun:test";
import { createHelpHistory } from "./store.ts";

test("Help history preserves empty pages and records back and forward in order", () => {
  const history = createHelpHistory();
  expect(history.goBack()).toBeNull();
  expect(history.goForward()).toBeNull();
  expect(history.push("", true)).toBe(true);
  expect(history.push("second", true)).toBe(true);
  expect(history.goBack()).toBe("");
  expect(history.goForward()).toBe("second");
  expect(history.current()).toBe("second");
  expect(history.push("third", true)).toBe(true);
  expect(history.goBack()).toBe("second");
  expect(history.goBack()).toBe("");
  expect(history.goBack()).toBeNull();
  history.replace("replacement");
  expect(history.goForward()).toBe("second");
  expect(history.goBack()).toBe("replacement");
});

test("Help history suppresses duplicates and a new recorded page clears forward history", () => {
  const history = createHelpHistory();
  history.push("first", true);
  history.push("second", true);
  expect(history.push("second", true)).toBe(false);
  history.goBack();
  history.push("third", true);
  expect(history.canForward()).toBe(false);
  expect(history.goForward()).toBeNull();
  expect(history.goBack()).toBe("first");
});
