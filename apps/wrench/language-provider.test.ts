import { requiredProperty } from "../../sdk/std/testing/required.ts";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Wrench's code navigation matrix, against the shipped samples: every cell
// asks the one Wren language service for Go to Definition, the hover and the
// completion after `<expression>.` — the completion through the renderer's
// own walk (completionMembersAt), so the three answers come from one
// resolver and are checked together.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { join } from "node:path";
import { TEST_APP_TABLE as APP_TABLE } from "../../test-fixtures/test-app-table.ts";
import { completionMembersAt } from "../../sdk/platform/renderer/code-editor-completion.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import {
  createWrenLanguageService,
  type WrenLanguageService,
} from "../../sdk/wren/language/service.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import {
  addTest,
  blankProject,
  parseProject,
  setTestCode,
  terminalProject,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { parseControlRef, wrenchLanguageProvider } from "./language-provider.ts";
import { PaletteSearch, Window } from "../../sdk/gui/toolkit.ts";
import { paletteSearchNeeded, paletteSearchPicked } from "../../sdk/gui/internal/palette-search.ts";
import { symbolSearch } from "../../sdk/wren/language/editor.ts";
import type { Definition } from "../../sdk/wren/language/types.ts";
import { itemAt } from "../../sdk/std/array.ts";

const ROOT = join(import.meta.dir, "../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

async function sample(file: string): Promise<ProjectDoc> {
  const shipped = Bun.file(join(import.meta.dir, "samples", file));
  return parseProject(
    await (
      (await shipped.exists())
        ? shipped
        : Bun.file(join(import.meta.dir, "../../test-fixtures/wrench/legacy-samples", file))
    ).text(),
  );
}

function serviceFor(project: ProjectDoc): WrenLanguageService {
  return createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
  });
}

/** A cell: the unit, the line (found by its text), and the expression whose
 *  last name the position sits on. */
function at(project: ProjectDoc, unit: string, lineText: string, expression: string) {
  const source =
    [...project.forms, ...project.userControls].find((f) => f.id === unit)?.doc.code ??
    requiredFixtureValue(
      project.modules.find((m) => m.id === unit),
      "apps/wrench/language-provider.test.ts requires project.modules.find((m) => m.id === unit)",
    ).code;
  const lines = source.split("\n");
  const line = lines.findIndex((l) => l.includes(lineText)) + 1;
  if (line === 0) throw new Error(`no line "${lineText}" in ${unit}`);
  const text = lines[line - 1];
  const last = requiredFixtureValue(
    expression.split(".").pop(),
    'apps/wrench/language-provider.test.ts requires expression.split(".").pop()',
  );
  const col = text.indexOf(lineText) + lineText.indexOf(last) + 1;
  return { line, col };
}

function cell(
  svc: WrenLanguageService,
  p: ProjectDoc,
  unit: string,
  lineText: string,
  expr: string,
) {
  const pos = at(p, unit, lineText, expr);
  const definition = svc.definition(unit, expr, pos);
  const hover = svc.hover(unit, expr, pos);
  const members = completionMembersAt(svc.completionScope(unit), expr.split("."), pos.line);
  return { definition, hover, members: members?.map((m) => m.name) ?? null, pos };
}

test("terminal projects complete their attached console API", () => {
  const project = terminalProject();
  const svc = serviceFor(project);
  const members = completionMembersAt(svc.completionScope("m_main"), ["Terminal"], 3);
  expect(members?.slice(0, 3).map((m) => m.name)).toEqual(["args", "readLine", "write"]);
});

