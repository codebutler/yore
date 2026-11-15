import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Wrench's rename engine over a real project store: the designer's renames
// (the (Name) row, a command, a module) and a Code tab's F2 go through one
// engine, every reference follows, and ONE undo restores all of it — solo and
// between two peers of a YoreLink session.

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Y } from "../../vendor/yjs/yjs.mjs";
import { APP_TABLE } from "../../shell/app-table.ts";
import { createLinkedSteps, type LinkableHistory } from "../../sdk/lib/history/linked.ts";
import { createHistory } from "../../sdk/lib/history.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { applyCodeEditorEdits } from "../../sdk/platform/renderer/code-editor-contract.ts";
import {
  addTest,
  blankProject,
  parseProject,
  setTestCode,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { bindProjectSync } from "./collab-sync.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";
import { createProjectStore } from "./project-store.ts";
import { createWrenchRefactor, type RefactorEditor } from "./refactor.ts";

const ROOT = join(import.meta.dir, "../..");
let library: WrenLibrary;
let addressBook: ProjectDoc;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
  addressBook = parseProject(
    await Bun.file(
      join(import.meta.dir, "../../test-fixtures/wrench", "address-book.wrench"),
    ).text(),
  );
});

/** A project store with the engine installed, and fake code editors for
 *  `open` units (a text with its own named history, as CodeMirror keeps). */
function workspace(initial: ProjectDoc, open: readonly string[] = []) {
  const project = createProjectStore(initial);
  const service = createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project.project.get()),
  });
  const linked = createLinkedSteps();
  const editors = new Map<string, RefactorEditor & { h: LinkableHistory }>();
  const codeOf = (unit: string) =>
    project.storeOf(unit)?.doc.get().code ??
    requiredFixtureValue(
      project.modules.get().find((m) => m.id === unit),
      "apps/wrench/refactor.test.ts requires project.modules.get().find((m) => m.id === unit)",
    ).code;
  const setCode = (unit: string, code: string) => {
    const store = project.storeOf(unit);
    if (store) store.setCode(code);
    else project.setModuleCode(unit, code);
  };
  for (const unit of open) {
    const h = createHistory<string>({
      snapshot: () => codeOf(unit),
      restore: (s) => {
        setCode(unit, s);
      },
    });
    editors.set(unit, {
      h,
      history: () => h,
      applyEdits(edits, label) {
        h.record(label);
        setCode(unit, applyCodeEditorEdits(codeOf(unit), edits));
      },
    });
  }
  const refactor = createWrenchRefactor({
    project,
    service: () => service,
    linked,
    editorOf: (unit) => editors.get(unit) ?? null,
  });
  project.setRenameEngine(refactor);
  return { project, service, linked, refactor, editors, codeOf };
}

