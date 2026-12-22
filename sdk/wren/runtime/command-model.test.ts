import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  parseFormRecord,
  serializeForm,
  type WindowDoc,
} from "./form-model.ts";
import {
  addCommand,
  setCommandBind,
  addPopup,
  commandById,
  commandChildren,
  commandShortcuts,
  commandTree,
  deleteCommands,
  deletePopup,
  findCommand,
  moveCommand,
  renamePopup,
  setCommandProp,
  setPopupItems,
  setToolbar,
  stepCommand,
  stepTarget,
  suggestedCommandName,
  textWord,
} from "./command-model.ts";
import {
  blankProject,
  parseProject,
  projectNames,
  replaceForm,
  serializeProject,
} from "./project-model.ts";
import { writeYaml } from "./project-yaml.ts";
import { readFixtureYaml as readFile, yamlRecord, yamlRecords } from "./testing/yaml-values.ts";

/** One form record's text back into a form (a project's `forms` entry). */
function parseForm(text: string): WindowDoc {
  return parseFormRecord(readFile(text));
}

/** File (New, Open, Save As), View (Status Bar). */
function fileCommands(): WindowDoc {
  let doc = blankForm();
  const add = (parent: string | null, text: string, id: string) => {
    const at = commandChildren(doc.commands, parent).length;
    doc = addCommand(doc, { parent, index: at, text, id }).doc;
  };
  add(null, "&File", "m_file");
  add("m_file", "&New", "m_new");
  add("m_file", "Open…", "m_open");
  add("m_file", "Save As...", "m_save");
  add(null, "View", "m_view");
  add("m_view", "Status Bar", "m_status");
  return doc;
}

/** The same, with a toolbar, a curated title list and a popup that name
 *  commands. */
function withReferences(): WindowDoc {
  let doc = fileCommands();
  doc = setToolbar(doc, {
    entries: ["fileNew", "separator", "fileOpen", "flexible-space", "viewStatusBar"],
    labels: "icons-and-text",
  });
  doc = { ...doc, titleCommands: ["fileSaveAs", "separator", "fileOpen"] };
  doc = addPopup(doc, {
    id: "p_1",
    name: "fileMenu",
    items: ["fileNew", "separator", "fileOpen"],
  }).doc;
  return doc;
}

const names = (doc: WindowDoc) => doc.commands.map((c) => c.name);

