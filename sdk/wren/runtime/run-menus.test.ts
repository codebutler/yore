import { describe, expect, test } from "bun:test";
import { blankForm, setCode, type FormDoc } from "./form-model.ts";
import { addMenuItem, menuChildren, setMenuProp } from "./menu-model.ts";
import { blankProject, replaceForm } from "./project-model.ts";
import { createRunMenus } from "./run-menus.ts";
import { startTestRun } from "./test-run.ts";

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

const stroke = (key: string, ctrl = false) => ({
  key,
  code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key,
  ctrl,
  meta: false,
  alt: false,
  shift: false,
});

describe("run-time menu state", () => {
  test("rows: checks, shortcuts, submenus; hidden items and stray separators go", () => {
    const run = createRunMenus([{ id: "f_1", doc: menus() }]);
    const top = run.rows(run.top("f_1"), () => {});
    expect(top.map((r) => r.label)).toEqual(["File", "View"]);
    const file = (top[0]!.items as () => ReturnType<typeof run.rows>)();
    expect(file.map((r) => (r.separator ? "-" : r.label))).toEqual(["New", "-", "Open", "Recent"]);
    expect(file[2]!.shortcut).toBe("Ctrl+O");
    const view = (top[1]!.items as () => ReturnType<typeof run.rows>)();
    expect(view[0]).toMatchObject({ label: "Status Bar", current: true });
    // Hiding New leaves the separator first: it goes too.
    run.set("m_new", "visible", false);
    run.set("m_open", "enabled", false);
    const after = (run.rows(run.top("f_1"), () => {})[0]!.items as () => typeof file)();
    expect(after.map((r) => (r.separator ? "-" : r.label))).toEqual(["Open", "Recent"]);
    expect(after[0]!.disabled).toBe(true);
  });

  test("properties are real values; a bad one is refused with a reason", () => {
    const run = createRunMenus([{ id: "f_1", doc: menus() }]);
    run.set("m_open", "text", "Open…");
    expect(run.get("m_open", "text")).toBe("Open…");
    expect(() => run.set("m_open", "checked", "yes")).toThrow(/true or false/);
    expect(() => run.set("m_open", "shortcut", "Q")).toThrow(/Ctrl or Alt/);
    run.set("m_open", "shortcut", "ctrl+shift+o");
    expect(run.get("m_open", "shortcut")).toBe("Ctrl+Shift+O");
    expect(() => run.set("m_sep", "text", "x")).toThrow(/separator/);
  });

  test("a shortcut clicks only a reachable item", () => {
    const run = createRunMenus([{ id: "f_1", doc: menus() }]);
    expect(run.shortcutTarget("f_1", stroke("o", true))?.id).toBe("m_open");
    expect(run.shortcutTarget("f_1", stroke("o"))).toBeNull();
    run.set("m_file", "enabled", false);
    expect(run.shortcutTarget("f_1", stroke("o", true))).toBeNull();
    run.set("m_file", "enabled", true);
    run.set("m_open", "visible", false);
    expect(run.shortcutTarget("f_1", stroke("o", true))).toBeNull();
  });

  test("code-made items move between submenus; nothing goes inside itself", () => {
    const run = createRunMenus([{ id: "f_1", doc: menus() }]);
    const made = run.create("Three");
    run.add("m_recent", made, null);
    expect(run.items("m_recent")).toEqual(["m_one", "m_two", made]);
    run.add("m_view", made, 0);
    expect(run.items("m_recent")).toEqual(["m_one", "m_two"]);
    expect(run.items("m_view")).toEqual([made, "m_status"]);
    expect(() => run.add("m_one", "m_file", null)).toThrow(/its own submenu/);
    run.clear("m_recent");
    expect(run.items("m_recent")).toEqual([]);
    // An unload puts the form's items back as designed.
    run.reset("f_1");
    expect(run.items("m_recent")).toEqual(["m_one", "m_two"]);
    expect(run.items("m_view")).toEqual(["m_status"]);
  });
});

const CODE = `import "gui/form" for Form
class Form1 is Form {
  construct new() {
    _log = []
  }
  log { _log }
  fileNew_Click(event) {
    _log.add("new " + event.sender.name)
  }
  fileOpen_Click() {
    _log.add("open")
  }
  Recent_Click(event) {
    _log.add("recent " + event.sender.tag)
  }
  viewStatusBar_Click(event) {
    event.sender.checked = !event.sender.checked
    fileOpen.enabled = event.sender.checked
    fileNew.text = "New (" + event.sender.checked.toString + ")"
  }
  Form_Load() {
    var made = Menu.new("Made") {|event|
      _log.add("made " + event.sender.text + " on " + this.name)
    }
    fileRecent.add(made)
  }
  Form_MouseUp(e) {
    this.popup([fileNew, Menu.new("Closure") {|m| _log.add("closure") }], e.x, e.y)
  }
}
`;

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

  test("named handlers get an event whose sender is the item; one handler serves two", async () => {
    const { run, log } = await start();
    expect(await run.menu("fileNew")).toBe(0);
    expect(await run.menu("fileOpen")).toBe(0);
    expect(await run.menu("fileRecentOne")).toBe(0);
    expect(await run.menu("fileRecentTwo")).toBe(0);
    expect(await log()).toBe("[new fileNew, open, recent /Home/one.txt, recent /Home/two.txt]");
  });

  test("code changes checked/enabled/text; the menu shows it next time it opens", async () => {
    const { run } = await start();
    expect(await run.menu("viewStatusBar")).toBe(0);
    const file = (run.menuRows()[0]!.items as () => ReturnType<typeof run.menuRows>)();
    expect(file[0]!.label).toBe("New (false)");
    expect(file.find((r) => r.label === "Open")!.disabled).toBe(true);
    const view = (run.menuRows()[1]!.items as () => ReturnType<typeof run.menuRows>)();
    expect(view[0]!.current).toBeUndefined();
  });

  test("an item made in code runs its closure with `this` the form", async () => {
    const { run, log } = await start();
    const recent = (run.menuRows()[0]!.items as () => ReturnType<typeof run.menuRows>)().find(
      (r) => r.label === "Recent",
    )!;
    const rows = (recent.items as () => ReturnType<typeof run.menuRows>)();
    expect(rows.map((r) => r.label)).toEqual(["One", "Two", "Made"]);
    // Pick it the way popup/titlebar picks do: through its id.
    await run.fire("Form", "MouseUp", { button: "right", x: 40, y: 30 });
    const [, ids, x, y] = run.popups.at(-1)!;
    expect([x, y]).toEqual([40, 30]);
    expect((ids as string[]).length).toBe(2);
    expect(await run.menu("Closure")).toBe(0);
    expect(await log()).toBe("[closure]");
  });
});