describe("Address Book: Book (form), Card (form), Contacts (module)", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await fixture("address-book.wrench");
    svc = serviceFor(p);
  });

  test("form → a method in the same file", () => {
    const c = cell(svc, p, "f_book", "    refresh_()", "refresh_");
    expect(c.definition).toEqual({ kind: "source", unit: "f_book", line: 12, col: 3 });
    expect(c.hover?.text).toBe("Book.refresh_() as Null");
    expect(c.hover?.detail).toContain("The list shows every contact's name");
  });

  test("form → a module's static method and the module class", () => {
    const load = cell(svc, p, "f_book", "Contacts.load()", "Contacts.load");
    expect(load.definition).toEqual({ kind: "source", unit: "m_contacts", line: 16, col: 10 });
    expect(load.hover?.text).toBe("static Contacts.load() as Null");
    const cls = cell(svc, p, "f_book", "Contacts.load()", "Contacts");
    expect(cls.definition).toEqual({ kind: "source", unit: "m_contacts", line: 6, col: 7 });
    expect(cls.hover?.text).toBe("class Contacts");
    // `Contacts.` offers the module's statics.
    expect(cls.members).toEqual<unknown>(
      expect.arrayContaining(["load", "all", "add", "removeAt"]),
    );
  });

  test("form → another form, its methods, and the Form it inherits", () => {
    const card = cell(svc, p, "f_book", 'Windows.Card.showDialog({"contact": b', "Windows.Card");
    expect(card.definition).toEqual({ kind: "source", unit: "f_card", line: 4, col: 7 });
    expect(card.members).toEqual<unknown>(
      expect.arrayContaining(["okButtonClick", "showDialog", "close", "text"]),
    );
    const show = cell(
      svc,
      p,
      "f_book",
      'Windows.Card.showDialog({"contact": b',
      "Windows.Card.showDialog",
    );
    expect(show.definition).toMatchObject({
      kind: "declaration",
      className: "Window",
      member: "showDialog",
    });
    expect(show.hover?.help).toEqual({ wrenClass: "Window" });
  });

  test("a control is a member of its form (M2): its designer, typed by its class", () => {
    const names = cell(svc, p, "f_book", "names.items(", "names");
    expect(parseControlRef((names.definition as { ref: string }).ref)).toEqual({
      formId: "f_book",
      controlId: "c_names",
    });
    expect(names.hover?.text).toBe("Book.names: ListView");
    expect(names.members).toEqual<unknown>(
      expect.arrayContaining(["items", "selectedIndex", "selectedItem"]),
    );
    expect(names.members).not.toContain("addItem");
    // The same control through `this`, inside its form.
    const self = svc.resolve("f_book", "this.names", at(p, "f_book", "names.items(", "names"));
    expect(self?.definition).toEqual({ kind: "provider", ref: "control:f_book:c_names" });
    // Another form's control is reached through that form, from anywhere…
    const nameText = svc.resolve("f_book", "Windows.Card.nameText", { line: 3, col: 5 });
    expect(nameText?.definition).toEqual({ kind: "provider", ref: "control:f_card:c_name" });
    expect(
      svc.resolve("m_contacts", "Windows.Card.nameText", { line: 3, col: 5 })?.definition,
    ).toEqual({ kind: "provider", ref: "control:f_card:c_name" });
    const card = cell(svc, p, "f_book", 'Windows.Card.showDialog({"contact": b', "Windows.Card");
    expect(card.members).toEqual<unknown>(expect.arrayContaining(["nameText", "okButton"]));
    expect(card.members).not.toContain("names");
    // …never as a bare name in another form: Book has no nameText.
    expect(svc.resolve("f_book", "nameText", at(p, "f_book", "names.items(", "names"))).toBeNull();
    // A property is typed, so the chain goes on: nameText.text.trim → String.
    const trim = cell(svc, p, "f_card", "nameText.value.trim() ==", "nameText.value.trim");
    expect(trim.definition).toEqual({
      kind: "declaration",
      className: "String",
      member: "trim",
      isStatic: false,
    });
  });

  test("this is the form; its methods and a Form member are found through it", () => {
    const self = cell(svc, p, "f_card", "this.title = arg", "this");
    expect(self.hover?.text).toBe("this as Card");
    expect(self.members).toEqual<unknown>(
      expect.arrayContaining(["formLoad", "close", "title", "showDialog", "controls"]),
    );
    const text = cell(svc, p, "f_card", "this.title = arg", "this.title");
    // The title is the Window's: a Form is a Window.
    expect(text.definition).toMatchObject({
      kind: "declaration",
      className: "Window",
      member: "title",
    });
    const code = requiredFixtureValue(
      p.forms.find((f) => f.id === "f_book"),
      '\n requires p.forms.find((f) => f.id === "f_book")',
    ).doc.code.split("\n");
    const edit = cell(svc, p, "f_book", "{ edit_() }", "edit_");
    expect(edit.definition).toEqual({
      kind: "source",
      unit: "f_book",
      line: code.findIndex((l) => l.startsWith("  edit_() {")) + 1,
      col: 3,
    });
  });

  test("locals and parameters go to their declaration", () => {
    const contact = cell(svc, p, "f_book", "Contacts.add(contact)", "contact");
    expect(contact.definition).toMatchObject({ kind: "source", unit: "f_book", line: 22 });
    expect(contact.hover?.text).toBe("(variable) contact as Any");
    const arg = cell(svc, p, "f_card", "nameText.value = arg", "arg");
    expect(arg.definition).toEqual({ kind: "source", unit: "f_card", line: 8, col: 9 });
    // WindowLoadEvent.arg is any value the opener passed.
    expect(arg.hover?.text).toBe("(variable) arg as Any");
    // The Load handler's parameter is its annotated event.
    const e = cell(svc, p, "f_card", "var arg = e.arg", "e");
    expect(e.hover?.text).toBe("(parameter) e as WindowLoadEvent");
  });

  test("module → its own statics, a static field, the stdlib and the core", () => {
    const sort = cell(svc, p, "m_contacts", "    sort_()", "sort_");
    expect(sort.definition).toMatchObject({ kind: "source", unit: "m_contacts", line: 44 });
    const field = cell(svc, p, "m_contacts", "__all.add(contact)", "__all");
    // Declared on its own line, where Go to Definition lands.
    expect(field.hover?.text).toBe("(field) __all as List(of Map)");
    expect(field.definition).toMatchObject({ kind: "source", unit: "m_contacts", line: 7 });
    const add = cell(svc, p, "m_contacts", "__all.add(contact)", "__all.add");
    expect(add.definition).toEqual({
      kind: "declaration",
      className: "List",
      member: "add",
      isStatic: false,
    });
    expect(add.hover?.help).toEqual({ wrenClass: "List" });
    const read = cell(svc, p, "m_contacts", "Files.readText(path)", "Files.readText");
    expect(read.definition).toEqual({
      kind: "declaration",
      className: "Files",
      member: "readText",
      isStatic: true,
    });
    expect(read.hover?.text).toBe("static Files.readText(path as String) as String");
    // Files.readText returns a String: `Files.readText(path).` completes String's members.
    expect(read.members).toEqual<unknown>(expect.arrayContaining(["trim", "split", "count"]));
    const json = cell(svc, p, "m_contacts", "JSON.parse(Files", "JSON.parse");
    expect(json.definition).toMatchObject({
      kind: "declaration",
      className: "JSON",
      member: "parse",
    });
  });

  test("a chain through a getter: Contacts.all is the List it returns", () => {
    const map = cell(svc, p, "f_book", "Contacts.all.map {", "Contacts.all.map");
    expect(map.definition).toEqual({
      kind: "declaration",
      className: "Sequence",
      member: "map",
      isStatic: false,
    });
    expect(
      completionMembersAt(svc.completionScope("f_book"), ["Contacts", "all"], map.pos.line),
    ).toEqual<unknown>(expect.arrayContaining([expect.objectContaining({ name: "count" })]));
  });

  test("runtime, desktop, core and app classes all have a definition and Help", () => {
    const pos = { line: 3, col: 5 };
    for (const [name, help] of [
      ["Window", { wrenClass: "Window" }],
      ["Button", { wrenClass: "Button" }],
      ["DropSample", { wrenClass: "DropSample" }],
      ["Files", { wrenClass: "Files" }],
      ["Clipboard", { wrenClass: "Clipboard" }],
      ["List", { wrenClass: "List" }],
      ["String", { wrenClass: "String" }],
      ["Fiber", { wrenClass: "Fiber" }],
      ["Calc", { wrenClass: "Calc" }],
    ] as const) {
      expect(svc.definition("f_book", name, pos)).toEqual({ kind: "declaration", className: name });
      expect(svc.hover("f_book", name, pos)?.help).toEqual(help);
      expect(svc.declaration(name)?.source).toContain(`class ${name}`);
    }
    for (const [expr, cls] of [
      ["Dialog.openFile", "Dialog"],
      ["Timers.every", "Timers"],
      ["Date.now", "Date"],
      ["Fiber.new", "Fiber"],
      ["String.fromCodePoint", "String"],
    ] as const)
      expect(svc.definition("f_book", expr, pos)).toMatchObject({
        kind: "declaration",
        className: cls,
      });
    // Button.new() makes a Button: its members follow.
    expect(
      completionMembersAt(svc.completionScope("f_book"), ["Button", "new"], 3)?.map((m) => m.name),
    ).toEqual<unknown>(expect.arrayContaining(["text", "left"]));
  });

  test("a declaration names each member on its own line, and F12 works inside it", () => {
    const decl = requiredFixtureValue(
      svc.declaration("Files"),
      'a declaration names each member on its own line, and F12 works inside it requires svc.declaration("Files")',
    );
    const line = requiredFixtureValue(
      decl.lineOf("read", true),
      'a declaration names each member on its own line, and F12 works inside it requires decl.lineOf("read", true)',
    );
    expect(decl.source.split("\n")[line - 1]).toBe("  static read(path as String) as FileEntry");
    // Inside the declaration, a bare member is the class's own.
    expect(svc.definition(decl.unit, "write", { line, col: 10 })).toMatchObject({
      kind: "declaration",
      className: "Files",
      member: "write",
    });
    const list = requiredFixtureValue(
      svc.declaration("List"),
      'a declaration names each member on its own line, and F12 works inside it requires svc.declaration("List")',
    );
    // Real annotated Wren (T7): the class's parameter and its superclass's.
    expect(list.source).toContain("class List(of T) is Sequence(of T) {");
    const lines = list.source.split("\n");
    const head = lines.findIndex((l) => l.startsWith("class List"));
    const col = lines[head].indexOf("Sequence") + 1;
    expect(svc.definition(list.unit, "Sequence", { line: head + 1, col })).toEqual({
      kind: "declaration",
      className: "Sequence",
    });
  });

  test("things that are not Wren resolve to nothing", () => {
    expect(
      svc.resolve("f_book", "this.nameText", at(p, "f_book", "names.items(", "names")),
    ).toBeNull();
    expect(svc.resolve("f_book", "nothingHere", { line: 3, col: 5 })).toBeNull();
  });

  test("completion: the file's scope has locals, this, the controls and the library", () => {
    const scope = svc.completionScope("f_book");
    const names = new Set(scope.symbols.map((s) => s.name));
    for (const name of ["this", "Windows", "names", "status", "Contacts", "List", "Files", "Calc"])
      expect(names).toContain(name);
    // Completion is per form: Card's controls are not Book's bare words, and
    // a module has no controls at all (they are Windows.<Name>.<control>).
    expect(names).not.toContain("nameText");
    const module = new Set(svc.completionScope("m_contacts").symbols.map((s) => s.name));
    expect(module).not.toContain("names");
    expect(module).not.toContain("nameText");
    // No name is offered as "a handler": a method's name means nothing.
    expect(names).not.toContain("names_KeyDown");
    // The forms first; a class object also answers Class's members.
    expect(
      completionMembersAt(scope, ["Windows"], 3)
        ?.map((m) => m.name)
        .slice(0, 2),
    ).toEqual(["Book", "Card"]);
  });
});

