import { describe, expect, test } from "bun:test";
import { addControl, blankForm, renameControl, type FormDoc } from "./form-model.ts";
import { copyControls, duplicateControls, pasteControls, pasteName } from "./clipboard.ts";

function doc2(): FormDoc {
  const a = addControl(blankForm(), "button", { rect: { x: 40, y: 60 }, id: "c_a" });
  return addControl(a.doc, "label", { rect: { x: 200, y: 100 }, id: "c_b" }).doc;
}

describe("clipboard", () => {
  test("copy snapshots the selection in z-order; nothing selected copies nothing", () => {
    const doc = doc2();
    const payload = copyControls(doc, ["c_b", "c_a"]);
    expect(payload?.controls.map((c) => c.id)).toEqual(["c_a", "c_b"]);
    expect(copyControls(doc, [])).toBeNull();
  });

  test("paste into the same form offsets one grid step, renames, and appends on top", () => {
    const doc = doc2();
    const payload = copyControls(doc, ["c_a"])!;
    const first = pasteControls(doc, payload);
    const pasted = first.doc.controls.at(-1)!;
    expect(first.ids).toEqual([pasted.id]);
    expect(pasted.id).not.toBe("c_a");
    expect(pasted).toMatchObject({ name: "Button2", type: "button", x: 50, y: 70, tabIndex: 2 });
    expect(pasted.props.caption).toBe("Button1"); // VB6 keeps the caption
    // A second paste cascades rather than stacking.
    const second = pasteControls(first.doc, payload);
    expect(second.doc.controls.at(-1)).toMatchObject({ name: "Button3", x: 60, y: 80 });
    // The untouched controls keep identity.
    expect(second.doc.controls[0]).toBe(doc.controls[0]!);
  });

  test("paste into another form keeps free names and positions", () => {
    const payload = copyControls(doc2(), ["c_a", "c_b"])!;
    const other = pasteControls(blankForm(), payload);
    expect(other.doc.controls.map((c) => [c.name, c.x, c.y])).toEqual([
      ["Button1", 40, 60],
      ["Label1", 200, 100],
    ]);
  });

  test("a pasted name that collides with a renamed control or the form takes the next ordinal", () => {
    const doc = renameControl(doc2(), "c_b", "Form2");
    expect(pasteName({ name: "Form1", type: "label" }, doc.controls, "Form1")).toBe("Label1");
    expect(pasteName({ name: "Form2", type: "label" }, doc.controls, "Form1")).toBe("Label1");
    expect(pasteName({ name: "Free", type: "label" }, doc.controls, "Form1")).toBe("Free");
  });

  test("a paste the edge would clamp back onto itself cascades up-left instead", () => {
    // Flush against the default form's bottom-right (button 100×30, form 480×320).
    const edge = addControl(blankForm(), "button", { rect: { x: 380, y: 290 }, id: "c_edge" }).doc;
    expect(duplicateControls(edge, ["c_edge"]).doc.controls.at(-1)).toMatchObject({
      name: "Button2",
      x: 370,
      y: 280,
    });
    // A payload from a larger form clamps to that same corner. The next paste
    // of it must not stack on the first.
    const big = addControl(
      { ...blankForm(), form: { ...blankForm().form, width: 900, height: 700 } },
      "button",
      { rect: { x: 800, y: 600 }, id: "c_far" },
    ).doc;
    const payload = copyControls(big, ["c_far"])!;
    const first = pasteControls(blankForm(), payload);
    const second = pasteControls(first.doc, payload);
    expect(first.doc.controls[0]).toMatchObject({ x: 380, y: 290 });
    expect(second.doc.controls.at(-1)).toMatchObject({ name: "Button2", x: 370, y: 280 });
  });

  test("paste clamps copies from a larger form into this one", () => {
    const big = addControl(
      { ...blankForm(), form: { ...blankForm().form, width: 900, height: 700 } },
      "button",
      { rect: { x: 800, y: 600 }, id: "c_far" },
    ).doc;
    const into = pasteControls(blankForm(), copyControls(big, ["c_far"])!).doc;
    expect(into.controls[0]).toMatchObject({ x: 380, y: 290, width: 100, height: 30 });
  });

  test("duplicate is copy + paste in one step", () => {
    const out = duplicateControls(doc2(), ["c_b"]);
    expect(out.doc.controls).toHaveLength(3);
    expect(out.doc.controls.at(-1)).toMatchObject({ name: "Label2", x: 210, y: 110 });
    expect(duplicateControls(doc2(), []).ids).toEqual([]);
  });
});
