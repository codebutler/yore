import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { formAppProject, setProjectInfo } from "../../sdk/wren/runtime/project-model.ts";
import { projectPropertiesBody } from "./project-properties-view.ts";

function descendants(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(descendants)];
}

test("Run Targets sets a linked default; General has no Startup Object selector", async () => {
  const base = formAppProject();
  const project = setProjectInfo(base, {
    defaultTarget: "wall",
    app: {
      ...base.project.app,
      entries: [
        ...base.project.app.entries,
        {
          id: "wall",
          label: "Wallpaper",
          kind: "wallpaper",
          category: "wallpaper",
          startup: "f_1",
        },
      ],
    },
  });
  const changes: string[] = [];
  const view = projectPropertiesBody(project, "Test", (info) => changes.push(info.defaultTarget));
  const { environment, renderer } = recordingEnvironment();
  const root = new Box().child(view.body);
  const mounted = environment.mount(root);
  const nodes = descendants(root);
  expect(nodes.some((node) => node.state.semantics.label === "Startup object")).toBe(false);
  const setDefault = requiredFixtureValue(
    nodes.find((node) => node.state.semantics.label === "Set Default"),
    'Run Targets sets a linked default; General has no Startup Object selector requires nodes.find((node) => node.state.semantics.label === "Set Default")',
  );
  expect(setDefault.state.control.enabled).not.toBe(false);
  renderer.emit({
    type: "press",
    id: setDefault.id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  await Promise.resolve();
  expect(view.value().defaultTarget).toBe("window-app");
  expect(changes).toEqual(["window-app"]);
  expect(setDefault.state.control.enabled).toBe(false);
  mounted.unmount();
});