describe("Bill Splitter: fields, closures and handler events", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await sample("bill-splitter.wrench");
    svc = serviceFor(p);
  });

  test("a field is typed by its declaration: _bill as Bill", () => {
    const bill = cell(svc, p, "f_1", "_bill = Bill.new()", "_bill");
    expect(bill.hover?.text).toBe("(field) _bill as Bill");
    expect(bill.members).toEqual<unknown>(
      expect.arrayContaining(["addPerson", "split", "summary", "people"]),
    );
    const add = cell(svc, p, "f_1", "_bill.addPerson(name)", "_bill.addPerson");
    expect(add.definition).toEqual({
      kind: "source",
      unit: "m_1",
      line: at(p, "m_1", "addPerson(name as String)", "addPerson").line,
      col: 3,
    });
    // A getter's declared result types what it gives.
    const people = cell(svc, p, "f_1", "var people = _bill.people", "people");
    expect(people.hover?.text).toBe("(variable) people as List(of String)");
  });

  test("closures see the enclosing names; block parameters are locals", () => {
    const f = cell(svc, p, "f_1", "var f = Fiber.new(fn)", "f");
    expect(f.hover?.text).toBe("(variable) f as Fiber");
    const s = cell(svc, p, "f_1", '|s as Map(of String, Any)| "%(s[', "s");
    expect(s.hover?.text).toBe("(parameter) s as Map(of String, Any)");
    // `_bill` inside a closure body is still the form's field.
    const inside = cell(
      svc,
      p,
      "f_1",
      "if (try_ { _bill.removePerson(index) })",
      "_bill.removePerson",
    );
    expect(inside.definition).toMatchObject({ kind: "source", unit: "m_1" });
  });

  test("a handler's parameter is the class its annotation says: e. completes", () => {
    const e = cell(svc, p, "f_1", "if (e.key ==", "e");
    expect(e.hover?.text).toBe("(parameter) e as KeySample(of Input)");
    expect(e.members).toEqual<unknown>(expect.arrayContaining(["key", "preventDefault", "shift"]));
  });

  test("the provider lists each object's events, what is wired to each, and its type", () => {
    const slots = requiredProperty(
      wrenchLanguageProvider(() => p),
      "handlers",
      "the provider lists each object's events, what is wired to each, and its type requires stable method handlers",
    ).handlers("f_1");
    expect(slots.find((h) => h.own && h.event === "Load")).toMatchObject({
      object: "Window",
      method: "formLoad",
      sample: "WindowLoadEvent",
    });
    expect(slots.find((h) => h.object === "personName" && h.event === "KeyDown")).toMatchObject({
      method: "personNameKeyDown",
      sample: "KeySample(of Input)",
    });
    // An event nothing is wired to has no method.
    expect(slots.find((h) => h.object === "personName" && h.event === "KeyUp")?.method).toBeNull();
  });

  test("a completion scope is cheap enough to rebuild on every keystroke", () => {
    // It runs in an effect per edit. Measured ~5 ms on this sample; a return
    // of the per-query rebuilds (319 ms before they were cached) fails the
    // bound. Wall time is asserted only off CI (the lima runners share a Mac
    // with every local agent; #1192); the rebuilt scopes are checked
    // everywhere.
    const form = p.forms[0];
    const edited = (i: number): ProjectDoc => ({
      ...p,
      forms: [{ ...form, doc: { ...form.doc, code: form.doc.code + " ".repeat(i) } }],
    });
    let current = edited(0);
    const live = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => current),
    });
    const names = (scope: { symbols: readonly { name: string }[] }) =>
      scope.symbols.map((symbol) => symbol.name).sort();
    const first = names(live.completionScope("f_1"));
    expect(first.length).toBeGreaterThan(10);
    const rebuilt: ReturnType<typeof live.completionScope>[] = [];
    const started = performance.now();
    for (let i = 1; i <= 10; i++) {
      current = edited(i);
      rebuilt.push(live.completionScope("f_1"));
    }
    const perEdit = (performance.now() - started) / 10;
    // Whitespace-only edits: every rebuild offers exactly what the first did.
    for (const scope of rebuilt) expect(names(scope)).toEqual(first);
    console.log(`[perf] Bill Splitter completion scope: ${perEdit.toFixed(1)} ms per edit`);
    if (!process.env.CI) expect(perEdit).toBeLessThan(50);
  });

  test("module → the desktop library and the core", () => {
    const abort = cell(svc, p, "m_1", 'Fiber.abort("A person needs a name.")', "Fiber.abort");
    expect(abort.definition).toMatchObject({
      kind: "declaration",
      className: "Fiber",
      member: "abort",
    });
    const money = cell(svc, p, "m_1", "money(sum)", "money");
    expect(money.definition).toMatchObject({
      kind: "source",
      unit: "m_1",
      line: at(p, "m_1", "static money(cents as Num)", "money").line,
    });
  });
});

