// Every Wren text pc ships imports what it uses. Since the tree reorg a
// program sees only Wren's core and the bootstrap: JSON, Timers, Files, Dialog…
// each need an `import` (.claude/rules/wren.md § Imports). A text that forgets
// one compiles to "Variable is used but not defined" at run time, which is
// how Buzz's prelude broke every Buzz script without a test noticing: the
// diagnostics gate only saw it as context for the seed scripts, never as a
// text of its own. This holds the language service's import diagnostics
// (`not-imported`, `missing-import`) as errors over the whole corpus, the
// preludes and seeded pages included.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TEST_APP_TABLE as APP_TABLE } from "../../../test-fixtures/test-app-table.ts";
import { wrenchLanguageProvider } from "../../../apps/wrench/language-provider.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import {
  buzzDocExamples,
  buzzSeeds,
  docExamples,
  helpExamples,
  preludes,
  ROOT,
  seededWebPages,
  webPageRuntime,
  wrenchSamples,
  type CorpusText,
} from "../corpus.test.ts";
import { loadWrenLibrary, type WrenLibrary } from "./library.ts";
import { createWrenLanguageService } from "./service.ts";
import type { LangDiagnostic, SourceUnit } from "./types.ts";

const IMPORT_CODES = new Set(["not-imported", "missing-import"]);

let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

/** `text`'s import problems, with `context` units visible to it the way the
 *  runtime puts them in scope (a prelude, a page's classes). */
function importProblems(text: CorpusText, context: readonly SourceUnit[] = []): string[] {
  const svc = createWrenLanguageService({
    library: () => library,
    provider: {
      units: () => [{ id: "text", source: text.source }, ...context],
    },
  });
  return svc
    .diagnostics("text")
    .filter((d: LangDiagnostic) => IMPORT_CODES.has(d.code))
    .map((d) => `${text.name}:${String(d.line)}:${String(d.col)} ${d.code} ${d.message}`);
}

describe("every shipped Wren text imports what it uses", () => {
  test("the rule sees a missing import (the gate is not vacuous)", () => {
    expect(importProblems({ name: "probe", source: 'System.print(JSON.parse("1"))' })).toEqual([
      'probe:1:14 not-imported JSON is in module "std/json": add import "std/json" for JSON.',
    ]);
  });

  test("Buzz's and Slide's preludes", () => {
    const texts = preludes();
    expect(texts.length).toBe(2);
    expect(texts.flatMap((t) => importProblems(t))).toEqual([]);
  });

  test("wren-testie's fixtures import what they use from its modules", () => {
    const dir = join(ROOT, "vendor/wren-testie/fixtures");
    const texts = readdirSync(dir)
      .filter((f) => f.endsWith(".wren"))
      .map((f) => ({ name: f, source: readFileSync(join(dir, f), "utf8") }));
    expect(texts.length).toBe(5);
    expect(texts.flatMap((t) => importProblems(t))).toEqual([]);
  });

  test("Buzz's seed scripts import its module", () => {
    expect(library.modules.get("buzz")?.has("Chat")).toBe(true);
    const texts = buzzSeeds();
    expect(texts.length).toBeGreaterThan(3);
    for (const t of texts) expect(t.source).toStartWith('import "buzz" for ');
    expect(texts.flatMap((t) => importProblems(t))).toEqual([]);
  });

  test("every Help example that runs, and the docs' and app help pages' examples", () => {
    const texts = [...helpExamples(), ...docExamples()].filter((t) => !t.error);
    expect(texts.length).toBeGreaterThan(400);
    expect(texts.flatMap((t) => importProblems(t))).toEqual([]);
  });

  test("the Buzz scripting guide's examples import Buzz's module", () => {
    const texts = buzzDocExamples().filter((t) => !t.error);
    expect(texts.length).toBeGreaterThan(3);
    expect(texts.flatMap((t) => importProblems(t))).toEqual([]);
  });

  test("every Wrench sample, every unit", () => {
    const found: string[] = [];
    for (const { file, project } of wrenchSamples()) {
      const svc = createWrenLanguageService({
        library: () => library,
        provider: wrenchLanguageProvider(() => project),
      });
      for (const [unit, list] of svc.problems())
        for (const d of list)
          if (IMPORT_CODES.has(d.code))
            found.push(`${file} ${unit}:${String(d.line)} ${d.message}`);
    }
    expect(found).toEqual([]);
  });

  test("the web pages pc seeds", () => {
    const runtime = [{ id: "web-runtime", source: webPageRuntime() }];
    const pages = seededWebPages();
    expect(pages.length).toBe(2);
    for (const page of pages) expect(page.source).toContain("Store.");
    expect(pages.flatMap((t) => importProblems(t, runtime))).toEqual([]);
  });
});
