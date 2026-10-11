// Find All References and Rename Symbol over Wrench's shipped samples,
// through the one Wren language service and Wrench's provider: every symbol
// kind — a method, a static across a form and a module, a control (and
// `Forms.X.y`), a form and a module class, a field, a local and a closure
// parameter — plus the refusals M2's naming rules add. A handler is a method
// like any other: its name says nothing about the control it handles.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import {
  createWrenLanguageService,
  type WrenLanguageService,
} from "../../sdk/wren/language/service.ts";
import type { RenamePlan } from "../../sdk/wren/language/types.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { parseProject, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";

const ROOT = join(import.meta.dir, "../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

async function sample(file: string): Promise<ProjectDoc> {
  return parseProject(
    await Bun.file(
      join(
        import.meta.dir,
        file === "address-book.wrench" ? "../../test-fixtures/wrench" : "samples",
        file,
      ),
    ).text(),
  );
}

function serviceFor(project: ProjectDoc): WrenLanguageService {
  return createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
  });
}

function sourceOf(p: ProjectDoc, unit: string): string {
  return p.forms.find((f) => f.id === unit)?.doc.code ?? p.modules.find((m) => m.id === unit)!.code;
}

/** The position of `name` on the first line containing `lineText`. */
function at(p: ProjectDoc, unit: string, lineText: string, name: string) {
  const lines = sourceOf(p, unit).split("\n");
  const line = lines.findIndex((l) => l.includes(lineText)) + 1;
  if (line === 0) throw new Error(`no line "${lineText}" in ${unit}`);
  const col = lines[line - 1]!.indexOf(lineText) + lineText.indexOf(name) + 1;
  return { line, col };
}

const places = (refs: { unit: string; line: number; declaration: boolean }[]) =>
  refs.map((r) => `${r.unit}:${r.line}${r.declaration ? "*" : ""}`);

function after(plan: RenamePlan, unit: string): string {
  if (!plan.ok) throw new Error(plan.error);
  return plan.units.find((u) => u.unit === unit)?.after ?? "";
}

