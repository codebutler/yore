import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { NativeFontCollection } from "./native-font-collection.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const bytes = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const valid = {
  faces: { primary: bytes },
  stacks: { ui: ["primary"], mono: ["primary"], display: ["primary"] },
} as const;

test("native collection registers physical bytes once and owns its provider", () => {
  const fonts = new NativeFontCollection(kit, valid);
  expect(fonts.provider.countFamilies()).toBe(1);
  expect(fonts.familiesFor("ui")).toEqual(["primary"]);
  fonts.dispose();
  expect(() => fonts.familiesFor("ui")).toThrow("disposed");
  fonts.dispose();
});

test("native collection rejects malformed stacks before use", () => {
  expect(
    () => new NativeFontCollection(kit, { ...valid, stacks: { ...valid.stacks, ui: [] } }),
  ).toThrow("empty");
  expect(
    () => new NativeFontCollection(kit, { ...valid, stacks: { ...valid.stacks, ui: ["missing"] } }),
  ).toThrow("unavailable");
  expect(
    () =>
      new NativeFontCollection(kit, {
        ...valid,
        stacks: { ...valid.stacks, ui: ["primary", "primary"] },
      }),
  ).toThrow("duplicate");
  expect(
    () =>
      new NativeFontCollection(kit, {
        faces: { primary: bytes },
        stacks: { invented: ["primary"] } as never,
      }),
  ).toThrow("Unknown");
});