describe("the designer's renames go through the engine", () => {
  test("(Name) on a control: every use follows, its handlers keep their names; one undo restores all", () => {
    const { project, linked, codeOf } = workspace(addressBook);
    const book = requiredFixtureValue(
      project.storeOf("f_book"),
      '(Name) on a control: every use follows, its handlers keep their names; one undo restores all requires project.storeOf("f_book")',
    );
    const before = codeOf("f_book");
    expect(book.renameObject("c_names", "people")).toBeNull();
    expect(
      requiredFixtureValue(
        book.doc.get().controls.find((c) => c.id === "c_names"),
        '(Name) on a control: every use follows, its handlers keep their names; one undo restores all requires book.doc.get().controls.find((c) => c.id === "c_names")',
      ).name,
    ).toBe("people");
    expect(codeOf("f_book")).toContain("people.options = Contacts.all");
    expect(codeOf("f_book")).toContain("namesItemDoubleClick(e as");
    expect(codeOf("f_book")).not.toMatch(/\bnames\b/);
    expect(book.history.timeline().steps.at(-1)?.label).toBe("Rename names → people");

    const undo = linked.wrap(book.history);
    undo.undo();
    expect(
      requiredFixtureValue(
        book.doc.get().controls.find((c) => c.id === "c_names"),
        '(Name) on a control: every use follows, its handlers keep their names; one undo restores all requires book.doc.get().controls.find((c) => c.id === "c_names")',
      ).name,
    ).toBe("names");
    expect(codeOf("f_book")).toBe(before);
    undo.redo();
    expect(codeOf("f_book")).toContain("people.options = Contacts.all");
    // M2's rules still refuse, and nothing changes.
    expect(book.renameObject("c_names", "status")).toBe(
      "There is already a control named status on Book.",
    );
  });

  test("the Properties (Name) row and a command's Name take the same path", () => {
    const { project, codeOf } = workspace(addressBook);
    const card = requiredFixtureValue(
      project.storeOf("f_card"),
      'the Properties (Name) row and a command\'s Name take the same path requires project.storeOf("f_card")',
    );
    card.selection.set(["c_name"]);
    expect(card.editProperty({ key: "name", value: "fullName", phase: "commit" })).toBeNull();
    expect(codeOf("f_card")).toContain('fullName.value = arg["contact"]["name"]');
    expect(codeOf("f_card")).not.toContain("nameText");

    // A command used by code: its uses follow its Name; its handler is a
    // method whose name stays.
    const id = requiredFixtureValue(
      card.addCommand(null, 0),
      "the Properties (Name) row and a command's Name take the same path requires card.addCommand(null, 0)",
    );
    const item = requiredFixtureValue(
      card.doc.get().commands.find((m) => m.id === id),
      "the Properties (Name) row and a command's Name take the same path requires card.doc.get().commands.find((m) => m.id === id)",
    ).name;
    card.setCode(
      codeOf("f_card").replace(
        "cancelButtonClick(e as PressSample(of Button)) { close() }",
        `cancelButtonClick(e as PressSample(of Button)) { close() }\n  picked(e) { ${item}.checked = true }`,
      ),
    );
    expect(card.setCommandProp(id, "handler", "picked")).toBeNull();
    expect(card.setCommandProp(id, "name", "fileOpen")).toBeNull();
    expect(codeOf("f_card")).toContain("picked(e) { fileOpen.checked = true }");
    expect(
      requiredFixtureValue(
        card.doc.get().commands.find((m) => m.id === id),
        "the Properties (Name) row and a command's Name take the same path requires card.doc.get().commands.find((m) => m.id === id)",
      ).handler,
    ).toBe("picked");
  });

  test("a command or popup named in code is refused a reserved toolbar word; nothing changes", () => {
    const { project, codeOf, service } = workspace(addressBook);
    const card = requiredFixtureValue(
      project.storeOf("f_card"),
      'a command or popup named in code is refused a reserved toolbar word; nothing changes requires project.storeOf("f_card")',
    );
    const id = requiredFixtureValue(
      card.addCommand(null, 0),
      "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.addCommand(null, 0)",
    );
    const item = requiredFixtureValue(
      card.doc.get().commands.find((m) => m.id === id),
      "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.doc.get().commands.find((m) => m.id === id)",
    ).name;
    const popup = requiredFixtureValue(
      card.addPopup(),
      "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.addPopup()",
    );
    const menu = requiredFixtureValue(
      card.doc.get().popups.find((p) => p.id === popup),
      "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.doc.get().popups.find((p) => p.id === popup)",
    ).name;
    card.setCode(
      codeOf("f_card").replace(
        "cancelButtonClick(e as PressSample(of Button)) { close() }",
        `cancelButtonClick(e as PressSample(of Button)) { close() }\n  picked(e) { ${item}.checked = true }\n  menuOpen(e) { ${menu}.items() }`,
      ),
    );
    const code = codeOf("f_card");
    const reason = (name: string) =>
      `${name} is a word toolbars and title lists use for rules and gaps.`;
    for (const word of ["space", "separator"]) {
      // The (Name) row / Outline F2 path…
      expect(card.setCommandProp(id, "name", word)).toBe(reason(word));
      expect(card.renamePopup(popup, word)).toBe(reason(word));
      // …and a Code tab's F2 on a use: the plan is refused before any edit.
      const at = code.indexOf(`${item}.checked`);
      const line = code.slice(0, at).split("\n").length;
      const col = at - code.lastIndexOf("\n", at - 1);
      const plan = service.rename("f_card", { line, col }, word);
      expect(plan.ok ? null : plan.error).toBe(reason(word));
      expect(codeOf("f_card")).toBe(code);
      expect(
        requiredFixtureValue(
          card.doc.get().commands.find((m) => m.id === id),
          "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.doc.get().commands.find((m) => m.id === id)",
        ).name,
      ).toBe(item);
      expect(
        requiredFixtureValue(
          card.doc.get().popups.find((p) => p.id === popup),
          "a command or popup named in code is refused a reserved toolbar word; nothing changes requires card.doc.get().popups.find((p) => p.id === popup)",
        ).name,
      ).toBe(menu);
    }
    // A control may still be called `space`: toolbars name commands only.
    expect(card.renameObject("c_name", "space")).toBeNull();
  });

  test("a popup's name goes through the engine: code follows, the popup's items stay", () => {
    const { project, codeOf } = workspace(addressBook);
    const card = requiredFixtureValue(
      project.storeOf("f_card"),
      "a popup's name goes through the engine: code follows, the popup's items stay requires project.storeOf(\"f_card\")",
    );
    const popup = requiredFixtureValue(
      card.addPopup(),
      "a popup's name goes through the engine: code follows, the popup's items stay requires card.addPopup()",
    );
    const name = requiredFixtureValue(
      card.doc.get().popups.find((p) => p.id === popup),
      "a popup's name goes through the engine: code follows, the popup's items stay requires card.doc.get().popups.find((p) => p.id === popup)",
    ).name;
    card.setCode(
      codeOf("f_card").replace(
        "cancelButtonClick(e as PressSample(of Button)) { close() }",
        `cancelButtonClick(e as PressSample(of Button)) { close() }\n  menuOpen(e) { ${name}.items() }`,
      ),
    );
    expect(card.renamePopup(popup, "contextMenu")).toBeNull();
    expect(codeOf("f_card")).toContain("menuOpen(e) { contextMenu.items() }");
    expect(
      requiredFixtureValue(
        card.doc.get().popups.find((p) => p.id === popup),
        "a popup's name goes through the engine: code follows, the popup's items stay requires card.doc.get().popups.find((p) => p.id === popup)",
      ).name,
    ).toBe("contextMenu");
    // The same rules as any object: a taken name is refused.
    expect(card.renamePopup(popup, "okButton")).toBe(
      "There is already a control named okButton on Card.",
    );
  });

  test("renaming a form renames Forms.X everywhere; a module, its uses in the forms", () => {
    const { project, linked, codeOf } = workspace(addressBook);
    const card = requiredFixtureValue(
      project.storeOf("f_card"),
      'renaming a form renames Forms.X everywhere; a module, its uses in the forms requires project.storeOf("f_card")',
    );
    expect(card.renameObject("", "Editor")).toBeNull();
    expect(card.doc.get().form.name).toBe("Editor");
    expect(codeOf("f_card")).toMatch(/^class Editor is Form/m);
    expect(codeOf("f_book")).toContain("Forms.Editor.showDialog");

    expect(project.renameModule("m_contacts", "People")).toBeNull();
    expect(project.modules.get()[0].name).toBe("People");
    expect(codeOf("m_contacts")).toContain("class People {");
    expect(codeOf("f_book")).toContain("People.load()");
    // Nothing had a history of its own, so the step is anchored in the
    // active form's: one undo there puts the module back.
    linked.wrap(project.active.get().history).undo();
    expect(project.modules.get()[0].name).toBe("Contacts");
    expect(codeOf("f_book")).toContain("Contacts.load()");
    expect(codeOf("m_contacts")).toContain("class Contacts {");
  });

  test("a module's rename reaches its uses in a test file; one undo puts them back", () => {
    const { project: withTest, id } = addTest(addressBook);
    const initial = setTestCode(
      withTest,
      id,
      `import "wren-testie/testie" for Testie, Expect
Testie.test("Contacts") {|it, skip|
  it.should("load") { Expect.value(Contacts.load()).toBeDefined() }
}
`,
    );
    const { project, linked } = workspace(initial);
    const testCode = () => project.tests.get()[0].code;
    expect(project.renameModule("m_contacts", "People")).toBeNull();
    expect(testCode()).toContain("People.load()");
    linked.wrap(project.active.get().history).undo();
    expect(testCode()).toContain("Contacts.load()");
  });
});

