import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Find All References and Rename Symbol over Wrench's shipped samples,
// through the one Wren language service and Wrench's provider: every symbol
// kind — a method, a static across a form and a module, a control (and
// `Windows.X.y`), a form and a module class, a field, a local and a closure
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
        file === "address-book.wrench"
          ? "../../test-fixtures/wrench"
          : file === "bill-splitter.wrench"
            ? "../../test-fixtures/wrench/legacy-samples"
            : "samples",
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
  return (
    p.forms.find((f) => f.id === unit)?.doc.code ??
    requiredFixtureValue(
      p.modules.find((m) => m.id === unit),
      "apps/wrench/references.test.ts requires p.modules.find((m) => m.id === unit)",
    ).code
  );
}

/** The position of `name` on the first line containing `lineText`. */
function at(p: ProjectDoc, unit: string, lineText: string, name: string) {
  const lines = sourceOf(p, unit).split("\n");
  const line = lines.findIndex((l) => l.includes(lineText)) + 1;
  if (line === 0) throw new Error(`no line "${lineText}" in ${unit}`);
  const col = lines[line - 1].indexOf(lineText) + lineText.indexOf(name) + 1;
  return { line, col };
}

const places = (refs: { unit: string; line: number; declaration: boolean }[]) =>
  refs.map((r) => `${r.unit}:${String(r.line)}${r.declaration ? "*" : ""}`);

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
    const refs = requiredFixtureValue(
      svc.references("f_book", at(p, "f_book", "  refresh_() {", "refresh_")),
      'a form\'s method: its declaration and every bare call requires svc.references("f_book", at(p, "f_book", " refresh_() {", "refresh_"))',
    );
    expect(refs.symbol).toMatchObject({ key: "member:Book:i:refresh_", owner: "Book" });
    expect(places([...refs.references])).toEqual([
      "f_book:8",
      "f_book:12*",
      "f_book:25",
      "f_book:42",
      "f_book:56",
    ]);
    const plan = svc.rename("f_book", at(p, "f_book", "    refresh_()", "refresh_"), "reload");
    expect(plan).toMatchObject({ ok: true, label: "Rename refresh_ → reload" });
    expect(after(plan, "f_book").match(/reload\(\)/g)).toHaveLength(5);
  });

  test("a control: its code uses; renaming it leaves its handlers' names alone", () => {
    const refs = requiredFixtureValue(
      svc.references("f_book", at(p, "f_book", "names.items(", "names")),
      'references.test.ts:108: expected svc.references("f_book", at(p, "f_book", "names.items(", "names"))',
    );
    expect(refs.symbol).toMatchObject({
      kind: "object",
      owner: "Book",
      definition: { kind: "provider", ref: "control:f_book:c_names" },
    });
    expect(places([...refs.references])).toEqual(["f_book:13", "f_book:34", "f_book:46"]);
    const plan = svc.rename("f_book", at(p, "f_book", "names.items(", "names"), "people");
    const code = after(plan, "f_book");
    expect(code).toContain("people.items(Contacts.all");
    expect(code).toContain("namesItemDoubleClick(e as ListViewItemDoubleClickEvent(of ListView))");
    expect(code).not.toMatch(/\bnames\b/);
  });

  test("M2's rules: unique on its form, lowercase, not a member", () => {
    const pos = at(p, "f_book", "names.items(", "names");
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
    const cls = requiredFixtureValue(
      svc.references("f_book", at(p, "f_book", "Contacts.load()", "Contacts")),
      'a module class and its statics, from the forms requires svc.references("f_book", at(p, "f_book", "Contacts.load()", "Contacts"))',
    );
    expect(cls.symbol.key).toBe("class:Contacts");
    expect(new Set(cls.references.map((r) => r.unit))).toEqual(new Set(["f_book", "m_contacts"]));
    const plan = svc.rename("f_book", at(p, "f_book", "Contacts.load()", "Contacts"), "People");
    expect(after(plan, "m_contacts")).toContain("class People {");
    expect(after(plan, "f_book")).toContain("People.load()");
    // Taken names: another form, the app scripting classes, the library.
    expect(
      svc.rename("f_book", at(p, "f_book", "Contacts.load()", "Contacts"), "Card"),
    ).toMatchObject({ ok: false, error: "Card is already the form Card in this project." });

    const all = requiredFixtureValue(
      svc.references("m_contacts", at(p, "m_contacts", "static all as", "all")),
      'a module class and its statics, from the forms requires svc.references("m_contacts", at(p, "m_contacts", "static all as", "all"))',
    );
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

  test("a form class through Windows.X, from another form", () => {
    const refs = requiredFixtureValue(
      svc.references("f_book", at(p, "f_book", "Windows.Card.showDialog", "Card")),
      'a form class through Windows.X, from another form requires svc.references("f_book", at(p, "f_book", "Windows.Card.showDialog", "Card"))',
    );
    expect(refs.symbol.key).toBe("class:Card");
    expect(places([...refs.references])).toEqual(["f_book:22", "f_book:39", "f_card:4*"]);
    const plan = svc.rename("f_book", at(p, "f_book", "Windows.Card.showDialog", "Card"), "Editor");
    expect(after(plan, "f_card")).toMatch(/^class Editor is Window/m);
    expect(after(plan, "f_book")).toContain("Windows.Editor.showDialog");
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
    const param = requiredFixtureValue(
      svc.references("f_book", at(p, "f_book", "map {|contact|", "contact")),
      'a local, its interpolated use, and a static field requires svc.references("f_book", at(p, "f_book", "map {|contact|", "contact"))',
    );
    expect(param.symbol.kind).toBe("parameter");
    expect(param.references).toHaveLength(2);
  });

  test("the object model is found, never renamed", () => {
    const show = at(p, "f_book", "Windows.Card.showDialog", "showDialog");
    expect(svc.symbolAt("f_book", show)?.key).toBe("ext:member:Window:i:showDialog");
    expect(svc.prepareRename("f_book", show)).toEqual({
      error: "showDialog belongs to Window (Desktop library), so it can't be renamed.",
    });
    // ListView's items(source) overrides Widget's items(value): one symbol,
    // owned by the class that declares it first.
    const items = at(p, "f_book", "names.items(", "items");
    expect(
      requiredFixtureValue(
        svc.references("f_book", items),
        'references.test.ts:222: expected svc.references("f_book", items)',
      ).symbol.owner,
    ).toBe("Widget");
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
    const form = p.forms[0].id;
    const mod = p.modules[0].id;
    const refs = requiredFixtureValue(
      svc.references(form, at(p, form, "_bill.addPerson(name)", "addPerson")),
      'a module method used across the form through a typed field requires svc.references(form, at(p, form, "_bill.addPerson(name)", "addPerson"))',
    );
    expect(refs.symbol.key).toBe("member:Bill:i:addPerson");
    expect(refs.references.some((r) => r.unit === mod && r.declaration)).toBe(true);
    expect(refs.references.filter((r) => r.unit === form).length).toBeGreaterThanOrEqual(2);
    const plan = svc.rename(form, at(p, form, "_bill.addPerson(name)", "addPerson"), "addGuest");
    expect(after(plan, mod)).toContain("addGuest(name as String) {");
    expect(after(plan, form)).toContain("_bill.addGuest(name)");
    expect(after(plan, form)).not.toContain("addPerson(");
  });

  test("perf: the biggest sample, cold and after one keystroke", () => {
    const form = p.forms[0].id;
    const fresh = serviceFor(p);
    const t0 = performance.now();
    fresh.references(form, at(p, form, "_bill.addPerson(name)", "addPerson"));
    const cold = performance.now() - t0;
    // A keystroke inside a method body of the form.
    const edited = structuredClone(p);
    const doc = edited.forms[0].doc as { code: string };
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
      `symbol index, Bill Splitter (${String(sourceOf(p, form).length + sourceOf(p, p.modules[0].id).length)} chars): cold ${cold.toFixed(1)} ms, after a keystroke ${warm.toFixed(1)} ms`,
    );
    if (!process.env.CI) expect(warm).toBeLessThan(50);
  });
});