describe("naming", () => {
  test("text words, PascalCase", () => {
    expect(textWord("&Save As…")).toBe("SaveAs");
    expect(textWord("status bar")).toBe("StatusBar");
    expect(textWord("1 notes.txt")).toBe("Item1NotesTxt");
    expect(textWord("…")).toBe("");
    expect(suggestedCommandName("Open", "file")).toBe("fileOpen");
    expect(suggestedCommandName("&File", null)).toBe("file");
    expect(suggestedCommandName("", null)).toBe("item");
  });

  test("new commands are named from their text and parent", () => {
    expect(names(fileCommands())).toEqual([
      "file",
      "fileNew",
      "fileOpen",
      "fileSaveAs",
      "view",
      "viewStatusBar",
    ]);
  });

  test("a new command has the defaults a file leaves out", () => {
    expect(commandById(fileCommands(), "m_new")).toEqual({
      id: "m_new",
      parent: "m_file",
      name: "fileNew",
      text: "&New",
      icon: null,
      group: "",
      shortcut: null,
      toggle: false,
      checked: false,
      enabled: true,
      visible: true,
      handler: null,
      tag: "",
    });
  });

  test("a taken name gets a number — controls, commands, popups and code members all count", () => {
    let doc = addControl(blankForm(), "Button", { rect: { x: 0, y: 0 }, id: "c_1" }).doc;
    doc = { ...doc, code: "class Window1 is Window {\n  help() {}\n}\n" };
    doc = addCommand(doc, { parent: null, index: 0, text: "button1" }).doc;
    doc = addCommand(doc, { parent: null, index: 1, text: "Help" }).doc;
    doc = addCommand(doc, { parent: null, index: 2, text: "Help" }).doc;
    expect(names(doc)).toEqual(["button12", "help2", "help3"]);
    doc = addPopup(doc, { name: "ctxMenu" }).doc;
    doc = addCommand(doc, { parent: null, index: 3, text: "ctxMenu" }).doc;
    expect(names(doc).at(-1)).toBe("ctxMenu2");
  });

  test("a name every form already answers, or a toolbar word, is skipped", () => {
    expect(names(addCommand(blankForm(), { parent: null, index: 0, text: "Show" }).doc)).toEqual([
      "show2",
    ]);
    const space = addCommand(blankForm(), { parent: null, index: 0, text: "Space" }).doc;
    expect(names(space)).toEqual(["space2"]);
    expect(() => setCommandProp(space, space.commands[0].id, "name", "separator")).toThrow(
      /rules and gaps/,
    );
  });

  test("renaming validates on the form (names belong to it)", () => {
    const doc = fileCommands();
    expect(() => setCommandProp(doc, "m_new", "name", "fileOpen")).toThrow(/command named/);
    expect(() => setCommandProp(doc, "m_new", "name", "Upper")).toThrow(/lowercase/);
    expect(() => setCommandProp(doc, "m_new", "name", "close")).toThrow(/every form/);
    expect(() => setCommandProp(doc, "m_new", "name", "while")).toThrow(/reserves/);
    expect(commandById(setCommandProp(doc, "m_new", "name", "newDoc"), "m_new")?.name).toBe(
      "newDoc",
    );
  });

  test("names are unique across commands and controls, both ways round", () => {
    let doc = fileCommands();
    doc = addControl(doc, "Button", { rect: { x: 0, y: 0 }, id: "c_1" }).doc;
    // The control cannot be renamed onto a command…
    expect(() => setCommandProp(doc, "m_new", "name", "button1")).toThrow(/control named/);
    // …and a new command skips the control's name.
    doc = addCommand(doc, { parent: null, index: 0, text: "button1" }).doc;
    expect(doc.commands[0].name).toBe("button12");
    // A popup counts too.
    doc = addPopup(doc, { name: "context" }).doc;
    expect(() => setCommandProp(doc, "m_new", "name", "context")).toThrow(/popup named/);
    expect(() => addPopup(doc, { name: "fileNew" })).toThrow(/command named/);
  });

  test("the name follows the text until the user renames it", () => {
    let doc = setCommandProp(fileCommands(), "m_open", "text", "Open Recent");
    expect(commandById(doc, "m_open")).toMatchObject({
      text: "Open Recent",
      name: "fileOpenRecent",
    });
    doc = setCommandProp(doc, "m_open", "name", "recent");
    doc = setCommandProp(doc, "m_open", "text", "Recent Files");
    expect(commandById(doc, "m_open")?.name).toBe("recent");
  });

  test("commands are not project names: they belong to their form", () => {
    let p = blankProject();
    p = replaceForm(p, "f_1", fileCommands());
    expect(projectNames(p).has("fileSaveAs")).toBe(false);
  });
});

