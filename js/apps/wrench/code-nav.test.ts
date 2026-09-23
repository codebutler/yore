import { describe, expect, test } from "bun:test";
import { outline } from "../../wrench-runtime/code-model.ts";
import { definitionOf, foldRegions, hoverDoc, type CodeUnit } from "./code-nav.ts";
import { completionSymbols } from "../../wrench-runtime/prelude.ts";

const FORM1 = `class Form1 is Form {
  construct new() {}

  // Adds the tip to the bill.
  // Rounds to the cent.
  total(bill, tip) {
    return bill + tip
  }

  Command1_Click() {
    Label1.caption = total(1, 2).toString
    Me.total(1, 2)
    Module1.helper
    Forms.Form2.greet()
  }
}
`;
const FORM2 = `class Form2 is Form {
  greet() { System.print("hi") }
}
`;
const MODULE1 = `class Module1 {
  static helper { 42 }
}
`;

const units: CodeUnit[] = [
  { id: "f1", className: "Form1", source: FORM1 },
  { id: "f2", className: "Form2", source: FORM2 },
  { id: "m1", className: "Module1", source: MODULE1 },
];

describe("folding", () => {
  test("every multi-line class and member folds", () => {
    expect(foldRegions(outline(FORM1))).toEqual([
      { from: 1, to: 16 },
      { from: 6, to: 8 },
      { from: 10, to: 15 },
    ]);
    // One-line members offer nothing.
    expect(foldRegions(outline(FORM2))).toEqual([{ from: 1, to: 3 }]);
  });
});

describe("Go to Definition", () => {
  test("a bare name or Me./this. is a member of the current class", () => {
    expect(definitionOf("total", "f1", units)).toEqual({ unit: "f1", line: 6, col: 3 });
    expect(definitionOf("Me.total", "f1", units)).toEqual({ unit: "f1", line: 6, col: 3 });
    expect(definitionOf("this.total", "f1", units)).toEqual({ unit: "f1", line: 6, col: 3 });
  });
  test("a class, a class's member, and Forms.<Name>", () => {
    expect(definitionOf("Module1", "f1", units)).toEqual({ unit: "m1", line: 1, col: 7 });
    expect(definitionOf("Module1.helper", "f1", units)).toEqual({ unit: "m1", line: 2, col: 10 });
    expect(definitionOf("Forms.Form2.greet", "f1", units)).toEqual({
      unit: "f2",
      line: 2,
      col: 3,
    });
    expect(definitionOf("Forms.Form2", "f1", units)).toEqual({ unit: "f2", line: 1, col: 7 });
  });
  test("controls, library classes and unknown names have no definition", () => {
    expect(definitionOf("Label1.caption", "f1", units)).toBeNull();
    expect(definitionOf("System.print", "f1", units)).toBeNull();
    expect(definitionOf("nope", "f1", units)).toBeNull();
    expect(definitionOf("Me.nope", "f1", units)).toBeNull();
  });
});

describe("hover docs", () => {
  const symbols = completionSymbols(
    [{ name: "Label1", type: "label" }],
    [],
    [{ id: "f1", name: "Form1", controls: [{ name: "Label1", type: "label" }] }],
  );

  test("the user's own member shows its signature and // comment", () => {
    expect(hoverDoc("total", "f1", units, symbols)).toEqual({
      text: "total(bill, tip)",
      detail: "Adds the tip to the bill.\nRounds to the cent.\nDeclared in Form1, line 6.",
    });
    expect(hoverDoc("Module1.helper", "f1", units, symbols)).toEqual({
      text: "static helper",
      detail: "Declared in Module1, line 2.",
    });
  });

  test("a control's member is answered from the object model, with its Help page", () => {
    const doc = hoverDoc("Label1.caption", "f1", units, symbols)!;
    expect(doc.text).toBe("Label.caption");
    expect(doc.detail).toBeTruthy();
    expect(doc.helpClass).toBe("Label");
    const control = hoverDoc("Label1", "f1", units, symbols)!;
    expect(control.text).toBe("Label1: Label");
    expect(control.helpClass).toBe("Label");
  });

  test("Me is the form", () => {
    const doc = hoverDoc("Me.caption", "f1", units, symbols)!;
    expect(doc.helpClass).toBe("Form");
    expect(doc.detail).toBeTruthy();
  });

  test("a library class and its members link to Help by class name", () => {
    const library = [
      {
        name: "VFS",
        kind: "class" as const,
        members: [
          { name: "read", kind: "method" as const, detail: "read(path)", info: "Reads it." },
        ],
      },
      { name: "Calc", kind: "class" as const, members: [] },
    ];
    const all = [...symbols, ...library];
    expect(hoverDoc("VFS", "f1", units, all, library)!.helpClass).toBe("VFS");
    expect(hoverDoc("VFS.read", "f1", units, all, library)).toEqual({
      text: "VFS.read(path)",
      detail: "Reads it.",
      helpClass: "VFS",
    });
    expect(hoverDoc("Calc", "f1", units, all, library)!.helpClass).toBe("Calc");
  });

  test("a symbol outside Wrench's model and the library has docs but no Help page", () => {
    const doc = hoverDoc("System.print", "f1", units, [
      {
        name: "System",
        kind: "class",
        members: [{ name: "print", kind: "method", detail: "print(object)", info: "Prints it." }],
      },
    ]);
    expect(doc).toEqual({ text: "System.print(object)", detail: "Prints it." });
  });

  test("unknown names say nothing", () => {
    expect(hoverDoc("nope", "f1", units, symbols)).toBeNull();
    expect(hoverDoc("Label1.nope", "f1", units, symbols)).toBeNull();
  });
});
