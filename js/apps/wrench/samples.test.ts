// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { parseProject, type ProjectDoc } from "../../wrench-runtime/project-model.ts";
import { startTestRun, type TestRunOptions } from "../../wrench-runtime/test-run.ts";
import type { FormDoc } from "../../wrench-runtime/form-model.ts";

const DIR = new URL("./samples/", import.meta.url);

function loadProject(file: string): ProjectDoc {
  return parseProject(readFileSync(new URL(file, DIR), "utf8"));
}

/** A one-form sample's form (the F4/F5 samples are version-2 files: they
 *  also prove an old file still opens). */
function load(file: string): FormDoc {
  return loadProject(file).forms[0]!.doc;
}

/** Boot a sample the way runtime.ts does, over an in-memory host. */
function run(doc: FormDoc | ProjectDoc, answers: TestRunOptions = {}) {
  const project: ProjectDoc =
    "forms" in doc ? doc : { ...parseProject(""), forms: [{ id: "f_1", doc }] };
  return startTestRun(project, answers);
}

test("every sample parses, and its prelude and code compile", async () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".wrench"));
  expect(files.sort()).toEqual([
    "address-book.wrench",
    "analog-clock.wrench",
    "countdown.wrench",
    "drag-and-drop.wrench",
    "hello.wrench",
    "minesweeper.wrench",
    "print-demo.wrench",
    "reaction-test.wrench",
    "resizable-notes.wrench",
    "stopwatch.wrench",
    "tic-tac-toe.wrench",
    "tip-calculator.wrench",
  ]);
  // The gallery lists exactly the committed samples.
  const { SAMPLES } = await import("./sample-catalog.ts");
  expect(SAMPLES.map((s) => s.file).sort()).toEqual(files.sort());
  for (const file of files) {
    const sample = await run(loadProject(file));
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }
});

describe("Hello", () => {
  test("Label + TextBox + Button; a click greets in the label and a MsgBox", async () => {
    const doc = load("hello.wrench");
    expect(doc.controls.map((c) => c.type)).toEqual(["label", "textbox", "button"]);
    const sample = await run(doc);
    sample.type("NameText", "text", "Ada");
    await sample.fire("HelloButton", "Click");
    expect(sample.get("Greeting", "caption")).toBe("Hello, Ada!");
    expect(sample.messages).toEqual(["Hello, Ada!"]);
    sample.vm.dispose();
  });
});

