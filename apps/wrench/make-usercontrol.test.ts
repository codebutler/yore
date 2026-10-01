import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  addControl,
  setCode,
  setFormHandler,
  setHandler,
  type FormDoc,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  parseProject,
  serializeProject,
} from "../../sdk/wren/runtime/project-model.ts";
import { projectControls } from "../../sdk/wren/runtime/controls/project-controls.ts";
import { BUILTIN_CONTROLS } from "../../sdk/wren/runtime/controls/registry.ts";
import { startTestRun } from "../../sdk/wren/runtime/test-run.ts";
import { planMakeUserControl } from "./make-usercontrol.ts";

/** A form with a counter (a Label and a Button whose handler uses only
 *  them), a field the form keeps, and a Load that writes the Label. */
function counterForm() {
  const p = blankProject();
  let doc: FormDoc = p.forms[0]!.doc;
  const place = (type: string, id: string, x: number, y: number) =>
    (doc = addControl(doc, type, { rect: { x, y, width: 80, height: 24 }, id }).doc);
  place("Label", "c_count", 20, 20);
  place("Button", "c_plus", 110, 20);
  place("Label", "c_other", 20, 80);
  doc = setHandler(BUILTIN_CONTROLS, doc, ["c_plus"], "Click", "plusClick");
  doc = setFormHandler(doc, "Load", "onLoad");
  doc = setCode(
    doc,
    `import "gui/form" for Form
import "gui/toolkit" for PressSample, Button

class Form1 is Form {
  onLoad(e) {
    label1.text = "5"
    label2.text = "kept"
  }

  plusClick(e as PressSample(of Button)) {
    label1.text = (Num.fromString(label1.text) + 1).toString
  }
}
`,
  );
  return { ...p, forms: [{ id: p.forms[0]!.id, doc }] };
}

describe("Make UserControl (F15.4)", () => {
  test("the controls and their handler move; the form's write goes through the placed one", async () => {
    const p = counterForm();
    const result = planMakeUserControl(
      projectControls(p),
      p,
      p.forms[0]!.id,
      ["c_count", "c_plus"],
      "Counter",
    );
    if (!result.ok) throw new Error(result.reasons.join("; "));
    const { plan } = result;
    expect(plan.controls).toEqual(["label1", "button1"]);
    expect(plan.handlers).toEqual(["plusClick"]);
    expect(plan.forwarded).toEqual([{ name: "label1Text", target: "label1.text" }]);
    const form = plan.project.forms[0]!.doc;
    expect(form.controls.map((c) => [c.type, c.name])).toEqual([
      ["Counter", "counter1"],
      ["Label", "label2"],
    ]);
    expect(form.controls[0]).toMatchObject({ x: 20, y: 20, width: 170, height: 24 });
    expect(form.code).toContain('counter1.label1Text = "5"');
    expect(form.code).toContain('label2.text = "kept"');
    expect(form.code).not.toContain("plusClick");
    const unit = plan.project.userControls[0]!.doc;
    expect(unit.controls.map((c) => [c.name, c.x, c.y])).toEqual([
      ["label1", 0, 0],
      ["button1", 90, 0],
    ]);
    expect(unit.code).toContain("class Counter is UserControl {");
    expect(unit.code).toContain('import "gui/toolkit" for PressSample, Button');
    expect(unit.code).toContain("plusClick(e as PressSample(of Button)) {");
    expect(unit.form.exposed).toEqual([{ name: "label1Text", control: "c_count", prop: "text" }]);

    // It still works: the file round-trips, and the run does what the form did.
    const reread = parseProject(serializeProject(plan.project));
    const run = await startTestRun(reread);
    expect(run.vm.errors()).toEqual([]);
    const part = `${plan.unitId}~${plan.instanceId}`;
    expect(run.controlOf(part, "label1")).toBe("5");
    expect(await run.fire(`c_plus~${plan.instanceId}`, "Click")).toBe(0);
    expect(run.controlOf(part, "label1")).toBe("6");
    expect(run.get("label2", "text")).toBe("kept");
    run.vm.dispose();
  });

  test("a handler that uses what the form keeps cannot be split: it says which names", () => {
    const p = counterForm();
    const doc = p.forms[0]!.doc;
    const mixed = {
      ...p,
      forms: [
        {
          ...p.forms[0]!,
          doc: setCode(
            doc,
            doc.code.replace("label1.text = (Num", 'label2.text = "!"\n    label1.text = (Num'),
          ),
        },
      ],
    };
    const result = planMakeUserControl(
      projectControls(mixed),
      mixed,
      mixed.forms[0]!.id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons).toEqual([
        "plusClick uses label2, which stays on Form1: it cannot move with the controls.",
      ]);
  });

  test("a method call on a moved control, or two containers, is refused", () => {
    const p = counterForm();
    const doc = p.forms[0]!.doc;
    const calls = {
      ...p,
      forms: [
        {
          ...p.forms[0]!,
          doc: setCode(doc, doc.code.replace('label1.text = "5"', "label1.focus()")),
        },
      ],
    };
    const r = planMakeUserControl(
      projectControls(calls),
      calls,
      calls.forms[0]!.id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(!r.ok && r.reasons[0]).toContain("calls label1.focus()");
    expect(planMakeUserControl(projectControls(p), p, p.forms[0]!.id, ["c_plus"], "lower").ok).toBe(
      false,
    );
  });

  test("Bill Splitter's people row: its handlers use the form's own state, so it is refused", () => {
    const p = parseProject(
      readFileSync(new URL("./samples/bill-splitter.wrench", import.meta.url), "utf8"),
    );
    const r = planMakeUserControl(projectControls(p), p, "f_1", ["c_peoplerow"], "People");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reasons.some((x) => x.startsWith("addPersonButtonClick uses "))).toBe(true);
      expect(r.reasons.join("\n")).toContain("which stay on BillSplitter");
    }
  });
});
