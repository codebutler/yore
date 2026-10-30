// The not-generated lists' own rules. Generation already fails on an entry
// that matches nothing (program.ts) and on any public member it cannot
// generate, so a public member is either in Wren or named here with a
// reason. This holds the lists' shape and pins their contents: adding a
// TypeScript-only toolkit member is a review question.

import { expect, test } from "bun:test";
import { AFTER_RELEASE, NOT_GENERATED, TS_ONLY } from "./not-generated.ts";

const ENTRY = /^[A-Za-z_$*][\w$*]*(\.[A-Za-z_$*][\w$*]*)?$/;

test("every entry is `Name` or `Class.member` (with `*`), listed once, with a reason", () => {
  expect(NOT_GENERATED.filter((e) => !ENTRY.test(e))).toEqual([]);
  expect(new Set(NOT_GENERATED).size).toBe(NOT_GENERATED.length);
  for (const x of [...AFTER_RELEASE, ...TS_ONLY])
    expect([x.entry, /^[A-Z].*\.$/.test(x.reason)]).toEqual([x.entry, true]);
});

test("the lists hold exactly what was ruled out of Wren, and nothing more", () => {
  expect(AFTER_RELEASE.map((x) => x.entry)).toEqual(["SlideObjectView", "SlidePaintLayer"]);
  expect(TS_ONLY.map((x) => x.entry)).toEqual([
    "canonicalBytes",
    "IconGrid.data",
    "IconGrid.visibleTileWidget",
    "IconGrid.holdTile",
    "Repeater.data",
    "GlyphComposite.pixels",
    "WindowFrameAppearance.iconPixels",
    "Window.setIconPixels",
    "RichTextEditor.onPaste",
    "RichTextEditor.onLinkClick",
    "RichTextEditor.onCustomLinkPolicy",
    "RichTextEditor.loadTree",
    "RichTextEditor.receiveTree",
    "CodeEditor.collaboration",
    "WebView.postMessageWithTransfer",
  ]);
});
