import { describe, expect, test } from "bun:test";
import { addControl, blankForm, type FormDoc } from "./form-model.ts";
import {
  addMenuItem,
  textWord,
  deleteMenuItems,
  findMenu,
  menuById,
  menuChildren,
  menuTree,
  moveMenuItem,
  namedMenus,
  parseShortcut,
  setMenuProp,
  shortcutsOf,
  stepMenuItem,
  stepTarget,
  strokeShortcut,
  suggestedMenuName,
} from "./menu-model.ts";
import {
  blankProject,
  parseProject,
  projectNames,
  replaceForm,
  serializeProject,
} from "./project-model.ts";

/** File (New, Open, -, Save), View (Status Bar). */
function fileMenu(): FormDoc {
  let doc = blankForm();
  const add = (parent: string | null, text: string, id: string, separator = false) => {
    const at = menuChildren(doc.menus, parent).length;
    doc = addMenuItem(doc, { parent, index: at, text, id, separator }).doc;
  };
  add(null, "&File", "m_file");
  add("m_file", "&New", "m_new");
  add("m_file", "Open…", "m_open");
  add("m_file", "", "m_sep", true);
  add("m_file", "Save As...", "m_save");
  add(null, "View", "m_view");
  add("m_view", "Status Bar", "m_status");
  return doc;
}

const names = (doc: FormDoc) => namedMenus(doc.menus).map((m) => m.name);

describe("naming", () => {
  test("text words, PascalCase", () => {
    expect(textWord("&Save As…")).toBe("SaveAs");
    expect(textWord("status bar")).toBe("StatusBar");
    expect(textWord("1 notes.txt")).toBe("Item1NotesTxt");
    expect(textWord("…")).toBe("");
    expect(suggestedMenuName("Open", "File")).toBe("FileOpen");
    expect(suggestedMenuName("", null)).toBe("Item");
  });

  test("new items are named from their text and parent; separators have none", () => {
    const doc = fileMenu();
    expect(names(doc)).toEqual([
      "File",
      "FileNew",
      "FileOpen",
      "FileSaveAs",
      "View",
      "ViewStatusBar",
    ]);
    expect(menuById(doc, "m_sep")).toMatchObject({ separator: true, name: "", text: "" });
  });

  test("a taken name gets a number — controls, the form and other forms count", () => {
    let doc = addControl(blankForm(), "button", { rect: { x: 0, y: 0 }, id: "c_1" }).doc;
    doc = addMenuItem(doc, { parent: null, index: 0, text: "Button1" }).doc;
    doc = addMenuItem(doc, { parent: null, index: 1, text: "Form1" }).doc;
    doc = addMenuItem(doc, {
      parent: null,
      index: 2,
      text: "Help",
      elsewhere: new Map([["Help", "the module Help"]]),
    }).doc;
    expect(names(doc)).toEqual(["Button12", "Form12", "Help2"]);
  });

  test("a name the program already means something by is skipped", () => {
    const doc = addMenuItem(blankForm(), { parent: null, index: 0, text: "Form" }).doc;
    expect(names(doc)).toEqual(["Form2"]);
  });

  test("renaming validates project-wide", () => {
    const doc = fileMenu();
    expect(() => setMenuProp(doc, "m_new", "name", "FileOpen")).toThrow(/menu item/);
    expect(() => setMenuProp(doc, "m_new", "name", "lower")).toThrow(/capital/);
    expect(() =>
      setMenuProp(doc, "m_new", "name", "Other", {
        elsewhere: new Map([["Other", "a control on Form2"]]),
      }),
    ).toThrow(/Form2/);
    expect(menuById(setMenuProp(doc, "m_new", "name", "NewDoc"), "m_new")?.name).toBe("NewDoc");
  });

  test("the name follows the text until the user renames it", () => {
    let doc = setMenuProp(fileMenu(), "m_open", "text", "Open Recent");
    expect(menuById(doc, "m_open")).toMatchObject({ text: "Open Recent", name: "FileOpenRecent" });
    doc = setMenuProp(doc, "m_open", "name", "Recent");
    doc = setMenuProp(doc, "m_open", "text", "Recent Files");
    expect(menuById(doc, "m_open")?.name).toBe("Recent");
  });

  test("project names include every form's menu items", () => {
    let p = blankProject();
    p = replaceForm(p, "f_1", fileMenu());
    expect(projectNames(p).get("FileSaveAs")).toBe("a menu item on Form1");
    expect(projectNames(p, "f_1").has("FileSaveAs")).toBe(false);
  });
});

