// A Wren library class is a component-tray kind by its own #tray
// attributes (sdk/wren/gen/tray-kinds.ts): what they say becomes a kind,
// and what they cannot say is a problem naming the class.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STDLIB_MODULE_FILES } from "../stdlib-files.ts";
import { WREN_ITEM_SOURCES, WREN_TRAY_KINDS } from "../generated/tray/index.ts";
import { wrenTrayDeclarations } from "./tray-kinds.ts";

const REPO = join(import.meta.dir, "..", "..", "..");

/** A cell under another name, in a module of its own: Signal's declarations. */
const CELL_SOURCE = `#tray(
  label = "Cell",
  icon = "cellular-signal-3",
  description = "A fixture cell.",
  make = "tray_"
)
#trayRow(key = "type", label = "Type", role = "type", description = "What it holds.")
#trayRow(key = "value", label = "Value", role = "expression", description = "Where it starts.")
#trayEvent(name = "Changed", sample = "String", description = "It changed.")
#trayDispose = "halt"
#connect
#items = "rows"
class Cell {
  construct new(v) { _v = v }
  static tray_(rows) { Cell.new(rows["value"]) }
  value { _v }
  rows { [_v] }
  halt() { _v = null }
}
`;

const declare = (source: string) =>
  wrenTrayDeclarations([{ module: "fixture/cell", file: "fixture/cell.wren", source }]);

describe("a library class's #tray attributes", () => {
  test("a class under another name is a kind, with its rows, events and members", () => {
    const { kinds, itemSources, problems } = declare(CELL_SOURCE);
    expect(problems).toEqual([]);
    expect(kinds).toEqual([
      {
        kind: "Cell",
        label: "Cell",
        icon: "cellular-signal-3",
        description: "A fixture cell.",
        module: "fixture/cell",
        className: "Cell",
        rows: [
          { key: "type", label: "Type", kind: "text", description: "What it holds.", role: "type" },
          {
            key: "value",
            label: "Value",
            kind: "text",
            description: "Where it starts.",
            role: "expression",
          },
        ],
        events: [{ name: "Changed", params: ["e"], description: "It changed.", sample: "String" }],
        make: "tray_",
        dispose: "halt",
        connect: "self",
        items: "rows",
      },
    ]);
    expect(itemSources).toEqual([{ module: "fixture/cell", className: "Cell", member: "rows" }]);
  });

  test("the generated catalog is what the library modules declare", () => {
    const decl = wrenTrayDeclarations(
      Object.entries(STDLIB_MODULE_FILES).map(([module, file]) => ({
        module,
        file,
        source: readFileSync(join(REPO, file), "utf8"),
      })),
    );
    expect(decl.problems).toEqual([]);
    expect(decl.kinds).toEqual(WREN_TRAY_KINDS);
    expect(decl.itemSources).toEqual(WREN_ITEM_SOURCES);
    expect(WREN_TRAY_KINDS.map((k) => k.kind)).toEqual(["Signal", "Computed", "Store", "Share"]);
  });

  test("what it cannot read fails loudly, naming the class", () => {
    const problems = (source: string) => declare(source).problems;
    const cls = (attrs: string, body = "") =>
      `${attrs}\nclass Cell {\n  static tray_(rows) { null }\n  halt() {}\n  value { 1 }\n${body}}\n`;
    const head = '#tray(label = "C", icon = "x", description = "d", make = "tray_")';
    expect(problems(cls('#tray(label = "C", icon = "x", description = "d")'))).toEqual([
      "fixture/cell.wren: class Cell: #tray needs make.",
    ]);
    expect(problems(cls(`${head.replace(")", ', colour = "red")')}`))).toEqual([
      'fixture/cell.wren: class Cell: #tray has no key "colour" (it takes label, icon, description, make).',
    ]);
    expect(
      problems(cls(`${head}\n#trayRow(key = "a", label = "A", description = "d", role = "sum")`)),
    ).toEqual([
      'fixture/cell.wren: class Cell: #trayRow a\'s role "sum" is not one of type, expression, formula, record, component, invite, title.',
    ]);
    expect(
      problems(cls(`${head}\n#trayRow(key = "a", label = "A", description = "d", kind = "font")`)),
    ).toEqual([
      'fixture/cell.wren: class Cell: #trayRow a\'s kind "font" is not one of text, multiline, path, boolean, number, list, readonly.',
    ]);
    expect(problems(cls(`${head}\n#trayDispose = "gone"`))).toEqual([
      'fixture/cell.wren: class Cell: #trayDispose "gone" is not a method of the class taking nothing (gone()).',
    ]);
    expect(problems(cls(`${head}\n#trayHistory = "halt"`))).toEqual([
      'fixture/cell.wren: class Cell: #trayHistory "halt" is not a getter of the class.',
    ]);
    expect(problems(cls(`${head}\n#trayColour = "red"`))).toEqual([
      "fixture/cell.wren: class Cell: #trayColour is not a tray declaration.",
    ]);
    expect(problems(cls('#trayDispose = "halt"'))).toEqual([
      "fixture/cell.wren: class Cell: #trayDispose needs #tray on the class.",
    ]);
    expect(problems(cls(head.replace('make = "tray_"', 'make = "build"')))).toEqual([
      'fixture/cell.wren: class Cell: #tray\'s make "build" is not a static method of the class taking the rows map.',
    ]);
    expect(problems(cls(`${head}\n#connect(value, missing)`))).toEqual([
      'fixture/cell.wren: class Cell: #connect "missing" is not a getter of the class.',
    ]);
    // An editor is a group: its id, and the prop it keeps its value in.
    expect(problems(cls(`${head}\n#trayEditor = "record-data"`))).toEqual([
      "fixture/cell.wren: class Cell: #trayEditor is a group: #trayEditor(id = …, data = …).",
    ]);
    expect(
      problems(
        cls(
          `${head}\n#trayRow(key = "rows", label = "Rows", description = "d")\n#trayEditor(id = "record-data", data = "rows")`,
        ),
      ),
    ).toEqual([
      "fixture/cell.wren: class Cell: #trayEditor's data \"rows\" is a row's key: the editor's value is a prop of its own.",
    ]);
    expect(
      problems(cls(`${head}\n#trayEditor(id = "record-data", data = "Initial Rows")`)),
    ).toEqual([
      'fixture/cell.wren: class Cell: #trayEditor\'s data "Initial Rows" is not a prop name (lowercase, letters and digits).',
    ]);
    expect(problems(cls('#items = "nope"'))).toEqual([
      'fixture/cell.wren: class Cell: #items "nope" is not a getter of the class.',
    ]);
  });
});
