import { expect, test } from "bun:test";
import { paintIconCommands } from "./icon-commands.mjs";

const commands = { viewBox: "0 0 24 24", paths: ["M4 3h16v2h-16z"] };
const canvas = {
  save() {
    throw new Error("Unexpected scaled-path fallback");
  },
};

test("Pro icon edges snap to the final 16px pixel grid", () => {
  const paths = [];
  paintIconCommands(
    commands,
    canvas,
    { left: 0, top: 0, width: 16, height: 16 },
    (path) => {
      paths.push(path);
    },
    1,
  );
  expect(paths).toEqual(["M3 2L13 2L13 3L3 3Z"]);
});

test("Pro icon edges use device pixels on a 2x display", () => {
  const paths = [];
  paintIconCommands(
    commands,
    canvas,
    { left: 0, top: 0, width: 16, height: 16 },
    (path) => {
      paths.push(path);
    },
    2,
  );
  expect(paths).toEqual(["M2.5 2L13.5 2L13.5 3.5L2.5 3.5Z"]);
});

test("Pro icon edges use each canvas axis's actual backing scale", () => {
  const paths = [];
  paintIconCommands(
    commands,
    canvas,
    { left: 0, top: 0, width: 16, height: 16 },
    (path) => {
      paths.push(path);
    },
    1,
    2,
  );
  expect(paths).toEqual(["M3 2L13 2L13 3.5L3 3.5Z"]);
});