// ── LSP slice 2 (+3): signature help, document highlight, and the types
// that flow through loops, blocks, subscripts and constructed results. ────

/** The active signature, its active parameter bracketed. */
function signatureAt(
  svc: WrenLanguageService,
  p: ProjectDoc,
  unit: string,
  lineText: string,
  after: string,
): string | null {
  const source =
    p.forms.find((f) => f.id === unit)?.doc.code ??
    requiredFixtureValue(
      p.modules.find((m) => m.id === unit),
      "apps/wrench/language-provider.test.ts requires p.modules.find((m) => m.id === unit)",
    ).code;
  const lines = source.split("\n");
  const line = lines.findIndex((l) => l.includes(lineText)) + 1;
  const col = lines[line - 1].indexOf(lineText) + lineText.indexOf(after) + after.length + 1;
  const help = svc.signatureHelp(unit, { line, col });
  if (!help) return null;
  const sig = help.signatures[help.active];
  const param = itemAt(sig.parameters, help.activeParameter);
  return param
    ? `${sig.label.slice(0, param.start)}[${sig.label.slice(param.start, param.end)}]${sig.label.slice(param.end)}`
    : sig.label;
}

describe("signature help, highlights and inferred chains over the samples", () => {
  let bill: ProjectDoc;
  let clock: ProjectDoc;
  let book: ProjectDoc;
  let beat: ProjectDoc;
  beforeAll(async () => {
    bill = await sample("bill-splitter.wrench");
    clock = await sample("analog-clock.wrench");
    book = await fixture("address-book.wrench");
    beat = await sample("beat-box.wrench");
  });

  test("a user method in another file: its parameters, the argument being typed", () => {
    const svc = serviceFor(bill);
    expect(
      signatureAt(svc, bill, "f_1", '_bill.addItem("Wine", 3200, "shares", [1, 1, 0])', "3200, "),
    ).toBe(
      "Bill.addItem(name as String, cents as Num, [split as String], parts as List(of Num) or Null)",
    );
  });

  test("a bare call inside the class: the form's own method", () => {
    const svc = serviceFor(bill);
    expect(
      signatureAt(svc, bill, "f_1", 'return say_("Pick someone in the list to remove.")', "say_("),
    ).toBe("BillSplitter.say_([text as String])");
  });

  test("a stdlib method: Timers.every with its typed parameters and returned handle", () => {
    const svc = serviceFor(clock);
    expect(signatureAt(svc, clock, "f_1", "Timers.every(1000)", "Timers.every(")).toBe(
      "Timers.every([ms as Num], fn as Fn()) as Timer",
    );
  });

  test("a constructor: hover, the popup and the completion row all name what it makes", () => {
    // A control made at run time, and a user class in the project.
    const beatSvc = serviceFor(beat);
    const made = cell(beatSvc, beat, "f_1", "var pad = Button.new()", "Button.new");
    expect(made.hover?.text).toBe("Button.new() as Button");
    expect(signatureAt(beatSvc, beat, "f_1", "var pad = Button.new()", "Button.new(")).toBe(
      "Button.new() as Button",
    );
    const line = at(beat, "f_1", "var pad = Button.new()", "Button.new").line;
    expect(
      completionMembersAt(beatSvc.completionScope("f_1"), ["Button"], line)?.find(
        (m) => m.name === "new",
      )?.detail,
    ).toBe("new() as Button");
    const billSvc = serviceFor(bill);
    const user = cell(billSvc, bill, "f_1", "_bill = Bill.new()", "Bill.new");
    expect(user.hover?.text).toBe("Bill.new() as Bill");
    expect(signatureAt(billSvc, bill, "f_1", "_bill = Bill.new()", "Bill.new(")).toBe(
      "Bill.new() as Bill",
    );
  });

  test("a method with overloads: the arity the call has is active", () => {
    const svc = serviceFor(clock);
    const pos = at(
      clock,
      "f_1",
      "p.drawLine(cx, cy, x, y, Paint.new().stroke(width).color(color))",
      "stroke(width)",
    );
    const help = svc.signatureHelp("f_1", { line: pos.line, col: pos.col + 7 });
    expect(help?.signatures.length).toBeGreaterThan(1);
    expect(help?.signatures[help.active]?.label).toMatch(/width/);
  });

  test("loop variables, block parameters and declared results are typed", () => {
    const svc = serviceFor(bill);
    const name = cell(svc, bill, "f_1", 'for (name in ["Ada", "Grace", "Linus"])', "name");
    expect(name.hover?.text).toBe("(variable) name as String");
    const i = cell(svc, bill, "f_1", "(0...people.count).map {|i as Num| i == who", "i");
    expect(i.hover?.text).toBe("(parameter) i as Num");
    // fromJson declares its result: `static fromJson(text as String) as Bill`.
    const fromJson = svc.resolve(
      "m_1",
      "Bill.fromJson",
      at(bill, "m_1", "static fromJson(text as String)", "fromJson"),
    );
    expect(fromJson?.type).toEqual({ kind: "class", name: "Bill" });
  });

  test("a form's controls are a List of Widget: a subscript completes Widget's members", () => {
    const svc = serviceFor(book);
    const line = at(book, "f_book", "    refresh_()", "refresh_").line;
    const members = completionMembersAt(svc.completionScope("f_book"), ["controls", "[]"], line);
    expect(members?.map((m) => m.name)).toEqual<unknown>(
      expect.arrayContaining(["visible", "focus", "enabled"]),
    );
    const all = completionMembersAt(svc.completionScope("f_book"), ["controls"], line);
    expect(all?.map((m) => m.name)).toEqual<unknown>(expect.arrayContaining(["count", "add"]));
  });

  test("highlight: a control's uses; a field; a local", () => {
    const svc = serviceFor(book);
    const names = svc.documentHighlights(
      "f_book",
      at(book, "f_book", "var index = names.selectedIndex", "names"),
    );
    const source = requiredFixtureValue(
      book.forms.find((f) => f.id === "f_book"),
      '\n requires book.forms.find((f) => f.id === "f_book")',
    ).doc.code.split("\n");
    const text = names.map((h) => source[h.line - 1].slice(h.col - 1, h.endCol - 1));
    expect(text.every((t) => t === "names")).toBe(true);
    // names.items and two names.selectedIndex.
    expect(names.length).toBe(3);
    const billSvc = serviceFor(bill);
    const field = billSvc.documentHighlights("f_1", at(bill, "f_1", "_bill = Bill.new()", "_bill"));
    expect(field[0]?.kind).toBe("declaration");
    expect(field.filter((h) => h.kind === "write").length).toBeGreaterThan(1);
    expect(field.length).toBeGreaterThan(20);
    const count = svc.documentHighlights(
      "f_book",
      at(book, "f_book", "var count = Contacts.all.count", "count"),
    );
    expect(count.map((h) => h.kind)).toEqual(["declaration", "read", "read"]);
  });

  test("highlight is cheap on a caret move over a real sample", () => {
    const svc = serviceFor(bill);
    const first = at(bill, "f_1", "_bill = Bill.new()", "_bill");
    let started = performance.now();
    svc.documentHighlights("f_1", first);
    const cold = performance.now() - started;
    started = performance.now();
    for (let line = 1; line < 200; line++) svc.documentHighlights("f_1", { line, col: 5 });
    const warm = (performance.now() - started) / 199;
    console.log(
      `[perf] Bill Splitter highlight: cold ${cold.toFixed(1)} ms, per caret move ${warm.toFixed(2)} ms`,
    );
    if (!process.env.CI) expect(warm).toBeLessThan(5);
  });
});

