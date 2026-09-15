import { describe, expect, test } from "bun:test";
import { stackLevel, stackingOrder } from "./stacking-order.ts";

const z = (zIndex: string, name: string) => ({ zIndex, name });
const order = (items: ReadonlyArray<{ zIndex: string; name: string }>) =>
  stackingOrder(items, (item) => item.zIndex).map((item) => item.name);

describe("stackLevel", () => {
  test("reads an authored z-index", () => {
    expect(stackLevel("104")).toBe(104);
    expect(stackLevel("-1")).toBe(-1);
  });

  test("unset or unparseable stacks at the auto floor", () => {
    expect(stackLevel("")).toBe(0);
    expect(stackLevel("auto")).toBe(0);
  });
});

describe("stackingOrder", () => {
  test("paints back to front", () => {
    expect(order([z("104", "tasks"), z("102", "calc")])).toEqual(["calc", "tasks"]);
  });

  test("unset z-index sinks below every numbered sibling", () => {
    expect(order([z("102", "window"), z("", "wallpaper"), z("", "desktop")])).toEqual([
      "wallpaper",
      "desktop",
      "window",
    ]);
  });

  test("equal levels keep their DOM order", () => {
    expect(order([z("", "vignette"), z("", "grid"), z("", "icons")])).toEqual([
      "vignette",
      "grid",
      "icons",
    ]);
  });

  test("negative z-index paints under the unset floor", () => {
    expect(order([z("", "grid"), z("-1", "underlay")])).toEqual(["underlay", "grid"]);
  });

  test("raising one sibling flips only that pair", () => {
    expect(order([z("102", "calc"), z("104", "tasks")])).toEqual(["calc", "tasks"]);
    expect(order([z("105", "calc"), z("104", "tasks")])).toEqual(["tasks", "calc"]);
  });

  test("leaves the input array untouched", () => {
    const input = [z("104", "tasks"), z("102", "calc")];
    stackingOrder(input, (item) => item.zIndex);
    expect(input.map((item) => item.name)).toEqual(["tasks", "calc"]);
  });
});
