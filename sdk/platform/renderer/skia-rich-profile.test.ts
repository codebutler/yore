import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadCoreFontAssets } from "../font-assets.ts";
import { SkiaText } from "./skia-text.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { prepareSkiaRichProfile } from "./skia-rich-profile.ts";

const root = (source: string) =>
  parseRichHtml(
    source,
    wordProcessorPolicy(() => false),
  ).root;
const paint = { color: () => new Float32Array([0, 0, 0, 1]), icon: () => {} };

test("native profile rejects unimplemented formatting before resolving fonts or allocating paragraphs", async () => {
  let allocated = 0;
  const unexpected = () => {
    allocated++;
    throw new Error("Unexpected host allocation");
  };
  const text = {
    resolveFontFamily: unexpected,
    fontFamilies: unexpected,
    editingLayoutAsync: async () => unexpected(),
  };
  for (const [source, error] of [
    ["<p>first <code>code</code></p>", "layout is not implemented for CODE"],
    ['<p style="padding-left:12px">indented</p>', "style is not implemented: padding-left"],
    ['<ol type="a"><li>lettered</li></ol>', "attribute is not implemented: type"],
    ['<p class="custom">custom stylesheet</p>', "attribute is not implemented: class"],
  ]) {
    await expect(
      prepareSkiaRichProfile(text, root(source), 200, paint, new AbortController().signal),
    ).rejects.toThrow(error);
  }
  expect(allocated).toBe(0);
});

test("native profile carries attributes that change no layout or paint", async () => {
  // The shared sanitizer keeps them, so the browser opens such a document
  // (docs/repros/page-persistence.mjs's `<P title=…>`); refusing them would
  // refuse the whole document natively.
  const failure = { stop: "admitted" };
  const text = {
    resolveFontFamily: () => {
      throw failure;
    },
    fontFamilies: () => [],
    editingLayoutAsync: async () => {
      throw new Error("Unexpected shaping");
    },
  };
  const source = '<p title="tip" lang="fr" translate="no">bonjour</p>';
  // Admission passes; the first font request is the next step.
  await expect(
    prepareSkiaRichProfile(text, root(source), 200, paint, new AbortController().signal),
  ).rejects.toBe(failure);
});

test("native profile preserves cancellation and font-service failure identity", async () => {
  const failure = { font: "provider unavailable" };
  let requested = 0;
  const text = {
    resolveFontFamily: () => {
      requested++;
      throw failure;
    },
    fontFamilies: () => [],
    editingLayoutAsync: async () => {
      throw new Error("Unexpected shaping");
    },
  };
  const aborted = new AbortController();
  const reason = { close: true };
  aborted.abort(reason);
  await expect(
    prepareSkiaRichProfile(text, root("<p>text</p>"), 200, paint, aborted.signal),
  ).rejects.toBe(reason);
  expect(requested).toBe(0);
  await expect(
    prepareSkiaRichProfile(text, root("<p>text</p>"), 200, paint, new AbortController().signal),
  ).rejects.toBe(failure);
  expect(requested).toBe(1);
});

test("a host without system fonts lays Page's body out in its bound bundled faces", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = async (path: string) =>
    new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer;
  // Times New Roman (the body), Arial (its sans-serif) and an unbound Georgia
  // (its serif: Times New Roman).
  const source =
    '<p>Body</p><p style="font-family: Arial, sans-serif">Sans</p>' +
    '<p style="font-family: Georgia, serif">Georgia</p>';
  const browser = new SkiaText(kit, await loadCoreFontAssets(read, { documentFamilies: true }));
  // CanvasKit has no background paragraph layout, so the shaping step is
  // recorded rather than run: what is under test is the font each
  // paragraph is handed.
  const shaped: (readonly string[] | undefined)[] = [];
  const done = new Error("shaped");
  const text = {
    resolveFontFamily: (name: string) => browser.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => browser.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => browser.fontMetrics(...args),
    editingLayoutAsync: async (...args: Parameters<SkiaText["editingLayoutAsync"]>) => {
      shaped.push(args[1].fontFamilies);
      if (shaped.length === 3) throw done;
      return browser.editingLayout(...(args.slice(0, 6) as Parameters<SkiaText["editingLayout"]>));
    },
  };
  try {
    await expect(
      prepareSkiaRichProfile(text, root(source), 400, paint, new AbortController().signal),
    ).rejects.toBe(done);
    const serif = "document-liberation-serif";
    expect(shaped.map((families) => families?.[0])).toEqual([
      serif,
      "document-liberation-sans",
      serif,
    ]);
  } finally {
    browser.dispose();
  }
  // Without system fonts or bound families, the profile refuses rather than
  // guessing a face.
  const bare = new SkiaText(kit, await loadCoreFontAssets(read));
  try {
    await expect(
      prepareSkiaRichProfile(bare, root(source), 400, paint, new AbortController().signal),
    ).rejects.toThrow("System font family resolution is unavailable");
  } finally {
    await bare.layoutsSettled();
    bare.dispose();
  }
});

test("a floated object in a table cell wraps that cell's text and the cell contains it", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = async (path: string) =>
    new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer;
  const fonts = new SkiaText(kit, await loadCoreFontAssets(read, { documentFamilies: true }));
  const text = {
    resolveFontFamily: (name: string) => fonts.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => fonts.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => fonts.fontMetrics(...args),
    editingLayoutAsync: async (...args: Parameters<SkiaText["editingLayoutAsync"]>) =>
      fonts.editingLayout(...(args.slice(0, 6) as Parameters<SkiaText["editingLayout"]>)),
  };
  const picture = { width: 48, height: 48, render() {}, delete() {} };
  const objects = {
    svg: () => picture,
    image: () => picture,
    read: async () => "",
  };
  const img = '<img class="picture" src="data:image/png;base64,iVBORw0KGgo=" style="float: left">';
  const source =
    `<table><tbody><tr><td><p>${img}beside</p></td><td>other</td></tr>` +
    "<tr><td>next</td><td>row</td></tr></tbody></table>";
  const doc = await prepareSkiaRichProfile(
    text,
    root(source),
    400,
    paint,
    new AbortController().signal,
    objects,
  );
  try {
    const at = (block: number) => doc.caret({ block, offset: 0 });
    const [beside, other, next] = [0, 1, 2].map(at);
    // The text starts after the 48px picture, not at the cell's edge.
    expect(beside!.left).toBeGreaterThanOrEqual(next!.left + 48);
    // The second column clears the picture and the text beside it.
    expect(other!.left).toBeGreaterThan(beside!.left);
    // The first row is at least as tall as the picture.
    expect(next!.top - beside!.top).toBeGreaterThanOrEqual(48);
  } finally {
    doc.dispose();
    await fonts.layoutsSettled();
    fonts.dispose();
  }
});
