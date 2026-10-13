import { expect, test } from "bun:test";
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
    ['<table><tr><td colspan="2">cell</td></tr></table>', "attribute is not implemented: colspan"],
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
