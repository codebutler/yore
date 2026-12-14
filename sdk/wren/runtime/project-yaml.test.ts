import { describe, expect, test } from "bun:test";
import { readYaml, writeYaml } from "./project-yaml.ts";
import {
  addModule,
  blankProject,
  parseProject,
  replaceForm,
  serializeProject,
} from "./project-model.ts";
import { addControl, blankForm, setProp } from "./form-model.ts";

/** `value` written as one mapping entry and read back. */
function roundTrip(value: string): { line: string; back: unknown } {
  const text = writeYaml({ v: value });
  return { line: text, back: (readYaml(text) as { v: unknown }).v };
}

describe("scalars", () => {
  // Everything a YAML 1.2 core reader takes for a boolean, null, number or
  // timestamp (and the 1.1-only number spellings, which cost nothing to
  // quote), and every string an indicator would change.
  const AMBIGUOUS = [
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

  // YAML 1.1's boolean words, which 1.2's core schema reads as strings.
  const YAML_1_1_WORDS = ["y", "Y", "n", "N", "yes", "Yes", "YES", "no", "No", "NO"];
  const WORDS = [...YAML_1_1_WORDS, "on", "On", "ON", "off", "Off", "OFF"];

  test("YAML 1.1's boolean words are plain strings, as values", () => {
    for (const value of WORDS) {
      const { line, back } = roundTrip(value);
      expect(line).toBe(`v: ${value}\n`);
      expect([value, back]).toEqual([value, value]);
      expect([value, (Bun.YAML.parse(line) as { v: unknown }).v]).toEqual([value, value]);
    }
  });

  test("YAML 1.1's boolean words are plain strings, as keys", () => {
    for (const word of WORDS) {
      const text = writeYaml({ [word]: word });
      expect(text).toBe(`${word}: ${word}\n`);
      expect(readYaml(text)).toEqual({ [word]: word });
      expect(Bun.YAML.parse(text)).toEqual({ [word]: word });
    }
  });

  test("a %YAML 1.1 directive does not turn them into booleans", () => {
    expect(readYaml("%YAML 1.1\n---\ny: yes\nn: off\n")).toEqual({ y: "yes", n: "off" });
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
    const text = writeYaml({ x: 1, y: 2, no: 3, on: 4, true: 5, null: 6, "0012": 7, "a: b": 8 });
    expect(text).toBe('x: 1\ny: 2\nno: 3\non: 4\n"true": 5\n"null": 6\n"0012": 7\n"a: b": 8\n');
    expect(readYaml(text)).toEqual({
      x: 1,
      y: 2,
      no: 3,
      on: 4,
      true: 5,
      null: 6,
      "0012": 7,
      "a: b": 8,
    });
  });
});

describe("block literals", () => {
  const CODE = [
    "class Window1 is Window {",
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

  test("a control's x and y are both bare; a Label whose Text is yes keeps it a string", () => {
    let form = addControl(blankForm(), "Text", {
      rect: { x: 70, y: 30, width: 100, height: 20 },
      id: "c_yes",
      name: "no",
    }).doc;
    form = setProp(form, "c_yes", "text", "yes");
    const text = serializeProject(replaceForm(blankProject(), "f_1", form));
    expect(text).toContain("\n        x: 70\n        y: 30\n");
    expect(text).toContain("\n        name: no\n");
    expect(text).toContain("\n          text: yes\n");
    expect(text.slice(text.indexOf("controls:"), text.indexOf("code:"))).not.toContain('"');
    const control = parseProject(text).forms[0].doc.controls[0];
    expect(control).toMatchObject({ name: "no", x: 70, y: 30, props: { text: "yes" } });
    expect(serializeProject(parseProject(text))).toBe(text);
  });

  test("a one-line code edit is a one-line diff of the file", () => {
    let p = addModule(blankProject()).project;
    const code = (lines: string[]) => lines.join("\n") + "\n";
    const body = ["class Window1 is Window {", "  go() {", '    System.print("one")', "  }", "}"];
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
    expect(after[changed[0]]).toBe(`          System.print("two")`);
    expect(parseProject(after.join("\n")).forms[0].doc.code).toBe(code(edited));
  });
});
