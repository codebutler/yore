import { fixturePromise } from "../../std/testing/promise.ts";
import { promiseFrom } from "../../std/promise.ts";
import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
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
    editingLayoutAsync: (request: Parameters<SkiaText["editingLayoutAsync"]>[0]) => {
      return fixturePromise(() => {
        shaped.push(request.style.fontFamilies);
        if (shaped.length === 3) throw done;
        return browser.editingLayout(
          request.value,
          request.style,
          request.width,
          request.color,
          request.styled,
          request.paint,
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

test("a floated object in a table cell wraps that cell's text and the cell contains it", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = (path: string) =>
    promiseFrom(
      () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    );
  const fonts = new SkiaText(kit, await loadCoreFontAssets(read, { documentFamilies: true }));
  const text = {
    resolveFontFamily: (name: string) => fonts.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => fonts.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => fonts.fontMetrics(...args),
    editingLayoutAsync: (request: Parameters<SkiaText["editingLayoutAsync"]>[0]) =>
      promiseFrom(() =>
        fonts.editingLayout(
          request.value,
          request.style,
          request.width,
          request.color,
          request.styled,
          request.paint,
        ),
      ),
  };
  const picture = { width: 48, height: 48, render() {}, delete() {} };
  const objects = {
    svg: () => picture,
    image: () => picture,
    read: () => Promise.resolve(""),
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
    const [besideValue, otherValue, nextValue] = [0, 1, 2].map(at);
    const beside = required(besideValue, "expected caret beside the picture");
    const other = required(otherValue, "expected caret in the second cell");
    const next = required(nextValue, "expected caret in the next row");
    // The text starts after the 48px picture, not at the cell's edge.
    expect(beside.left).toBeGreaterThanOrEqual(next.left + 48);
    // The second column clears the picture and the text beside it.
    expect(other.left).toBeGreaterThan(beside.left);
    // The first row is at least as tall as the picture.
    expect(next.top - beside.top).toBeGreaterThanOrEqual(48);
  } finally {
    doc.dispose();
    await fonts.layoutsSettled();
    fonts.dispose();
  }
});

test("a table inside a table cell lays out as the browser's (its columns side by side)", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = (path: string) =>
    promiseFrom(
      () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    );
  const fonts = new SkiaText(kit, await loadCoreFontAssets(read, { documentFamilies: true }));
  const text = {
    resolveFontFamily: (name: string) => fonts.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => fonts.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => fonts.fontMetrics(...args),
    editingLayoutAsync: (request: Parameters<SkiaText["editingLayoutAsync"]>[0]) =>
      promiseFrom(() =>
        fonts.editingLayout(
          request.value,
          request.style,
          request.width,
          request.color,
          request.styled,
          request.paint,
        ),
      ),
  };
  const source =
    "<table><tbody><tr><td>outer</td><td><table><tbody>" +
    "<tr><td>one</td><td>two words</td></tr><tr><td colspan='2'>span</td></tr>" +
    "</tbody></table></td></tr><tr><td colspan='2'>footer row across both</td></tr></tbody></table>";
  const doc = await prepareSkiaRichProfile(
    text,
    root(source),
    400,
    paint,
    new AbortController().signal,
  );
  try {
    const at = (block: number) => doc.caret({ block, offset: 0 });
    const [outerValue, oneValue, twoValue, spanValue, footerValue] = [0, 1, 2, 3, 4].map(at);
    const outer = required(outerValue, "expected outer table caret");
    const one = required(oneValue, "expected first inner-cell caret");
    const two = required(twoValue, "expected second inner-cell caret");
    const span = required(spanValue, "expected spanning-cell caret");
    const footer = required(footerValue, "expected footer-row caret");
    expect(one.left).toBeGreaterThan(outer.left + 20);
    expect(two.left).toBeGreaterThan(one.left + 20);
    expect(two.top).toBeCloseTo(one.top, 0);
    expect(span.left).toBeCloseTo(one.left, 0);
    expect(span.top).toBeGreaterThan(one.top);
    expect(footer.left).toBeCloseTo(outer.left, 0);
    expect(footer.top).toBeGreaterThan(span.top);
  } finally {
    doc.dispose();
    await fonts.layoutsSettled();
    fonts.dispose();
  }
});

test("pasted margins in rem, % and auto lay out as the browser's (auto centres a table)", async () => {
  const kit = await init({
    locateFile: (name) =>
      fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
  });
  const read = (path: string) =>
    promiseFrom(
      () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    );
  const fonts = new SkiaText(kit, await loadCoreFontAssets(read, { documentFamilies: true }));
  const text = {
    resolveFontFamily: (name: string) => fonts.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => fonts.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => fonts.fontMetrics(...args),
    editingLayoutAsync: (request: Parameters<SkiaText["editingLayoutAsync"]>[0]) =>
      promiseFrom(() =>
        fonts.editingLayout(
          request.value,
          request.style,
          request.width,
          request.color,
          request.styled,
          request.paint,
        ),
      ),
  };
  const left = async (source: string, block = 0) => {
    const doc = await prepareSkiaRichProfile(
      text,
      root(source),
      400,
      paint,
      new AbortController().signal,
    );
    try {
      return doc.caret({ block, offset: 0 }).left;
    } finally {
      doc.dispose();
    }
  };
  try {
    const base = await left("<p>x</p>");
    expect(await left('<p style="margin-left: 2rem">x</p>')).toBeCloseTo(base + 32, 0);
    expect(await left('<p style="margin: 0 auto">x</p>')).toBeCloseTo(base, 0);
    // A percentage is of the containing block's width, Page's content box.
    const pct = await left('<p style="margin-left: 10%">x</p>');
    expect(pct).toBeGreaterThan(base + 20);
    const plain = await left("<table><tbody><tr><td>x</td></tr></tbody></table>");
    const centred = await left(
      '<table style="margin: 0 auto"><tbody><tr><td>x</td></tr></tbody></table>',
    );
    const pushed = await left(
      '<table style="margin-left: auto"><tbody><tr><td>x</td></tr></tbody></table>',
    );
    expect(centred).toBeGreaterThan(plain + 100);
    expect(pushed - plain).toBeCloseTo(2 * (centred - plain), 0);
  } finally {
    await fonts.layoutsSettled();
    fonts.dispose();
  }
});
