import { describe, expect, test } from "bun:test";
import { outline } from "../../../sdk/wren/runtime/code-model.ts";
import { foldRegions } from "./code-nav.ts";

const FORM1 = `class Form1 is Form {
  construct new() {}

  // Adds the tip to the bill.
  // Rounds to the cent.
  total(bill, tip) {
    return bill + tip
  }

  button1_Click() {
    label1.text = total(1, 2).toString
    this.total(1, 2)
    Module1.helper
    Forms.Form2.greet()
  }
}
`;
const FORM2 = `class Form2 is Form {
  greet() { System.print("hi") }
}
`;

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
