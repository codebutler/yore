import { expect, test } from "bun:test";
import { EditorSyntax } from "./editor-syntax.ts";

test("comment language regions survive worker snapshots and end at host boundaries", () => {
  const source = "<script>\nconst n=1\n</script><style>a{color:red}</style><?wren var n=1 ?>";
  const parsed = new EditorSyntax();
  const received = new EditorSyntax();
  received.accept(source, "html", structuredClone(parsed.snapshot(source, "html")));
  for (const syntax of [parsed, received]) {
    expect(syntax.commentAt(source, "html", 0)).toBe("html");
    expect(syntax.commentAt(source, "html", source.indexOf("const"))).toBe("slash");
    expect(syntax.commentAt(source, "html", source.indexOf("</script>"))).toBe("html");
    expect(syntax.commentAt(source, "html", source.indexOf("color"))).toBe("block");
    expect(syntax.commentAt(source, "html", source.indexOf("var"))).toBe("slash");
  }
});

test("JSON syntax ranges preserve UTF-16 source positions through incremental changes", () => {
  const syntax = new EditorSyntax();
  const source = '{\r\n\t"emoji": "😀", "n": 123\r\n}';
  const ranges = syntax.ranges(source, "json");
  expect(
    ranges.some(
      (r) => source.slice(r.start, r.end) === "123" && r.format.foreground?.token === "warning",
    ),
  ).toBe(true);
  expect(syntax.ranges(source, "json")).toBe(ranges);
  const edited = source.replace("123", "98765");
  expect(syntax.ranges(edited, "json")).toEqual(new EditorSyntax().ranges(edited, "json"));
  expect(syntax.ranges(edited, null)).toEqual([]);
});

test("HTML and Markdown include embedded syntax while Wren comments span lines", () => {
  const syntax = new EditorSyntax();
  const html = '<script>const n = 123;</script><?wren var x = "yes" ?>';
  const ranges = syntax.ranges(html, "html");
  expect(ranges.some((r) => html.slice(r.start, r.end) === "123")).toBe(true);
  expect(ranges.some((r) => html.slice(r.start, r.end) === "var")).toBe(true);
  const md = "# Heading\n\n<div>hello</div>\n";
  expect(syntax.ranges(md, "markdown").some((r) => r.format.weight === "bold")).toBe(true);
  const source = '/* first\nsecond */\nvar x = "hello"';
  expect(syntax.ranges(source, "wren")[0]).toMatchObject({
    start: 0,
    end: 18,
    format: { italic: true },
  });
});

test("bracket matching handles nesting in both directions and excludes string/comment contents", () => {
  const syntax = new EditorSyntax();
  const text = '("ignore )" /* ] */ [1, 2])';
  expect(syntax.brackets(text, "wren", 0)).toEqual([
    { offset: 0, matched: true },
    { offset: text.length - 1, matched: true },
  ]);
  expect(syntax.brackets(text, "wren", text.length)).toEqual([
    { offset: text.length - 1, matched: true },
    { offset: 0, matched: true },
  ]);
  expect(syntax.brackets(text, "wren", text.indexOf(")"))).toEqual([]);
  expect(syntax.brackets("([)]", null, 0)).toEqual([
    { offset: 0, matched: false },
    { offset: 2, matched: false },
  ]);
  expect(syntax.brackets("{", null, 1)).toEqual([{ offset: 0, matched: false }]);
});

test("bracket scan limit reports unknown rather than a false syntax error", () => {
  const syntax = new EditorSyntax();
  expect(syntax.brackets("(" + " ".repeat(10_001) + ")", null, 0)).toEqual([]);
});

test("parent selection preserves syntax hierarchy through a worker snapshot", () => {
  const document = '{"a":[1,2]}';
  const syntax = new EditorSyntax();
  const received = new EditorSyntax();
  received.accept(document, "json", structuredClone(syntax.snapshot(document, "json")));
  for (const engine of [syntax, received]) {
    let selection = { anchor: 6, focus: 6 };
    for (const next of [
      { anchor: 7, focus: 6 },
      { anchor: 10, focus: 5 },
      { anchor: 10, focus: 1 },
      { anchor: 11, focus: 0 },
    ]) {
      expect(engine.parentSelection(document, "json", selection.anchor, selection.focus)).toEqual(
        next,
      );
      selection = next;
    }
    expect(engine.parentSelection(document, "json", 11, 0)).toBeNull();
    expect(engine.parentSelection(document, "json", 6, 7)).toEqual({ anchor: 10, focus: 5 });
  }
});

