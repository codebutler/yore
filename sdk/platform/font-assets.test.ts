import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  DOCUMENT_FONT_FACES,
  DOCUMENT_FONT_FAMILIES,
  loadCoreFontAssets,
  requireNativeFontRoles,
  MONO_FONT_STACK,
  type BundledFontFace,
} from "./font-assets.ts";
import { NATIVE_FONT_ROLES } from "./renderer/native-font-collection.ts";

const files = (face: BundledFontFace) => [face.path, ...(face.styles ?? [])];

test("core renderer font roles resolve the same faces as the DOM font stylesheet", () => {
  const css = readFileSync(new URL("./renderer/dom/styles/fonts.css", import.meta.url), "utf8");
  const faces = css.match(/@font-face\s*\{[^}]+\}/g)!;
  for (const asset of Object.values(CORE_FONT_FACES) as BundledFontFace[]) {
    for (const path of files(asset)) {
      expect(
        faces.some(
          (rule) => rule.includes(`font-family: '${asset.family}'`) && rule.includes(`../${path}`),
        ),
      ).toBe(true);
      expect(readFileSync(new URL(`../../${path}`, import.meta.url)).length).toBeGreaterThan(0);
    }
  }
});

test("core and document font bytes match the inspected provenance record", () => {
  const metadata = JSON.parse(
    readFileSync(new URL("../../fonts/core-renderer-metadata.json", import.meta.url), "utf8"),
  ) as { path: string; sha256: string; names: Record<string, string | null> }[];
  const faces: BundledFontFace[] = [
    ...Object.values(CORE_FONT_FACES),
    ...Object.values(DOCUMENT_FONT_FACES),
  ];
  for (const asset of faces) {
    for (const path of files(asset)) {
      const record = metadata.find((entry) => entry.path === path);
      expect(record).toBeDefined();
      // A variable font's name 1 is its default instance ("Monaspace Krypton
      // Var ExLight"); its typographic family (16) is the family proper.
      expect(record!.names["16"] ?? record!.names["1"]).toStartWith(asset.family);
      const bytes = readFileSync(new URL(`../../${path}`, import.meta.url));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(record!.sha256);
    }
  }
});

test("every typography role a widget can name has a bundled stack", () => {
  expect(Object.keys(CORE_FONT_ASSETS).sort()).toEqual([...NATIVE_FONT_ROLES].sort());
  for (const stack of Object.values(CORE_FONT_ASSETS)) {
    expect(stack.length).toBeGreaterThan(0);
    expect(new Set(stack).size).toBe(stack.length);
  }
});

test("document families are loaded only for a host that asks for them", async () => {
  const read = async (path: string) =>
    new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url))).buffer;
  const core = await loadCoreFontAssets(read);
  expect(core.documentFamilies).toBeUndefined();
  expect(Object.keys(core.faces).some((id) => id.startsWith("document-"))).toBe(false);
  // A face with style files loads them all, regular first.
  expect(core.faces[CORE_FONT_FACES.comicNeue.id]).toHaveLength(2);

  const browser = await loadCoreFontAssets(read, { documentFamilies: true });
  expect(browser.documentFamilies).toEqual(
    Object.fromEntries(
      Object.entries(DOCUMENT_FONT_FAMILIES).map(([name, face]) => [name, [face.id]]),
    ),
  );
  expect(browser.documentFamilies!["Times New Roman"]).toEqual(["document-liberation-serif"]);
  for (const face of Object.values(DOCUMENT_FONT_FACES))
    expect(browser.faces[face.id]).toHaveLength(4);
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