describe("declared verbs (G3.4)", () => {
  test("a verb no Verbs static answers is a warning on class Verbs, or on the startup form", async () => {
    const { unansweredVerbs } = await import("./language-provider.ts");
    const pm = await import("../../sdk/wren/runtime/project-model.ts");
    const verb = (name: string) => ({ name, description: "", args: [], returns: "void" as const });
    let p = pm.setProjectInfo(pm.blankProject(), {
      app: { ...pm.DEFAULT_APP_SPEC, verbs: [verb("newNote"), verb("count")] },
    });
    // No Verbs class anywhere: both are marked on the startup form's class.
    const onForm = unansweredVerbs(p, "f_1");
    expect(onForm.map((d) => d.code)).toEqual(["unanswered-verb", "unanswered-verb"]);
    expect(onForm[0].line).toBe(3);
    p = pm.setModuleCode(
      pm.addModule(p, "m_1").project,
      "m_1",
      "class Verbs {\n  static newNote(args) {}\n}\n",
    );
    expect(unansweredVerbs(p, "f_1")).toEqual([]);
    const onVerbs = unansweredVerbs(p, "m_1");
    expect(onVerbs.map((d) => d.message)).toEqual([
      "The app declares the verb count, but nothing answers it: add `static count(args)` to class Verbs.",
    ]);
    expect([onVerbs[0].line, onVerbs[0].col, onVerbs[0].endCol]).toEqual([1, 7, 12]);
  });
});

describe("a document app's exports (G7.2)", () => {
  test("a format only Exports can answer, and nothing does, is a warning on class Exports", async () => {
    const { unansweredExports } = await import("./language-provider.ts");
    const pm = await import("../../sdk/wren/runtime/project-model.ts");
    const document = {
      form: "f_1",
      label: "Jotter",
      type: "jot",
      icon: "",
      content: "text" as const,
      share: false,
      exports: ["md", "html", "pdf", "csv"],
    };
    let p = pm.setProjectInfo(pm.blankProject(), { app: { ...pm.DEFAULT_APP_SPEC, document } });
    // A text document is its own Markdown and PDF: only html and csv need answers.
    expect(unansweredExports(p, "f_1").map((d) => d.code)).toEqual([
      "unanswered-export",
      "unanswered-export",
    ]);
    p = pm.setModuleCode(
      pm.addModule(p, "m_1").project,
      "m_1",
      'class Exports {\n  static html(value) { "" }\n}\n',
    );
    expect(unansweredExports(p, "f_1")).toEqual([]);
    expect(unansweredExports(p, "m_1").map((d) => d.message)).toEqual([
      "The document exports csv, but nothing answers it: add `static csv(value)` to class Exports, returning the file's text.",
    ]);
  });
});

