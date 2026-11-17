// Semantic tokens: what each identifier IS, read off the symbol index — a
// local that shadows a class, an imported class beside the program's own,
// fields, the class side, `#deprecated`. The Wrench matrix (controls,
// handlers, forms) is apps/wrench/semantic.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService, type WrenLanguageService } from "./service.ts";
import type { SemanticToken } from "./types.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

const SOURCE = `import "system/files" for Files
import "std/json" for JSON

class Contact {
  construct new(name) {
    _name = name
    __made = (__made || 0) + 1
  }
  name { _name }
  #deprecated = "Use name"
  fullName { _name }
  static made { __made }
  greet(other) { "%(_name) meets %(other.name)" }
  foreign static native_(x)
}

var Contact2 = Contact.new("Ada")
var contact = Contact.new("Grace")
var list = Files.list("/Home")
System.print(contact.fullName)
System.print(JSON.stringify(Contact.made))
{
  var Contact = 3
  System.print(Contact)
}
`;

function service(source: string): WrenLanguageService {
  return createWrenLanguageService({
    library: () => library,
    provider: { units: () => [{ id: "u", source }] },
  });
}

/** Each token as `text type modifiers`, in source order. */
function spelled(source: string, tokens: readonly SemanticToken[]): string[] {
  return tokens.map((t) => {
    const text = source.slice(t.start, t.end);
    return [text, t.type, ...t.modifiers].join(" ");
  });
}

/** The tokens on the first line containing `lineText`. */
function onLine(source: string, tokens: readonly SemanticToken[], lineText: string): string[] {
  const line = source.split("\n").findIndex((l) => l.includes(lineText)) + 1;
  return spelled(
    source,
    tokens.filter((t) => t.line === line),
  );
}

describe("classification", () => {
  let tokens: readonly SemanticToken[];
  beforeAll(() => {
    tokens = service(SOURCE).semanticTokens("u");
  });

  test("an import's module path and the class it brings in", () => {
    expect(onLine(SOURCE, tokens, 'import "system/files"')).toEqual([
      '"system/files" module imported',
      "Files class library binding imported",
    ]);
    // A hand-written library module: imported, not a binding.
    expect(onLine(SOURCE, tokens, 'import "std/json"')).toEqual([
      '"std/json" module imported',
      "JSON class library imported",
    ]);
  });

  test("the program's class, its constructor, fields and the class side", () => {
    expect(onLine(SOURCE, tokens, "class Contact")).toEqual(["Contact class declaration"]);
    expect(onLine(SOURCE, tokens, "construct new")).toEqual([
      "new method declaration static",
      "name parameter declaration",
    ]);
    expect(onLine(SOURCE, tokens, "_name = name")).toEqual([
      "_name field declaration",
      "name parameter",
    ]);
    expect(onLine(SOURCE, tokens, "__made = (__made")).toEqual([
      "__made field declaration static",
      "__made field static",
    ]);
    expect(onLine(SOURCE, tokens, "static made")).toEqual([
      "made property declaration static",
      "__made field static",
    ]);
  });

  test("a getter is a property, a method a method; foreign is the host's", () => {
    expect(onLine(SOURCE, tokens, "  name { _name }")).toEqual([
      "name property declaration",
      "_name field",
    ]);
    expect(onLine(SOURCE, tokens, "greet(other)")).toEqual([
      "greet method declaration",
      "other parameter declaration",
      "_name field",
      // An untyped receiver: a send by name, no token.
      "other parameter",
    ]);
    expect(onLine(SOURCE, tokens, "foreign static")).toEqual([
      // A foreign member has no body, so its parameters declare nothing.
      "native_ method declaration static binding",
    ]);
  });

  test("#deprecated strikes the member everywhere it is used", () => {
    expect(onLine(SOURCE, tokens, "fullName {")).toEqual([
      "fullName property declaration deprecated",
      "_name field",
    ]);
    expect(onLine(SOURCE, tokens, "print(contact.fullName)")).toEqual([
      "System class library",
      "print method static library",
      "contact variable",
      "fullName property deprecated",
    ]);
  });

  test("a local that shadows a class reads as a local; a generated call is a binding", () => {
    expect(onLine(SOURCE, tokens, "var Contact2")).toEqual([
      "Contact2 variable declaration",
      "Contact class",
      "new method static",
    ]);
    expect(onLine(SOURCE, tokens, "var Contact = 3")).toEqual(["Contact variable declaration"]);
    expect(onLine(SOURCE, tokens, "System.print(Contact)")).toEqual([
      "System class library",
      "print method static library",
      "Contact variable",
    ]);
    expect(onLine(SOURCE, tokens, "Files.list")).toEqual([
      "list variable declaration",
      "Files class library binding imported",
      "list method static library binding",
    ]);
  });

  test("a send nothing resolves gets no token (the syntax colour stands)", () => {
    const source = "var xs = [1]\nxs[0].mystery()\n";
    expect(onLine(source, service(source).semanticTokens("u"), "mystery")).toEqual(["xs variable"]);
  });

  test("tokens are in order, never overlap, and each spans one identifier", () => {
    for (let i = 1; i < tokens.length; i++)
      expect(tokens[i].start).toBeGreaterThanOrEqual(tokens[i - 1].end);
    for (const t of tokens) {
      const text = SOURCE.slice(t.start, t.end);
      if (t.type === "module") expect(text).toMatch(/^"[^"]+"$/);
      else expect(text).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
      expect(t.endCol - t.col).toBe(t.end - t.start);
    }
  });
});

