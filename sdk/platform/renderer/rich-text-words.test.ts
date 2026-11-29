import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import {
  richGestureSelection,
  richParagraphSelection,
  richTextStep,
  richWordSelection,
} from "./rich-text-words.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";

const walk = (text: string, from: number, direction: -1 | 1, granularity: "character" | "word") => {
  const out: number[] = [];
  for (let at: number | null = from; ; ) {
    at = richTextStep(text, at, direction, granularity);
    if (at === null) return out;
    out.push(at);
  }
};

test("word steps match Chromium's macOS selection.modify", () => {
  // Measured: <p>Hello, world foo-bar  baz.</p>, word right from 0 and left from 26.
  // (Chromium's 21 is the same caret as 22: the second space is collapsed.)
  const text = "Hello, world foo-bar  baz.";
  expect(walk(text, 0, 1, "word")).toEqual([5, 6, 12, 16, 17, 20, 25, 26]);
  expect(walk(text, 26, -1, "word")).toEqual([25, 22, 17, 16, 13, 7, 5, 0]);
  expect(walk("Second line", 7, 1, "word")).toEqual([11]);
  expect(walk("Second line", 11, -1, "word")).toEqual([7, 0]);
});

test("character steps move by grapheme cluster", () => {
  const text = "a🇸🇪éb";
  expect(walk(text, 0, 1, "character")).toEqual([1, 5, 7, 8]);
  expect(walk(text, 8, -1, "character")).toEqual([7, 5, 1, 0]);
  expect(richTextStep(text, 3, 1, "character")).toBe(5);
});

test("exact steps retain Unicode context at every offset and skip long whitespace runs", () => {
  const text = "a🇸🇪é👩🏽‍💻 אבג\r\n next";
  const boundaries = [
    0,
    ...Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
      (part) => part.index + part.segment.length,
    ),
  ];
  for (let at = 0; at <= text.length; at++) {
    expect(richTextStep(text, at, 1, "character")).toBe(
      boundaries.find((value) => value > at) ?? null,
    );
    expect(richTextStep(text, at, -1, "character")).toBe(
      boundaries
        .slice()
        .reverse()
        .find((value) => value < at) ?? null,
    );
  }
  const gap = " \r\n\t".repeat(25000);
  expect(richTextStep("first" + gap + "last", 5, 1, "word")).toBe(100009);
  expect(richTextStep("first" + gap + "last", 100005, -1, "word")).toBe(0);
  expect(richTextStep(gap, 0, 1, "word")).toBeNull();
  expect(richTextStep("", 0, -1, "character")).toBeNull();
});

test("long-paragraph navigation and word selection never enumerate all segments", () => {
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
  const original = Intl.Segmenter.prototype.segment;
  Intl.Segmenter.prototype.segment = function (input) {
    return new Proxy(original.call(this, input), {
      get(target, property): unknown {
        if (property === Symbol.iterator) throw new Error("whole-paragraph segment enumeration");
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    const text = "x".repeat(100000) + " é";
    expect(richTextStep(text, text.length, -1, "character")).toBe(100001);
    expect(richTextStep(text, 100000, 1, "word")).toBe(text.length);
    const root = parseRichHtml(
      `<p>${text}</p>`,
      wordProcessorPolicy(() => false),
    ).root;
    expect(richWordSelection(root, { path: [0, 0], offset: 99999 }, () => false)).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 100000 },
    });
  } finally {
    Intl.Segmenter.prototype.segment = original;
  }
});

test("double and triple click select the word and the paragraph", () => {
  const root = parseRichHtml(
    "<p>Hello, <b>bold</b> world</p><p>next</p>",
    wordProcessorPolicy(() => false),
  ).root;
  const none = () => false;
  expect(richWordSelection(root, { path: [0, 1, 0], offset: 2 }, none)).toEqual({
    anchor: { path: [0, 1, 0], offset: 0 },
    focus: { path: [0, 1, 0], offset: 4 },
  });
  const paragraph = richParagraphSelection(root, { path: [1, 0], offset: 1 }, none);
  expect(paragraph.anchor.offset).toBe(0);
  expect(paragraph.focus).toEqual({ path: [1, 0], offset: 4 });
});

test("a gesture past its word keeps the word's far edge", () => {
  const p = (offset: number) => ({ path: [0, 0], offset });
  const word = { anchor: p(4), focus: p(8) };
  expect(richGestureSelection(word, p(6))).toEqual(word);
  expect(richGestureSelection(word, p(10))).toEqual({ anchor: p(4), focus: p(10) });
  expect(richGestureSelection(word, p(1))).toEqual({ anchor: p(8), focus: p(1) });
  expect(richGestureSelection({ anchor: p(3), focus: p(3) }, p(1))).toEqual({
    anchor: p(3),
    focus: p(1),
  });
});
