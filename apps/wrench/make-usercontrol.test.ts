import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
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
  let doc: FormDoc = p.forms[0].doc;
  const place = (type: string, id: string, x: number, y: number) =>
    (doc = addControl(doc, type, { rect: { x, y, width: 80, height: 24 }, id }).doc);
  place("Text", "c_count", 20, 20);
  place("Button", "c_plus", 110, 20);
  place("Text", "c_other", 20, 80);
  doc = setHandler(BUILTIN_CONTROLS, doc, ["c_plus"], "Click", "plusClick");
  doc = setFormHandler(doc, "Load", "onLoad");
  doc = setCode(
    doc,
    `import "gui/form" for Form
import "gui/toolkit" for PressSample, Button

class Form1 is Form {
  onLoad(e) {
    text1.text = "5"
    text2.text = "kept"
  }

  plusClick(e as PressSample(of Button)) {
    text1.text = (Num.fromString(text1.text) + 1).toString
  }
}
`,
  );
  return { ...p, forms: [{ id: p.forms[0].id, doc }] };
}

describe("Make UserControl (F15.4)", () => {
  test("the controls and their handler move; the form's write goes through the placed one", async () => {
    const p = counterForm();
    const result = planMakeUserControl(
      projectControls(p),
      p,
      p.forms[0].id,
      ["c_count", "c_plus"],
      "Counter",
    );
    if (!result.ok) throw new Error(result.reasons.join("; "));
    const { plan } = result;
    expect(plan.controls).toEqual(["text1", "button1"]);
    expect(plan.handlers).toEqual(["plusClick"]);
    expect(plan.forwarded).toEqual([
      { key: "c_count.text", name: "text1Text", target: "text1.text" },
    ]);
    const form = plan.project.forms[0].doc;
    expect(form.controls.map((c) => [c.type, c.name])).toEqual([
      ["Counter", "counter1"],
      ["Text", "text2"],
    ]);
    expect(form.controls[0]).toMatchObject({ x: 20, y: 20, width: 170, height: 24 });
    expect(form.code).toContain('counter1.text1Text = "5"');
    expect(form.code).toContain('text2.text = "kept"');
    expect(form.code).not.toContain("plusClick");
    const unit = plan.project.userControls[0].doc;
    expect(unit.controls.map((c) => [c.name, c.x, c.y])).toEqual([
      ["text1", 0, 0],
      ["button1", 90, 0],
    ]);
    expect(unit.code).toContain("class Counter is UserControl {");
    expect(unit.code).toContain('import "gui/toolkit" for PressSample, Button');
    expect(unit.code).toContain("plusClick(e as PressSample(of Button)) {");
    expect(unit.form.exposed).toEqual([{ name: "text1Text", control: "c_count", prop: "text" }]);

    // It still works: the file round-trips, and the run does what the form did.
    const reread = parseProject(serializeProject(plan.project));
    const run = await startTestRun(reread);
    expect(run.vm.errors()).toEqual([]);
    // The UserControl on the form, by the control that places it.
    const part = `${reread.forms[0].id}/${plan.instanceId}`;
    expect(run.controlOf(part, "text1")).toBe("5");
    expect(await run.fire(`${plan.instanceId}/c_plus`, "Click")).toBe(0);
    expect(run.controlOf(part, "text1")).toBe("6");
    expect(run.get("text2", "text")).toBe("kept");
    await run.vm.dispose();
  });

  test("a handler that uses what the form keeps cannot be split: it says which names", () => {
    const p = counterForm();
    const doc = p.forms[0].doc;
    const mixed = {
      ...p,
      forms: [
        {
          ...p.forms[0],
          doc: setCode(
            doc,
            doc.code.replace("text1.text = (Num", 'text2.text = "!"\n    text1.text = (Num'),
          ),
        },
      ],
    };
    const result = planMakeUserControl(
      projectControls(mixed),
      mixed,
      mixed.forms[0].id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.reasons).toEqual([
        "plusClick uses text2, which stays on Form1: it cannot move with the controls.",
      ]);
  });

  test("a method call on a moved control, or two containers, is refused", () => {
    const p = counterForm();
    const doc = p.forms[0].doc;
    const calls = {
      ...p,
      forms: [
        {
          ...p.forms[0],
          doc: setCode(doc, doc.code.replace('text1.text = "5"', "text1.focus()")),
        },
      ],
    };
    const r = planMakeUserControl(
      projectControls(calls),
      calls,
      calls.forms[0].id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(!r.ok && r.reasons[0]).toContain("calls text1.focus()");
    expect(planMakeUserControl(projectControls(p), p, p.forms[0].id, ["c_plus"], "lower").ok).toBe(
      false,
    );
  });

  test("Bill Splitter's people row: its handlers use the form's own state, so it is refused", () => {
    const p = parseProject(
      readFileSync(
        new URL("../../test-fixtures/wrench/legacy-samples/bill-splitter.wrench", import.meta.url),
        "utf8",
      ),
    );
    const r = planMakeUserControl(projectControls(p), p, "f_1", ["c_peoplerow"], "People");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      // Its helper addPerson_ would move with it, but uses the form's state.
      expect(r.reasons.some((x) => x.startsWith("addPerson_ uses "))).toBe(true);
      expect(r.reasons.join("\n")).toContain("which stay on BillSplitter");
    }
  });

  test("a helper only the moving handler uses moves with it; one the form uses too does not", async () => {
    const p = counterForm();
    const form = p.forms[0];
    const withHelper = (extra: string) => ({
      ...p,
      forms: [
        {
          ...form,
          doc: setCode(
            form.doc,
            form.doc.code
              .replace(
                "text1.text = (Num.fromString(text1.text) + 1).toString",
                "text1.text = next_.toString",
              )
              .replace(
                "\n}\n",
                `\n  next_ { step_(Num.fromString(text1.text)) }\n  step_(n) { n + 1 }\n${extra}}\n`,
              ),
          ),
        },
      ],
    });
    const moving = planMakeUserControl(
      projectControls(p),
      withHelper(""),
      form.id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(moving.ok).toBe(true);
    if (!moving.ok) return;
    // Both helpers go, the one the other calls included.
    expect(moving.plan.handlers).toEqual(["plusClick", "next_", "step_"]);
    const uc = requiredFixtureValue(
      moving.plan.project.userControls.find((u) => u.id === moving.plan.unitId),
      "a helper only the moving handler uses moves with it; one the form uses too does not requires moving.plan.project.userControls.find((u) => u.id === moving.plan.unitId)",
    );
    expect(uc.doc.code).toContain("step_(n) { n + 1 }");
    const left = moving.plan.project.forms[0].doc.code;
    expect(left).not.toContain("step_");
    const sample = await startTestRun(moving.plan.project);
    expect(sample.vm.errors()).toEqual([]);
    await sample.vm.dispose();
    // A helper the form's own code also calls stays, so the handler cannot go.
    const shared = planMakeUserControl(
      projectControls(p),
      withHelper("  twice_ { step_(step_(0)) }\n"),
      form.id,
      ["c_count", "c_plus"],
      "Counter",
    );
    expect(shared.ok).toBe(false);
    if (!shared.ok)
      expect(shared.reasons).toEqual([
        "next_ uses step_, which stays on Form1: it cannot move with the controls.",
      ]);
  });

  test("the dialog's names rename a forwarded property; one the class cannot have is refused", async () => {
    const p = counterForm();
    const make = (count: string) =>
      planMakeUserControl(projectControls(p), p, p.forms[0].id, ["c_count", "c_plus"], "Counter", {
        "c_count.text": count,
      });
    const renamed = make("count");
    if (!renamed.ok) throw new Error(renamed.reasons.join("; "));
    expect(renamed.plan.forwarded).toEqual([
      { key: "c_count.text", name: "count", target: "text1.text" },
    ]);
    expect(renamed.plan.project.forms[0].doc.code).toContain('counter1.count = "5"');
    const unit = renamed.plan.project.userControls[0].doc;
    expect(unit.form.exposed).toEqual([{ name: "count", control: "c_count", prop: "text" }]);
    const run = await startTestRun(renamed.plan.project);
    expect(run.vm.errors()).toEqual([]);
    expect(
      run.controlOf(`${renamed.plan.project.forms[0].id}/${renamed.plan.instanceId}`, "text1"),
    ).toBe("5");
    await run.vm.dispose();
    // An empty field keeps the generated name.
    const blank = make("  ");
    expect(blank.ok && blank.plan.forwarded[0].name).toBe("text1Text");
    const refused = (count: string) => {
      const r = make(count);
      return r.ok ? null : r.reasons;
    };
    expect(refused("Count")).toEqual([
      "Count (for text1.text) is not a property name: start it with a lowercase letter, then letters, digits or _.",
    ]);
    expect(refused("count_")).toEqual([
      "count_ (for text1.text) ends in _, which makes it private: a form could not use it.",
    ]);
    expect(refused("while")).toEqual(["while (for text1.text) is a Wren keyword."]);
    expect(refused("visible")).toEqual([
      "visible (for text1.text) is a member every UserControl has.",
    ]);
    expect(refused("button1")).toEqual(["button1 (for text1.text) is one of Counter's controls."]);
    expect(refused("plusClick")).toEqual([
      "plusClick (for text1.text) is a member that moves to Counter.",
    ]);
  });
});