describe("Address Book", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await sample("address-book.wrench");
    svc = serviceFor(p);
  });

  test("a form's method: its declaration and every bare call", () => {
    const refs = svc.references("f_book", at(p, "f_book", "  refresh_() {", "refresh_"))!;
    expect(refs.symbol).toMatchObject({ key: "member:Book:i:refresh_", owner: "Book" });
    expect(places([...refs.references])).toEqual([
      "f_book:9",
      "f_book:13*",
      "f_book:26",
      "f_book:43",
      "f_book:57",
    ]);
    const plan = svc.rename("f_book", at(p, "f_book", "    refresh_()", "refresh_"), "reload");
    expect(plan).toMatchObject({ ok: true, label: "Rename refresh_ → reload" });
    expect(after(plan, "f_book").match(/reload\(\)/g)).toHaveLength(5);
  });

  test("a control: its code uses; renaming it leaves its handlers' names alone", () => {
    const refs = svc.references("f_book", at(p, "f_book", "names.options =", "names"))!;
    expect(refs.symbol).toMatchObject({
      kind: "object",
      owner: "Book",
      definition: { kind: "provider", ref: "control:f_book:c_names" },
    });
    expect(places([...refs.references])).toEqual(["f_book:14", "f_book:35", "f_book:47"]);
    const plan = svc.rename("f_book", at(p, "f_book", "names.options =", "names"), "people");
    const code = after(plan, "f_book");
    expect(code).toContain("people.options = Contacts.all");
    expect(code).toContain("namesItemDoubleClick(e as ListViewItemDoubleClickEvent(of ListView))");
    expect(code).not.toMatch(/\bnames\b/);
  });

  test("M2's rules: unique on its form, lowercase, not a member", () => {
    const pos = at(p, "f_book", "names.options =", "names");
    expect(svc.rename("f_book", pos, "status")).toMatchObject({
      ok: false,
      error: "There is already a control named status on Book.",
    });
    expect(svc.rename("f_book", pos, "refresh_")).toMatchObject({ ok: false });
    expect(svc.rename("f_book", pos, "Names")).toMatchObject({ ok: false });
    // Card's control of the same name is another symbol, on another form.
    expect(
      svc.rename("f_card", at(p, "f_card", "nameText.value = arg", "nameText"), "names"),
    ).toMatchObject({
      ok: true,
    });
  });

  test("a handler is a method: renamed like one", () => {
    const pos = at(p, "f_book", "namesItemDoubleClick(", "namesItemDoubleClick");
    expect(svc.prepareRename("f_book", pos)).toMatchObject({
      symbol: { kind: "method", name: "namesItemDoubleClick" },
    });
    const plan = svc.rename("f_book", pos, "openContact");
    expect(after(plan, "f_book")).toContain(
      "openContact(e as ListViewItemDoubleClickEvent(of ListView)) { edit_() }",
    );
  });

  test("a module class and its statics, from the forms", () => {
    const cls = svc.references("f_book", at(p, "f_book", "Contacts.load()", "Contacts"))!;
    expect(cls.symbol.key).toBe("class:Contacts");
    expect(new Set(cls.references.map((r) => r.unit))).toEqual(new Set(["f_book", "m_contacts"]));
    const plan = svc.rename("f_book", at(p, "f_book", "Contacts.load()", "Contacts"), "People");
    expect(after(plan, "m_contacts")).toContain("class People {");
    expect(after(plan, "f_book")).toContain("People.load()");
    // Taken names: another form, the app scripting classes, the library.
    expect(
      svc.rename("f_book", at(p, "f_book", "Contacts.load()", "Contacts"), "Card"),
    ).toMatchObject({ ok: false, error: "Card is already the form Card in this project." });

    const all = svc.references("m_contacts", at(p, "m_contacts", "static all as", "all"))!;
    expect(all.symbol.key).toBe("member:Contacts:s:all");
    const units = all.references.map((r) => r.unit);
    expect(units.filter((u) => u === "f_book").length).toBe(4);
    // The declaration, and five bare uses inside Contacts's statics.
    expect(places([...all.references]).filter((r) => r.startsWith("m_contacts"))).toEqual([
      "m_contacts:11*",
      "m_contacts:24",
      "m_contacts:27",
      "m_contacts:33",
      "m_contacts:39",
      "m_contacts:44",
    ]);
  });

  test("a form class through Forms.X, from another form", () => {
    const refs = svc.references("f_book", at(p, "f_book", "Forms.Card.showDialog", "Card"))!;
    expect(refs.symbol.key).toBe("class:Card");
    expect(places([...refs.references])).toEqual(["f_book:23", "f_book:40", "f_card:5*"]);
    const plan = svc.rename("f_book", at(p, "f_book", "Forms.Card.showDialog", "Card"), "Editor");
    expect(after(plan, "f_card")).toMatch(/^class Editor is Form/m);
    expect(after(plan, "f_book")).toContain("Forms.Editor.showDialog");
  });

  test("a local, its interpolated use, and a static field", () => {
    const count = svc.rename("f_book", at(p, "f_book", "var count =", "count"), "total");
    expect(after(count, "f_book")).toContain('"%(total) contacts"');
    const field = svc.rename("m_contacts", at(p, "m_contacts", "__all = []", "__all"), "__people");
    // Its declaration line is one of them (`__all as List(of Map)`).
    expect(after(field, "m_contacts").match(/__people/g)).toHaveLength(6);
    expect(after(field, "m_contacts")).toContain("__people as List(of Map)");
    expect(
      svc.rename("m_contacts", at(p, "m_contacts", "__all = []", "__all"), "_people"),
    ).toMatchObject({ ok: false });
    // A closure parameter.
    const param = svc.references("f_book", at(p, "f_book", "map {|contact|", "contact"))!;
    expect(param.symbol.kind).toBe("parameter");
    expect(param.references).toHaveLength(2);
  });

  test("the object model is found, never renamed", () => {
    const show = at(p, "f_book", "Forms.Card.showDialog", "showDialog");
    expect(svc.symbolAt("f_book", show)?.key).toBe("ext:member:Form:i:showDialog");
    expect(svc.prepareRename("f_book", show)).toEqual({
      error: "showDialog belongs to Form (Desktop library), so it can't be renamed.",
    });
    const options = at(p, "f_book", "names.options =", "options");
    expect(svc.references("f_book", options)!.symbol.owner).toBe("ListView");
  });
});

