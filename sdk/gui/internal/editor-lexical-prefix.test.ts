import { expect, test } from "bun:test";
import { EditorSyntax } from "./editor-syntax.ts";
import { EditorLexicalPrefix } from "./editor-lexical-prefix.ts";

test("bounded Wren rescanning agrees with full lexical classification across edits", () => {
  const fixtures = [
    'var x = "hello\\\" world" // tail\nnext()',
    "/* block\ncomment */\nvar n = 1",
    'var x = "unterminated',
    "var n = 1 / value\n",
    'var text = "a\\\\\\\\b"',
  ];
  for (const source of fixtures) {
    for (const insert of ["x", "/", "*", '"', "\\", "\n", ""]) {
      for (let at = 0; at <= source.length; at++) {
        const prefix = new EditorLexicalPrefix();
        prefix.accept(source, "wren", new EditorSyntax().snapshot(source, "wren"));
        const changed = source.slice(0, at) + insert + source.slice(at + (insert ? 0 : 1));
        prefix.map(source, changed);
        const parsed = new EditorSyntax();
        for (let offset = 0; offset <= changed.length; offset++) {
          const actual = prefix.literalAt(changed, offset),
            expected = parsed.literalAt(changed, "wren", offset);
          if (actual !== expected)
            throw new Error(
              JSON.stringify({ source, insert, at, changed, offset, actual, expected }),
            );
          expect(actual).toBe(expected);
        }
      }
    }
  }
});

test("unverified identity and scans beyond the fixed bound remain unknown", () => {
  const prefix = new EditorLexicalPrefix();
  const source = "var x = 1\n".repeat(2000);
  prefix.accept(source, "wren", new EditorSyntax().snapshot(source, "wren"));
  prefix.map(source, "x" + source);
  expect(prefix.literalAt("x" + source, source.length)).toBeNull();
  prefix.map("not the current source", "replacement");
  expect(prefix.literalAt("replacement", 2)).toBeNull();
});