describe("tree edits", () => {
  test("untouched commands keep their identity", () => {
    const doc = fileCommands();
    const next = setCommandProp(doc, "m_status", "checked", true);
    expect(next.commands.filter((c, i) => c !== doc.commands[i]).map((c) => c.id)).toEqual([
      "m_status",
    ]);
    expect(commandById(next, "m_status")?.checked).toBe(true);
    // No change, same document.
    expect(setCommandProp(next, "m_status", "checked", true)).toBe(next);
  });

  test("delete takes the submenu with it", () => {
    const doc = deleteCommands(fileCommands(), ["m_file"]);
    expect(names(doc)).toEqual(["view", "viewStatusBar"]);
    expect(findCommand(doc.commands, "m_new")).toBeNull();
    expect(deleteCommands(doc, ["m_gone"])).toBe(doc);
  });

  test("move up / down / indent / outdent", () => {
    let doc = fileCommands();
    doc = stepCommand(doc, "m_open", "up");
    expect(commandChildren(doc.commands, "m_file").map((c) => c.id)).toEqual([
      "m_open",
      "m_new",
      "m_save",
    ]);
    expect(stepTarget(doc, "m_open", "up")).toBeNull();
    // Indent: into the submenu of the command above.
    doc = stepCommand(doc, "m_new", "indent");
    expect(findCommand(doc.commands, "m_new")).toMatchObject({ parent: "m_open", index: 0 });
    // Outdent: just after its parent.
    doc = stepCommand(doc, "m_new", "outdent");
    expect(findCommand(doc.commands, "m_new")).toMatchObject({ parent: "m_file", index: 1 });
    doc = stepCommand(doc, "m_view", "up");
    expect(commandTree(doc.commands).map((n) => n.item.id)).toEqual(["m_view", "m_file"]);
    expect(stepTarget(doc, "m_view", "outdent")).toBeNull();
  });

  test("a move never lands inside itself", () => {
    const doc = fileCommands();
    expect(moveCommand(doc, "m_file", "m_new", 0)).toBe(doc);
    expect(moveCommand(doc, "m_file", "m_file", 0)).toBe(doc);
    expect(moveCommand(doc, "m_new", "m_file", 0)).toBe(doc);
    const moved = moveCommand(doc, "m_status", "m_file", 99);
    expect(findCommand(moved.commands, "m_status")).toMatchObject({ parent: "m_file", index: 3 });
  });

  test("a move to an empty submenu lands after its owner in the list", () => {
    const doc = moveCommand(fileCommands(), "m_status", "m_new", 0);
    expect(findCommand(doc.commands, "m_status")).toMatchObject({ parent: "m_new", index: 0 });
    expect(doc.commands.findIndex((c) => c.id === "m_status")).toBe(
      doc.commands.findIndex((c) => c.id === "m_new") + 1,
    );
  });

  test("properties: icon, group, toggle, switches, shortcut, handler, tag", () => {
    let doc = fileCommands();
    doc = setCommandProp(doc, "m_save", "enabled", false);
    doc = setCommandProp(doc, "m_save", "shortcut", "ctrl+shift+s");
    doc = setCommandProp(doc, "m_save", "handler", "saveRun");
    doc = setCommandProp(doc, "m_save", "tag", "x");
    doc = setCommandProp(doc, "m_save", "icon", " save ");
    doc = setCommandProp(doc, "m_save", "group", "File");
    doc = setCommandProp(doc, "m_save", "toggle", true);
    expect(commandById(doc, "m_save")).toMatchObject({
      enabled: false,
      shortcut: "mod+shift+s",
      handler: "saveRun",
      tag: "x",
      icon: "save",
      group: "File",
      toggle: true,
    });
    expect(setCommandProp(doc, "m_save", "icon", "")).not.toBe(doc);
    expect(commandById(setCommandProp(doc, "m_save", "icon", ""), "m_save")?.icon).toBeNull();
    expect(setCommandProp(doc, "m_save", "shortcut", "")).not.toBe(doc);
    expect(() => setCommandProp(doc, "m_save", "shortcut", "S")).toThrow(/Ctrl or Alt/);
    expect(() => setCommandProp(doc, "m_save", "handler", "not a name")).toThrow(/method name/);
    expect(commandShortcuts(doc.commands).get("mod+shift+s")?.id).toBe("m_save");
    // The row shows the chord as a hint; committing that text keeps it.
    const ctrl = setCommandProp(doc, "m_save", "shortcut", "⌃Tab");
    expect(commandById(ctrl, "m_save")?.shortcut).toBe("ctrl+tab");
    expect(setCommandProp(ctrl, "m_save", "shortcut", "Ctrl+Tab")).toBe(ctrl);
    expect(
      commandById(setCommandProp(ctrl, "m_save", "shortcut", "Ctrl+S"), "m_save")?.shortcut,
    ).toBe("mod+s");
  });
});

