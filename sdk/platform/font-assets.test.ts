import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CORE_FONT_ASSETS, CORE_FONT_FACES } from "./font-assets.ts";

test("core renderer font roles resolve the same faces as the DOM font stylesheet", () => {
  const css = readFileSync(new URL("../../css/fonts.css", import.meta.url), "utf8");
  const faces = css.match(/@font-face\s*\{[^}]+\}/g)!;
  for (const asset of Object.values(CORE_FONT_FACES)) {
    expect(
      faces.some(
        (rule) =>
          rule.includes(`font-family: '${asset.family}'`) && rule.includes(`../${asset.path}`),
      ),
    ).toBe(true);
    expect(readFileSync(new URL(`../../${asset.path}`, import.meta.url)).length).toBeGreaterThan(0);
  }
});

test("core font bytes match the inspected provenance record", () => {
  const metadata = JSON.parse(
    readFileSync(new URL("../../fonts/core-renderer-metadata.json", import.meta.url), "utf8"),
  ) as { path: string; sha256: string; names: Record<string, string | null> }[];
  for (const asset of Object.values(CORE_FONT_FACES)) {
    const record = metadata.find((entry) => entry.path === asset.path);
    expect(record).toBeDefined();
    expect(record!.names["1"]).toBe(asset.family);
    const bytes = readFileSync(new URL(`../../${asset.path}`, import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(record!.sha256);
  }
});

test("core roles expose explicit ordered fallback stacks", () => {
  expect(CORE_FONT_ASSETS.ui.map(({ id }) => id)).toEqual(["core-vt323", "core-noto-symbols"]);
  expect(CORE_FONT_ASSETS.mono.map(({ id }) => id)).toEqual(["core-vt323", "core-noto-symbols"]);
  expect(CORE_FONT_ASSETS.display.map(({ id }) => id)).toEqual([
    "core-bitcount",
    "core-vt323",
    "core-noto-symbols",
  ]);
});