describe("Tip Calculator", () => {
  test("the total follows the bill and tip, on load, on change and on Calculate", async () => {
    const sample = await run(load("tip-calculator.wrench"));
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $46.00");
    sample.type("BillText", "text", "100");
    await sample.fire("BillText", "Change");
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $115.00");
    sample.type("TipText", "text", "20.5");
    await sample.fire("CalcButton", "Click");
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $120.50");
    sample.type("TipText", "text", "lots");
    await sample.fire("TipText", "Change");
    expect(sample.get("TotalLabel", "caption")).toBe("Enter a bill and a tip.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Stopwatch", () => {
  test("Start arms the Timer, each tick counts a tenth, Reset zeroes", async () => {
    const sample = await run(load("stopwatch.wrench"));
    expect(sample.get("StartButton", "default")).toBe(true);
    expect(sample.get("ResetButton", "cancel")).toBe(true);
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(true);
    expect(sample.get("StartButton", "caption")).toBe("&Stop");
    for (let i = 0; i < 12; i++) await sample.fire("Tick", "Timer");
    expect(sample.get("Display", "caption")).toBe("1.2");
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(false);
    await sample.fire("ResetButton", "Click");
    expect(sample.get("Display", "caption")).toBe("0.0");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Reaction Test", () => {
  test("mouse and key events carry their arguments", async () => {
    const sample = await run(load("reaction-test.wrench"));
    // Reacting before green is too soon.
    await sample.fire("StartButton", "Click");
    expect(sample.get("StartButton", "enabled")).toBe(false);
    await sample.fire("Light", "MouseDown", [1, 0, 12, 34]);
    expect(sample.get("Result", "caption")).toBe("Too soon!");
    // Green, then a click: the handler saw x/y.
    await sample.fire("StartButton", "Click");
    await sample.fire("Delay", "Timer");
    expect(sample.get("Light", "backColor")).toBe("#00ff00");
    await sample.fire("Light", "MouseDown", [1, 0, 12, 34]);
    expect(String(sample.get("Result", "caption"))).toMatch(/^\d+ ms \(click at 12, 34\)$/);
    // Green, then Space (keyCode 32) through Form_KeyDown; other keys do nothing.
    await sample.fire("StartButton", "Click");
    await sample.fire("Delay", "Timer");
    await sample.fire("Form", "KeyDown", [65, 0]);
    expect(sample.get("Light", "backColor")).toBe("#00ff00");
    await sample.fire("Form", "KeyDown", [32, 0]);
    expect(String(sample.get("Result", "caption"))).toMatch(/ms \(Space\)$/);
    expect(sample.get("StartButton", "enabled")).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Countdown", () => {
  test("InputBox sets the count, the Timer counts down, MsgBox answers go again", async () => {
    const sample = await run(load("countdown.wrench"), {
      inputbox: ["2", "abc", null],
      msgbox: ["yes"],
    });
    await sample.fire("StartButton", "Click");
    expect(sample.get("Display", "caption")).toBe("2");
    expect(sample.get("Tick", "enabled")).toBe(true);
    await sample.fire("Tick", "Timer");
    expect(sample.get("Display", "caption")).toBe("1");
    // Time's up → MsgBox (answered Yes) → asks again (answered "abc") → warns.
    await sample.fire("Tick", "Timer");
    expect(sample.get("Tick", "enabled")).toBe(false);
    expect(sample.messages).toEqual([
      "? How many seconds?",
      "Time's up! Again?",
      "? How many seconds?",
      '"abc" is not a number of seconds.',
    ]);
    // Cancel (null) does nothing.
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(false);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Address Book", () => {
  const FILE = "/Home/Documents/Address Book.json";

  test("two forms and a module; Add shows the card modally; contacts persist across runs", async () => {
    const project = loadProject("address-book.wrench");
    // A version-3 file on disk (the "old project opens" fixture), read as 4.
    expect(project.version).toBe(4);
    expect(project.forms.map((f) => f.doc.form.name)).toEqual(["Book", "Card"]);
    expect(project.modules.map((m) => m.name)).toEqual(["Contacts"]);
    const files = new Map<string, string>();
    const first = await run(project, { files });
    expect(first.shown()).toEqual(["Book"]);
    expect(first.get("Status", "caption")).toBe("0 contacts");
    // Add: the card opens modally; the user types and presses OK.
    const add = (name: string, phone: string) => {
      first.modalDo(() => {
        first.type("NameText", "text", name);
        first.type("PhoneText", "text", phone);
      });
      first.modal("OkButton", "Click");
      return first.fire("AddButton", "Click");
    };
    expect(await add("Grace Hopper", "555-0100")).toBe(0);
    expect(await add("Ada Lovelace", "555-0199")).toBe(0);
    expect(first.shown()).toEqual(["Book"]);
    // Sorted by the module; saved to Documents.
    expect(first.get("Names", "list")).toBe("Ada Lovelace\nGrace Hopper");
    expect(first.get("Status", "caption")).toBe("2 contacts");
    expect(JSON.parse(files.get(FILE)!)).toEqual([
      { name: "Ada Lovelace", phone: "555-0199", email: "" },
      { name: "Grace Hopper", phone: "555-0100", email: "" },
    ]);
    // A card with no name is refused, then cancelled: nothing changes.
    first.modal("OkButton", "Click");
    first.modal("CancelButton", "Click");
    await first.fire("AddButton", "Click");
    expect(first.messages).toContain("A contact needs a name.");
    expect(first.get("Status", "caption")).toBe("2 contacts");
    expect(first.vm.errors()).toEqual([]);
    first.vm.dispose();

    // A new run reads the file back; Edit and Delete work on the selection.
    const second = await run(project, { files, msgbox: ["yes"] });
    expect(second.get("Names", "list")).toBe("Ada Lovelace\nGrace Hopper");
    second.type("Names", "listIndex", 1);
    second.modalDo(() => second.type("EmailText", "text", "grace@navy.mil"));
    second.modal("OkButton", "Click");
    await second.fire("EditButton", "Click");
    expect(JSON.parse(files.get(FILE)!)[1]).toEqual({
      name: "Grace Hopper",
      phone: "555-0100",
      email: "grace@navy.mil",
    });
    second.type("Names", "listIndex", 0);
    await second.fire("DeleteButton", "Click");
    expect(second.messages).toContain("Delete Ada Lovelace?");
    expect(second.get("Names", "list")).toBe("Grace Hopper");
    expect(JSON.parse(files.get(FILE)!).map((c: { name: string }) => c.name)).toEqual([
      "Grace Hopper",
    ]);
    expect(second.vm.errors()).toEqual([]);
    second.vm.dispose();
  });
});

describe("Print Demo", () => {
  test("Print Form calls printForm; Print List sends a two-page Printer document", async () => {
    const sample = await run(load("print-demo.wrench"));
    await sample.fire("PrintFormButton", "Click");
    expect(sample.calls).toEqual([["f_1", "printForm", []]]);
    expect(sample.get("Status", "caption")).toBe("Sent the form to the printer.");

    sample.type("NotesText", "text", "Milk\n  Eggs \n\nTea");
    await sample.fire("PrintListButton", "Click");
    expect(sample.printed).toHaveLength(1);
    const [doc] = sample.printed;
    expect(doc!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Shopping List", "3 items", "", "1. Milk", "2. Eggs", "3. Tea"],
      ["Page 2: the list as typed", "Milk", "  Eggs ", "", "Tea"],
    ]);
    expect(doc!.pages[0]![0]!.font).toMatchObject({ fontSize: 28, fontBold: true });
    expect(doc!.pages[1]![0]!.font).toMatchObject({ fontName: "code", fontItalic: true });
    expect(sample.get("Status", "caption")).toBe("Printed 3 items on 2 pages.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Analog Clock", () => {
  test("Paint draws the face, 60 ticks and three hands at the time Now reads", async () => {
    const project = loadProject("analog-clock.wrench");
    expect(project.version).toBe(4);
    const sample = await run(project);
    const painted = await sample.fire("Face", "Paint");
    expect([painted, sample.vm.errors()]).toEqual([0, []]);
    const drawing = sample.drawings.get("Face")!;
    const kinds = drawing.ops.map((op) => op.kind);
    // One circle, 60 ticks, three hands, the hub.
    expect(kinds.filter((k) => k === "line")).toHaveLength(63);
    expect(kinds.filter((k) => k === "circle")).toHaveLength(2);
    // The harness's clock reads 10:08:30; the second hand points straight down.
    expect(sample.get("Digital", "caption")).toBe("10:08:30");
    const second = drawing.ops.filter((op) => op.kind === "line").at(-1)!;
    if (second.kind !== "line") throw new Error("not a line");
    expect(second.color).toBe("#ff0000");
    expect(Math.round(second.to[0])).toBe(120);
    expect(second.to[1]).toBeGreaterThan(200);
    // The Timer asks for a repaint (refresh), which the window turns into Paint.
    expect(await sample.fire("Tick", "Timer")).toBe(0);
    sample.vm.dispose();
  });
});

describe("Tic-Tac-Toe", () => {
  test("the board is a container of Lines and Labels; three in a row wins", async () => {
    const project = loadProject("tic-tac-toe.wrench");
    const board = project.forms[0]!.doc.controls.filter((c) => c.parent === "c_board");
    expect(board.map((c) => c.type).sort()).toEqual([
      ...Array(9).fill("label"),
      ...Array(4).fill("line"),
    ]);
    const sample = await run(project);
    expect(sample.get("Status", "caption")).toBe("X to move");
    for (const cell of [0, 3, 1, 4, 2]) expect(await sample.fire(`Cell${cell}`, "Click")).toBe(0);
    expect(sample.get("Cell0", "caption")).toBe("X");
    expect(sample.get("Cell3", "caption")).toBe("O");
    expect(sample.get("Status", "caption")).toBe("X wins!");
    expect(sample.get("Banner", "borderColor")).toBe("#ff0000");
    // Clicking after the game is over does nothing; New Game clears it.
    await sample.fire("Cell8", "Click");
    expect(sample.get("Cell8", "caption")).toBe("");
    await sample.fire("NewButton", "Click");
    expect(sample.get("Cell0", "caption")).toBe("");
    expect(sample.get("Banner", "borderColor")).toBeNull();
    sample.vm.dispose();
  });
});

describe("Resizable Notes", () => {
  test("a Row and a Column hold their controls; anchors; Form_Resize; the buttons edit", async () => {
    const project = loadProject("resizable-notes.wrench");
    const controls = project.forms[0]!.doc.controls;
    const inside = (id: string) => controls.filter((c) => c.parent === id).map((c) => c.name);
    expect(inside("c_tools")).toEqual(["NewButton", "UpperButton", "LowerButton", "Count"]);
    expect(inside("c_side")).toEqual(["HistoryLabel", "History", "ClearButton"]);
    expect(controls.find((c) => c.name === "Body")!.props.anchor).toBe("top bottom left right");
    const sample = await run(project);
    expect(await sample.fire("Form", "Resize")).toBe(0);
    expect(sample.get("SizeLabel", "caption")).toBe("480 x 320");
    sample.type("Body", "text", "one two  three");
    await sample.fire("Body", "Change");
    expect(sample.get("Count", "caption")).toBe("3 words");
    await sample.fire("UpperButton", "Click");
    expect(sample.get("Body", "text")).toBe("ONE TWO  THREE");
    await sample.fire("LowerButton", "Click");
    expect(sample.get("Body", "text")).toBe("one two  three");
    expect(sample.get("History", "list")).toBe("UPPER\nlower");
    await sample.fire("ClearButton", "Click");
    expect(sample.get("History", "list")).toBe("");
    sample.vm.dispose();
  });

  test("menus: File (shortcuts, Recent made in code), a checked View item, a popup Edit", async () => {
    const files = new Map([["/Home/Documents/Todo.txt", "buy milk"]]);
    const project = loadProject("resizable-notes.wrench");
    const sample = await run(project, { files, inputbox: ["/Home/Documents/Todo.txt"] });
    const rows = () => sample.menuRows();
    const sub = (label: string) =>
      (rows().find((r) => r.label === label)!.items as () => ReturnType<typeof rows>)();
    // Edit is hidden: only File and View are in the title's menu.
    expect(rows().map((r) => r.label)).toEqual(["File", "View"]);
    expect(sub("File").map((r) => (r.separator ? "-" : r.label))).toEqual([
      "New",
      "Open…",
      "Save",
      "-",
      "Recent",
      "-",
      "Exit",
    ]);
    expect(sub("File")[1]!.shortcut).toBe("Ctrl+O");
    expect(sub("File")[4]!.disabled).toBe(true);
    // Open reads the file and adds it to Recent (an item made in code).
    expect(await sample.menu("FileOpen")).toBe(0);
    expect(sample.get("Body", "text")).toBe("buy milk");
    const recent = sub("File").find((r) => r.label === "Recent")!;
    expect((recent.items as () => ReturnType<typeof rows>)().map((r) => r.label)).toEqual([
      "/Home/Documents/Todo.txt",
    ]);
    // Save writes it back.
    sample.type("Body", "text", "buy milk and eggs");
    expect(await sample.menu("FileSave")).toBe(0);
    expect(files.get("/Home/Documents/Todo.txt")).toBe("buy milk and eggs");
    // The checked View item hides the word count.
    expect(sub("View")[0]).toMatchObject({ label: "Word Count", current: true });
    expect(await sample.menu("ViewWordCount")).toBe(0);
    expect(sample.get("Count", "visible")).toBe(false);
    expect(sub("View")[0]!.current).toBeUndefined();
    // Right-click pops up the hidden Edit menu; its two case items share one handler.
    expect(await sample.fire("Form", "MouseUp", [2, 0, 10, 10])).toBe(0);
    expect(sample.popups.at(-1)![1]).toEqual(["mn_upper", "mn_lower", "mn_sep3", "mn_clear"]);
    expect(await sample.menu("EditUpper")).toBe(0);
    expect(sample.get("Body", "text")).toBe("BUY MILK AND EGGS");
    expect(await sample.menu("EditLower")).toBe(0);
    expect(sample.get("Body", "text")).toBe("buy milk and eggs");
    sample.vm.dispose();
  });
});

describe("Minesweeper", () => {
  test("Form_Load makes a 9 × 9 board with Button.new(); the first click is safe", async () => {
    const sample = await run(loadProject("minesweeper.wrench"));
    expect(sample.vm.errors()).toEqual([]);
    const cells = sample.controls("Minesweeper", "cells");
    expect(cells).toHaveLength(81);
    // Laid out 26 px apart, and visible as made.
    expect([sample.get(cells[10]!, "left"), sample.get(cells[10]!, "top")]).toEqual([36, 106]);
    expect(sample.get(cells[80]!, "visible")).toBe(true);
    expect(sample.get("Mines", "caption")).toBe("Mines: 10");
    await sample.fire(cells[40]!, "Click");
    expect(sample.get(cells[40]!, "enabled")).toBe(false);
    expect(sample.get(cells[40]!, "caption")).not.toBe("*");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("right-click (or Shift) flags; a flagged square does not open; a mine ends it", async () => {
    const sample = await run(loadProject("minesweeper.wrench"));
    const cells = sample.controls("Minesweeper", "cells");
    await sample.fire(cells[0]!, "Click");
    const closed = cells.filter((id) => sample.get(id, "enabled") === true);
    // MouseDown(button, shift bits, x, y): the right button.
    await sample.fire(closed[0]!, "MouseDown", [2, 0, 3, 3]);
    expect(sample.get(closed[0]!, "caption")).toBe("F");
    expect(sample.get("Mines", "caption")).toBe("Mines: 9");
    // The Click that follows the flagging press is swallowed.
    await sample.fire(closed[0]!, "Click");
    expect(sample.get(closed[0]!, "enabled")).toBe(true);
    // Shift + left button takes the flag back.
    await sample.fire(closed[0]!, "MouseDown", [1, 1, 3, 3]);
    await sample.fire(closed[0]!, "Click");
    expect(sample.get("Mines", "caption")).toBe("Mines: 10");
    for (const id of closed) {
      if (sample.get(id, "enabled") !== true) continue;
      await sample.fire(id, "Click");
      if (String(sample.get("Status", "caption")).startsWith("Boom")) break;
    }
    expect(sample.get("Status", "caption")).toBe("Boom! Click New Game to try again.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });

  test("the level buttons share levelClick: a bigger board adds squares, a smaller removes them", async () => {
    const project = loadProject("minesweeper.wrench");
    const levels = project.forms[0]!.doc.controls.filter((c) => c.props.group === "levels");
    expect(levels.map((c) => c.handlers)).toEqual([
      { Click: "levelClick" },
      { Click: "levelClick" },
      { Click: "levelClick" },
    ]);
    const sample = await run(project);
    await sample.fire("Expert", "Click");
    expect(sample.controls("Minesweeper", "cells")).toHaveLength(225);
    expect(sample.get("Mines", "caption")).toBe("Mines: 40");
    expect(sample.get("Expert", "fontBold")).toBe(true);
    expect(sample.get("Beginner", "fontBold")).toBe(false);
    await sample.fire("Intermediate", "Click");
    expect(sample.controls("Minesweeper", "cells")).toHaveLength(144);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Drag and Drop", () => {
  test("fruit moves between the lists by its data; DragOver accepts; the note moves; files list", async () => {
    const doc = load("drag-and-drop.wrench");
    expect(doc.form.allowDrop).toBe(true);
    const byName = (name: string) => doc.controls.find((c) => c.name === name)!;
    for (const name of ["Fruit", "Basket", "Sticker"])
      expect(byName(name).props.draggable).toBe(true);
    for (const name of ["Fruit", "Basket", "Files"])
      expect(byName(name).props.allowDrop).toBe(true);
    const sample = await run(doc);
    const ref = (name: string) => ({ control_: byName(name).id });
    const at = (name: string) => (name === "Form" ? { form_: "f_1" } : ref(name));
    const ev = (
      kind: "start" | "over" | "drop" | "end",
      serial: number,
      source: string | null,
      target: string | null,
      extra: Record<string, unknown> = {},
    ) => [
      {
        drag_: kind,
        serial,
        source: source === null ? null : ref(source),
        target: target === null ? null : at(target),
        x: 300,
        y: 250,
        ...extra,
      },
    ];
    // Banana, pressed and dragged into the Basket.
    sample.type("Fruit", "listIndex", 1);
    await sample.fire("Fruit", "DragStart", ev("start", 1, "Fruit", null));
    await sample.fire("Basket", "DragOver", ev("over", 1, "Fruit", "Basket", { state: "enter" }));
    expect(sample.drags.at(-1)).toEqual(["accept", 1, true]);
    expect(sample.get("Basket", "backColor")).toBe("#fff3b0");
    expect(sample.get("Status", "caption")).toBe("Drop Banana in Basket");
    await sample.fire("Basket", "Drop", ev("drop", 1, "Fruit", "Basket"));
    await sample.fire("Fruit", "DragEnd", ev("end", 1, "Fruit", null));
    expect(sample.get("Basket", "backColor")).toBe(null);
    expect(sample.get("Basket", "list")).toBe("Banana");
    expect(sample.get("Fruit", "list")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    expect(sample.get("Status", "caption")).toBe("Moved Banana to Basket");
    // Apple back over its own list, then let go over the form: neither
    // accepts it, so it stays put.
    sample.type("Fruit", "listIndex", 0);
    await sample.fire("Fruit", "DragStart", ev("start", 2, "Fruit", null));
    await sample.fire("Fruit", "DragOver", ev("over", 2, "Fruit", "Fruit", { state: "enter" }));
    expect(sample.drags.at(-1)).toEqual(["accept", 2, false]);
    await sample.fire("Form", "DragOver", ev("over", 2, "Fruit", "Form", { state: "enter" }));
    expect(sample.drags.at(-1)).toEqual(["accept", 2, false]);
    await sample.fire("Form", "Drop", ev("drop", 2, "Fruit", "Form"));
    await sample.fire("Fruit", "DragEnd", ev("end", 2, "Fruit", null));
    expect(sample.get("Fruit", "list")).toBe("Apple\nCherry\nGrape\nMango\nPear");
    // The note: a list does not accept it, the form does.
    await sample.fire("Basket", "DragOver", ev("over", 3, "Sticker", "Basket", { state: "enter" }));
    expect(sample.drags.at(-1)).toEqual(["accept", 3, false]);
    await sample.fire("Form", "DragOver", ev("over", 3, "Sticker", "Form", { state: "enter" }));
    expect(sample.drags.at(-1)).toEqual(["accept", 3, true]);
    expect(await sample.fire("Form", "Drop", ev("drop", 3, "Sticker", "Form"))).toBe(0);
    // Files from Filer: on the form, on the Files list, and on a fruit list.
    const files = (target: string, paths: string[]) =>
      ev("drop", 4, null, target, { x: 1, y: 1, paths });
    await sample.fire("Form", "Drop", files("Form", ["/Home/Documents/a.txt", "/Home/b.png"]));
    expect(sample.get("Files", "list")).toBe("/Home/Documents/a.txt\n/Home/b.png");
    expect(sample.get("Status", "caption")).toBe("2 files dropped");
    await sample.fire("Files", "Drop", files("Files", ["/Home/c.txt"]));
    expect(sample.get("Status", "caption")).toBe("1 file dropped");
    await sample.fire("Basket", "Drop", files("Basket", ["/Home/d.txt"]));
    expect(sample.get("Basket", "list")).toBe("Banana");
    expect(sample.get("Files", "list")).toBe(
      "/Home/Documents/a.txt\n/Home/b.png\n/Home/c.txt\n/Home/d.txt",
    );
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});
