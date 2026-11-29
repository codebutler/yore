import { required as requireFixture } from "../std/testing/required.ts";
// The Wren formatter (./format.ts): the style on small cases, the survival
// of everything that must pass through (comments, interpolation, attributes,
// raw and multi-line strings), idempotence and the edits' minimality — and
// over every Wren text pc ships, that formatting changes nothing the VM
// sees: the same tokens and line breaks, and the same compile result on the
// real VM before and after. The churn it would cause is printed, and held
// to what the style was chosen for.

import { describe, expect, test } from "bun:test";
import { createWrenChecker } from "./compile-check.ts";
import {
  buzzSeeds,
  helpExamples,
  stdlibSources,
  wrenchSampleUnits,
  type CorpusText,
} from "./corpus.test.ts";
import { applyFormatEdits, formatEdits, formatWren } from "./format.ts";
import { tokenize } from "./outline.ts";

// A compile-only worker serves 64 pairs, not one check: the one-shot
// checkWren() would start a Worker and instantiate the wasm for each of ~970
// checks, which alone took 32 s on a 2-CPU replica and 120 s (timed out) on
// CI (#1098). Not the whole file either: a worker that did every check held
// ~300 MB, and tearing it down stalled the next Worker any later test file
// started by 2 s (16-20 s on a starved runner). Every check still gets a
// fresh VM.
const PAIRS_PER_WORKER = 64;

/** The pairs whose two texts compile differently. Checks go to the worker a
 *  chunk at a time rather than one round trip each; a chunk stays well inside
 *  a check's own 5 s bound. */
