import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Box } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import {
  documentProject,
  formAppProject,
  setProjectInfo,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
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

/** The properties of `project`, driven by its fields' accessible names. */
function properties(project: ProjectDoc) {
  const view = projectPropertiesBody(project, "Test", () => {});
  const { environment, renderer } = recordingEnvironment();
  const root = new Box().child(view.body);
  const mounted = environment.mount(root);
  const all = (label: string) =>
    descendants(root).filter((node) => node.state.semantics.label === label);
  const field = (label: string) => requiredFixtureValue(all(label)[0], `a field named ${label}`);
  const said = (text: string) =>
    requiredFixtureValue(
      descendants(root).find(
        (node) =>
          node.state.semantics.role === "button" &&
          descendants(node).some((n) => n.state.content.text === text),
      ),
      `a button that says ${text}`,
    );
  const press = (node: WidgetNode) => {
    renderer.emit({
      type: "press",
      id: node.id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
  };
  return {
    app: () => view.value().app,
    all,
    field,
    type: (label: string, value: string) => {
      renderer.emit({ type: "input", id: field(label).id, value });
    },
    pick: (label: string, value: string) => {
      renderer.emit({ type: "change", id: field(label).id, value, checked: null });
    },
    press,
    pressText: (text: string) => {
      press(said(text));
    },
    close: () => {
      mounted.unmount();
    },
  };
}

test("Manifest edits the Open With extensions and the file actions", () => {
  const f = properties(formAppProject());
  f.type("File extensions it is offered for in Open With", ".iso, img");
  expect(f.app().openWithExts).toEqual(["iso", "img"]);
  f.pressText("Add File Action");
  f.type("File action ID", "extract");
  f.type("File action label", "Extract");
  f.type("File action icon", "px-archive");
  f.type("Offered on extensions", "zip, tar");
  f.type("Offered in folder", "/Home");
  expect(f.app().fileActions).toEqual([
    {
      id: "extract",
      label: "Extract",
      icon: "archive",
      match: [{ ext: ["zip", "tar"], under: ["/Home"] }],
    },
  ]);
  f.press(f.field("Remove this file action"));
  expect(f.app().fileActions).toEqual([]);
  f.close();
});

test("Manifest edits credits: one from the catalog, one written out, its other fields kept", () => {
  const base = formAppProject();
  const own = { name: "tinylib", license: "MIT", licenseFiles: ["LICENSE.tinylib"] };
  const f = properties(
    setProjectInfo(base, { app: { ...base.project.app, credits: ["yjs", own] } }),
  );
  f.type("Version", "2.1");
  expect(f.app().credits).toEqual(["yjs", { ...own, version: "2.1" }]);
  f.type("Version", "");
  expect(f.app().credits).toEqual(["yjs", own]);
  f.press(requiredFixtureValue(f.all("Remove this credit")[0], "the first credit's button"));
  expect(f.app().credits).toEqual([own]);
  f.pick("Add a credit from the catalog", "yjs");
  expect(f.app().credits).toEqual([own, "yjs"]);
  // The picker is ready for the next one, the one just removed included.
  f.press(requiredFixtureValue(f.all("Remove this credit")[1], "the second credit's button"));
  f.pick("Add a credit from the catalog", "yjs");
  expect(f.app().credits).toEqual([own, "yjs"]);
  f.close();
});

test("Document ▸ Content: a file it only shows has no type, export or YoreLink; back again they return", () => {
  const f = properties(documentProject());
  const before = f.app().document;
  f.pick("Document content", "view");
  expect(f.app().document).toMatchObject({ content: "view", type: "", share: false, exports: [] });
  expect(f.field("Document file type").state.control.enabled).toBe(false);
  f.pick("Document content", "json");
  expect(f.app().document).toEqual({ ...before, content: "json" });
  expect(f.field("Document file type").state.control.enabled).not.toBe(false);
  f.close();
});