describe("a project that imports a library (Phone Book → Contacts, F12)", () => {
  // Phone Book imports `@libraries/Contacts.wrench`: the user's library
  // folder, which the bound filesystem places.
  const LIB = "/Home/Library/wrench/Libraries/Contacts.wrench";
  let releaseFolders: () => void = () => {};
  beforeAll(() => {
    releaseFolders = bindVfsFolders();
  });
  afterAll(() => {
    releaseFolders();
  });
  async function withLibrary(code?: (c: string) => string) {
    const { resolveLibraries } = await import("../../sdk/wren/runtime/libraries.ts");
    const { libraryUnitId } = await import("./language-provider.ts");
    let book = await fixture("phone-book.wrench");
    if (code)
      book = {
        ...book,
        forms: book.forms.map((f) => ({ ...f, doc: { ...f.doc, code: code(f.doc.code) } })),
      };
    const libText = await Bun.file(
      join(import.meta.dir, "../../test-fixtures/wrench", "contacts-library.wrench"),
    ).text();
    const resolved = await resolveLibraries(book, "/Home/Documents/Phone Book.wrench", (p) =>
      fixturePromise(() => (p === LIB ? libText : null)),
    );
    const svc = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(
        () => book,
        () => resolved,
      ),
    });
    const moduleId = requiredFixtureValue(
      resolved.libraries.get(LIB),
      "apps/wrench/language-provider.test.ts requires resolved.libraries.get(LIB)",
    ).project.modules[0].id;
    return { book, svc, unit: book.forms[0].id, libUnit: libraryUnitId(LIB, moduleId) };
  }

  test("the library's class hovers, completes and opens in the library", async () => {
    const { book, svc, unit, libUnit } = await withLibrary();
    const place = at(book, unit, "Contacts.add(", "Contacts.add");
    expect(svc.definition(unit, "Contacts.add", place)).toMatchObject({
      kind: "source",
      unit: libUnit,
    });
    expect(
      svc.hover(unit, "Contacts", at(book, unit, "Contacts.add(", "Contacts"))?.detail,
    ).toContain("Declared in Contacts › Contacts");
    const scope = svc.completionScope(unit);
    expect(
      completionMembersAt(scope, ["Contacts"], place.line)?.map((m) => m.name),
    ).toEqual<unknown>(expect.arrayContaining(["all", "add", "matching", "card"]));
    // The shipped pair has no problems at all.
    expect(svc.diagnostics(unit)).toEqual([]);
    expect([...svc.problems().keys()]).toEqual([unit]);
  });

  test("a name the library does not declare is marked on the import", async () => {
    const { svc, unit } = await withLibrary((c) => c.replace("for Contacts", "for Contacts, Card"));
    const marks = svc.diagnostics(unit).filter((d) => d.code === "library-import");
    expect(marks.map((d) => [d.line, d.message])).toEqual([
      [1, "Contacts has no Card: it exports Contacts."],
    ]);
  });
});

describe("a form that places a library's UserControl (F15.5)", () => {
  const LIB = "/Home/Library/Wrench/Controls/Stars.wrench";
  async function withLibrary() {
    const { resolveLibraries, libraryUnitId } = await import("../../sdk/wren/runtime/libraries.ts");
    const { serializeProject } = await import("../../sdk/wren/runtime/project-model.ts");
    const stars = await fixture("star-rating.wrench");
    const lib = { ...stars, forms: [], project: { ...stars.project, startup: "main" } };
    const p: ProjectDoc = {
      ...stars,
      userControls: [],
      forms: stars.forms.map((f) => ({
        ...f,
        doc: { ...f.doc, code: `import "${LIB}" for Rating\n${f.doc.code}` },
      })),
    };
    const resolved = await resolveLibraries(p, "/Home/Documents/Dinner.wrench", (path) =>
      fixturePromise(() => (path === LIB ? serializeProject(lib) : null)),
    );
    const svc = createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(
        () => p,
        () => resolved,
      ),
    });
    return { p, svc, unit: p.forms[0].id, ratingUnit: libraryUnitId(LIB, "u_rating") };
  }

  test("its class, its event class and its members resolve; nothing is marked", async () => {
    const { p, svc, unit, ratingUnit } = await withLibrary();
    expect(svc.diagnostics(unit)).toEqual([]);
    // e is the library's RatingChangedEvent, whose value is its field.
    expect(svc.hover(unit, "e.value", at(p, unit, "%(e.value)", "e.value"))?.detail).toBe(
      "The value it carries.",
    );
    // Go to Definition on the class lands in the library's UserControl.
    const imp = at(p, unit, "for Rating", "Rating");
    expect(svc.definition(unit, "Rating", imp)).toMatchObject({ kind: "source", unit: ratingUnit });
  });
});

describe("a control whose type nothing provides (F15.1)", () => {
  test("is a problem on the form's class line", async () => {
    const { unknownControlTypes } = await import("./language-provider.ts");
    const pm = await import("../../sdk/wren/runtime/project-model.ts");
    const p = pm.blankProject();
    const form = p.forms[0];
    const withGizmo = {
      ...p,
      forms: [
        {
          ...form,
          doc: {
            ...form.doc,
            controls: [
              {
                id: "c_g",
                type: "Gizmo",
                name: "gizmo1",
                x: 0,
                y: 0,
                width: 40,
                height: 40,
                tabIndex: 0,
                props: {},
              },
            ],
          },
        },
      ],
    };
    expect(unknownControlTypes(p, form.id)).toEqual([]);
    const found = unknownControlTypes(withGizmo, form.id);
    expect(found.map((d) => [d.code, d.message])).toEqual([
      [
        "unknown-control-type",
        "gizmo1 is a Gizmo, which no UserControl or imported library of this project provides.",
      ],
    ]);
  });
});

