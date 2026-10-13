import { expect, test } from "bun:test";
import { slideDocumentRuns, slideTextDocument, slideTextRuns } from "./slide-text.ts";

test("plain text is one stretch; runs are copied", () => {
  expect(slideTextRuns("Hi")).toEqual([{ text: "Hi" }]);
  const runs = [{ text: "a", bold: true }];
  const copy = slideTextRuns("a", runs);
  expect(copy).toEqual(runs);
  expect(copy[0]).not.toBe(runs[0]);
});

test("stretches round-trip through a styled document, lines as paragraphs", () => {
  const runs = [
    { text: "Hello ", bold: true },
    { text: "big", bold: true, italic: true },
    { text: "\nworld", underline: true },
  ];
  const document = slideTextDocument(runs);
  expect(document.blocks.map((block) => block.kind)).toEqual(["paragraph", "paragraph"]);
  expect(slideDocumentRuns(document)).toEqual([
    { text: "Hello ", bold: true },
    { text: "big", bold: true, italic: true },
    { text: "\n" },
    { text: "world", underline: true },
  ]);
});

test("empty lines survive; trailing ones are trimmed", () => {
  const document = slideTextDocument([{ text: "a\n\nb\n" }]);
  expect(slideDocumentRuns(document)).toEqual([{ text: "a\n\nb" }]);
});
