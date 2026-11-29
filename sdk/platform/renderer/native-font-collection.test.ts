import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { NATIVE_FONT_ROLES, NativeFontCollection } from "./native-font-collection.ts";
import { SkiaText } from "./skia-text.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  DOCUMENT_FONT_FACES,
  loadCoreFontAssets,
  type BundledFontFace,
} from "../font-assets.ts";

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

/** The core faces some role's stack names. */
const stackedFaces = () =>
  new Set(Object.values(CORE_FONT_ASSETS).flatMap((stack) => stack.map((face) => face.id))).size;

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

test("document font aliases are captured, validated, and never silently resolved on asset-only hosts", () => {
  const fonts = new NativeFontCollection(kit, valid);
  const requested = ["primary"];
  try {
    const captured = fonts.captureFamilies(requested);
    requested[0] = "changed";
    expect(captured).toEqual(["primary"]);
    expect(Object.isFrozen(captured)).toBe(true);
    expect(() => fonts.captureFamilies([])).toThrow("empty");
    expect(() => fonts.captureFamilies(["Times New Roman"])).toThrow("not registered");
    expect(() => fonts.resolveSystemFamily("Times New Roman")).toThrow("unavailable");
  } finally {
    fonts.dispose();
  }
  expect(() => fonts.captureFamilies(["primary"])).toThrow("disposed");
  expect(() => fonts.resolveSystemFamily("Times New Roman")).toThrow("disposed");
});

const readAsset = (path: string) =>
  fixturePromise(
    () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
  );

test("the core assets give every typography role a stack CanvasKit loads", async () => {
  const assets = await loadCoreFontAssets(readAsset);
  const fonts = new NativeFontCollection(kit, assets);
  try {
    for (const role of NATIVE_FONT_ROLES)
      expect(fonts.familiesFor(role)).toEqual(
        (CORE_FONT_ASSETS[role] as readonly BundledFontFace[]).map((face) => face.id),
      );
    // One family per face id a stack names, its style files included; the
    // monospace faces not selected register when a role first uses them.
    expect(fonts.provider.countFamilies()).toBe(stackedFaces());
    // Native resolves document names through the OS; with neither system
    // fonts nor bound document families, a name is refused, not guessed.
    expect(() => fonts.resolveSystemFamily("Times New Roman")).toThrow("unavailable");
  } finally {
    fonts.dispose();
  }
});

test("each bundled face draws its own sample, and bold handwriting is the real bold cut", async () => {
  const assets = await loadCoreFontAssets(readAsset);
  for (const face of Object.values(CORE_FONT_FACES)) {
    const missing: number[] = [];
    const text = new SkiaText(
      kit,
      { faces: { [face.id]: assets.faces[face.id] }, stacks: { ui: [face.id] } },
      { missingGlyphs: ({ codePoint }) => missing.push(codePoint) },
    );
    try {
      expect(text.measure(face.probe, { family: "ui", size: 16 }).width).toBeGreaterThan(0);
      expect({ face: face.id, missing }).toEqual({ face: face.id, missing: [] });
    } finally {
      text.dispose();
    }
  }
  // Bold handwriting draws Comic Neue Bold, whose advances differ from the
  // regular cut's; a host with the regular file alone synthesizes bold over
  // the regular advances.
  const id = CORE_FONT_FACES.comicNeue.id;
  const [regularFile] = assets.faces[id] as readonly ArrayBuffer[];
  const boldWidth = (faces: ArrayBuffer | readonly ArrayBuffer[]) => {
    const text = new SkiaText(kit, { faces: { [id]: faces }, stacks: { handwriting: [id] } });
    try {
      const style = { family: "handwriting", size: 32 } as const;
      return {
        regular: text.measure("Dear diary", style).width,
        bold: text.measure("Dear diary", { ...style, weight: "bold" }).width,
      };
    } finally {
      text.dispose();
    }
  };
  const synthesized = boldWidth(regularFile);
  const real = boldWidth(assets.faces[id]);
  expect(real.regular).toBe(synthesized.regular);
  expect(synthesized.bold).toBe(synthesized.regular);
  expect(real.bold).not.toBe(real.regular);
});