describe("a deprecated class", () => {
  test("its name is struck; hover says why", () => {
    const source = `#deprecated = "Use Card"
class Old {
  construct new() {}
}
var o = Old.new()
`;
    const svc = service(source);
    expect(onLine(source, svc.semanticTokens("u"), "var o")).toEqual([
      "o variable declaration",
      "Old class deprecated",
      "new method static",
    ]);
    expect(svc.hover("u", "Old", { line: 5, col: 9 })?.detail).toContain("Deprecated: Use Card");
  });
});

describe("cheap on a long module", () => {
  test("a 2000-line module: tokens after a one-line edit", () => {
    const block = (n: number) => `class Item${String(n)} {
  construct new(name, count) {
    _name = name
    _count = count
  }
  name { _name }
  count { _count }
  describe(prefix) {
    var text = "%(prefix) %(_name) x%(_count)"
    for (p in text.split(" ")) System.print(p.count)
    return text
  }
}
var item${String(n)} = Item${String(n)}.new("thing${String(n)}", ${String(n)})
item${String(n)}.describe("an")
`;
    let source = "";
    for (let n = 0; source.split("\n").length < 2000; n++) source += block(n);
    let units = [{ id: "big", source }];
    const svc = createWrenLanguageService({
      library: () => library,
      provider: { units: () => units },
    });
    const t0 = performance.now();
    const cold = svc.semanticTokens("big").length;
    const coldMs = performance.now() - t0;
    // The median of a few one-line edits: each re-indexes the unit (the
    // editor asks once typing rests), then classifies it and draws hints.
    const edits: number[] = [];
    const hints: number[] = [];
    let warm = 0;
    for (let i = 0; i < 5; i++) {
      units = [{ id: "big", source: source.replace('"an")', `"a${String(i)}")`) }];
      const t1 = performance.now();
      warm = svc.semanticTokens("big").length;
      edits.push(performance.now() - t1);
      const t2 = performance.now();
      svc.inlayHints("big", { parameters: true, types: true });
      hints.push(performance.now() - t2);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    expect(warm).toBe(cold);
    console.log(
      `[perf] semantic tokens ${String(source.split("\n").length)} lines: cold ${coldMs.toFixed(1)} ms, after an edit ${median(edits).toFixed(1)} ms (${String(warm)} tokens); inlay hints ${median(hints).toFixed(1)} ms`,
    );
    // Timing is asserted only off CI (a shared runner's clock is not ours).
    if (!process.env.CI) expect(median(edits)).toBeLessThan(coldMs);
  });
});