describe("Minesweeper", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await sample("minesweeper.wrench");
    svc = serviceFor(p);
  });

  test("a method called from closures and handlers", () => {
    const unit = p.forms[0]!.id;
    const refs = svc.references(unit, at(p, unit, "  newGame() {", "newGame"))!;
    expect(refs.symbol.key).toBe("member:Minesweeper:i:newGame");
    expect(refs.references).toHaveLength(4);
    const open = svc.references(unit, at(p, unit, "open(at)", "open"))!;
    expect(open.symbol.key).toBe("member:Minesweeper:i:open");
    expect(open.references.filter((r) => r.declaration)).toHaveLength(1);
  });

  test("a control and a field of the same stem are different symbols", () => {
    const unit = p.forms[0]!.id;
    const control = svc.references(unit, at(p, unit, 'mines.text = "Mines:', "mines"))!;
    expect(control.symbol.kind).toBe("object");
    const field = svc.references(unit, at(p, unit, "_mines = 10", "_mines"))!;
    expect(field.symbol.kind).toBe("field");
    expect(control.references.every((r) => r.lineText.includes("mines.text"))).toBe(true);
    const plan = svc.rename(unit, at(p, unit, "newGameButton.left", "newGameButton"), "restart");
    const code = after(plan, unit);
    // Its handler keeps its name: a method's name says nothing.
    expect(code).toContain("newGameButtonClick(e as PressSample(of Button))");
    expect(code).toContain("restart.left = ((this.width - restart.width) / 2).floor");
    // The method newGame is untouched.
    expect(code.match(/newGame\(\)/g)).toHaveLength(4);
  });

  test("a local shadowed by nothing, and one that would collide", () => {
    const unit = p.forms[0]!.id;
    const cell = at(p, unit, "var cell = Button.new()", "cell");
    expect(svc.references(unit, cell)!.references.length).toBeGreaterThan(4);
    expect(svc.rename(unit, cell, "at")).toMatchObject({
      ok: false,
      error: expect.stringContaining("already in scope"),
    });
    expect(svc.rename(unit, cell, "square")).toMatchObject({ ok: true });
  });
});

describe("Bill Splitter", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await sample("bill-splitter.wrench");
    svc = serviceFor(p);
  });

  test("a module method used across the form through a typed field", () => {
    const form = p.forms[0]!.id;
    const mod = p.modules[0]!.id;
    const refs = svc.references(form, at(p, form, "_bill.addPerson(name)", "addPerson"))!;
    expect(refs.symbol.key).toBe("member:Bill:i:addPerson");
    expect(refs.references.some((r) => r.unit === mod && r.declaration)).toBe(true);
    expect(refs.references.filter((r) => r.unit === form).length).toBeGreaterThanOrEqual(2);
    const plan = svc.rename(form, at(p, form, "_bill.addPerson(name)", "addPerson"), "addGuest");
    expect(after(plan, mod)).toContain("addGuest(name as String) {");
    expect(after(plan, form)).toContain("_bill.addGuest(name)");
    expect(after(plan, form)).not.toContain("addPerson(");
  });

  test("perf: the biggest sample, cold and after one keystroke", () => {
    const form = p.forms[0]!.id;
    const fresh = serviceFor(p);
    const t0 = performance.now();
    fresh.references(form, at(p, form, "_bill.addPerson(name)", "addPerson"));
    const cold = performance.now() - t0;
    // A keystroke inside a method body of the form.
    const edited = structuredClone(p) as ProjectDoc;
    const doc = edited.forms[0]!.doc as { code: string };
    doc.code = doc.code.replace('taxValue.text = "8.875"', 'taxValue.text = "8.8751"');
    const live = { p };
    const incremental = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => live.p),
    });
    incremental.references(form, at(p, form, "_bill.addPerson(name)", "addPerson"));
    live.p = edited;
    const t1 = performance.now();
    incremental.references(form, at(edited, form, "_bill.addPerson(name)", "addPerson"));
    const warm = performance.now() - t1;
    console.log(
      `symbol index, Bill Splitter (${sourceOf(p, form).length + sourceOf(p, p.modules[0]!.id).length} chars): cold ${cold.toFixed(1)} ms, after a keystroke ${warm.toFixed(1)} ms`,
    );
    if (!process.env.CI) expect(warm).toBeLessThan(50);
  });
});