describe("F2 in a Code tab", () => {
  test("a static used by a form and its module: one step, undone from either file", () => {
    const { refactor, editors, linked, codeOf } = workspace(addressBook, ["f_book"]);
    const book = codeOf("f_book");
    const contacts = codeOf("m_contacts");
    const line = book.split("\n").findIndex((l) => l.includes("Contacts.all.map")) + 1;
    const col = book.split("\n")[line - 1].indexOf("all.map") + 1;
    const plan = refactor.plan("f_book", { line, col }, "everyone");
    expect(plan.ok).toBe(true);
    expect(refactor.apply(plan)).toBeNull();
    expect(codeOf("f_book")).toContain("Contacts.everyone.map");
    expect(codeOf("m_contacts")).toContain("static everyone as List(of Map) {");
    // The open editor holds the step; the closed module follows it.
    const h = requiredFixtureValue(
      editors.get("f_book"),
      'a static used by a form and its module: one step, undone from either file requires editors.get("f_book")',
    ).h;
    expect(h.timeline().steps.at(-1)?.label).toBe("Rename all → everyone");
    linked.wrap(h).undo();
    expect(codeOf("f_book")).toBe(book);
    expect(codeOf("m_contacts")).toBe(contacts);
    linked.wrap(h).redo();
    expect(codeOf("m_contacts")).toContain("static everyone as List(of Map) {");
  });

  test("a renamed handler repoints its Events row", async () => {
    const mines = parseProject(
      await Bun.file(join(import.meta.dir, "samples", "mines.wrench")).text(),
    );
    const unit = requiredFixtureValue(
      mines.forms.find((form) => form.id === "f_window"),
      'a renamed handler repoints its Events row requires mines.forms.find((form) => form.id === "f_window")',
    ).id;
    const { refactor, project, codeOf } = workspace(mines, [unit]);
    const code = codeOf(unit);
    const line = code.split("\n").findIndex((l) => l.includes("newClick(e as Any) {")) + 1;
    expect(refactor.apply(refactor.plan(unit, { line, col: 3 }, "restartClick"))).toBeNull();
    const handlers = requiredFixtureValue(
      project.storeOf(unit),
      "a renamed handler repoints its Events row requires project .storeOf(unit)",
    )
      .doc.get()
      .controls.flatMap((c) => Object.values(c.handlers ?? {}));
    expect(handlers).toContain("restartClick");
    expect(handlers).not.toContain("newClick");
  });
});

