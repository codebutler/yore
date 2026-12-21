import { describe, expect, test } from "bun:test";
import { outline } from "../../sdk/wren/runtime/code-model.ts";
import { createNavHistory, foldRegions, type CodePosition } from "./code-nav.ts";

const FORM1 = `class Form1 is Window {
  construct new() {}

  // Adds the tip to the bill.
  // Rounds to the cent.
  total(bill, tip) {
    return bill + tip
  }

  button1_Click() {
    text1.text = total(1, 2).toString
    this.total(1, 2)
    Module1.helper
    Windows.Form2.greet()
  }
}
`;
const FORM2 = `class Form2 is Window {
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

describe("createNavHistory (Last Position)", () => {
  const pos = (
    unit: string,
    line: number,
    col = 1,
    kind: "code" | "decl" = "code",
  ): CodePosition => ({ kind, unit, line, col });

  test("records jumps and pops them in LIFO order", () => {
    const nav = createNavHistory();
    expect(nav.canGoBack()).toBe(false);
    expect(nav.pop()).toBeNull();

    expect(nav.record(pos("f_1", 10, 5), { kind: "code", unit: "m_1", line: 3 })).toBe(true);
    expect(nav.record(pos("m_1", 3, 2), { kind: "decl", unit: "Button", line: 12 })).toBe(true);
    expect(nav.canGoBack()).toBe(true);

    expect(nav.pop({ current: pos("Button", 12, 1, "decl") })).toEqual(pos("m_1", 3, 2));
    expect(nav.pop({ current: pos("m_1", 3, 2) })).toEqual(pos("f_1", 10, 5));
    expect(nav.canGoBack()).toBe(false);
    expect(nav.pop()).toBeNull();
  });

  test("skips no-op jumps to the same line and collapses duplicate consecutive stops", () => {
    const nav = createNavHistory();
    expect(nav.record(pos("f_1", 10, 4), { kind: "code", unit: "f_1", line: 10 })).toBe(false);
    expect(nav.canGoBack()).toBe(false);

    nav.record(pos("f_1", 10, 4), { kind: "code", unit: "f_1", line: 20 });
    nav.record(pos("f_1", 10, 9), { kind: "code", unit: "m_1", line: 1 });
    expect(nav.entries()).toEqual([pos("f_1", 10, 9)]);
  });

  test("drops the oldest entries past its capacity", () => {
    const nav = createNavHistory(2);
    nav.record(pos("f_1", 1));
    nav.record(pos("f_1", 2));
    nav.record(pos("f_1", 3));
    expect(nav.entries()).toEqual([pos("f_1", 2), pos("f_1", 3)]);
  });

  test("pop skips removed units and the line already shown; prune drops removed units", () => {
    const nav = createNavHistory();
    nav.record(pos("f_1", 5, 3));
    nav.record(pos("m_gone", 8, 1));
    nav.record(pos("f_1", 12, 2));

    // Already on f_1:12 and m_gone was deleted -> lands on f_1:5.
    expect(
      nav.pop({
        current: pos("f_1", 12, 7),
        isValid: (p) => p.unit !== "m_gone",
      }),
    ).toEqual(pos("f_1", 5, 3));
    expect(nav.canGoBack()).toBe(false);

    nav.record(pos("m_gone", 2, 1));
    expect(nav.prune((p) => p.unit !== "m_gone")).toBe(true);
    expect(nav.canGoBack()).toBe(false);
    expect(nav.prune(() => true)).toBe(false);

    nav.record(pos("f_1", 4, 1));
    nav.clear();
    expect(nav.canGoBack()).toBe(false);
  });
});