test("syntax movement matches token, separator and bracket boundaries after snapshot transport", () => {
  const document = '{"a":[1,2],"b":true}';
  const syntax = new EditorSyntax();
  const received = new EditorSyntax();
  received.accept(document, "json", structuredClone(syntax.snapshot(document, "json")));
  // Captured from the existing browser command implementation at every offset.
  const left = [0, 0, 1, 1, 1, 1, 5, 6, 6, 8, 5, 5, 11, 11, 11, 11, 15, 15, 15, 15, 0];
  const right = [20, 4, 4, 4, 10, 10, 7, 9, 9, 10, 14, 14, 14, 14, 19, 19, 19, 19, 19, 20, 20];
  for (const engine of [syntax, received])
    for (let offset = 0; offset <= document.length; offset++) {
      expect(engine.move(document, "json", offset, -1)).toBe(left[offset]);
      expect(engine.move(document, "json", offset, 1)).toBe(right[offset]);
    }
});

test("syntax movement treats HTML tag delimiters as pairs", () => {
  for (const document of ["<p>Hello <b>world</b></p>", '<img src="x"/>']) {
    const engine = new EditorSyntax();
    const received = new EditorSyntax();
    received.accept(document, "html", structuredClone(engine.snapshot(document, "html")));
    for (const syntax of [engine, received]) {
      const end = document.indexOf(">") + 1;
      expect(syntax.move(document, "html", 0, 1)).toBe(end);
      expect(syntax.move(document, "html", end, -1)).toBe(0);
    }
  }
});

test("Wren syntax navigation uses classified tokens and preserves them through snapshots", () => {
  const document = "var board = [1, 2]\ntrue false";
  const syntax = new EditorSyntax();
  const received = new EditorSyntax();
  received.accept(document, "wren", structuredClone(syntax.snapshot(document, "wren")));
  // Recorded from the existing Wren StreamLanguage navigation commands.
  const left = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 13, 13, 13, 16, 16, 16, 19, 19, 19, 19, 19, 24, 24,
    24, 24, 24,
  ];
  const right = [
    3, 3, 3, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 17, 17, 17, 23, 23, 23, 23, 23, 23, 29, 29,
    29, 29, 29, 29, 29,
  ];
  for (const engine of [syntax, received]) {
    for (let offset = 0; offset <= document.length; offset++) {
      expect(engine.move(document, "wren", offset, -1)).toBe(left[offset]);
      expect(engine.move(document, "wren", offset, 1)).toBe(right[offset]);
    }
    expect(engine.parentSelection(document, "wren", 1, 1)).toEqual({ anchor: 3, focus: 0 });
    expect(engine.parentSelection(document, "wren", 4, 4)).toBeNull();
  }
});

test("TypeScript parsing highlights annotations and remains incremental", () => {
  const source = "interface Point { x: number }\nconst p: Point = { x: 12 };";
  const syntax = new EditorSyntax();
  const ranges = syntax.ranges(source, "typescript");
  expect(ranges.some((r) => source.slice(r.start, r.end) === "interface")).toBe(true);
  expect(
    ranges.some(
      (r) => source.slice(r.start, r.end) === "Point" && r.format.foreground?.token === "danger",
    ),
  ).toBe(true);
  expect(ranges.some((r) => source.slice(r.start, r.end) === "12")).toBe(true);
  const edited = source.replace("12", "123");
  expect(syntax.ranges(edited, "typescript")).toEqual(
    new EditorSyntax().ranges(edited, "typescript"),
  );
});

test("Wren type keywords are contextual and reset at expression and line boundaries", () => {
  const source =
    "record Point { x as Num or Null }\nvar or = 1\nclass Stack(of T) {\n add(of) { return of }\n}\nvar x as Num = or";
  const words = new EditorSyntax()
    .ranges(source, "wren")
    .filter((r) => r.format.foreground?.token === "accent")
    .map((r) => source.slice(r.start, r.end));
  expect(words.filter((w) => w === "or")).toHaveLength(1);
  expect(words.filter((w) => w === "of")).toHaveLength(1);
  expect(words).toContain("record");
});
