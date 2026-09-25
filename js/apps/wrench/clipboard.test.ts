import { describe, expect, test } from "bun:test";
import {
  addControl,
  blankForm,
  renameControl,
  setCode,
  type FormDoc,
} from "../../../sdk/wren/runtime/form-model.ts";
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
    expect(pasted).toMatchObject({ name: "button2", type: "button", x: 50, y: 70, tabIndex: 2 });
    expect(pasted.props.text).toBe("button1"); // VB6 keeps the caption
    // A second paste cascades rather than stacking.
    const second = pasteControls(first.doc, payload);
    expect(second.doc.controls.at(-1)).toMatchObject({ name: "button3", x: 60, y: 80 });
    // The untouched controls keep identity.
    expect(second.doc.controls[0]).toBe(doc.controls[0]!);
  });

  test("paste into another form keeps free names and positions", () => {
    const payload = copyControls(doc2(), ["c_a", "c_b"])!;
    const other = pasteControls(blankForm(), payload);
    expect(other.doc.controls.map((c) => [c.name, c.x, c.y])).toEqual([
      ["button1", 40, 60],
      ["label1", 200, 100],
    ]);
  });

  test("a pasted name the form cannot take gets the next ordinal", () => {
    const doc = setCode(
      renameControl(doc2(), "c_b", "free"),
      "class Form1 is Form {\n  total { 0 }\n}\n",
    );
    expect(pasteName({ name: "free", type: "label" }, doc)).toBe("label1");
    expect(pasteName({ name: "total", type: "label" }, doc)).toBe("label1");
    expect(pasteName({ name: "Old", type: "label" }, doc)).toBe("label1");
    expect(pasteName({ name: "kept", type: "label" }, doc)).toBe("kept");
  });

  test("a paste the edge would clamp back onto itself cascades up-left instead", () => {
    // Flush against the default form's bottom-right (button 100×30, form 480×320).
    const edge = addControl(blankForm(), "button", { rect: { x: 380, y: 290 }, id: "c_edge" }).doc;
    expect(duplicateControls(edge, ["c_edge"]).doc.controls.at(-1)).toMatchObject({
      name: "button2",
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
    expect(second.doc.controls.at(-1)).toMatchObject({ name: "button2", x: 370, y: 280 });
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
    expect(out.doc.controls.at(-1)).toMatchObject({ name: "label2", x: 210, y: 110 });
    expect(duplicateControls(doc2(), []).ids).toEqual([]);
  });
});

describe("containers (F8)", () => {
  function framed(): FormDoc {
    let doc = addControl(blankForm(), "groupbox", {
      rect: { x: 100, y: 50, width: 200, height: 150 },
      id: "g",
    }).doc;
    doc = addControl(doc, "radio", { rect: { x: 10, y: 20 }, id: "r", parent: "g" }).doc;
    return doc;
  }

  test("copying a container carries its children; the paste keeps them inside the copy", () => {
    const doc = framed();
    const payload = copyControls(doc, ["g"])!;
    expect(payload.controls.map((c) => c.id)).toEqual(["g", "r"]);
    const out = pasteControls(doc, payload);
    expect(out.ids).toHaveLength(1);
    const copy = out.doc.controls.find((c) => c.id === out.ids[0])!;
    const kid = out.doc.controls.find((c) => c.parent === copy.id)!;
    expect(kid).toMatchObject({ type: "radio", x: 10, y: 20 });
    expect(kid.id).not.toBe("r");
    // Cascaded one step so it is visible; the child did not move with it twice.
    expect(copy.x).toBe(110);
  });

  test("a paste lands in the given container; duplicate stays in the original's", () => {
    const doc = addControl(framed(), "button", { rect: { x: 350, y: 10 }, id: "b" }).doc;
    const into = pasteControls(doc, copyControls(doc, ["b"])!, 10, "g");
    const pasted = into.doc.controls.find((c) => c.id === into.ids[0])!;
    expect(pasted.parent).toBe("g");
    expect(pasted.x + pasted.width).toBeLessThanOrEqual(200);
    const dup = duplicateControls(doc, ["r"]);
    expect(dup.doc.controls.find((c) => c.id === dup.ids[0])!.parent).toBe("g");
  });
});