describe("toolbar, title list and popups follow the commands", () => {
  test("deleting a command removes its name from the toolbar, title list and popups", () => {
    const doc = deleteCommands(withReferences(), ["m_open"]);
    expect(doc.toolbar).toEqual({
      entries: ["fileNew", "separator", "flexible-space", "viewStatusBar"],
      labels: "icons-and-text",
    });
    expect(doc.titleCommands).toEqual(["fileSaveAs", "separator"]);
    expect(doc.popups[0].items).toEqual(["fileNew", "separator"]);
  });

  test("deleting a submenu removes every name under it", () => {
    const doc = deleteCommands(withReferences(), ["m_file"]);
    expect(doc.toolbar.entries).toEqual(["separator", "flexible-space", "viewStatusBar"]);
    expect(doc.titleCommands).toEqual(["separator"]);
    expect(doc.popups[0].items).toEqual(["separator"]);
  });

  test("a delete that touches no reference keeps the toolbar and popups as they were", () => {
    const before = withReferences();
    const doc = deleteCommands(before, ["m_status"]);
    expect(doc.popups).toBe(before.popups);
    expect(doc.titleCommands).toBe(before.titleCommands);
    expect(doc.toolbar.entries).toEqual(["fileNew", "separator", "fileOpen", "flexible-space"]);
  });

  test("renaming a command updates the toolbar, title list and popups", () => {
    const doc = setCommandProp(withReferences(), "m_open", "name", "openIt");
    expect(doc.toolbar.entries).toEqual([
      "fileNew",
      "separator",
      "openIt",
      "flexible-space",
      "viewStatusBar",
    ]);
    expect(doc.titleCommands).toEqual(["fileSaveAs", "separator", "openIt"]);
    expect(doc.popups[0].items).toEqual(["fileNew", "separator", "openIt"]);
    // A rename through the text also carries the references along.
    const viaText = setCommandProp(withReferences(), "m_open", "text", "Open Recent");
    expect(commandById(viaText, "m_open")?.name).toBe("fileOpenRecent");
    expect(viaText.toolbar.entries).toContain("fileOpenRecent");
    expect(viaText.toolbar.entries).not.toContain("fileOpen");
  });

  test("setToolbar: the default is the default, an equal toolbar is the same document", () => {
    const doc = withReferences();
    expect(setToolbar(doc, { ...doc.toolbar })).toBe(doc);
    const cleared = setToolbar(doc, { entries: [], labels: "icons" });
    expect(cleared.toolbar).toEqual({ entries: [], labels: "icons" });
    expect(setToolbar(blankForm(), { entries: [], labels: "icons" })).toEqual(blankForm());
    expect(() => setToolbar(doc, { entries: [], labels: "text" as "icons" })).toThrow(/labels/);
  });

  test("popups: add, items, rename, delete", () => {
    let doc = fileCommands();
    const added = addPopup(doc);
    doc = added.doc;
    expect(added.popup.name).toBe("popup");
    expect(addPopup(doc).popup.name).toBe("popup2");
    doc = setPopupItems(doc, added.popup.id, ["fileNew", "separator"]);
    expect(doc.popups[0].items).toEqual(["fileNew", "separator"]);
    expect(setPopupItems(doc, added.popup.id, ["fileNew", "separator"])).toBe(doc);
    doc = renamePopup(doc, added.popup.id, "contextMenu");
    expect(doc.popups[0].name).toBe("contextMenu");
    expect(() => renamePopup(doc, added.popup.id, "fileNew")).toThrow(/command named/);
    expect(deletePopup(doc, added.popup.id).popups).toEqual([]);
    expect(deletePopup(doc, "p_gone")).toBe(doc);
  });
});

