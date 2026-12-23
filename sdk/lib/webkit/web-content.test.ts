import { expect, test } from "bun:test";
import { Command } from "../../gui/commands.ts";
import type { KeyStrokeSample } from "../../gui/toolkit.ts";
import { windowTakes } from "./page-canvas.ts";
import { sandboxPolicy } from "./web-content.ts";

test("a document may do only what its sandbox allows", () => {
  expect(sandboxPolicy(undefined)).toEqual({ policy: "", noScripts: false });
  expect(sandboxPolicy({})).toEqual({ policy: "sandbox", noScripts: true });
  expect(sandboxPolicy({ forms: true })).toEqual({
    policy: "sandbox allow-forms",
    noScripts: true,
  });
  expect(sandboxPolicy({ scripts: true })).toEqual({
    policy: "sandbox allow-scripts",
    noScripts: false,
  });
  // The app reaches into this one, so its own scripts are what is stopped.
  expect(sandboxPolicy({ sameOrigin: true })).toEqual({
    policy: "script-src 'none'; form-action 'none'",
    noScripts: true,
  });
});

test("a chord the window has a command on is the window's, a plain key the page's", () => {
  const window = { commands: () => [new Command("tab", "New Tab").shortcut("ctrl+t")] };
  const key = (over: Partial<KeyStrokeSample>) =>
    ({
      kind: "down",
      key: "t",
      code: "KeyT",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
      ...over,
    }) as KeyStrokeSample;
  expect(windowTakes(window, key({}))).toBe(true);
  expect(windowTakes(window, key({ key: "c", code: "KeyC" }))).toBe(false);
  expect(windowTakes(window, key({ ctrl: false }))).toBe(false);
  expect(windowTakes(null, key({}))).toBe(false);
  const others = {
    commands: () => [
      new Command("a", "A").shortcut("alt+arrowleft", "f5"),
      new Command("b", "B").shortcut("t"),
    ],
  };
  const plain = { ctrl: false };
  expect(windowTakes(others, key({ ...plain, alt: true, key: "ArrowLeft" }))).toBe(true);
  expect(windowTakes(others, key({ ...plain, key: "F5" }))).toBe(true);
  expect(windowTakes(others, key({ ...plain, key: "F6" }))).toBe(false);
  expect(windowTakes(others, key(plain))).toBe(false);
});
