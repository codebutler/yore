import { describe, expect, test } from "bun:test";
import { readYaml, writeYaml } from "./project-yaml.ts";
import { addModule, blankProject, parseProject, serializeProject } from "./project-model.ts";

/** `value` written as one mapping entry and read back. */
function roundTrip(value: string): { line: string; back: unknown } {
  const text = writeYaml({ v: value });
  return { line: text, back: (readYaml(text) as { v: unknown }).v };
}

describe("scalars", () => {
  // Everything some YAML reader (1.1 or 1.2) takes for a boolean, null,
  // number or timestamp, and every string an indicator would change.
  const AMBIGUOUS = [
    "no",
    "No",
    "NO",
    "yes",
    "Yes",
    "on",
    "On",
    "off",
    "OFF",
    "y",
    "Y",
    "n",
    "N",
    "true",
    "False",
    "TRUE",
    "null",
    "Null",
    "~",
    "",
    "0",
    "12",
    "0012",
    "-5",
    "+1",
    "1.5",
    ".5",
    "-.5",
    "1e3",
    "1_000",
    "0x1F",
    "0o17",
    "0b101",
    ".inf",
    "-.Inf",
    ".nan",
    "12:30",
    "1:20:30",
    "2026-09-24",
    "2026-09-24T10:00:00Z",
    "2026-09-24 10:00:00",
    " lead",
    "trail ",
    "#336699",
    "a: b",
    "a #b",
    "a:",
    "- x",
    "-",
    "? x",
    ": x",
    "[x]",
    "{x}",
    "*a",
    "&a",
    "!t",
    "|",
    ">",
    "'q'",
    '"q"',
    "@x",
    "%x",
    "`x`",
    ",x",
    "back\\slash",
    "tab\there",
    "cr\rhere",
    "nul\0here",
    "bom\ufeff",
    "del\x7f",
    "nel\x85",
  ];

  test("each ambiguous string is quoted and reads back as the same string", () => {
    for (const value of AMBIGUOUS) {
      const { line, back } = roundTrip(value);
      expect([value, back]).toEqual([value, value]);
      expect([value, line.startsWith('v: "')]).toEqual([value, true]);
    }
  });

  test("quoted strings read the same in a second YAML reader (Bun's)", () => {
    for (const value of AMBIGUOUS) {
      const text = writeYaml({ v: value });
      expect([value, (Bun.YAML.parse(text) as { v: unknown }).v]).toEqual([value, value]);
    }
  });

  test("ordinary text stays plain", () => {
    for (const value of ["Hello, world!", "Ctrl+S", "/Home/Documents/a.txt", "What's up?", "a-b"]) {
      const { line, back } = roundTrip(value);
      expect(line).toBe(`v: ${value}\n`);
      expect(back).toBe(value);
    }
  });

  test("numbers, booleans and null are YAML's own", () => {
    const text = writeYaml({ a: 0, b: -12, c: 1.25, d: 1e21, e: true, f: false, g: null });
    expect(text).toBe("a: 0\nb: -12\nc: 1.25\nd: 1e+21\ne: true\nf: false\ng: null\n");
    expect(readYaml(text)).toEqual({ a: 0, b: -12, c: 1.25, d: 1e21, e: true, f: false, g: null });
  });

  test("keys a reader could misread are quoted too", () => {
    const text = writeYaml({ x: 1, y: 2, no: 3, "a b": 4 });
    expect(text).toBe('x: 1\n"y": 2\n"no": 3\na b: 4\n');
    expect(readYaml(text)).toEqual({ x: 1, y: 2, no: 3, "a b": 4 });
  });
});

describe("block literals", () => {
  const CODE = [
    "class Form1 is Form {",
    "  // a: b # not a comment",
    '  go() { System.print("key: value # still code") }',
    "---",
    "...",
    "\tindented with a tab",
    "trailing spaces   ",
    "   ",
    "- looks like a list",
    "}",
    "",
  ].join("\n");

  const CASES: Record<string, string> = {
    "YAML-special characters, tabs, trailing spaces": CODE,
    "an empty last line": "a\nb\n\n",
    "several empty last lines": "a\n\n\n",
    "no final newline": "a\nb",
    "leading spaces on the first line": "   indented\nnot\n",
    "a leading empty line then indented text": "\n  indented\n",
    "a whitespace-only first line": "   \nx\n",
    "leading empty lines": "\n\nx\n",
  };

  test("multi-line text is a | block and reads back exactly", () => {
    for (const [what, value] of Object.entries(CASES)) {
      const { line, back } = roundTrip(value);
      expect([what, line.startsWith("v: |")]).toEqual([what, true]);
      expect([what, back]).toEqual([what, value]);
    }
  });

  test("inside a list item, too", () => {
    for (const value of Object.values(CASES)) {
      const text = writeYaml({ list: [{ id: "m_1", code: value }] });
      expect(readYaml(text)).toEqual({ list: [{ id: "m_1", code: value }] });
    }
  });

  test("the block's lines are the text's lines, indented", () => {
    const text = writeYaml({ code: "class A {\n  go() {}\n}\n" });
    expect(text).toBe("code: |\n  class A {\n    go() {}\n  }\n");
  });

  test("text a block cannot carry (a carriage return) is double-quoted", () => {
    const { line, back } = roundTrip("a\r\nb\r\n");
    expect(line).toBe('v: "a\\r\\nb\\r\\n"\n');
    expect(back).toBe("a\r\nb\r\n");
  });

  test("text of only line breaks is double-quoted", () => {
    for (const value of ["\n", "\n\n"]) expect(roundTrip(value).back).toBe(value);
  });
});

describe("structure", () => {
  test("block mappings and lists; empty ones inline; undefined left out", () => {
    const text = writeYaml({
      a: { b: 1, c: undefined },
      list: [{ id: "x", k: 1 }, "plain", []],
      none: [],
      empty: {},
    });
    expect(text).toBe(
      "a:\n  b: 1\nlist:\n  - id: x\n    k: 1\n  - plain\n  - []\nnone: []\nempty: {}\n",
    );
    expect(readYaml(text)).toEqual({
      a: { b: 1 },
      list: [{ id: "x", k: 1 }, "plain", []],
      none: [],
      empty: {},
    });
  });

  test("a one-line code edit is a one-line diff of the file", () => {
    let p = addModule(blankProject()).project;
    const code = (lines: string[]) => lines.join("\n") + "\n";
    const body = ["class Form1 is Form {", "  go() {", '    System.print("one")', "  }", "}"];
    const withCode = (text: string) => ({
      ...p,
      forms: p.forms.map((f) => ({ ...f, doc: { ...f.doc, code: text } })),
    });
    p = withCode(code(body));
    const before = serializeProject(p).split("\n");
    const edited = [...body];
    edited[2] = '    System.print("two")';
    const after = serializeProject(withCode(code(edited))).split("\n");
    expect(after.length).toBe(before.length);
    const changed = before.flatMap((line, i) => (line === after[i] ? [] : [i]));
    expect(changed).toHaveLength(1);
    expect(after[changed[0]!]).toBe(`          System.print("two")`);
    expect(parseProject(after.join("\n")).forms[0]!.doc.code).toBe(code(edited));
  });
});