describe("file format", () => {
  test("commands, toolbar and a popup round-trip; fields only when set", () => {
    let doc = setCommandProp(fileCommands(), "m_status", "checked", true);
    doc = setCommandProp(doc, "m_status", "toggle", true);
    doc = setCommandProp(doc, "m_save", "shortcut", "Ctrl+S");
    doc = setCommandProp(doc, "m_save", "icon", "save");
    doc = setToolbar(doc, { entries: ["fileSaveAs", "separator", "fileOpen"], labels: "icons" });
    doc = addPopup(doc, { id: "p_1", name: "fileMenu", items: ["fileNew", "separator"] }).doc;
    const p = replaceForm(blankProject(), "f_1", doc);
    const text = serializeProject(p);
    expect(parseProject(text)).toEqual(p);
    expect(serializeForm(parseForm(serializeForm(doc)))).toBe(serializeForm(doc));
    const json = readFile(text);
    expect(Object.keys(yamlRecords(json.windows)[0])).toEqual([
      "id",
      "window",
      "controls",
      "commands",
      "toolbar",
      "popups",
      "code",
    ]);
    // Flat, like the controls: a command names its submenu's owner.
    const commands = yamlRecords(yamlRecords(json.windows)[0].commands);
    // The fields only when they differ from a new command's.
    expect(Object.keys(commands[0])).toEqual(["id", "name", "text"]);
    const byId = new Map(commands.map((c) => [c.id, c]));
    expect(byId.get("m_new")?.parent).toBe("m_file");
    expect(
      Object.keys(
        requireFixture(
          byId.get("m_save"),
          'command-model.test.ts:373: expected byId.get("m_save")',
        ),
      ),
    ).toEqual(["id", "parent", "name", "text", "icon", "shortcut"]);
    expect(byId.get("m_status")).toMatchObject({ toggle: true, checked: true });
    // `labels` is left out while it is the default.
    expect(yamlRecords(json.windows)[0].toolbar).toEqual({
      entries: ["fileSaveAs", "separator", "fileOpen"],
    });
    expect(yamlRecords(json.windows)[0].popups).toEqual([
      { id: "p_1", name: "fileMenu", items: ["fileNew", "separator"] },
    ]);
  });

  test("a shortcut is stored as its chord; any other spelling is refused", () => {
    const doc = setCommandProp(fileCommands(), "m_save", "shortcut", "Ctrl+S");
    const text = serializeForm(doc);
    expect(
      requireFixture(
        yamlRecords(readFile(text).commands).find((c) => c.id === "m_save"),
        "Expected saved command",
      ).shortcut,
    ).toBe("mod+s");
    expect(() => parseForm(text.replace("shortcut: mod+s", "shortcut: Ctrl+S"))).toThrow(
      /shortcut: "Ctrl\+S" is not a chord: write mod\+s\./,
    );
    expect(() => parseForm(text.replace("shortcut: mod+s", "shortcut: alt+s"))).toThrow(
      /shortcut: alt\+s can't be a shortcut/,
    );
    // A chord in another order loads in canonical order.
    const shuffled = parseForm(text.replace("shortcut: mod+s", "shortcut: shift+mod+s"));
    expect(commandById(shuffled, "m_save")?.shortcut).toBe("mod+shift+s");
  });

  test("toolbar labels and the title list are written when set", () => {
    const doc = withReferences();
    const form = readFile(serializeForm(doc));
    expect(yamlRecord(form.toolbar).labels).toBe("icons-and-text");
    expect(form.titleCommands).toEqual(["fileSaveAs", "separator", "fileOpen"]);
    expect(parseForm(serializeForm(doc))).toEqual(doc);
  });

  test("a default toolbar, an empty title list and no popups are left out", () => {
    const form = readFile(serializeForm(fileCommands()));
    expect(Object.keys(form)).toEqual(["window", "controls", "commands", "code"]);
    const parsed = parseForm(serializeForm(blankForm()));
    expect(parsed.titleCommands).toEqual([]);
    expect(parsed.toolbar).toEqual({ entries: [], labels: "icons" });
    expect(parsed.popups).toEqual([]);
  });

  test("menus: is rejected, naming commands:", () => {
    const json = readFile(serializeProject(replaceForm(blankProject(), "f_1", fileCommands())));
    yamlRecords(json.windows)[0].menus = [];
    expect(() => parseProject(writeYaml(json))).toThrow(/commands:/);
    expect(() => parseForm(`window: { name: Window1 }\nmenus: []\n`)).toThrow(/commands:/);
  });

  test("a command name used twice on a form is refused", () => {
    const doc = addControl(fileCommands(), "Button", { rect: { x: 0, y: 0 }, id: "c_1" }).doc;
    const json = readFile(serializeProject(replaceForm(blankProject(), "f_1", doc)));
    yamlRecords(yamlRecords(json.windows)[0].commands)[1].name = "button1";
    expect(() => parseProject(writeYaml(json))).toThrow(/named "button1"/);
    yamlRecords(yamlRecords(json.windows)[0].commands)[1].name = "bad name";
    expect(() => parseProject(writeYaml(json))).toThrow(/start with a lowercase letter/);
    yamlRecords(yamlRecords(json.windows)[0].commands)[1].name = "separator";
    expect(() => parseProject(writeYaml(json))).toThrow(/reserve/);
  });

  test("a bad toolbar is refused", () => {
    const json = readFile(serializeProject(replaceForm(blankProject(), "f_1", withReferences())));
    yamlRecord(yamlRecords(json.windows)[0].toolbar).labels = "text";
    expect(() => parseProject(writeYaml(json))).toThrow(/labels/);
    yamlRecords(json.windows)[0].toolbar = { entries: "fileNew" };
    expect(() => parseProject(writeYaml(json))).toThrow(/entries/);
  });
});

