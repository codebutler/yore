import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  CODE_FONT_STACK,
  configureCoreCodeFont,
  configureCoreCodeSize,
  configureCoreMonoFont,
  configureCoreMonoSize,
  coreCodeFont,
  coreCodeSize,
  coreMonoFont,
  fauxBold,
  monoFaceFauxBold,
  terminalFontSize,
  DOCUMENT_FONT_FACES,
  DOCUMENT_FONT_FAMILIES,
  loadCoreFontAssets,
  requireNativeFontRoles,
  MONO_FONT_STACK,
  codeFontStack,
  monoFontStack,
  onCoreCodeFontChange,
  onCoreMonoFontChange,
  type BundledFontFace,
} from "./font-assets.ts";
import { parseMonoFontId } from "./mono-font-options.ts";
import { NATIVE_FONT_ROLES } from "./renderer/native-font-collection.ts";

const files = (face: BundledFontFace) => [face.path, ...(face.styles ?? [])];

test("core renderer font roles resolve the same faces as the DOM font stylesheet", () => {
  const css = readFileSync(new URL("./renderer/dom/styles/fonts.css", import.meta.url), "utf8");
  const faces = requireFixture(
    css.match(/@font-face\s*\{[^}]+\}/g),
    "font-assets.test.ts:35: expected css.match(/@font-face\\s*\\{[^}]+\\}/g)",
  );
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
      // A variable font's name 1 can be its default instance; its typographic
      // family (16) is the family proper.
      expect(
        requireFixture(record, "font-assets.test.ts:62: expected record").names["16"] ??
          requireFixture(record, "font-assets.test.ts:62: expected record").names["1"],
      ).toStartWith(asset.family);
      const bytes = readFileSync(new URL(`../../${path}`, import.meta.url));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        requireFixture(record, "font-assets.test.ts:64: expected record").sha256,
      );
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
  const read = (path: string) =>
    fixturePromise(
      () => new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url))).buffer,
    );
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
  expect(
    requireFixture(
      browser.documentFamilies,
      "font-assets.test.ts:92: expected browser.documentFamilies",
    )["Times New Roman"],
  ).toEqual(["document-liberation-serif"]);
  for (const face of Object.values(DOCUMENT_FONT_FACES))
    expect(browser.faces[face.id]).toHaveLength(4);
});

test("core roles expose explicit ordered fallback stacks", () => {
  expect(CORE_FONT_ASSETS.ui.map(({ id }) => id)).toEqual([
    "core-vt323",
    "core-dotto-emoji",
    "core-noto-symbols",
    "core-monaspace-krypton",
    "core-noto-symbols-2",
  ]);
  expect(CORE_FONT_ASSETS.mono.map(({ id }) => id)).toEqual(["core-spleen", "core-noto-symbols"]);
  expect(CORE_FONT_ASSETS.display.map(({ id }) => id)).toEqual([
    "core-bitcount",
    "core-dotto-emoji",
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

  expect(() => {
    requireNativeFontRoles(fonts, ["ui", "mono", "display"]);
  }).not.toThrow();
  expect(() => {
    requireNativeFontRoles(fonts, ["technical"]);
  }).toThrow("Font technical is unavailable in this host");
});

test("the pre-module palette spells the default mono stack", () => {
  const script = readFileSync(new URL("./renderer/dom/theme-vars.js", import.meta.url), "utf8");
  expect(script).toContain(`"default":{"--font-mono":${JSON.stringify(MONO_FONT_STACK)}`);
  expect(script).toContain(`"departure":{"--font-code":${JSON.stringify(CODE_FONT_STACK)}`);
});

test("terminal and code faces change independently", () => {
  const script = readFileSync(new URL("./renderer/dom/theme-vars.js", import.meta.url), "utf8");
  try {
    configureCoreMonoFont("krypton");
    expect(CORE_FONT_ASSETS.mono[0].id).toBe("core-monaspace-krypton");
    expect(CORE_FONT_ASSETS.code[0].id).toBe("core-departure-mono");
    expect(script).toContain(`"krypton":{"--font-mono":${JSON.stringify(MONO_FONT_STACK)}`);
    configureCoreCodeFont("iosevka");
    expect(CORE_FONT_ASSETS.code[0].id).toBe("core-iosevka-term-slab");
    expect(CORE_FONT_ASSETS.mono[0].id).toBe("core-monaspace-krypton");
    expect(parseMonoFontId("unknown")).toBe("spleen");
    expect(parseMonoFontId("unknown", "departure")).toBe("departure");
    expect(parseMonoFontId("departure")).toBe("departure");
  } finally {
    configureCoreMonoFont("spleen");
    configureCoreCodeFont("departure");
  }
});

test("a pixel face sets the terminal size to its grid and draws faux bold", () => {
  expect(coreMonoFont()).toBe("spleen");
  expect(coreCodeFont()).toBe("departure");
  expect([terminalFontSize(), fauxBold("mono"), fauxBold("code")]).toEqual([16, true, true]);
  expect([terminalFontSize("departure"), monoFaceFauxBold("departure")]).toEqual([11, true]);
  for (const outline of ["iosevka", "krypton"] as const)
    expect([terminalFontSize(outline), monoFaceFauxBold(outline)]).toEqual([14, false]);
  try {
    configureCoreMonoFont("iosevka");
    expect([terminalFontSize(), fauxBold("mono")]).toEqual([14, false]);
  } finally {
    configureCoreMonoFont("spleen");
  }
});

test("terminal and code size changes notify their own renderers", () => {
  const mono: number[] = [];
  const code: number[] = [];
  const stopMono = onCoreMonoFontChange(() => mono.push(terminalFontSize()));
  const stopCode = onCoreCodeFontChange(() => code.push(coreCodeSize() ?? 13));
  try {
    configureCoreMonoSize(18);
    expect(terminalFontSize()).toBe(18);
    expect(terminalFontSize("spleen")).toBe(16);
    expect(code).toEqual([]);
    configureCoreCodeSize(15);
    expect(mono).toEqual([18]);
    expect(code).toEqual([15]);
    configureCoreMonoSize(18);
    expect(mono).toEqual([18]);
  } finally {
    stopMono();
    stopCode();
    configureCoreMonoSize(null);
    configureCoreCodeSize(null);
  }
});

test("a face change is heard once, and only when the face really changes", () => {
  const heard: string[] = [];
  const stop = onCoreMonoFontChange((id) => heard.push(`${id}:${MONO_FONT_STACK}`));
  try {
    configureCoreMonoFont("spleen");
    expect(heard).toEqual([]);
    configureCoreMonoFont("krypton");
    expect(coreMonoFont()).toBe("krypton");
    // Listeners read the new stack.
    expect(heard).toEqual([`krypton:${monoFontStack("krypton")}`]);
  } finally {
    configureCoreMonoFont("spleen");
    stop();
  }
  configureCoreMonoFont("krypton");
  configureCoreMonoFont("spleen");
  expect(heard).toHaveLength(2);
});

test("code font listeners receive only code changes", () => {
  const heard: string[] = [];
  const stop = onCoreCodeFontChange((id) => heard.push(`${id}:${CODE_FONT_STACK}`));
  try {
    configureCoreMonoFont("krypton");
    expect(heard).toEqual([]);
    configureCoreCodeFont("spleen");
    configureCoreCodeFont("spleen");
    expect(heard).toEqual([`spleen:${codeFontStack("spleen")}`]);
  } finally {
    configureCoreMonoFont("spleen");
    configureCoreCodeFont("departure");
    stop();
  }
});
