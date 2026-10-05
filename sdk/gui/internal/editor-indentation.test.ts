import { expect, test } from "bun:test";
import { indentEditorSelection } from "./editor-indentation.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";

async function reindent(source: string, language: CodeEditorLanguage) {
  const result = await indentEditorSelection(source, language, [
    { anchor: 0, focus: source.length },
  ]);
  let text = source;
  for (const edit of [...result.edits].reverse())
    text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
  return { text, ...result };
}

test("read-only language analysis indents nested JSON without rewriting newline bytes", async () => {
  const source = '{\r\n"a": [\r\n1,\n2\r\n]\r\n}';
  const result = await reindent(source, "json");
  expect(result.text).toBe('{\r\n  "a": [\r\n    1,\n    2\r\n  ]\r\n}');
  expect(result.selections).toEqual([{ anchor: 0, focus: result.text.length }]);
  expect(result.edits.every((edit) => !source.slice(edit.from, edit.to).includes("\r"))).toBe(true);
});

test("selected-line indentation deduplicates ranges and excludes an ending line boundary", async () => {
  const source = '{\n"a": [\n1,\n2\n]\n}';
  const result = await indentEditorSelection(source, "json", [
    { anchor: 2, focus: 2 },
    { anchor: 9, focus: 2 },
  ]);
  expect(result.edits).toEqual([{ from: 2, to: 2, text: "  " }]);
  expect(result.selections).toEqual([
    { anchor: 4, focus: 4 },
    { anchor: 11, focus: 4 },
  ]);
});

test("HTML and Markdown HTML regions use nested language indentation", async () => {
  const html = "<div>\n<span>\nvalue\n</span>\n</div>";
  expect((await reindent(html, "html")).text).toBe("<div>\n  <span>\n    value\n  </span>\n</div>");
  expect((await reindent(html, "markdown")).text).toBe(
    "<div>\n  <span>\n    value\n  </span>\n</div>",
  );
  const script = "<script>\nif (true) {\nrun()\n}\n</script>";
  expect((await reindent(script, "html")).text).toBe(
    "<script>\n  if (true) {\n    run()\n  }\n</script>",
  );
});

test("languages without indentation rules remain unchanged", async () => {
  for (const language of [null, "wren", "markdown"] as const) {
    const source = "  var x = {\n   value\n  }";
    expect((await reindent(source, language)).text).toBe(source);
  }
});

test("analysis reaches selected lines beyond the parser's initial viewport", async () => {
  const source = "[\n" + "0,\n".repeat(5000) + "0\n]";
  const result = await indentEditorSelection(source, "json", [
    { anchor: source.length - 3, focus: source.length - 3 },
  ]);
  expect(result.edits).toEqual([{ from: source.length - 3, to: source.length - 3, text: "  " }]);
});