async function compileDifferences(
  pairs: { name: string; before: string; after: string }[],
): Promise<string[]> {
  const differ: string[] = [];
  let checker = createWrenChecker();
  try {
    for (let i = 0; i < pairs.length; i += 16) {
      if (i && i % PAIRS_PER_WORKER === 0) {
        checker.dispose();
        checker = createWrenChecker();
      }
      const chunk = pairs.slice(i, i + 16);
      const results = await Promise.all(
        chunk.map((p) => Promise.all([checker.checkWren(p.before), checker.checkWren(p.after)])),
      );
      results.forEach(([before, after], k) => {
        if (JSON.stringify(before) !== JSON.stringify(after))
          differ.push(`${chunk[k].name}: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
      });
    }
  } finally {
    checker.dispose();
  }
  return differ;
}

/** An example indented under a Markdown list item, as its fence was. */
function dedent(source: string): string {
  const lines = source.split("\n");
  const indents = lines
    .filter((l) => l.trim())
    .map(
      (l) => requireFixture(/^ */.exec(l), "format.test.ts:62: expected /^ */.exec(l)")[0].length,
    );
  const cut = indents.length ? Math.min(...indents) : 0;
  return cut ? lines.map((l) => l.slice(cut)).join("\n") : source;
}

function corpus(): { group: string; texts: CorpusText[] }[] {
  return [
    { group: "Wrench samples", texts: wrenchSampleUnits() },
    {
      group: "Help examples",
      texts: helpExamples().map((e) => ({ name: e.name, source: dedent(e.source) })),
    },
    { group: "stdlib", texts: stdlibSources() },
    { group: "Buzz seeds", texts: buzzSeeds() },
  ];
}

/** Tokens and line breaks, as Wren's lexer would see them (comments too). */
function stream(source: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(source, { trivia: true }))
    if (t.kind !== "newline")
      out.push(
        t.kind === "comment"
          ? t.text
              .split("\n")
              .map((l) => l.trim())
              .join("\n")
          : t.text,
      );
    else if (out.length && out[out.length - 1] !== "\n") out.push("\n");
  while (out[out.length - 1] === "\n") out.pop();
  return out;
}

/** The text with every line's indent removed and every gap between two
 *  tokens on a line widened (strings and comments kept whole). */
function mess(source: string): string {
  const tokens = tokenize(source, { trivia: true });
  let out = "";
  let at = 0;
  for (const t of tokens) {
    const between = source.slice(at, t.start);
    out += between.includes("\n") ? between.replace(/[ \t]+/g, "") : between.length ? "   " : "";
    out += t.text;
    at = t.end;
  }
  return out + source.slice(at);
}

describe("style", () => {
  test("indent, spacing, blank lines", () => {
    const src = `class Foo   is Bar{
    construct new(a,b){
  _a=a+-b
      if(_a>1)System.print("x")
  }



  text=(v){ _t=v }
  +(other) { Foo.new(1,2) }
  - { Foo.new(-_a, 0) }
  items{ [1,2,3].map{|x|x*2} }
  static make(){
    var m={"a":1,"b":2}
    return m.count>0?m:null
  }
}
`;
    expect(formatWren(src)).toBe(`class Foo is Bar {
  construct new(a, b) {
    _a = a + -b
    if (_a > 1) System.print("x")
  }

  text=(v) { _t = v }
  +(other) { Foo.new(1, 2) }
  - { Foo.new(-_a, 0) }
  items { [1, 2, 3].map {|x| x * 2 } }
  static make() {
    var m = {"a": 1, "b": 2}
    return m.count > 0 ? m : null
  }
}
`);
  });

  test("ranges, subscripts, calls, unary operators, ternaries in maps", () => {
    expect(formatWren("for(i in 0 ... n)x[i-1]=-x [ i ]\n")).toBe(
      "for (i in 0...n) x[i - 1] = -x[i]\n",
    );
    expect(formatWren('var m = {"k": a ? 1:2, "j":b}\n')).toBe(
      'var m = {"k": a ? 1 : 2, "j": b}\n',
    );
    expect(formatWren("return !done&&~bits\n")).toBe("return !done && ~bits\n");
    expect(formatWren('var n = {"a":1}["a"]\n')).toBe('var n = {"a": 1}["a"]\n');
  });

  test("a continued line is one level in; a body after a continued condition is not", () => {
    const src = `if (a &&
b) {
x = 1 +
2
}
`;
    expect(formatWren(src)).toBe(`if (a &&
  b) {
  x = 1 +
    2
}
`);
  });

  test("a line that opens several brackets indents its body once", () => {
    expect(formatWren("list.each(Fn.new {|x|\nSystem.print(x)\n})\n")).toBe(
      "list.each(Fn.new {|x|\n  System.print(x)\n})\n",
    );
  });

  test("aligned map values and trailing comments keep their columns", () => {
    const src = 'var m = {\n"oak":   "Red Oak",\n"elm":   "Elm"    // shady\n}\n';
    expect(formatWren(src)).toBe(
      'var m = {\n  "oak":   "Red Oak",\n  "elm":   "Elm"    // shady\n}\n',
    );
  });
});

describe("what passes through", () => {
  test("comments, nested block comments, interpolation, attributes, raw strings", () => {
    const src = `#!doc = "x"
#key(a=1,b = 2)
class A {
      /* a
         nested /* inner */ block */
  construct new() {}   // trailing
  s { "total: %( 1+2 ) and %("nested %(3+4)")" }
  raw { """
  keep   these
    lines   exactly
""" }
  multi { "line one
   line two  " }
}
`;
    const out = formatWren(src);
    expect(out).toContain('#!doc = "x"\n#key(a=1,b = 2)\n');
    expect(out).toContain('"total: %( 1+2 ) and %("nested %(3+4)")"');
    expect(out).toContain('"""\n  keep   these\n    lines   exactly\n"""');
    expect(out).toContain('"line one\n   line two  "');
    // The block comment moves left as a whole.
    expect(out).toContain("  /* a\n     nested /* inner */ block */");
    expect(out).toContain("construct new() {}   // trailing");
    expect(stream(out)).toEqual(stream(src));
  });

  test("an exponent keeps its sign", () => {
    expect(formatWren("System.print(314.159e-02)\n")).toBe("System.print(314.159e-02)\n");
  });

  test("half-typed code never throws and never changes meaning", () => {
    for (const src of ['System.print("x', "class A {\n  foo(", "}}}\n{", "/* open", 'var s = """'])
      expect(stream(formatWren(src))).toEqual(stream(src));
  });
});

describe("edits", () => {
  test("only the changed middle of a line is replaced", () => {
    expect(formatEdits("var x=1\n")).toEqual([
      { line: 1, col: 6, endLine: 1, endCol: 7, text: " = " },
    ]);
  });

  test("runs of blank lines go, with their breaks; a formatted text has none", () => {
    const src = "\n\nvar a = 1\n\n\n\nvar b = 2\n\n";
    const edits = formatEdits(src);
    expect(applyFormatEdits(src, edits)).toBe("var a = 1\n\nvar b = 2\n");
    expect(formatEdits("var a = 1\n\nvar b = 2\n")).toEqual([]);
  });

  test("a range formats only its lines", () => {
    const src = "var a=1\nvar b=2\nvar c=3\n";
    expect(applyFormatEdits(src, formatEdits(src, { from: 2, to: 2 }))).toBe(
      "var a=1\nvar b = 2\nvar c=3\n",
    );
  });
});

// Every row of the type annotations design's syntax table (§ 2.3,
// docs/superpowers/plans/2026-09-29-wren-type-hints.md), as written. The
// notation is words, so the formatter needs no rule for it: `as`, `of` and
// `or` space like any word, `(of A, B)` like a call's arguments.
const ANNOTATED_ROWS = `record Contact { name as String, phone as String or Null, email as String }
record Page(of T) { items as List(of T), next as String or Null }

class Cache(of K, V as Widget) is Store(of K) {
  _items as List(of Item)
  __all as Map(of String, Contact)

  construct new(name as String) { _name = name }
  add(item as Item, count as Num) { _items.add(item) }
  find(name as String) as Contact or Null { null }
  count as Num { _items.count }
  text=(value as String) { _text = value }
  [index as Num] as Item { _items[index] }
  [index as Num]=(value as Item) { _items[index] = value }
  +(other as Vec) as Vec { other }
  - as Vec { this }
  static load(path as String) as List(of Contact) { [] }
  foreign static now() as Num
  filter(keep as Fn(Item) as Bool) as List(of Item) { _items.where(keep).toList }
  static computed(of U)(fn as Fn() as U) as Computed(of U) { fn }
  pick(side as "left" or "right", f as (Fn(Item) as Bool) or Null) { side }
}

var total as Num = 0
var pending as Contact or Null
for (c as Contact in contacts) {
  System.print(c)
}
contacts.each {|c as Contact| System.print(c) }
`;

describe("type annotations", () => {
  test("every row of the syntax table formats as written", () => {
    expect(formatWren(ANNOTATED_ROWS)).toBe(ANNOTATED_ROWS);
    expect(formatEdits(ANNOTATED_ROWS)).toEqual([]);
  });

  test("messed up, the rows format back", () => {
    // Operator and subscript heads are left as they are written, annotated
    // or not (the formatter's own rule), so they are not messed up here.
    const named = ANNOTATED_ROWS.split("\n")
      .filter((line) => !/^ {2}[-+[]/.test(line))
      .join("\n");
    expect(formatWren(mess(named))).toBe(named);
  });

  test("the rows compile on the real VM", async () => {
    const checker = createWrenChecker(
      "class Widget {}\nclass Store {}\nclass Item {}\nclass Vec {}\nclass Computed {}\nvar contacts = []\n",
    );
    try {
      expect(await checker.checkWren(ANNOTATED_ROWS)).toEqual([]);
    } finally {
      checker.dispose();
    }
  }, 20_000);
});

describe("every shipped Wren text", () => {
  test("formats idempotently, keeps every token, and the edits agree", () => {
    const problems: string[] = [];
    for (const { texts } of corpus())
      for (const t of texts) {
        const once = formatWren(t.source);
        if (formatWren(once) !== once) problems.push(`${t.name}: not idempotent`);
        if (stream(once).join(" ") !== stream(t.source).join(" "))
          problems.push(`${t.name}: tokens changed`);
        if (applyFormatEdits(t.source, formatEdits(t.source)) !== once)
          problems.push(`${t.name}: edits disagree`);
      }
    expect(problems).toEqual([]);
  });

  test("compiles the same on the real VM before and after", async () => {
    const texts = corpus().flatMap((g) => g.texts);
    const changed = texts.filter((t) => formatWren(t.source) !== t.source);
    expect(changed.length).toBeGreaterThan(0);
    const differ = await compileDifferences(
      changed.map((t) => ({ name: t.name, before: t.source, after: formatWren(t.source) })),
    );
    expect(differ).toEqual([]);
    // Pays the checker worker's cold start: 0.24 s on a 2-CPU replica, 4.2 s
    // with eight busy loops beside it (CI shares its CPUs with the e2e
    // emulators, #1098).
  }, 20_000);

  test("messed up (every indent stripped, every space doubled), formats back and compiles the same", async () => {
    const texts = corpus().flatMap((g) => g.texts);
    const problems: string[] = [];
    const pairs: { name: string; before: string; after: string }[] = [];
    for (const t of texts) {
      const messy = mess(t.source);
      const fixed = formatWren(messy);
      if (stream(fixed).join(" ") !== stream(t.source).join(" "))
        problems.push(`${t.name}: tokens changed`);
      if (formatWren(fixed) !== fixed) problems.push(`${t.name}: not idempotent`);
      pairs.push({ name: t.name, before: t.source, after: fixed });
    }
    expect(pairs.length).toBeGreaterThan(450);
    problems.push(...(await compileDifferences(pairs)));
    expect(problems).toEqual([]);
    // ~970 real compiles (each on a fresh VM) are the point of this test:
    // 1.1 s on a 2-CPU replica, 17.5 s with eight busy loops beside it.
  }, 40_000);

  test("churn stays small", () => {
    const report: string[] = [];
    for (const { group, texts } of corpus()) {
      let lines = 0;
      let changed = 0;
      let files = 0;
      for (const t of texts) {
        const before = t.source.split("\n");
        const edits = formatEdits(t.source);
        lines += before.length;
        if (edits.length) files++;
        changed += new Set(edits.map((e) => e.line)).size;
      }
      report.push(
        `${group}: ${String(files)}/${String(texts.length)} texts, ${String(changed)}/${String(lines)} lines (${((100 * changed) / lines).toFixed(2)}%)`,
      );
      // Chosen against these texts: under 3% of any group's lines move. The
      // stdlib group is four files now (its bindings are generated), and the
      // vendored json-parser.wren (MIT, brandly/wren-json) is nearly all its churn.
      expect(changed / lines).toBeLessThan(group === "stdlib" ? 0.04 : 0.03);
    }
    console.log(`[format churn]\n  ${report.join("\n  ")}`);
  });
});