describe("tree edits", () => {
  test("untouched items keep their identity", () => {
    const doc = fileMenu();
    const next = setMenuProp(doc, "m_status", "checked", true);
    expect(next.menus.filter((m, i) => m !== doc.menus[i]).map((m) => m.id)).toEqual(["m_status"]);
    expect(menuById(next, "m_status")?.checked).toBe(true);
    // No change, same document.
    expect(setMenuProp(next, "m_status", "checked", true)).toBe(next);
  });

  test("delete takes the submenu with it", () => {
    const doc = deleteMenuItems(fileMenu(), ["m_file"]);
    expect(names(doc)).toEqual(["View", "ViewStatusBar"]);
    expect(findMenu(doc.menus, "m_new")).toBeNull();
  });

  test("move up / down / indent / outdent", () => {
    let doc = fileMenu();
    doc = stepMenuItem(doc, "m_open", "up");
    expect(menuChildren(doc.menus, "m_file").map((m) => m.id)).toEqual([
      "m_open",
      "m_new",
      "m_sep",
      "m_save",
    ]);
    expect(stepTarget(doc, "m_open", "up")).toBeNull();
    // Indent: into the submenu of the item above.
    doc = stepMenuItem(doc, "m_new", "indent");
    expect(findMenu(doc.menus, "m_new")).toMatchObject({ parent: "m_open", index: 0 });
    // Nothing indents under a separator.
    expect(stepTarget(doc, "m_save", "indent")).toBeNull();
    // Outdent: just after its parent.
    doc = stepMenuItem(doc, "m_new", "outdent");
    expect(findMenu(doc.menus, "m_new")).toMatchObject({ parent: "m_file", index: 1 });
    doc = stepMenuItem(doc, "m_view", "up");
    expect(menuTree(doc.menus).map((n) => n.item.id)).toEqual(["m_view", "m_file"]);
    expect(stepTarget(doc, "m_view", "outdent")).toBeNull();
  });

  test("a move never lands inside itself or a separator", () => {
    const doc = fileMenu();
    expect(moveMenuItem(doc, "m_file", "m_new", 0)).toBe(doc);
    expect(moveMenuItem(doc, "m_file", "m_file", 0)).toBe(doc);
    expect(moveMenuItem(doc, "m_new", "m_sep", 0)).toBe(doc);
    expect(moveMenuItem(doc, "m_new", "m_file", 0)).toBe(doc);
    const moved = moveMenuItem(doc, "m_status", "m_file", 99);
    expect(findMenu(moved.menus, "m_status")).toMatchObject({ parent: "m_file", index: 4 });
  });

  test("properties: booleans, shortcut, handler, tag", () => {
    let doc = fileMenu();
    doc = setMenuProp(doc, "m_save", "enabled", false);
    doc = setMenuProp(doc, "m_save", "shortcut", "ctrl+shift+s");
    doc = setMenuProp(doc, "m_save", "handler", "SaveFile");
    doc = setMenuProp(doc, "m_save", "tag", "x");
    expect(menuById(doc, "m_save")).toMatchObject({
      enabled: false,
      shortcut: "Ctrl+Shift+S",
      handler: "SaveFile",
      tag: "x",
    });
    expect(setMenuProp(doc, "m_save", "shortcut", "")).not.toBe(doc);
    expect(() => setMenuProp(doc, "m_save", "shortcut", "S")).toThrow(/Ctrl or Alt/);
    expect(() => setMenuProp(doc, "m_save", "handler", "not a name")).toThrow(/method name/);
    expect(() => setMenuProp(doc, "m_sep", "text", "x")).toThrow(/separator/);
    expect(shortcutsOf(doc.menus).get("Ctrl+Shift+S")?.id).toBe("m_save");
  });
});

