import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Every TypeScript example in the SDK's JSDoc compiles — the ```ts
// fences Help's API Reference shows TypeScript readers (the ```wren ones run
// in wren-examples.test.ts).
//
// Each fence becomes a module of its own, placed as an app's file would be
// (apps/help/), so its `import … from "../../sdk/…"` lines are the ones a
// reader pastes. They compile together in ONE program, against the no-DOM
// options every app compiles with (tsconfig.nodom.json: strict, es2022 +
// webworker libs), so an example cannot use the DOM an app may not either.
//
// Contract for authors (also in .claude/rules/wren.md):
//   - An example is module code: top-level `await` is fine, and it imports
//     what it uses from `../../sdk/<area>/<file>.ts`.
//   - `window` is in scope as the app's own `Window` (a view's `cx.window`),
//     for examples that need one (a dialog's parent, a key handler).
//     Anything else an example needs, it makes or `declare`s itself.

import ts from "typescript-api";
import { describe, expect, test, beforeAll } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const HERE = join(ROOT, "apps/help");

interface TsExample {
  /** Repo-relative source file. */
  readonly file: string;
  /** 1-based line of the fence's first code line in `file`. */
  readonly line: number;
  /** The declaration the JSDoc belongs to (`Color.parse`, `every`). */
  readonly member: string;
  readonly source: string;
}

/** The name a JSDoc'd node goes by, with its class (`Color.parse`). */
function memberName(node: ts.Node, sf: ts.SourceFile): string {
  const own = (n: ts.Node): string | null => {
    const name = ts.getNameOfDeclaration(n as ts.Declaration);
    if (name) return name.getText(sf);
    if (ts.isVariableStatement(n))
      return n.declarationList.declarations.map((d) => d.name.getText(sf)).join(", ");
    if (ts.isConstructorDeclaration(n)) return "constructor";
    return null;
  };
  const name = own(node) ?? "(module)";
  const parent = node.parent;
  if (parent && (ts.isClassDeclaration(parent) || ts.isInterfaceDeclaration(parent)))
    return `${own(parent) ?? "(class)"}.${name}`;
  return name;
}

/** Every ```ts / ```typescript fence in `file`'s JSDoc comments. */
function extract(file: string): TsExample[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  if (!/```(ts|typescript)\b/.test(text)) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const out: TsExample[] = [];
  const seen = new Set<number>();
  const visit = (node: ts.Node) => {
    const docs = (node as ts.Node & { readonly jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];
    for (const doc of docs) {
      if (seen.has(doc.pos)) continue;
      seen.add(doc.pos);
      const first = sf.getLineAndCharacterOfPosition(doc.getStart(sf)).line;
      const lines = text
        .slice(doc.getStart(sf), doc.end)
        .split("\n")
        .map((l) =>
          l
            .replace(/^\s*\/\*\*\s?/, "")
            .replace(/\s*\*\/\s*$/, "")
            .replace(/^\s*\*\s?/, ""),
        );
      for (let i = 0; i < lines.length; i++) {
        if (!/^```(ts|typescript)\b/.test(lines[i])) continue;
        let j = i + 1;
        while (j < lines.length && !/^```\s*$/.test(lines[j])) j++;
        out.push({
          file,
          line: first + i + 2,
          member: memberName(node, sf),
          source: lines.slice(i + 1, j).join("\n"),
        });
        i = j;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Every SDK source a public page can document: the public modules and the
 *  internal files they re-export (the toolkit's widgets live in
 *  sdk/gui/internal/widgets/). */
function sdkSources(): string[] {
  const out: string[] = [];
  for (const area of ["std", "gui", "system", "net", "lib"])
    for (const full of ts.sys.readDirectory(join(ROOT, "sdk", area), [".ts"])) {
      const rel = full.slice(ROOT.length + 1).replaceAll("\\", "/");
      if (!/\.(test|d|typecheck)\.ts$/.test(rel)) out.push(rel);
    }
  return out.sort();
}

const examples = sdkSources().flatMap(extract);

const exampleFile = (i: number) => join(HERE, `__ts_example_${String(i)}.ts`);
const PRELUDE = join(HERE, "__ts_examples_prelude.d.ts");
// A global script (no import/export), so an example that imports Window
// itself does not clash with it.
const PRELUDE_TEXT = `declare const window: import("../../sdk/gui/toolkit.ts").Window;\n`;

/** Diagnostics per example index, each `file:line:col message` at its
 *  place in the SDK source. */
let results: string[][] = [];

// One program for every example: the SDK graph is checked once, not once
// per example. Seconds locally; a shared CI runner is several times slower.
beforeAll(() => {
  const config = ts.readConfigFile(join(ROOT, "tsconfig.nodom.json"), (file) =>
    ts.sys.readFile(file),
  );
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const virtual = new Map<string, string>([[PRELUDE, PRELUDE_TEXT]]);
  examples.forEach((ex, i) => virtual.set(exampleFile(i), `${ex.source}\nexport {};\n`));
  const host = ts.createCompilerHost(options, true);
  // oxlint-disable-next-line typescript/unbound-method -- Capture before overriding; each original is called with host as its receiver below.
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (f) => virtual.has(f) || fileExists.call(host, f);
  host.readFile = (f) => virtual.get(f) ?? readFile.call(host, f);
  host.getSourceFile = (f, lang, onError, fresh) => {
    const text = virtual.get(f);
    return text !== undefined
      ? ts.createSourceFile(f, text, lang)
      : getSourceFile.call(host, f, lang, onError, fresh);
  };
  const program = ts.createProgram({
    rootNames: [PRELUDE, ...examples.map((_, i) => exampleFile(i))],
    options: { ...options, noEmit: true },
    host,
  });
  results = examples.map((ex, i) => {
    const sf = requiredFixtureValue(
      program.getSourceFile(exampleFile(i)),
      "apps/help/ts-examples.test.ts requires program.getSourceFile(exampleFile(i))",
    );
    return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map(
      (d) => {
        const at = d.start !== undefined ? sf.getLineAndCharacterOfPosition(d.start) : null;
        const where = at ? `:${String(ex.line + at.line)}:${String(at.character + 1)}` : "";
        return `${ex.file}${where} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
      },
    );
  });
}, 240_000);

describe("TypeScript examples in the SDK's JSDoc compile", () => {
  test("the SDK has TypeScript examples to compile", () => {
    // Guard against a vacuous pass: a path or fence change must not
    // silently turn this suite into zero assertions.
    expect(examples.length).toBeGreaterThan(40);
  });

  examples.forEach((ex, i) => {
    test(`${ex.file}:${String(ex.line)} ${ex.member}`, () => {
      expect(results[i].join("\n")).toBe("");
    });
  });
});
