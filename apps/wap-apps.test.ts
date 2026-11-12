// The shipped .wap apps keep the contracts the form conversion could break:
// every scripting verb an app declares is answered by a `static` in its
// `Verbs` class (the dispatcher calls `Verbs.<name>`), and Tasks and Porthole
// keep the toolbar arrangement their commands were designed with. Every
// shipped app's Wren also passes Strict type checking: a parameter, field or
// result the language service cannot type is a finding. And each app's own
// tests (its `tests:` files, run as Wrench's Test Explorer runs them) pass:
// what an app does is tested inside the app, not here.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { runTests } from "../sdk/wren/runtime/testing/runner.ts";
import type { TestResult } from "../sdk/wren/runtime/testing/protocol.ts";
import { projectResource } from "../sdk/wren/runtime/project-model.ts";
import { snapshotResourceName } from "../sdk/wren/runtime/testing/snapshots.ts";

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
      const verbs = project.project.app?.verbs ?? [];
      if (!verbs.length) return;
      const code = [...project.modules.map((m) => m.code), ...project.forms.map((f) => f.doc.code)];
      const source = code.find((c) => /\bclass Verbs\b/.test(c));
      expect(source).toBeDefined();
      for (const verb of verbs) expect(source!).toMatch(new RegExp(`\\bstatic ${verb.name}\\(`));
    });
  }

  function form(file: string, name: string) {
    const doc = load(join(import.meta.dir, file)).forms.find((f) => f.doc.form.name === name)?.doc;
    expect(doc).toBeDefined();
    return doc!;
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

describe("shipped .wap apps are typed", () => {
  type Service = ReturnType<
    typeof import("../sdk/wren/language/service.ts").createWrenLanguageService
  >;
  let check: (path: string) => { unit: string; findings: string[] }[];
  beforeAll(async () => {
    const { loadWrenLibrary } = await import("../sdk/wren/language/library.ts");
    const { createWrenLanguageService } = await import("../sdk/wren/language/service.ts");
    const { wrenchLanguageProvider } = await import("./wrench/language-provider.ts");
    const { APP_TABLE } = await import("../shell/app-table.ts");
    const library = await loadWrenLibrary(
      (path) => Bun.file(new URL(`../${path}`, import.meta.url)).text(),
      APP_TABLE,
    );
    check = (path) => {
      const project = load(path);
      const provider = wrenchLanguageProvider(() => project);
      const service: Service = createWrenLanguageService({
        library: () => library,
        provider,
        typing: () => "strict",
      });
      return provider
        .units()
        .filter((unit) => !unit.imported && !unit.scratch)
        .map((unit) => ({
          unit: unit.id,
          findings: service
            .diagnostics(unit.id)
            .map((d) => `${d.line}:${d.col} ${d.code}: ${d.message}`),
        }))
        .filter((r) => r.findings.length);
    };
  }, 60_000);

  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: no Strict findings`, () => {
      expect(check(path)).toEqual([]);
    });
  }
});

describe("shipped .wap apps pass their own tests", () => {
  for (const path of WAPS) {
    const name = path.split("/").slice(-2).join("/");
    const project = load(path);
    if (!project.tests.length) continue;
    test(
      `${name}: its tests pass`,
      async () => {
        const results: TestResult[] = [];
        const problems: string[] = [];
        const summary = await runTests({
          project,
          files: project.tests,
          onResult: (r) => results.push(r),
          onProblem: (p) => problems.push(JSON.stringify(p)),
          snapshots: {
            read: async (snapshot) => projectResource(project, snapshotResourceName(snapshot)),
            write: async (snapshot) => {
              throw new Error(`${name} is missing the snapshot "${snapshot}"`);
            },
          },
        }).done;
        expect(problems).toEqual([]);
        expect(
          results
            .filter((r) => r.status !== "pass")
            .map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`),
        ).toEqual([]);
        expect(summary.passed).toBeGreaterThan(0);
      },
      60_000,
    );
  }
});