describe("two peers (YoreLink)", () => {
  test("a rename reaches the other peer whole, and so does its undo", () => {
    const hostDoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    hostDoc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "net") Y.applyUpdate(peerDoc, u, "net");
    });
    peerDoc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== "net") Y.applyUpdate(hostDoc, u, "net");
    });
    const host = workspace(addressBook);
    const peer = createProjectStore(blankProject("f_peer"));
    bindProjectSync({ ydoc: hostDoc, project: host.project, role: "host" });
    bindProjectSync({ ydoc: peerDoc, project: peer, role: "peer" });
    const peerCode = (unit: string) =>
      peer.storeOf(unit)?.doc.get().code ??
      requiredFixtureValue(
        peer.modules.get().find((m) => m.id === unit),
        "a rename reaches the other peer whole, and so does its undo requires peer.modules.get().find((m) => m.id === unit)",
      ).code;
    expect(peerCode("f_book")).toBe(host.codeOf("f_book"));

    const book = requiredFixtureValue(
      host.project.storeOf("f_book"),
      'a rename reaches the other peer whole, and so does its undo requires host.project.storeOf("f_book")',
    );
    expect(book.renameObject("c_names", "people")).toBeNull();
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          peer.storeOf("f_book"),
          'a rename reaches the other peer whole, and so does its undo requires peer .storeOf("f_book")',
        )
          .doc.get()
          .controls.find((c) => c.id === "c_names"),
        'a rename reaches the other peer whole, and so does its undo requires peer .storeOf("f_book")! .doc.get() .controls.find((c) => c.id === "c_names")',
      ).name,
    ).toBe("people");
    expect(peerCode("f_book")).toContain("people.options");

    host.linked.wrap(book.history).undo();
    expect(
      requiredFixtureValue(
        requiredFixtureValue(
          peer.storeOf("f_book"),
          'a rename reaches the other peer whole, and so does its undo requires peer .storeOf("f_book")',
        )
          .doc.get()
          .controls.find((c) => c.id === "c_names"),
        'a rename reaches the other peer whole, and so does its undo requires peer .storeOf("f_book")! .doc.get() .controls.find((c) => c.id === "c_names")',
      ).name,
    ).toBe("names");
    expect(peerCode("f_book")).toBe(host.codeOf("f_book"));
    expect(peerCode("f_book")).toContain("names.options");
    expect(peer.serialize()).toBe(host.project.serialize());
  });
});