describe("a design row whose text cannot be read", () => {
  test("is a warning on the form's class line, mobile values and state looks too", async () => {
    const { unreadValues } = await import("./language-provider.ts");
    const pm = await import("../../sdk/wren/runtime/project-model.ts");
    const p = pm.blankProject();
    const form = p.forms[0];
    const styled = (font: string, padding: string, colour: string) => ({
      ...p,
      forms: [
        {
          ...form,
          doc: {
            ...form.doc,
            form: { ...form.doc.form, backColor: colour },
            controls: [
              {
                id: "c_t",
                type: "Text",
                name: "title",
                x: 0,
                y: 0,
                width: 40,
                height: 20,
                tabIndex: 0,
                props: { text: "Title", font, foreground: colour },
                mobile: { padding },
                states: { hover: { background: colour } },
              },
            ],
          },
        },
      ],
    });
    expect(unreadValues(p, form.id)).toEqual([]);
    expect(unreadValues(styled("default 16px bold", "4 8", "accent@0.5"), form.id)).toEqual([]);
    const found = unreadValues(styled("default bold 16px", "4,8", "acent"), form.id);
    expect(new Set(found.map((d) => `${d.code} ${d.severity}`))).toEqual(
      new Set(["unread-value warning"]),
    );
    const colour =
      'is "acent", which cannot be read. Write a theme colour ("accent") or a hex ("#336699").';
    expect(found.map((d) => d.message).toSorted()).toEqual(
      [
        `${form.doc.form.name}'s Background ${colour}`,
        `title's Foreground ${colour}`,
        `title's Hover Background ${colour}`,
        'title\'s Font is "default bold 16px", which cannot be read. Write the face, the size, then the styles: "default 14px bold".',
        'title\'s mobile Padding is "4,8", which cannot be read. Write one to four numbers of pixels: "12 14".',
      ].toSorted(),
    );
  });
});

describe("Star Rating: a UserControl (F15.2)", () => {
  test("its code is a unit; its controls are its members; a placed one is its class", async () => {
    const p = await fixture("star-rating.wrench");
    const svc = serviceFor(p);
    expect(svc.diagnostics("u_rating")).toEqual([]);
    expect(svc.diagnostics("f_1")).toEqual([]);
    // Inside the UserControl, its controls are members of its class.
    const score = cell(svc, p, "u_rating", 'score.text = "%(n) / 5"', "score");
    expect(score.hover?.text).toBe("Rating.score: Text");
    expect(score.definition).toEqual({ kind: "provider", ref: "control:u_rating:c_score" });
    // The class it is declared on is the object model's UserControl.
    const base = svc.resolve("u_rating", "UserControl", { line: 7, col: 20 });
    expect(base?.definition).toEqual({ kind: "declaration", className: "UserControl" });
    // On the form, a placed Rating is typed by the UserControl's class.
    const food = svc.resolve("u_rating", "Windows.Form1.food", { line: 1, col: 1 });
    expect(food?.definition).toEqual({ kind: "provider", ref: "control:f_1:c_rating1" });
    expect(food?.type).toEqual({ kind: "class", name: "Rating" });
    // Go to Symbol lists it as a UserControl.
    expect(svc.workspaceSymbols().find((s) => s.name === "Rating")?.kind).toBe("usercontrol");
  });
});

describe("Star Rating: a UserControl's controls are its own (F15 Decision 6)", () => {
  test("a form's send to one is private-member; the UserControl's own code is clean", async () => {
    const p = await fixture("star-rating.wrench");
    const form = p.forms[0];
    const peeking: ProjectDoc = {
      ...p,
      forms: [
        {
          ...form,
          doc: {
            ...form.doc,
            code: form.doc.code.replace(
              'heard.text = "%(which): %(e.value) of 5"',
              'heard.text = "%(which): %(e.value) of 5"\n    food.star1.foreground = null',
            ),
          },
        },
      ],
    };
    const svc = serviceFor(peeking);
    expect(svc.diagnostics("f_1").map((d) => [d.code, d.message])).toEqual([
      [
        "private-member",
        "star1 is Rating's own: only Rating's code reaches it. Expose what a form needs (Rating's Exposed list, or a property in its code).",
      ],
    ]);
    // Its own code, bare and through this, is clean.
    expect(svc.diagnostics("u_rating")).toEqual([]);
    // Completion offers them inside the UserControl only; what it exposes
    // is offered everywhere.
    const outside = completionMembersAt(svc.completionScope("f_1"), ["food"], 9)?.map(
      (m) => m.name,
    );
    expect(outside).toEqual<unknown>(expect.arrayContaining(["value", "color", "visible"]));
    expect(outside).not.toContain("star1");
    const inside = completionMembersAt(svc.completionScope("u_rating"), ["this"], 9)?.map(
      (m) => m.name,
    );
    expect(inside).toEqual<unknown>(expect.arrayContaining(["star1", "score", "value"]));
  });
});

describe("Star Rating: what a UserControl exposes (F15.3)", () => {
  test("its event's e is typed; raise and its forwarded property resolve", async () => {
    const p = await fixture("star-rating.wrench");
    const svc = serviceFor(p);
    // The form's handler: e.source is a Rating, e.value a Num.
    const value = cell(svc, p, "f_1", 'heard.text = "%(which): %(e.value)', "e.value");
    expect(value.hover?.text).toBe("RatingChangedEvent.value: num");
    const source = svc.resolve("f_1", "e.source", at(p, "f_1", "e.source == food", "e.source"));
    expect(source?.type).toEqual({ kind: "class", name: "Rating" });
    // Inside the UserControl, raise is the object model's.
    const raise = cell(svc, p, "u_rating", 'raise("Changed"', "raise");
    expect(raise.definition).toMatchObject({ kind: "declaration", className: "UserControl" });
    // The forwarded colour is a member of Rating, typed by the row it forwards.
    const color = svc.resolve("u_rating", "Windows.Form1.food.color", { line: 1, col: 1 });
    expect(color?.type).toEqual({ kind: "class", name: "Color" });
  });

  test("an unannotated pair is a hint; a forward to a control that is gone, a warning", async () => {
    const { userControlProblems } = await import("./language-provider.ts");
    const p = await fixture("star-rating.wrench");
    const u = p.userControls[0];
    const broken = {
      ...p,
      userControls: [
        {
          ...u,
          doc: {
            ...u.doc,
            form: {
              ...u.doc.form,
              exposed: [
                ...(u.doc.form.exposed ?? []),
                { name: "gone", control: "c_x", prop: "text" },
              ],
            },
            code: u.doc.code.replace(
              "  stars_ {",
              "  mood { _mood }\n  mood=(m) { _mood = m }\n\n  stars_ {",
            ),
          },
        },
      ],
    };
    expect(userControlProblems(p, u.id)).toEqual([]);
    expect(userControlProblems(broken, u.id).map((d) => [d.code, d.severity])).toEqual([
      ["unannotated-property", "info"],
      ["dangling-forward", "warning"],
    ]);
  });
});

