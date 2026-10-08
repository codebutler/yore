import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
  MONO_FONT_STACK,
} from "./font-assets.ts";

test("core renderer font roles resolve the same faces as the DOM font stylesheet", () => {
  const css = readFileSync(new URL("./renderer/dom/styles/fonts.css", import.meta.url), "utf8");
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
    // A variable font's name 1 is its default instance ("Monaspace Krypton
    // Var ExLight"); its typographic family (16) is the family proper.
    expect(record!.names["16"] ?? record!.names["1"]).toStartWith(asset.family);
    const bytes = readFileSync(new URL(`../../${asset.path}`, import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(record!.sha256);
  }
});

test("core roles expose explicit ordered fallback stacks", () => {
  expect(CORE_FONT_ASSETS.ui.map(({ id }) => id)).toEqual([
    "core-vt323",
    "core-noto-symbols",
    "core-monaspace-krypton",
    "core-noto-symbols-2",
  ]);
  expect(CORE_FONT_ASSETS.mono.map(({ id }) => id)).toEqual([
    "core-monaspace-krypton",
    "core-noto-symbols",
  ]);
  expect(CORE_FONT_ASSETS.display.map(({ id }) => id)).toEqual([
    "core-bitcount",
    "core-vt323",
    "core-noto-symbols",
    "core-monaspace-krypton",
    "core-noto-symbols-2",
  ]);
});

test("native host readiness reads role stacks and rejects an unregistered role", () => {
  const fonts = {
    stacks: {
      ui: ["core-ui", "core-symbols"],
      mono: ["core-ui", "core-symbols"],
      display: ["core-display", "core-ui", "core-symbols"],
    },
  };

  expect(() => requireNativeFontRoles(fonts, ["ui", "mono", "display"])).not.toThrow();
  expect(() => requireNativeFontRoles(fonts, ["technical"])).toThrow(
    "Font technical is unavailable in this host",
  );
});

test("the CSS --font-mono token spells MONO_FONT_STACK", () => {
  const tokens = readFileSync(new URL("./renderer/dom/styles/tokens.css", import.meta.url), "utf8");
  expect(tokens).toContain(`--font-mono: ${MONO_FONT_STACK};`);
});
