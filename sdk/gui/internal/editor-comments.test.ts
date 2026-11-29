import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { editorCommentEdits } from "./editor-comments.ts";

test("line comments preserve empty lines and a selection ending at the next line start", () => {
  const source = "one\r\n\r\n  two\r\nlast";
  const edits = requiredFixtureValue(
    editorCommentEdits(source, [{ anchor: 0, focus: 14 }], true, () => "slash"),
    'line comments preserve empty lines and a selection ending at the next line start requires editorCommentEdits(source, [{ anchor: 0, focus: 14 }], true, () => "slash")',
  );
  expect(edits).toEqual([
    { from: 0, to: 0, text: "// " },
    { from: 7, to: 7, text: "// " },
  ]);
  expect(editorCommentEdits("", [{ anchor: 0, focus: 0 }], true, () => "slash")).toEqual([
    { from: 0, to: 0, text: "// " },
  ]);
});

test("block-by-line insertion never separates the CR and LF at a selection endpoint", () => {
  expect(editorCommentEdits("one\r\ntwo", [{ anchor: 0, focus: 5 }], true, () => "html")).toEqual([
    { from: 0, to: 0, text: "<!-- " },
    { from: 3, to: 3, text: " -->" },
  ]);
});

test("empty and duplicate block selections remove delimiters without overlapping edits", () => {
  for (const source of ["/* */", "/*  */", "/* word */"]) {
    const selections = [
      { anchor: 0, focus: source.length },
      { anchor: 0, focus: source.length },
    ];
    const edits = requiredFixtureValue(
      editorCommentEdits(source, selections, false, () => "slash"),
      'empty and duplicate block selections remove delimiters without overlapping edits requires editorCommentEdits(source, selections, false, () => "slash")',
    );
    expect(edits).not.toBeNull();
    let result = source;
    for (const edit of [...edits].reverse())
      result = result.slice(0, edit.from) + edit.text + result.slice(edit.to);
    expect(result).toBe(source.includes("word") ? "word" : "");
  }
});

test("a mixed line-comment selection is commented consistently and toggles back", () => {
  const source = "// one\n  two";
  const edits = requiredFixtureValue(
    editorCommentEdits(source, [{ anchor: 0, focus: source.length }], true, () => "slash"),
    'a mixed line-comment selection is commented consistently and toggles back requires editorCommentEdits( source, [{ anchor: 0, focus: source.length }], true, () => "slash", )',
  );
  let result = source;
  for (const edit of [...edits].reverse())
    result = result.slice(0, edit.from) + edit.text + result.slice(edit.to);
  expect(result).toBe("// // one\n//   two");
  const undo = requiredFixtureValue(
    editorCommentEdits(result, [{ anchor: 0, focus: result.length }], true, () => "slash"),
    'a mixed line-comment selection is commented consistently and toggles back requires editorCommentEdits( result, [{ anchor: 0, focus: result.length }], true, () => "slash", )',
  );
  for (const edit of [...undo].reverse())
    result = result.slice(0, edit.from) + edit.text + result.slice(edit.to);
  expect(result).toBe(source);
});
