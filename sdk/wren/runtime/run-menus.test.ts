import { describe, expect, test } from "bun:test";
import { blankForm, setCode, type FormDoc } from "./form-model.ts";
import { addMenuItem, menuChildren, setMenuProp } from "./menu-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { buildFormMenus } from "./run-menus.ts";
import { menuRows, type Menu } from "../../gui/internal/menu-tree.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

/** The fixtures write their handlers as `button1_Click`; test-wiring.ts
 *  wires them, as the Events panel would. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

/** File (New, -, Open, Recent ▸ One, Two), View (Status Bar ✓). */
function menus(): FormDoc {
  let doc = blankForm();
  const add = (parent: string | null, text: string, id: string, separator = false) => {
    doc = addMenuItem(doc, {
      parent,
      index: menuChildren(doc.menus, parent).length,
      text,
      id,
      separator,
    }).doc;
  };
  add(null, "File", "m_file");
  add("m_file", "New", "m_new");
  add("m_file", "", "m_sep", true);
  add("m_file", "Open", "m_open");
  add("m_file", "Recent", "m_recent");
  add("m_recent", "One", "m_one");
  add("m_recent", "Two", "m_two");
  add(null, "View", "m_view");
  add("m_view", "Status Bar", "m_status");
  doc = setMenuProp(doc, "m_status", "checked", true);
  doc = setMenuProp(doc, "m_open", "shortcut", "Ctrl+O");
  doc = setMenuProp(doc, "m_one", "handler", "Recent_Click");
  doc = setMenuProp(doc, "m_two", "handler", "Recent_Click");
  doc = setMenuProp(doc, "m_one", "tag", "/Home/one.txt");
  doc = setMenuProp(doc, "m_two", "tag", "/Home/two.txt");
  return doc;
}

const CODE = `import "gui/form" for Form
import "gui/toolkit" for Menu
class Form1 is Form {
  construct new() {
    _log = []
  }
  log { _log }
  fileNew_Click(event) {
    _log.add("new " + (event.source == fileNew).toString)
  }
  fileOpen_Click() {
    _log.add("open")
  }
  Recent_Click(event) {
    _log.add("recent " + event.source.tag)
  }
  viewStatusBar_Click() {
    viewStatusBar.checked = !viewStatusBar.checked
    fileOpen.enabled = viewStatusBar.checked
    fileNew.text = "New (" + viewStatusBar.checked.toString + ")"
  }
  Form_Load() {
    var made = Menu.new("Made")
    made.onClick {|event|
      _log.add("made " + made.text + " on " + this.title)
    }
    fileRecent.add(made)
  }
  Form_MouseUp(e) {
    var popup = Menu.new()
    popup.add(Menu.new("Closure").onClick {|m| _log.add("closure") })
    this.popupMenu(popup, e.x, e.y)
  }
}
`;

describe("a form's menus as Menus", () => {
  test("built as the Menu Editor placed them, each item's properties set", () => {
    const { root, byId, specOf } = buildFormMenus(menus());
    expect(root.items().map((m) => m.getText())).toEqual(["File", "View"]);
    const file = byId.get("m_file")!;
    expect(file.items().map((m) => (m.isSeparator() ? "-" : m.getText()))).toEqual([
      "New",
      "-",
      "Open",
      "Recent",
    ]);
    expect(byId.get("m_open")!.getShortcut()).toBe("Ctrl+O");
    expect(byId.get("m_status")!.isChecked()).toBe(true);
    expect(byId.get("m_one")!.getTag()).toBe("/Home/one.txt");
    expect(specOf.get(byId.get("m_two")!)!.handler).toBe("Recent_Click");
  });
});

describe("run-time dispatch (real VM)", () => {
  async function start() {
    const doc = setCode(menus(), CODE);
    const run = await startTestRun(replaceForm(blankProject(), "f_1", doc));
    const log = async () => {
      await run.vm.interpret("System.print(Forms.Form1.log)", { library: true });
      return run.vm.output().trim().split("\n").at(-1);
    };
    return { run, log };
  }

  test("named handlers get the item's event; e.source serves a shared one", async () => {
    const { run, log } = await start();
    expect(await run.menu("fileNew")).toBe(0);
    expect(await run.menu("fileOpen")).toBe(0);
    expect(await run.menu("fileRecentOne")).toBe(0);
    expect(await run.menu("fileRecentTwo")).toBe(0);
    expect(await log()).toBe("[new true, open, recent /Home/one.txt, recent /Home/two.txt]");
  });

  test("code changes checked/enabled/text; the menu shows it next time it opens", async () => {
    const { run } = await start();
    expect(await run.menu("viewStatusBar")).toBe(0);
    const file = menuRows(run.menuRows()[0]!.items as Menu);
    expect(file[0]!.label).toBe("New (false)");
    expect(file.find((r) => r.label === "Open")!.disabled).toBe(true);
    const view = menuRows(run.menuRows()[1]!.items as Menu);
    expect(view[0]!.current).toBeUndefined();
  });

  test("an item made in code runs its block with `this` the form; popupMenu pops one up", async () => {
    const { run, log } = await start();
    const recent = menuRows(run.menuRows()[0]!.items as Menu).find((r) => r.label === "Recent")!;
    const rows = menuRows(recent.items as Menu);
    expect(rows.map((r) => r.label)).toEqual(["One", "Two", "Made"]);
    expect(await run.menu("Made")).toBe(0);
    expect(await log()).toBe("[made Made on Form1]");
    await run.fire("Form", "MouseUp", { button: "right", x: 40, y: 30 });
    const [, popup, x, y] = run.popups.at(-1)!;
    expect([x, y]).toEqual([40, 30]);
    expect(popup.items().map((m) => m.getText())).toEqual(["Closure"]);
    expect(await run.menu("Closure")).toBe(0);
    expect(await log()).toBe("[made Made on Form1, closure]");
  });
});
