import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../vendor/sucrase/sucrase.mjs";
import { isRecord } from "../../sdk/std/record.ts";

function cloneHelper(
  app: "sheet" | "slide",
  name: "cloneUnits" | "cloneImages" | "cloneShareUnits",
) {
  const source = readFileSync(new URL(`../${app}/share.ts`, import.meta.url), "utf8");
  // Load the private pure boundary functions without importing a live collaboration room.
  const body = source.slice(
    source.indexOf("function cloneUnits"),
    source.indexOf("const collab ="),
  );
  const { code } = transform(body, { transforms: ["typescript"], disableESTransforms: true });
  // oxlint-disable-next-line typescript/no-implied-eval -- Execute the actual private JSON boundary with its record predicate supplied, not a duplicated implementation.
  const load = new Function("isRecord", `${code}\nreturn ${name};`);
  const helper: unknown = Reflect.apply(load, undefined, [isRecord]);
  if (typeof helper !== "function") throw new Error("JSON clone fixture has no helper");
  return (value: unknown): unknown => Reflect.apply(helper, undefined, [value]);
}

test("collaboration cloning keeps JSON Date/toJSON semantics and all admitted metadata", () => {
  const cloneSheet = cloneHelper("sheet", "cloneUnits");
  const cloneImages = cloneHelper("sheet", "cloneImages");
  const cloneSlide = cloneHelper("slide", "cloneShareUnits");
  const date = new Date("2026-01-01T00:00:00Z");
  const source = { A1: { date, extra: { preserved: [1, null] }, omitted: undefined } };
  expect(cloneSheet(source)).toEqual({
    A1: { date: date.toJSON(), extra: { preserved: [1, null] } },
  });
  expect(cloneImages([date, undefined])).toEqual([date.toJSON(), null]);
  const replacement = {
    toJSON() {
      expect(this).toBe(replacement);
      return { first: { id: "card", extra: { date, preserved: true } } };
    },
  };
  expect(cloneSlide(replacement)).toEqual({
    first: { id: "card", extra: { date: date.toJSON(), preserved: true } },
  });
});

test("clone result admission rejects malformed containers and retains original JSON failures", () => {
  const cloneSheet = cloneHelper("sheet", "cloneUnits");
  const cloneImages = cloneHelper("sheet", "cloneImages");
  const cloneSlide = cloneHelper("slide", "cloneShareUnits");
  expect(() => cloneSheet(new Date())).toThrow(TypeError);
  expect(() => cloneSheet([])).toThrow(TypeError);
  expect(() => cloneImages({})).toThrow(TypeError);
  expect(() => cloneSlide({ card: { id: 1 } })).toThrow(TypeError);
  expect(() => cloneSheet({ toJSON: () => undefined })).toThrow(SyntaxError);
  const failure = new Error("original toJSON failure");
  const throwing = {
    toJSON() {
      throw failure;
    },
  };
  expect(() => cloneSheet(throwing)).toThrow(failure);
  expect(() => cloneSlide(throwing)).toThrow(failure);
});
