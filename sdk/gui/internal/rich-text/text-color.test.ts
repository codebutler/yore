import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import {
  decodeRichTextColor,
  normalizeRichTextColor,
  richTextColorValue,
} from "../../../platform/renderer/rich-text-color-value.ts";
import type { ThemeColor } from "../../../platform/renderer/types.ts";
const options = { policy: wordProcessorPolicy(() => false) };
const select = (owner: RichEditingSession, anchor: number, focus: number) => {
  const before = owner.snapshot();
  owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select", selection: { anchor, focus } },
  });
};

test("composite color validation copies nested values and rejects cycles", () => {
  const rgb: [number, number, number] = [1, 2, 3];
  const value: ThemeColor = {
    mix: [
      { light: { rgb, opacity: 1 }, dark: { token: "foreground", opacity: 1 } },
      { token: "window" },
    ],
    ratio: 0.25,
  };
  const accepted = normalizeRichTextColor(value);
  rgb[0] = 99;
  expect(decodeRichTextColor(richTextColorValue(accepted))).toEqual({
    mix: [
      { light: { rgb: [1, 2, 3], opacity: 1 }, dark: { token: "foreground", opacity: 1 } },
      { token: "window" },
    ],
    ratio: 0.25,
  });
  const cycle: { light: ThemeColor; dark: ThemeColor } = {
    light: { token: "window" },
    dark: { token: "window" },
  };
  cycle.light = cycle;
  expect(() => normalizeRichTextColor(cycle)).toThrow("Invalid rich text color");
  expect(() =>
    normalizeRichTextColor({ light: { token: "inherit" }, dark: { token: "window" } }),
  ).toThrow("color token");
});

test("range colors retain theme references, links, direction and exact undo", () => {
  const source = '<p><a id="link" href="https://example.test/"><b>abcd</b></a></p>';
  const owner = new RichEditingSession(source, options);
  select(owner, 3, 1);
  const color = { token: "accent", opacity: 0.5 } as const;
  const result = owner.input({ type: "text-color", color });
  expect(result.document.current.html).toBe(
    '<p><a id="link" href="https://example.test/"><b>a<span data-yore-text-color="{&quot;token&quot;:&quot;accent&quot;,&quot;opacity&quot;:0.5}">bc</span>d</b></a></p>',
  );
  const reopened = new RichEditingSession(result.document.current.html, options);
  select(reopened, 3, 1);
  const reopenedDocument = reopened.snapshot().document;
  expect(reopened.input({ type: "text-color", color }).document).toBe(reopenedDocument);
  expect(result.state.selection).toEqual({ anchor: 3, focus: 1 });
  expect(owner.input({ type: "text-color", color }).document).toBe(result.document);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("accepted caret colors are immutable and apply to committed composition", () => {
  const owner = new RichEditingSession("", options);
  const color = { rgb: [10, 20, 30] as [number, number, number], opacity: 1 };
  owner.input({ type: "text-color", color });
  color.rgb[0] = 255;
  owner.input({ type: "preedit", text: "色", start: 1, length: 0 });
  expect(owner.snapshot().document.undo).toHaveLength(0);
  const result = owner.input({ type: "commit-composition" });
  expect(result.document.current.html).toBe(
    '<span data-yore-text-color="{&quot;rgb&quot;:[10,20,30],&quot;opacity&quot;:1}">色</span>',
  );
  expect(result.document.undo).toHaveLength(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe("");
});

test("descendant variable scopes do not masquerade as the inherited computed color", () => {
  const owner = new RichEditingSession(
    '<p data-yore-text-color="{&quot;token&quot;:&quot;accent&quot;,&quot;opacity&quot;:1}"><b style="--c-accent:1 2 3">abc</b></p>',
    options,
  );
  select(owner, 0, 3);
  expect(
    owner.input({ type: "text-color", color: { token: "accent", opacity: 1 } }).document.current
      .html,
  ).toContain(
    '<span data-yore-text-color="{&quot;token&quot;:&quot;accent&quot;,&quot;opacity&quot;:1}">abc</span>',
  );
});

test("invalid color input leaves pending state and document unchanged", () => {
  const owner = new RichEditingSession("abc", options),
    before = owner.snapshot();
  expect(() =>
    owner.input({ type: "text-color", color: { rgb: [NaN, 0, 0], opacity: 1 } }),
  ).toThrow("RGB color");
  expect(() => owner.input({ type: "text-color", color: { token: "accent", opacity: 2 } })).toThrow(
    "theme color",
  );
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().typingFont).toBe(before.typingFont);
});

test("malformed persisted semantic colors reject before document publication", () => {
  const owner = new RichEditingSession("original", options);
  const before = owner.snapshot();
  expect(
    () =>
      new RichEditingSession(
        '<span data-yore-text-color="{&quot;rgb&quot;:[999,0,0],&quot;opacity&quot;:1}">bad</span>',
        options,
      ),
  ).toThrow("RGB color");
  expect(() =>
    owner.apply({
      session: before.session,
      baseRevision: before.state.revision,
      command: {
        type: "paste",
        content: { type: "html", html: '<span data-yore-text-color="invalid">bad</span>' },
      },
    }),
  ).toThrow(SyntaxError);
  expect(owner.snapshot().document).toBe(before.document);
});
