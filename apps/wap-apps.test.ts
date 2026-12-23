import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
// What every shipped .wap keeps, whichever app it is: every scripting verb
// an app declares is answered by a `static` in its `Verbs` class (the
// dispatcher calls `Verbs.<name>`). Every
// shipped app's Wren also passes Strict type checking: a parameter, field or
// result the language service cannot type is a finding. And each app's own
// tests (its `tests:` files, run as Wrench's Test Explorer runs them) pass:
// what an app does is tested inside the app, not here.

import { beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import type { WrenLanguageService } from "../sdk/wren/language/service.ts";
import { runTests } from "../sdk/wren/runtime/testing/runner.ts";
import { BUILTIN_CONTROLS } from "../sdk/wren/runtime/controls/registry.ts";
import { DESIGNER_CONTROLS } from "../sdk/wren/generated/designer/index.ts";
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
      const verbs = project.project.app.verbs;
      if (!verbs.length) return;
      const code = [...project.modules.map((m) => m.code), ...project.forms.map((f) => f.doc.code)];
      const source = code.find((c) => /\bclass Verbs\b/.test(c));
      for (const verb of verbs)
        expect(
          requiredFixtureValue(source, `${path} requires a Verbs class for ${verb.name}`),
        ).toMatch(new RegExp(`\\bstatic ${verb.name}\\(`));
    });
  }
});

// A look is a designer row, never code (.claude/rules/wrench-apps.md): a
// form's code that restyles one of its designed controls, or the form
// itself, is a row the designer cannot show or edit. Moving it into the
// control's props (or mobile:) row, or adding the row to the toolkit, is the
// fix; there is no ledger.
const LOOK_MEMBERS = [
  "background",
  "foreground",
  "font",
  "size",
  "weight",
  "letterSpacing",
  "lineHeight",
  "textAlign",
  "verticalAlignment",
  "padding",
  "p",
  "padX",
  "padY",
  "padT",
  "padB",
  "padL",
  "padR",
  "padTSafeArea",
  "padBSafeArea",
  "margin",
  "m",
  "marginX",
  "marginY",
  "mT",
  "mB",
  "mL",
  "mR",
  "gap",
  "rounded",
  "bordered",
  "borderColor",
  "borderEdges",
  "border",
  "borderTop",
  "borderBottom",
  "borderLeft",
  "borderRight",
  "noBorder",
  "opacity",
  "tooltip",
  "ariaLabel",
  "backing",
  "pixelated",
  "imageRendering",
  "variant",
  "look",
  "iconName",
  "minW",
  "maxW",
  "minH",
  "maxH",
  "w",
  "h",
];

describe("shipped .wap apps keep their looks in the designer", () => {
  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: no form or UserControl code sets a look on a designed control`, () => {
      const project = load(path);
      const found: string[] = [];
      for (const form of [...project.forms, ...project.userControls]) {
        const receivers = ["this", ...form.doc.controls.map((c) => c.name)];
        const look = new RegExp(
          `\\b(${receivers.join("|")})\\.(${LOOK_MEMBERS.join("|")})\\s*(\\(|=(?!=))`,
          "g",
        );
        form.doc.code.split("\n").forEach((line, i) => {
          if (/^\s*\/\//.test(line)) return;
          for (const m of line.matchAll(look))
            found.push(`${form.doc.form.name}:${String(i + 1)}: ${m[1] ?? ""}.${m[2] ?? ""}`);
        });
      }
      expect(found).toEqual([]);
    });
  }
});

/** Every control the designer places (not a tray kind): a form makes them
 *  from its rows, a list or table from its row or cell template. */
const PLACED_CONTROLS = DESIGNER_CONTROLS.filter((d) => !d.tray).map((d) => d.widget);

describe("shipped .wap apps design their controls", () => {
  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: no form or UserControl code constructs a control`, () => {
      const project = load(path);
      const found: string[] = [];
      const made = new RegExp(`\\b(${PLACED_CONTROLS.join("|")})\\.new\\b`, "g");
      for (const form of [...project.forms, ...project.userControls])
        form.doc.code.split("\n").forEach((line, i) => {
          if (/^\s*\/\//.test(line)) return;
          for (const m of line.matchAll(made))
            found.push(`${form.doc.form.name}:${String(i + 1)}: ${m[0]}`);
        });
      expect(found).toEqual([]);
    });
  }
});

describe("shipped .wap apps store only what Properties shows", () => {
  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: every stored value is a row of its control`, () => {
      const project = load(path);
      const found: string[] = [];
      for (const form of [...project.forms, ...project.userControls])
        for (const control of form.doc.controls) {
          if (!BUILTIN_CONTROLS.has(control.type)) continue;
          const rows = new Set(BUILTIN_CONTROLS.type(control.type).props.map((row) => row.key));
          for (const [where, values] of [
            ["", control.props],
            ["mobile.", control.mobile ?? {}],
          ] as const)
            for (const key of Object.keys(values))
              if (!rows.has(key)) found.push(`${control.name} (${control.type}): ${where}${key}`);
        }
      expect(found).toEqual([]);
    });
  }
});

describe("shipped .wap apps are typed", () => {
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
      const service: WrenLanguageService = createWrenLanguageService({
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
            .map((d) => `${String(d.line)}:${String(d.col)} ${d.code}: ${d.message}`),
        }))
        .filter((r) => r.findings.length);
    };
  }, 60_000);

  for (const path of WAPS) {
    test(`${path.split("/").slice(-2).join("/")}: no Strict findings`, () => {
      expect(check(path)).toEqual([]);
      // The largest (Calendar) takes over 15 s while CI shares its CPUs.
    }, 60_000);
  }
});

describe("shipped .wap apps pass their own tests", () => {
  for (const path of WAPS) {
    const name = path.split("/").slice(-2).join("/");
    const project = load(path);
    if (!project.tests.length) continue;
    test(`${name}: its tests pass`, async () => {
      const results: TestResult[] = [];
      const problems: string[] = [];
      const summary = await runTests({
        project,
        files: project.tests,
        // Four times the default: CI's shared CPUs run a form several times
        // slower than a desk does.
        timeoutMs: 20_000,
        onResult: (r) => {
          results.push(r);
          // Said at once: this test's own timeout would lose it.
          if (r.status !== "pass" && r.status !== "skip")
            console.log(`${name}: ${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`);
        },
        onProblem: (p) => problems.push(JSON.stringify(p)),
        snapshots: {
          read: (snapshot) =>
            Promise.resolve(projectResource(project, snapshotResourceName(snapshot))),
          write: (snapshot) =>
            Promise.reject(new Error(`${name} is missing the snapshot "${snapshot}"`)),
        },
      }).done;
      expect(problems).toEqual([]);
      expect(
        results
          .filter((r) => r.status !== "pass")
          .map((r) => `${r.path.join(" › ")}: ${r.status} ${r.failure?.message ?? ""}`),
      ).toEqual([]);
      expect(summary.passed).toBeGreaterThan(0);
      // Chirp has about 35 tests, each a program of its own.
    }, 240_000);
  }
});