describe("shortcuts", () => {
  test("normalized", () => {
    expect(parseShortcut("ctrl+s")).toBe("Ctrl+S");
    expect(parseShortcut("Shift + Ctrl + z")).toBe("Ctrl+Shift+Z");
    expect(parseShortcut("Cmd+O")).toBe("Ctrl+O");
    expect(parseShortcut("f5")).toBe("F5");
    expect(parseShortcut("Alt+Del")).toBe("Alt+Delete");
    expect(parseShortcut("Ctrl+1")).toBe("Ctrl+1");
  });

  test("refused, with a reason", () => {
    expect(() => parseShortcut("Q")).toThrow(/Ctrl or Alt/);
    expect(() => parseShortcut("Shift+Q")).toThrow(/Ctrl or Alt/);
    expect(() => parseShortcut("Ctrl")).toThrow(/no key/);
    expect(() => parseShortcut("Ctrl+A+B")).toThrow(/two keys/);
    expect(() => parseShortcut("Ctrl+Banana")).toThrow(/not a key/);
    expect(() => parseShortcut("F25")).toThrow(/not a key/);
  });

  test("a stroke as a shortcut", () => {
    const stroke = { key: "s", code: "KeyS", ctrl: true, meta: false, alt: false, shift: false };
    expect(strokeShortcut(stroke)).toBe("Ctrl+S");
    expect(strokeShortcut({ ...stroke, ctrl: false, meta: true })).toBe("Ctrl+S");
    // Alt+Shift characters still come from the physical key.
    expect(strokeShortcut({ ...stroke, key: "Í", alt: true, shift: true })).toBe(
      "Ctrl+Alt+Shift+S",
    );
    expect(strokeShortcut({ ...stroke, key: "F5", code: "F5", ctrl: false })).toBe("F5");
    expect(strokeShortcut({ ...stroke, key: "Shift", code: "ShiftLeft" })).toBeNull();
  });
});

describe("file format", () => {
  test("menus round-trip, optional fields only when set", () => {
    let doc = setMenuProp(fileMenu(), "m_status", "checked", true);
    doc = setMenuProp(doc, "m_save", "shortcut", "Ctrl+S");
    const p = replaceForm(blankProject(), "f_1", doc);
    const text = serializeProject(p);
    expect(parseProject(text)).toEqual(p);
    const json = JSON.parse(text);
    expect(json.version).toBe(5);
    // Flat, like the controls: an item names its submenu's owner.
    const menus = json.forms[0].menus as Record<string, unknown>[];
    expect(Object.keys(menus[0]!)).toEqual(["id", "name", "text", "checked", "enabled", "visible"]);
    const byId = new Map(menus.map((m) => [m.id, m]));
    expect(byId.get("m_new")?.parent).toBe("m_file");
    expect(byId.get("m_sep")).toEqual({ id: "m_sep", parent: "m_file", separator: true });
    expect(byId.get("m_save")?.shortcut).toBe("Ctrl+S");
  });

  test("a version-4 project opens with no menus and saves as version 5", () => {
    const v5 = JSON.parse(serializeProject(blankProject()));
    const v4 = { ...v5, version: 4, forms: [{ ...v5.forms[0], menus: undefined }] };
    const p = parseProject(JSON.stringify(v4));
    expect(p.version).toBe(5);
    expect(p.forms[0]!.doc.menus).toEqual([]);
    expect(JSON.parse(serializeProject(p))).toEqual(v5);
  });

  test("a menu name used twice in a project is refused", () => {
    const doc = addControl(fileMenu(), "button", { rect: { x: 0, y: 0 }, id: "c_1" }).doc;
    const json = JSON.parse(serializeProject(replaceForm(blankProject(), "f_1", doc)));
    json.forms[0].menus[1].name = "Button1";
    expect(() => parseProject(JSON.stringify(json))).toThrow(/named "Button1"/);
    json.forms[0].menus[1].name = "bad name";
    expect(() => parseProject(JSON.stringify(json))).toThrow(/not a valid name/);
  });
});

describe("a flat list", () => {
  test("a parent that is gone, a separator or a cycle puts the item at the top", () => {
    const json = JSON.parse(serializeProject(replaceForm(blankProject(), "f_1", fileMenu())));
    const menus = json.forms[0].menus as Record<string, unknown>[];
    const item = (id: string) => menus.find((m) => m.id === id)!;
    item("m_new").parent = "m_gone";
    item("m_open").parent = "m_sep";
    item("m_file").parent = "m_save";
    const doc = parseProject(JSON.stringify(json)).forms[0]!.doc;
    const top = menuTree(doc.menus).map((n) => n.item.id);
    expect(top).toContain("m_new");
    expect(top).toContain("m_open");
    // A cycle (File in Save, Save in File) is broken at its first member.
    expect(menuById(doc, "m_file")?.parent).toBeUndefined();
  });

  test("a move to an empty submenu lands after its owner in the list", () => {
    const doc = moveMenuItem(fileMenu(), "m_status", "m_new", 0);
    expect(findMenu(doc.menus, "m_status")).toMatchObject({ parent: "m_new", index: 0 });
    expect(doc.menus.findIndex((m) => m.id === "m_status")).toBe(
      doc.menus.findIndex((m) => m.id === "m_new") + 1,
    );
  });
});
