import { fixturePromise } from "../../std/testing/promise.ts";
import { required } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { richStyleFlow } from "./rich-style-flow.ts";
import { richCssColor } from "./rich-css-color.ts";
import { parseRichFontFamilies } from "./rich-text-families.ts";
import { SkiaRichDocument } from "./skia-rich-document.ts";
import { skiaRichParagraphPlan } from "./skia-rich-plan.ts";

const isEmbed = (node: { tagName?: string }) => node.tagName === "IMG";
function flow(html: string) {
  return richStyleFlow(
    parseRichHtml(
      html,
      wordProcessorPolicy(() => false),
    ).root,
    {
      families: parseRichFontFamilies("serif"),
      size: 14,
      lineHeight: 1.5,
      weight: 400,
      style: "normal",
      foreground: { rgb: [0, 0, 0], opacity: 1 },
      paragraph: { alignment: "start", direction: "ltr" },
    },
    {
      initialFamilies: parseRichFontFamilies("Times"),
      monoFamilies: parseRichFontFamilies("monospace"),
      metrics: () => ({
        rootSize: 16,
        absoluteSizes: {
          "xx-small": 9,
          "x-small": 10,
          small: 13,
          medium: 16,
          large: 18,
          "x-large": 24,
          "xx-large": 32,
          "xxx-large": 48,
        },
      }),
      foreground: () => ({
        initial: { rgb: [0, 0, 0], opacity: 1 },
        link: { rgb: [0, 0, 238], opacity: 1 },
        mark: { rgb: [0, 0, 0], opacity: 1 },
        css: richCssColor,
      }),
    },
    isEmbed,
  );
}
const fonts = { named: () => null, generic: () => ["bundled"], fallback: ["bundled"] };
const paint = {
  color: () => new Float32Array([0, 0, 0, 1]),
  icon: () => {
    throw new Error("Unexpected icon");
  },
};
const placement = { gapBefore: 0, insetLeft: 0, insetRight: 0, whitespace: "normal" } as const;

test("rich plan reports missing inline families while preserving inherited fallback and hard breaks", () => {
  const tree = flow(
    '<p>a<span style="font-family:Missing,serif;font-style:oblique">b<br>c</span></p>',
  );
  if (tree.kind !== "block") throw new Error("Missing root block");
  const firstChild = required(tree.children[0], "Missing first block child");
  if (firstChild.kind !== "block") throw new Error("Missing nested block");
  const paragraph = required(firstChild.children[0], "Missing paragraph");
  if (paragraph.kind !== "paragraph") throw new Error("Missing paragraph");
  const result = skiaRichParagraphPlan(paragraph, placement, fonts, paint);
  expect(result.missingFamilies).toEqual(["Missing"]);
  expect(result.plan.hardBreaks).toEqual([2]);
  expect(result.plan.ranges.map((run) => [run.start, run.end, run.format.fontStyle])).toEqual([
    [0, 1, "normal"],
    [1, 2, "oblique"],
    [2, 3, "oblique"],
    [3, 4, "oblique"],
  ]);
  expect(required(result.plan.ranges[1], "Missing styled run").format.fontFamilies).toEqual([
    "bundled",
  ]);
});

test("tree compilation rejects unresolved objects and inline direction before allocating shapes", async () => {
  let shapes = 0;
  const text = {
    editingLayoutAsync: () => {
      return fixturePromise(() => {
        shapes++;
        throw new Error("Unexpected shaping");
      });
    },
  };
  for (const [html, error] of [
    ['<p>first</p><p><img src="/img/clipart/a.svg"></p>', "requires object layout"],
    ['<p>first</p><p><span dir="rtl">second</span></p>', "requires bidi context"],
  ]) {
    {
      expect(
        SkiaRichDocument.prepareTree(text, flow(html), {
          width: 200,
          signal: new AbortController().signal,
          fonts,
          paint,
          isEmbed,
          place: () => placement,
        }),
      ).rejects.toThrow(error);
      await Promise.resolve();
    }
  }
  expect(shapes).toBe(0);
});

test("tree compilation preserves block ancestry and exact placement failure", async () => {
  const failure = { reason: "table layout is not prepared" };
  let shapes = 0;
  const seen: (string | undefined)[][] = [];
  const pending = SkiaRichDocument.prepareTree(
    {
      editingLayoutAsync: () => {
        return fixturePromise(() => {
          shapes++;
          throw new Error("Unexpected shaping");
        });
      },
    },
    flow("<blockquote><p>before</p><table><tr><td>cell</td></tr></table></blockquote>"),
    {
      width: 200,
      signal: new AbortController().signal,
      fonts,
      paint,
      isEmbed,
      place: (_paragraph, ancestors) => {
        seen.push(ancestors.map((block) => block.node.tagName));
        // Preserve the deliberately non-Error failure identity asserted by this oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (ancestors.some((block) => block.node.tagName === "TABLE")) throw failure;
        return placement;
      },
    },
  );
  expect(await pending.catch((error: unknown) => error)).toBe(failure);
  expect(seen).toEqual([
    [undefined, "BLOCKQUOTE", "P"],
    [undefined, "BLOCKQUOTE", "TABLE", "TBODY", "TR", "TD"],
  ]);
  expect(shapes).toBe(0);
});

test("decoration colors compare by value across separately constructed runs", () => {
  const tree = flow("<p>a</p>");
  if (tree.kind !== "block") throw new Error("Missing root block");
  const block = required(tree.children[0], "Missing block");
  if (block.kind !== "block") throw new Error("Missing block");
  const paragraph = required(block.children[0], "Missing paragraph");
  if (paragraph.kind !== "paragraph") throw new Error("Missing paragraph");
  const run = required(paragraph.runs[0], "Missing run");
  if (run.kind === "embed") throw new Error("Expected text");
  const foreground = { token: "accent", opacity: 0.5 } as const;
  const plan = (opacity: number) =>
    skiaRichParagraphPlan(
      {
        ...paragraph,
        runs: [
          {
            ...run,
            computed: {
              ...run.computed,
              foreground,
              text: {
                ...run.computed.text,
                underline: { opacity: 0.5, token: "accent" },
                strike: { token: "accent", opacity },
              },
            },
          },
        ],
      },
      placement,
      fonts,
      paint,
    ).plan;
  const format = required(plan(0.5).ranges[0], "Missing range").format;
  expect(format.underline).toBe(true);
  expect(format.strike).toBe(true);
  expect("decorationColor" in format).toBe(false);
  expect(() => plan(0.75)).toThrow("different colours");
});
