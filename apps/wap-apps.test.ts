import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
// The shipped .wap apps keep the contracts the form conversion could break:
// every scripting verb an app declares is answered by a `static` in its
// `Verbs` class (the dispatcher calls `Verbs.<name>`), and Tasks and Porthole
// keep the toolbar arrangement their commands were designed with.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";

const WAPS = readdirSync(import.meta.dir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) =>
    readdirSync(join(import.meta.dir, d.name))
      .filter((f) => f.endsWith(".wap"))
      .map((f) => join(import.meta.dir, d.name, f)),
  );

function load(path: string) {
  return parseProject(readFileSync(path, "utf8"));
}

describe("shipped .wap apps", () => {
  test("there are apps to check", () => {
    expect(WAPS.length).toBeGreaterThan(3);
  });

  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: every declared verb has a static in Verbs`, () => {
      const project = load(path);
      const verbs = project.project.app.verbs;
      if (!verbs.length) return;
      const code = [...project.modules.map((m) => m.code), ...project.forms.map((f) => f.doc.code)];
      const source = code.find((c) => /\bclass Verbs\b/.test(c));
      expect(source).toBeDefined();
      for (const verb of verbs)
        expect(requiredFixtureValue(source, "apps/wap-apps.test.ts requires source")).toMatch(
          new RegExp(`\\bstatic ${verb.name}\\(`),
        );
    });
  }

  function form(file: string, name: string) {
    const doc = load(join(import.meta.dir, file)).forms.find((f) => f.doc.form.name === name)?.doc;
    expect(doc).toBeDefined();
    return requiredFixtureValue(doc, "apps/wap-apps.test.ts requires doc");
  }

  test("Tasks: its commands fill the toolbar slot, handlers are Run methods", () => {
    const doc = form("tasks/tasks.wap", "TasksForm");
    expect(doc.toolbar).toEqual({
      entries: ["addTask", "removeTask", "clearDone"],
      labels: "icons",
    });
    expect(doc.commands.map((c) => [c.name, c.icon, c.handler])).toEqual([
      ["addTask", "plus", "addTaskRun"],
      ["removeTask", "minus", "removeTaskRun"],
      ["clearDone", null, "clearDoneRun"],
    ]);
    expect(doc.controls.some((c) => c.type === "Toolbar")).toBe(false);
    expect(doc.controls.find((c) => c.name === "filterTabs")?.parent).toBe("c_body");
  });

  test("Porthole: the toolbar arrangement and which commands start disabled", () => {
    const doc = form("porthole/porthole.wap", "Porthole");
    expect(doc.toolbar.entries).toEqual([
      "connect",
      "separator",
      "control",
      "sendKey",
      "separator",
      "remoteDisplay",
      "flexible-space",
      "disconnect",
    ]);
    expect(doc.commands.map((c) => [c.name, c.icon, c.enabled, c.toggle])).toEqual([
      ["connect", "plus", true, false],
      ["control", "cursor-minimal", false, true],
      ["sendKey", "text-box", false, false],
      ["remoteDisplay", "expand", false, false],
      ["disconnect", "logout", false, false],
    ]);
    expect(doc.controls.some((c) => c.type === "Toolbar")).toBe(false);
  });
});