describe("Records (F16 § 3): the project's Todo in Todo (Code)", () => {
  let p: ProjectDoc;
  let svc: WrenLanguageService;
  beforeAll(async () => {
    p = await fixture("todo-code.wrench");
    svc = serviceFor(p);
  });

  test("the Record is a class: Todo.new and from complete; a field is a Signal of its type", () => {
    const line = "todos.set(todos.value + [Todo.new(text)])";
    const todo = cell(svc, p, "m_main", line, "Todo");
    expect(todo.hover?.detail).toContain("The Record Todo");
    expect(todo.definition).toEqual({ kind: "declaration", className: "Todo" });
    const members = completionMembersAt(
      svc.completionScope("m_main"),
      ["Todo"],
      at(p, "m_main", line, "Todo").line,
    );
    expect(members?.map((m) => m.name)).toEqual<unknown>(expect.arrayContaining(["new", "from"]));
    const done = cell(svc, p, "m_main", "linkChecked(todo.done)", "todo.done");
    expect(done.hover?.text).toContain("Signal(of Bool)");
    expect(done.members).toEqual<unknown>(expect.arrayContaining(["value", "set", "get"]));
    const text = cell(svc, p, "m_main", "bindText(todo.text)", "todo.text");
    expect(text.hover?.text).toContain("Signal(of String)");
    expect(svc.diagnostics("m_main")).toEqual([]);
  });

  test("data is the Record's plain shape: a key it lacks is an unknown-key", () => {
    const main = p.modules[0];
    const code = main.code.replace(
      "class Main {",
      'class Main {\n  static peek() { System.print(Todo.new("x").data["nmae"]) }',
    );
    const withPeek: ProjectDoc = { ...p, modules: [{ ...main, code }] };
    const service = serviceFor(withPeek);
    const marks = service.diagnostics("m_main");
    expect(marks.map((d) => [d.code, d.message])).toEqual<unknown>([
      ["unknown-key", expect.stringContaining("nmae")],
    ]);
  });
});

async function fixture(file: string): Promise<ProjectDoc> {
  return parseProject(
    await Bun.file(join(import.meta.dir, "../../test-fixtures/wrench", file)).text(),
  );
}

test("a test file is a language unit: it imports testie and sees the project's classes", () => {
  const { project, id } = addTest(blankProject());
  const p = setTestCode(
    project,
    id,
    `import "wren-testie/testie" for Testie, Expect
Testie.test("Form") {|it| it.should("exist") { Expect.value(Form1).toBeDefined() } }
`,
  );
  expect(
    wrenchLanguageProvider(() => p)
      .units()
      .find((u) => u.id === id),
  ).toMatchObject({
    id,
    label: "Test1",
  });
  const codes = serviceFor(p)
    .diagnostics(id)
    .map((d) => d.code);
  expect(codes).not.toContain("not-imported");
  expect(codes).not.toContain("missing-import");
});

test("symbol search is a palette search", async () => {
  const project = await sample("address-book.wrench");
  const svc = serviceFor(project);
  const window = new Window();
  const went: Definition[] = [];
  const search = symbolSearch({
    window,
    symbols: () => svc.workspaceSymbols(),
    unitLabel: (unit) => `<${unit}>`,
    goTo: (definition) => void went.push(definition),
  });
  expect(search).toBeInstanceOf(PaletteSearch);
  expect(search.getPrefix()).toBe("");
  expect(search.getPlaceholder()).toBe("Go to a symbol, or type > for commands");
  // The window's Go to Symbol in Project opens it.
  expect(window.command("code.go-to-symbol")?.isEnabled()).toBe(true);
  // Its rows are the project's symbols, asked for as the search comes into use.
  expect(search.getItems()).toEqual([]);
  paletteSearchNeeded(search);
  const items = search.getItems();
  expect(items.length).toBe(svc.workspaceSymbols().length);
  const book = items.findIndex((item) => item.label === "Book");
  expect(items[book].icon).toBe("window-frame");
  paletteSearchPicked(search, items[book].id);
  expect(went).toEqual([svc.workspaceSymbols()[book].definition]);
});

test("a tray Signal of binding records takes a list of the same records from code", () => {
  // The tray's type text names DocumentLayoutTab; code annotated with the
  // record builds the list it sets. One name is one type either way.
  const project = parseProject(`version: 14
project:
  name: Tabs
windows:
  - id: f_1
    window:
      name: Window1
      text: Window1
      width: 300
      height: 200
    controls: []
    tray:
      - id: t_tabs
        kind: Signal
        name: tabs
        type: List(of DocumentLayoutTab)
        value: "[]"
    commands: []
    code: |
      import "gui/toolkit" for Window

      class Window1 is Window {
        retitle(t as DocumentLayoutTab) as DocumentLayoutTab { {"id": t["id"], "title": "x"} }
        rename() { tabs.set(tabs.value.map {|t as DocumentLayoutTab| retitle(t) }.toList) }
      }
`);
  const found = serviceFor(project)
    .diagnostics("f_1")
    .filter((d) => d.code === "type-mismatch")
    .map((d) => d.message);
  expect(found).toEqual([]);
});