describe("UserControls (F15.2)", () => {
  test("renaming one retypes every placed instance; one undo restores all", async () => {
    const starRating = parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "star-rating.wrench"),
      ).text(),
    );
    const { project, linked, codeOf } = workspace(starRating);
    const rating = requiredFixtureValue(
      project.storeOf("u_rating"),
      'renaming one retypes every placed instance; one undo restores all requires project.storeOf("u_rating")',
    );
    const form = requiredFixtureValue(
      project.storeOf("f_1"),
      'renaming one retypes every placed instance; one undo restores all requires project.storeOf("f_1")',
    );
    expect(rating.renameObject("", "Stars")).toBeNull();
    expect(rating.doc.get().form.name).toBe("Stars");
    expect(codeOf("u_rating")).toMatch(/^class Stars is UserControl/m);
    const types = () => form.doc.get().controls.map((c) => c.type);
    expect(types()).toEqual(["Text", "Stars", "Text", "Stars", "Text"]);
    // Its event classes are named after it: the form's handler follows.
    expect(codeOf("f_1")).toContain("ratingChanged(e as StarsChangedEvent)");
    expect(project.project.get().userControls[0].doc.form.name).toBe("Stars");

    linked.wrap(rating.history).undo();
    expect(rating.doc.get().form.name).toBe("Rating");
    expect(types()).toEqual(["Text", "Rating", "Text", "Rating", "Text"]);
    expect(codeOf("f_1")).toContain("ratingChanged(e as RatingChangedEvent)");
    expect(codeOf("u_rating")).toMatch(/^class Rating is UserControl/m);
  });

  test("add and remove: a design tab, a store, and the instances left as placeholders", async () => {
    const starRating = parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "star-rating.wrench"),
      ).text(),
    );
    const { project } = workspace(starRating);
    const id = project.addUserControl();
    expect(project.userControls.get().map((u) => u.id)).toEqual(["u_rating", id]);
    expect(project.activeTab.get()).toBe(`design:${id}`);
    expect(project.activeForm.get()).toBe(id);
    expect(
      requiredFixtureValue(
        project.storeOf(id),
        "add and remove: a design tab, a store, and the instances left as placeholders requires project.storeOf(id)",
      ).doc.get().form,
    ).toMatchObject({
      name: "UserControl1",
      width: 160,
      height: 40,
      userControl: true,
    });
    // Its own rows: a name and a size, and its lifecycle.
    const keys = requiredFixtureValue(
      project.storeOf(id),
      "add and remove: a design tab, a store, and the instances left as placeholders requires project .storeOf(id)",
    )
      .sections.get()
      .flatMap((s) => s.specs?.map((p) => p.key) ?? []);
    expect(keys).toEqual([
      "name",
      "exposed",
      "height",
      "icon",
      "raises",
      "slots",
      "width",
      "on:Load",
      "on:Unload",
    ]);
    // A surface may be smaller than a form.
    requiredFixtureValue(
      project.storeOf(id),
      "add and remove: a design tab, a store, and the instances left as placeholders requires project.storeOf(id)",
    ).resizeForm(40, 20);
    expect(project.project.get().userControls[1].doc.form).toMatchObject({
      width: 40,
      height: 20,
    });

    expect(project.removeUserControl("u_rating")).toBeNull();
    expect(project.project.get().userControls.map((u) => u.id)).toEqual([id]);
    expect(project.tabs.get().some((t) => t.unit === "u_rating")).toBe(false);
    expect(
      project.project.get().forms[0].doc.controls.filter((c) => c.type === "Rating").length,
    ).toBe(2);
  });

  test("the Toolbox places one at its surface's size, named after it", async () => {
    const starRating = parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "star-rating.wrench"),
      ).text(),
    );
    const { project } = workspace(starRating);
    const form = requiredFixtureValue(
      project.storeOf("f_1"),
      'the Toolbox places one at its surface\'s size, named after it requires project.storeOf("f_1")',
    );
    form.armCreate("Rating");
    form.applyChange({
      type: "create",
      token: "Rating",
      x: 10,
      y: 100,
      width: 0,
      height: 0,
      dragged: false,
    });
    expect(form.doc.get().controls.at(-1)).toMatchObject({
      type: "Rating",
      name: "rating1",
      width: 200,
      height: 40,
    });
    // Its rows are the form's say over it: name, place, size, Tab order.
    const keys = form.sections.get().flatMap((sec) => sec.specs?.map((p) => p.key) ?? []);
    for (const key of ["name", "left", "top", "width", "height", "tabIndex"])
      expect(keys).toContain(key);
  });

  test("an edit to a form keeps the project's control registry", async () => {
    const { projectControls } = await import("../../sdk/wren/runtime/controls/project-controls.ts");
    const starRating = parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "star-rating.wrench"),
      ).text(),
    );
    const { project } = workspace(starRating);
    const before = projectControls(project.project.get());
    requiredFixtureValue(
      project.storeOf("f_1"),
      'an edit to a form keeps the project\'s control registry requires project.storeOf("f_1")',
    ).resizeForm(320, 160);
    expect(project.project.get().forms[0].doc.form.width).toBe(320);
    expect(projectControls(project.project.get())).toBe(before);
    // An edit to the UserControl makes a new one (its image changed).
    requiredFixtureValue(
      project.storeOf("u_rating"),
      'an edit to a form keeps the project\'s control registry requires project.storeOf("u_rating")',
    ).resizeForm(220, 40);
    expect(projectControls(project.project.get())).not.toBe(before);
  });

  test("the surface's Exposed and Raises rows edit its public face, refusing what cannot be", async () => {
    const starRating = parseProject(
      await Bun.file(
        join(import.meta.dir, "../../test-fixtures/wrench", "star-rating.wrench"),
      ).text(),
    );
    const { project } = workspace(starRating);
    const rating = requiredFixtureValue(
      project.storeOf("u_rating"),
      'the surface\'s Exposed and Raises rows edit its public face, refusing what cannot be requires project.storeOf("u_rating")',
    );
    rating.selection.set([]);
    expect(rating.values.get().exposed).toBe("color = score.foreground");
    expect(rating.values.get().raises).toBe("Changed(value: num)");
    expect(
      rating.editProperty({
        key: "exposed",
        value: "color = score.foreground\nlabel = score.text",
        phase: "commit",
      }),
    ).toBeNull();
    expect(rating.doc.get().form.exposed?.at(-1)).toEqual({
      name: "label",
      control: "c_score",
      prop: "text",
    });
    // A placed one gets the row at once.
    const form = requiredFixtureValue(
      project.storeOf("f_1"),
      'the surface\'s Exposed and Raises rows edit its public face, refusing what cannot be requires project.storeOf("f_1")',
    );
    form.selection.set(["c_rating1"]);
    expect(form.sections.get().flatMap((s) => s.specs?.map((p) => p.key) ?? [])).toContain("label");
    for (const [text, why] of [
      ["star1 = score.text", "name of one of its controls"],
      ["x = nothing.text", "no control named nothing"],
      ["x = score.bogus", "no property bogus"],
      ["value = score.text", "its code declares"],
    ] as const)
      expect(rating.editProperty({ key: "exposed", value: text, phase: "commit" })).toContain(why);
    expect(rating.editProperty({ key: "raises", value: "changed", phase: "commit" })).toContain(
      "capital",
    );
    expect(
      rating.editProperty({
        key: "raises",
        value: "Changed(value: num)\nCleared",
        phase: "commit",
      }),
    ).toBeNull();
    expect(rating.doc.get().form.raises?.map((e) => e.name)).toEqual(["Changed", "Cleared"]);
  });
});