describe("a flat list", () => {
  test("a parent that is gone or a cycle puts the command at the top", () => {
    const json = readFile(serializeProject(replaceForm(blankProject(), "f_1", fileCommands())));
    const commands = yamlRecords(yamlRecords(json.windows)[0].commands);
    const item = (id: string) =>
      requireFixture(
        commands.find((c) => c.id === id),
        "command-model.test.ts:454: expected commands.find((c) => c.id === id)",
      );
    item("m_new").parent = "m_gone";
    item("m_file").parent = "m_save";
    const doc = parseProject(writeYaml(json)).forms[0].doc;
    const top = commandTree(doc.commands).map((n) => n.item.id);
    expect(top).toContain("m_new");
    // A cycle (File in Save, Save in File) is broken at its first member.
    expect(commandById(doc, "m_file")?.parent).toBeUndefined();
  });
});

describe("a command's bound rows", () => {
  test("bind, rebind and unbind one row; refuse a row a command cannot bind", () => {
    let doc = addCommand(blankForm(), { parent: null, index: 0, text: "Send", id: "m_send" }).doc;
    doc = setCommandBind(doc, "m_send", "enabled", " ready.value ");
    expect(requireFixture(doc.commands[0], "expected doc.commands[0]").binds).toEqual({
      enabled: { formula: "ready.value" },
    });
    expect(setCommandBind(doc, "m_send", "enabled", "ready.value")).toBe(doc);
    doc = setCommandBind(doc, "m_send", "text", '"Send"');
    doc = setCommandBind(doc, "m_send", "enabled", null);
    expect(requireFixture(doc.commands[0], "expected doc.commands[0]").binds).toEqual({
      text: { formula: '"Send"' },
    });
    doc = setCommandBind(doc, "m_send", "text", "");
    expect(requireFixture(doc.commands[0], "expected doc.commands[0]").binds).toBeUndefined();
    expect(() => setCommandBind(doc, "m_send", "shortcut", "x")).toThrow("binds only");
  });
});
