import { fixturePromise } from "../../std/testing/promise.ts";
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
    editingLayoutAsync: () => fixturePromise(() => unexpected()),
  };
  for (const [source, error] of [
    ["<p>first <code>code</code></p>", "layout is not implemented for CODE"],
    ['<p style="padding-left:12px">indented</p>', "style is not implemented: padding-left"],
    ['<ol type="a"><li>lettered</li></ol>', "attribute is not implemented: type"],
    ['<p class="custom">custom stylesheet</p>', "attribute is not implemented: class"],
  ]) {
    {
      expect(
        prepareSkiaRichProfile(text, root(source), 200, paint, new AbortController().signal),
      ).rejects.toThrow(error);
      await Promise.resolve();
    }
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
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
    fontFamilies: () => [],
    editingLayoutAsync: () => {
      return fixturePromise(() => {
        throw new Error("Unexpected shaping");
      });
    },
  };
  const source = '<p title="tip" lang="fr" translate="no">bonjour</p>';
  // Admission passes; the first font request is the next step.
  {
    expect(
      prepareSkiaRichProfile(text, root(source), 200, paint, new AbortController().signal),
    ).rejects.toBe(failure);
    await Promise.resolve();
  }
});

test("native profile preserves cancellation and font-service failure identity", async () => {
  const failure = { font: "provider unavailable" };
  let requested = 0;
  const text = {
    resolveFontFamily: () => {
      requested++;
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
    fontFamilies: () => [],
    editingLayoutAsync: () => {
      return fixturePromise(() => {
        throw new Error("Unexpected shaping");
      });
    },
  };
  const aborted = new AbortController();
  const reason = { close: true };
  aborted.abort(reason);
  {
    expect(
      prepareSkiaRichProfile(text, root("<p>text</p>"), 200, paint, aborted.signal),
    ).rejects.toBe(reason);
    await Promise.resolve();
  }
  expect(requested).toBe(0);
  {
    expect(
      prepareSkiaRichProfile(text, root("<p>text</p>"), 200, paint, new AbortController().signal),
    ).rejects.toBe(failure);
    await Promise.resolve();
  }
  expect(requested).toBe(1);
});

test("a host without system fonts lays Page's body out in its bound bundled faces", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = (path: string) =>
    fixturePromise(
      () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    );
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
    editingLayoutAsync: (...args: Parameters<SkiaText["editingLayoutAsync"]>) => {
      return fixturePromise(() => {
        shaped.push(args[1].fontFamilies);
        if (shaped.length === 3) throw done;
        return browser.editingLayout(
          ...(args.slice(0, 6) as Parameters<SkiaText["editingLayout"]>),
        );
      });
    },
  };
  try {
    {
      expect(
        prepareSkiaRichProfile(text, root(source), 400, paint, new AbortController().signal),
      ).rejects.toBe(done);
      await Promise.resolve();
    }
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
    {
      expect(
        prepareSkiaRichProfile(bare, root(source), 400, paint, new AbortController().signal),
      ).rejects.toThrow("System font family resolution is unavailable");
      await Promise.resolve();
    }
  } finally {
    await bare.layoutsSettled();
    bare.dispose();
  }
});