test("a host without system fonts resolves its bound document families to bundled faces", async () => {
  const assets = await loadCoreFontAssets(readAsset, { documentFamilies: true });
  const fonts = new NativeFontCollection(kit, assets);
  try {
    expect(fonts.resolveSystemFamily("Times New Roman")).toEqual(["document-liberation-serif"]);
    // CSS family names match case-insensitively.
    expect(fonts.resolveSystemFamily("arial")).toEqual(["document-liberation-sans"]);
    expect(fonts.resolveSystemFamily("Courier New")).toEqual(["document-liberation-mono"]);
    // An unbound family is not found, as an uninstalled one is in the DOM.
    expect(fonts.resolveSystemFamily("Georgia")).toBeNull();
    expect(fonts.captureFamilies(["document-liberation-serif"])).toEqual([
      "document-liberation-serif",
    ]);
    expect(fonts.provider.countFamilies()).toBe(
      stackedFaces() + Object.keys(DOCUMENT_FONT_FACES).length,
    );
  } finally {
    fonts.dispose();
  }
  expect(() => fonts.resolveSystemFamily("Times New Roman")).toThrow("disposed");

  // Every Liberation file decodes and draws Latin on its own (registering a
  // style file under an existing family cannot be checked by the count)...
  for (const face of Object.values(DOCUMENT_FONT_FACES)) {
    for (const file of assets.faces[face.id] as readonly ArrayBuffer[]) {
      const missing: number[] = [];
      const single = new SkiaText(
        kit,
        { faces: { one: file }, stacks: { ui: ["one"] } },
        { missingGlyphs: ({ codePoint }) => missing.push(codePoint) },
      );
      try {
        expect(single.measure("Hamburgefonstiv", { family: "ui", size: 16 }).width).toBeGreaterThan(
          0,
        );
        expect(missing).toEqual([]);
      } finally {
        single.dispose();
      }
    }
  }
  // ...and a bold run in the proportional families draws the bold cut,
  // whose advances differ (a synthesized bold keeps the regular advances).
  const text = new SkiaText(kit, assets);
  try {
    for (const face of [DOCUMENT_FONT_FACES.serif, DOCUMENT_FONT_FACES.sans]) {
      const style = { family: "ui", fontFamilies: [face.id], size: 32 } as const;
      const regular = text.measure("Hamburgefonstiv", style).width;
      expect(text.measure("Hamburgefonstiv", { ...style, weight: "bold" }).width).not.toBe(regular);
    }
  } finally {
    text.dispose();
  }
});

test("document family stacks are validated like role stacks", () => {
  expect(
    () => new NativeFontCollection(kit, { ...valid, documentFamilies: { Times: ["missing"] } }),
  ).toThrow("unavailable");
  expect(
    () => new NativeFontCollection(kit, { ...valid, documentFamilies: { Times: [] } }),
  ).toThrow("empty");
});

test("a role moves to another bundled face, registered on first use, fallbacks kept last", async () => {
  const assets = await loadCoreFontAssets(readAsset);
  const krypton = CORE_FONT_FACES.krypton.id;
  const iosevka = CORE_FONT_FACES.iosevka.id;
  const symbols = CORE_FONT_FACES.symbols.id;
  // A host that started on Krypton never registered Iosevka.
  const fonts = new NativeFontCollection(kit, {
    faces: assets.faces,
    stacks: { ui: [krypton], mono: [krypton, symbols], display: [krypton] },
  });
  try {
    const families = fonts.provider.countFamilies();
    fonts.registerFallbackFont("late", bytes);
    fonts.replaceStack("mono", [iosevka, symbols]);
    expect(fonts.familiesFor("mono")).toEqual([iosevka, symbols, "late"]);
    expect(fonts.familiesFor("ui")).toEqual([krypton, "late"]);
    expect(fonts.provider.countFamilies()).toBe(families + 2);
    // Back again: nothing new to register.
    fonts.replaceStack("mono", [krypton, symbols]);
    expect(fonts.provider.countFamilies()).toBe(families + 2);
    expect(() => {
      fonts.replaceStack("serif", [krypton]);
    }).toThrow("not registered");
    expect(() => {
      fonts.replaceStack("mono", ["missing"]);
    }).toThrow("unavailable");
    expect(() => {
      fonts.replaceStack("mono", []);
    }).toThrow("empty");
  } finally {
    fonts.dispose();
  }
});

test("replacing the mono stack reshapes text and moves the font revision", async () => {
  const assets = await loadCoreFontAssets(readAsset);
  const text = new SkiaText(kit, assets);
  try {
    const style = { family: "mono", size: 20, lineHeight: 1 } as const;
    const ids = (face: BundledFontFace) => [face.id, CORE_FONT_FACES.symbols.id];
    await text.replaceFontStacks({ mono: ids(CORE_FONT_FACES.iosevka) });
    const revision = text.fontRevision;
    const narrow = text.measure("MMMMMMMMMM", style).width;
    await text.replaceFontStacks({ mono: ids(CORE_FONT_FACES.krypton) });
    expect(text.fontRevision).toBe(revision + 1);
    // Krypton is the wider face; a cached Iosevka measure would not move.
    expect(text.measure("MMMMMMMMMM", style).width).toBeGreaterThan(narrow);
  } finally {
    await text.layoutsSettled();
    text.dispose();
  }
});
