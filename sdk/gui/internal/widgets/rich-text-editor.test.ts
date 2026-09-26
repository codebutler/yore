import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { RichTextEditor } from "./rich-text-editor.ts";

test("RichTextEditor retains only its closed capability profile", () => {
  const editor = new RichTextEditor("word-processor");

  expect(editor.snapshot()).toMatchObject({
    kind: "rich-text-editor",
    state: {
      layout: { mode: "column", minHeight: { unit: "px", value: 0 } },
      content: { richTextProfile: "word-processor" },
    },
  });
});

test("RichTextEditor routes document commands through its mounted renderer", () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  editor.mount(renderer, "page");

  editor.setHtml("<p>Hello</p>").format("bold").setEditable(false);
  expect(renderer.commands).toEqual([
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "set-html", html: "<p>Hello</p>" },
    },
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "format", command: "bold" },
    },
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "set-editable", editable: false },
    },
  ]);

  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "string", value: "<p>Hello</p>" },
  });
  expect(editor.getHtml()).toBe("<p>Hello</p>");
});

test("RichTextEditor converts renderer events into typed domain callbacks", () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  let inputType = "";
  editor
    .onInput((sample) => void (inputType = sample.inputType))
    .onPaste((sample) => ({ insertText: sample.text.toUpperCase() }))
    .onCustomLinkPolicy((href) => href.startsWith("yore://"));
  editor.mount(renderer, "page");

  expect(
    renderer.emit({
      type: "rich-text-input",
      id: editor.id,
      sample: { inputType: "insertText", data: "a", composing: false },
    }),
  ).toEqual({ type: "ignored" });
  expect(inputType).toBe("insertText");

  expect(
    renderer.emit({
      type: "rich-text-paste",
      id: editor.id,
      sample: { text: "hello", html: "<b>hello</b>", shift: true },
    }),
  ).toEqual({ type: "rich-text-paste", verdict: { insertText: "HELLO" } });
  expect(
    renderer.emit({
      type: "rich-text-url-policy",
      id: editor.id,
      href: "yore://Home/Documents",
    }),
  ).toEqual({ type: "rich-text-url-policy", allowed: true });
});
