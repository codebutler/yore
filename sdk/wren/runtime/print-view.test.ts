import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "./controls/registry.ts";
import type { WidgetNode } from "../../gui/widget-kernel.ts";
import { addForm, blankProject, addModule } from "./project-model.ts";
import { printJob, surfaceImageParts } from "./print-view.ts";
import { addControl, blankForm, setStateValue } from "./form-model.ts";

function texts(node: WidgetNode): string[] {
  const own = node.state.content.text;
  return [...(typeof own === "string" ? [own] : []), ...node.childNodes.flatMap(texts)];
}

test("Range: Project prints every form, then every module's code, each on its own page", () => {
  let p = blankProject();
  p = addForm(p, "f_2").project;
  p = addModule(p, "m_1").project;
  const job = printJob(
    BUILTIN_CONTROLS,
    p.forms.map((f) => f.doc),
    { formImage: false, code: true, formAsText: false, range: "project" },
    "Demo",
    p.modules,
  );
  const headings = texts(job).filter((t) => t.startsWith("Demo — "));
  expect(headings).toEqual([
    "Demo — Window1 (Code)",
    "Demo — Window2 (Code)",
    "Demo — Module1 (Code)",
  ]);
  expect(job.childNodes.map((section) => section.state.layout.pageBreakBefore === true)).toEqual([
    false,
    true,
    true,
  ]);
  // A module has only code: with Code unticked it prints nothing.
  const images = printJob(
    BUILTIN_CONTROLS,
    [],
    { formImage: true, code: false, formAsText: false },
    "Demo",
    p.modules,
  );
  expect(images.childNodes).toHaveLength(0);
});

test("a design image carries each control's state looks", () => {
  let doc = addControl(blankForm(), "Button", {
    rect: { x: 0, y: 0, width: 60, height: 24 },
    id: "c_btn",
  }).doc;
  doc = setStateValue(doc, "c_btn", "hover", "opacity", 0.5);
  const { box, instances } = surfaceImageParts(BUILTIN_CONTROLS, doc);
  expect(
    requireFixture(instances.get("c_btn"), 'print-view.test.ts:49: expected instances.get("c_btn")')
      .widget.state.paint.states?.hover?.opacity,
  ).toBe(0.5);
  box.dispose();
});
