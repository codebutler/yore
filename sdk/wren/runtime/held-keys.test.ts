// Keys a run form saw go down and not yet up: released (KeyUp raised for
// each) when its window stops being the active one or the page loses focus,
// so a game never keeps a key held whose real release went elsewhere.
import { expect, test } from "bun:test";
import { createHeldKeys } from "./held-keys.ts";

const key = (code: string, kind: "down" | "up" = "down") => ({ kind, key: code, code });

test("a key held is released once, with where it went down", () => {
  const held = createHeldKeys<string>();
  held.note(key("ArrowLeft"), "canvas");
  held.note(key("ArrowLeft"), "canvas"); // auto-repeat
  held.note(key("Space"), null);
  held.note(key("Space", "up"), null);
  expect(held.release()).toEqual([
    { sample: { ...key("ArrowLeft", "up"), repeat: false }, from: "canvas" },
  ]);
  expect(held.release()).toEqual([]);
});

test("a key that came up is not released again", () => {
  const held = createHeldKeys<string>();
  held.note(key("KeyA"), null);
  held.note(key("KeyA", "up"), null);
  expect(held.release()).toEqual([]);
});
