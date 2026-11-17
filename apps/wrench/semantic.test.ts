import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Semantic colouring and inlay hints over every shipped Wrench sample: the
// classification a form's code gets (controls, the form's class, `Forms`,
// imported bindings) and the hints it shows, from the one language service.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import {
  createWrenLanguageService,
  type WrenLanguageService,
} from "../../sdk/wren/language/service.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { parseProject, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";

const ROOT = join(import.meta.dir, "../..");
const SAMPLES = readdirSync(join(import.meta.dir, "samples")).filter((f) => f.endsWith(".wrench"));
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

async function open(
  file: string,
  fixture = false,
): Promise<{ p: ProjectDoc; svc: WrenLanguageService }> {
  const source = Bun.file(
    join(import.meta.dir, fixture ? "../../test-fixtures/wrench" : "samples", file),
  );
  const p = parseProject(
    await (
      (await source.exists())
        ? source
        : Bun.file(join(import.meta.dir, "../../test-fixtures/wrench/legacy-samples", file))
    ).text(),
  );
  const svc = createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => p),
  });
  return { p, svc };
}

function units(p: ProjectDoc): [string, string][] {
  return [
    ...p.forms.map((f): [string, string] => [f.id, f.doc.code]),
    ...p.modules.map((m): [string, string] => [m.id, m.code]),
  ];
}

/** The tokens on the first line containing `lineText`, as `text type mods`. */
function tokensOn(svc: WrenLanguageService, unit: string, source: string, lineText: string) {
  const line = source.split("\n").findIndex((l) => l.includes(lineText)) + 1;
  if (line === 0) throw new Error(`no line "${lineText}"`);
  return svc
    .semanticTokens(unit)
    .filter((t) => t.line === line)
    .map((t) => [source.slice(t.start, t.end), t.type, ...t.modifiers].join(" "));
}

describe("every sample", () => {
  test.each(SAMPLES)(
    "%s: tokens are ordered identifiers; hints name real parameters",
    async (file) => {
      const { p, svc } = await open(file);
      for (const [id, source] of units(p)) {
        const tokens = svc.semanticTokens(id);
        for (let i = 0; i < tokens.length; i++) {
          const t = tokens[i];
          if (i > 0) expect(t.start).toBeGreaterThanOrEqual(tokens[i - 1].end);
          const text = source.slice(t.start, t.end);
          expect(text).toMatch(t.type === "module" ? /^"[^"]+"$/ : /^[A-Za-z_]\w*$/);
        }
        for (const h of svc.inlayHints(id, { parameters: true, types: true })) {
          if (h.kind === "parameter") expect(h.label).toMatch(/^[a-z]\w*:$/);
          else expect(h.label).toMatch(/^: [A-Z]\w*(\(of [A-Z][\w(), ]*\))?$/);
        }
      }
    },
  );
});

describe("Address Book", () => {
  test("a control is an object; Forms and a form's class; an imported binding", async () => {
    const { p, svc } = await open("address-book.wrench", true);
    const book = requiredFixtureValue(
      p.forms.find((f) => f.id === "f_book"),
      'a control is an object; Forms and a form\'s class; an imported binding requires p.forms.find((f) => f.id === "f_book")',
    ).doc.code;
    expect(tokensOn(svc, "f_book", book, "names.options = Contacts.all")).toEqual([
      "names object",
      "options property library binding",
      "Contacts class",
      "all property static",
      "map method library",
      "contact parameter declaration",
      "contact parameter",
    ]);
    expect(tokensOn(svc, "f_book", book, 'Dialog.alert("Pick')).toEqual([
      "Dialog class library binding imported",
      "alert method static library binding",
    ]);
    expect(tokensOn(svc, "f_book", book, "Forms.Card.showDialog")).toContain("Card class");
  });
});

describe("hints on the samples", () => {
  test("a list fill value and a timer's interval", async () => {
    const { p, svc } = await open("mines.wrench");
    const code = p.forms[0].doc.code;
    const lines = code.split("\n");
    const hints = svc
      .inlayHints(p.forms[0].id, { parameters: true, types: true })
      .map((h) => `${lines[h.line - 1].trim()} ← ${h.label}`);
    expect(hints).toContain("Timers.every(1000) { ← ms:");
    const game = requiredFixtureValue(
      p.modules.find((module) => module.id === "m_mines"),
      'a list fill value and a timer\'s interval requires p.modules.find((module) => module.id === "m_mines")',
    );
    const gameLines = game.code.split("\n");
    const gameHints = svc
      .inlayHints(game.id, { parameters: true, types: true })
      .map((h) => `${gameLines[h.line - 1].trim()} ← ${h.label}`);
    expect(gameHints).toContain("_mine = List.filled(count, false) ← element:");
  });

  test("a subscript by the parameter's name says it already", async () => {
    const { p, svc } = await open("bill-splitter.wrench");
    const module = p.modules[0];
    const lines = module.code.split("\n");
    const hints = svc
      .inlayHints(module.id, { parameters: true, types: true })
      .map((h) => lines[h.line - 1].trim());
    expect(hints.some((l) => l.startsWith("bill.addItem("))).toBe(false);
    expect(hints).toContain('var shares = Bill.allocate(item["cents"], item["parts"])');
  });
});
