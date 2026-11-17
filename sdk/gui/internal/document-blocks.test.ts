import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import { icon, run } from "../styled-text.ts";
import { markdownDocument } from "../styled-document.ts";
import { lowerStyledText, raiseStyledText } from "./styled-text-state.ts";
import { fromRichTextBlocks, toRichTextBlocks } from "./document-blocks.ts";
import { documentHtml } from "../../platform/renderer/dom/rich-text-document.ts";
import { parseColor } from "../../platform/renderer/rich-text-blocks-read.ts";

test("raising the closed state gives runs that lower to the same state", () => {
  const original = run(
    "Saved ",
    run("report.txt").bold().underline(),
    " — ",
    run("3 warnings").color(Color.warning, 0.8),
    " ",
    icon("warning-diamond"),
    run("see", run(" here").italic()).link("help:x"),
    run("x").code(),
    run("2").baseline("super").size(0.75),
    run("d").underline("dotted").background(Color.adaptive("#000000", "#ffffff")),
  );
  const lowered = requiredFixtureValue(
    lowerStyledText(original).styled,
    "raising the closed state gives runs that lower to the same state requires lowerStyledText(original).styled",
  );
  expect(lowerStyledText(raiseStyledText(lowered)).styled).toEqual(lowered);
});

test("a document survives the editor's closed blocks", () => {
  const doc = markdownDocument(
    "# T\n\nSome **bold** [link](help:a).\n\n- a\n- b\n\n> q\n\n```\ncode\n```\n\n---\n",
  );
  const back = fromRichTextBlocks(toRichTextBlocks(doc.blocks));
  expect(toRichTextBlocks(back.blocks)).toEqual(toRichTextBlocks(doc.blocks));
});

test("export writes the editor's own semantic markup", () => {
  const html = documentHtml(
    toRichTextBlocks(
      markdownDocument("# Hi\n\nA **b** *i* ~~s~~ `c` [l](help:x) & <tag>.\n\n1. one\n").blocks,
    ),
  );
  expect(html.startsWith("<h1>Hi</h1><p>A <b>")).toBe(true);
  for (const piece of [
    "<i>i</i>",
    "<s>s</s>",
    '<code><span style="background-color:rgb(var(--c-accent) / 0.08)">c</span></code>',
    '<a href="help:x"><u><span style="color:rgb(var(--c-accent) / 1)">l</span></u></a>',
    " &amp; &lt;tag&gt;.</p>",
    "<ol><li>one</li></ol>",
  ])
    expect(html).toContain(piece);
});

test("colours the editor wrote come back as theme tokens or hex", () => {
  expect(parseColor("rgb(var(--c-accent) / 0.5)")).toEqual({ token: "accent", opacity: 0.5 });
  expect(parseColor("var(--bg-window)")).toEqual({ token: "window" });
  expect(parseColor("#336699")).toEqual({ rgb: [51, 102, 153], opacity: 1 });
  expect(parseColor("rgb(1, 2, 3)")).toEqual({ rgb: [1, 2, 3], opacity: 1 });
  expect(parseColor("inherit")).toBeNull();
});
