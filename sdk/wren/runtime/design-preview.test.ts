// previewBoundValues: a one-shot, sandboxed boot of a form up to (and not
// including) its Load, returning what each bound row holds — what the
// designer paints on its canvas in place of the formula.

import { describe, expect, test } from "bun:test";
import { previewBoundValues } from "./design-preview.ts";
import { addControl, blankForm, setBind, setCode, type FormDoc } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { createFakes } from "./testing/fakes.ts";
import { wireByName } from "./test-wiring.ts";

const FORM_CODE = `import "gui/form" for Form
class Form1 is Form {
}
`;

function form(code = FORM_CODE): FormDoc {
  let doc = blankForm();
  doc = addControl(doc, "Text", { rect: { x: 10, y: 10 }, id: "c_label", name: "status" }).doc;
  doc = addControl(doc, "Text", { rect: { x: 10, y: 40 }, id: "c_other", name: "other" }).doc;
  doc = addControl(doc, "Button", { rect: { x: 10, y: 70 }, id: "c_btn", name: "go" }).doc;
  return setCode(doc, code);
}

function project(
  doc: FormDoc,
  modules: readonly { name: string; code: string }[] = [],
): ProjectDoc {
  const p = replaceForm(blankProject(), "f_1", doc);
  return wireByName({
    ...p,
    modules: modules.map((m, i) => ({ id: `m_${i}`, name: m.name, code: m.code })),
  });
}

describe("previewBoundValues", () => {
  test("a Label bound to a module getter reads the module's value", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [{ name: "Data", code: 'class Data { static greeting { "hi" } }\n' }]);
    const out = await previewBoundValues(p, "Form1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
  });

  test("a module's top-level init feeds a Signal that rows read: text as 0, selected as true", async () => {
    let doc = setBind(form(), "c_label", "text", { formula: "S.v.value.toString" });
    doc = setBind(doc, "c_btn", "selected", { formula: "S.v.value == 0" });
    const p = project(doc, [
      {
        name: "S",
        code: `import "std/signal" for Signal
class S {
  static init() { __v = Signal.new(0) }
  static v { __v }
}
S.init()
`,
      },
    ]);
    const out = await previewBoundValues(p, "Form1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "0" });
    expect(out.values.get("c_btn")).toEqual({ selected: true });
  });

  test("Load never runs: its text change and its counter stay as the bindings left them", async () => {
    let doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    doc = setBind(doc, "c_other", "text", { formula: "Data.loads.toString" });
    doc = setCode(
      doc,
      `import "gui/form" for Form
class Form1 is Form {
  Form_Load() {
    Data.bump()
    status.text = "changed by Load"
  }
}
`,
    );
    const p = project(doc, [
      {
        name: "Data",
        code: `class Data {
  static greeting { "hi" }
  static loads { __loads == null ? 0 : __loads }
  static bump() { __loads = loads + 1 }
}
`,
      },
    ]);
    const out = await previewBoundValues(p, "Form1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
    expect(out.values.get("c_other")).toEqual({ text: "0" });
  });

  test("a module that never returns is ended by the watchdog within a second, naming it", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      { name: "Data", code: 'class Data { static greeting { "hi" } }\nwhile (true) {}\n' },
    ]);
    const started = performance.now();
    const out = await previewBoundValues(p, "Form1", { budgetMs: 300 });
    expect(performance.now() - started).toBeLessThan(2500);
    expect(out.error).toMatch(/watchdog|not responding/i);
    expect(out.values.size).toBe(0);
  }, 10000);

  test("a compile error in the form's code reports the compiler's message", async () => {
    const doc = setCode(
      form(),
      'import "gui/form" for Form\nclass Form1 is Form {\n  oops( {\n}\n',
    );
    const out = await previewBoundValues(project(doc), "Form1", {});
    expect(out.error).toBeTruthy();
    expect(out.error).not.toContain('"module"');
    expect(out.error).toMatch(/Expect variable name/);
    expect(out.values.size).toBe(0);
  });

  test("a runtime error in a bound formula is the error, not a throw", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Nope.thing" });
    const out = await previewBoundValues(project(doc), "Form1", {});
    expect(out.error).toMatch(/Nope/);
    expect(out.error).not.toContain('"module"');
  });

  test("a module writing a file at top level hits the fakes, not the real files", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      {
        name: "Data",
        code: `import "system/files" for Files
class Data { static greeting { "hi" } }
Files.writeText("/Home/Documents/preview-probe.txt", "written")
`,
      },
    ]);
    const fakes = createFakes();
    const out = await previewBoundValues(p, "Form1", { fakes });
    expect(out.error).toBeUndefined();
    expect(out.values.get("c_label")).toEqual({ text: "hi" });
    expect(fakes.files.read("/Home/Documents/preview-probe.txt")).toBe("written");
  });

  test("aborting mid-boot rejects, and a signal already aborted rejects at once", async () => {
    const doc = setBind(form(), "c_label", "text", { formula: "Data.greeting" });
    const p = project(doc, [
      { name: "Data", code: 'class Data { static greeting { "hi" } }\nwhile (true) {}\n' },
    ]);
    const controller = new AbortController();
    const pending = previewBoundValues(p, "Form1", { signal: controller.signal, budgetMs: 5000 });
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toThrow();
    const already = new AbortController();
    already.abort();
    await expect(previewBoundValues(p, "Form1", { signal: already.signal })).rejects.toThrow();
  }, 10000);

  test("a form with no bound rows yields no values and no error", async () => {
    const out = await previewBoundValues(project(form()), "Form1", {});
    expect(out.error).toBeUndefined();
    expect(out.values.size).toBe(0);
  });
});
