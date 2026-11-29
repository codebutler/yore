import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Wrench's problems through the one Wren language service: the service's
// rules over a form's controls (a misspelt control, a member a control
// hides, a member a control's class lacks) and over its wiring (an event
// wired to a method nobody wrote, a handler that cannot take its event). A
// method's name means nothing: no rule reads it. The shipped samples' gate is
// sdk/wren/language/diagnostics.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
import { BUILTIN_CONTROLS } from "../../sdk/wren/runtime/controls/registry.ts";
import { join } from "node:path";
import { APP_TABLE } from "../../shell/app-table.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { LangDiagnostic } from "../../sdk/wren/language/types.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import {
  addControl,
  renameControl,
  setCode,
  setFormHandler,
  setHandler,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  blankProject,
  replaceForm,
  type ProjectDoc,
} from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";

const ROOT = join(import.meta.dir, "../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

/** Form1 with a button (`button1`) and a list box (`entries`), and `code`. */
function form(code: string, edit?: (p: ProjectDoc) => ProjectDoc): ProjectDoc {
  const p = blankProject();
  let doc = addControl(p.forms[0].doc, "Button", { rect: { x: 10, y: 10 }, id: "c_b" }).doc;
  doc = addControl(doc, "ListView", { rect: { x: 10, y: 60 }, id: "c_l" }).doc;
  doc = renameControl(doc, "c_l", "entries");
  const out = replaceForm(p, "f_1", setCode(doc, code));
  return edit ? edit(out) : out;
}

function problems(project: ProjectDoc): string[] {
  const svc = createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
  });
  return svc
    .diagnostics("f_1")
    .map(
      (d: LangDiagnostic) =>
        `${String(d.line)}:${String(d.col)} ${d.severity} ${d.code} ${d.message}`,
    );
}

describe("Wrench problems", () => {
  test("M2's lint, now the service's: an unknown name, a member a control hides", () => {
    const code = `import "gui/form" for Form
class Form1 is Form {
  entries { "mine" }
  button1_Click(e) {
    var count = 0
    for (row in entries.items) count = count + 1
    [1, 2].each {|n, m| count = count + n }
    status.text = "%(count)"
    this.text = name + text + e.type
    refresh_()
    Fn.new {|x| x + missing }
  }
  refresh_() {}
}
`;
    expect(problems(form(code))).toEqual([
      "3:3 warning hidden-member entries is a ListView on Form1; this member is hidden by it and never runs.",
      // Wren calls each's block with one value; two parameters fail at run.
      "7:18 warning not-callable each calls its block with 1 value; this block takes 2.",
      "8:5 error unknown-name Form1 has no member named status; this line fails when it runs.",
      "11:21 error unknown-name Form1 has no member named missing; this line fails when it runs.",
    ]);
  });

  test("a control's member, with did you mean; a stale control after a rename", () => {
    const code = `import "gui/form" for Form
class Form1 is Form {
  button1_Click() {
    button1.txet = "Go"
    entries.itms = ["a"]
    Forms.Form1.button1.subtitle = "x"
  }
}
`;
    expect(problems(form(code))).toEqual([
      "4:13 error unknown-member Button has no member named txet. Did you mean text?",
      "5:13 error unknown-member ListView has no member named itms. Did you mean items?",
      "6:25 error unknown-member Button has no member named subtitle.",
    ]);
    // Renamed in the designer, the code still says button1.
    const renamed = form(
      `import "gui/form" for Form
class Form1 is Form {\n  go() { button1.text = "Go" }\n}\n`,
      (p) => replaceForm(p, "f_1", renameControl(p.forms[0].doc, "c_b", "okButton")),
    );
    expect(problems(renamed)).toEqual([
      "3:10 error unknown-name Form1 has no member named button1; this line fails when it runs. Did you mean okButton?",
    ]);
  });

  test("the wiring: a method nobody wrote; a handler that cannot take its event", () => {
    const code = `import "gui/form" for Form
import "gui/toolkit" for KeySample, PressSample, Widget
class Form1 is Form {
  Buton1_Click() {}
  typed(e as KeySample) {}
  wide(e as Widget) {}
  two(a, b) {}
}
`;
    const wired = (p: ProjectDoc) => {
      let doc = setHandler(BUILTIN_CONTROLS, p.forms[0].doc, ["c_b"], "Click", "typed");
      doc = setHandler(BUILTIN_CONTROLS, doc, ["c_b"], "MouseDown", "go");
      doc = setHandler(BUILTIN_CONTROLS, doc, ["c_l"], "Click", "two");
      doc = setFormHandler(doc, "Load", "wide");
      return replaceForm(p, "f_1", doc);
    };
    expect(problems(form(code, wired))).toEqual([
      "3:7 error missing-handler button1's MouseDown is wired to go, which Form1 does not declare.",
      "5:14 warning handler-mismatch button1's Click passes a PressSample, which is not a KeySample.",
      "6:13 warning handler-mismatch Form1's Load passes a FormLoadEvent, which is not a Widget.",
      "7:3 warning handler-mismatch two handles entries's Click, which passes one value: a handler takes one parameter.",
    ]);
    // A handler-shaped name wired to nothing is an ordinary method.
    expect(problems(form(code, wired)).some((p) => p.includes("Buton1_Click"))).toBe(false);
  });

  test("a wrong number of arguments to a control's event and a library method", () => {
    const code = `import "gui/form" for Form
import "std/timers" for Timers
class Form1 is Form {
  go() {
    button1.onClick(1, 2)
    Timers.every(10)
  }
}
`;
    expect(problems(form(code))).toEqual([
      "5:13 error wrong-arity Button.onClick takes 1 argument, not 2.",
      "6:12 error wrong-arity Timers.every takes 2 arguments, not 1.",
    ]);
    // Without the import, Timers is not in scope: an error with its fix.
    expect(problems(form(code.replace('import "std/timers" for Timers\n', "")))).toContain(
      '5:5 error not-imported Timers is in module "std/timers": add import "std/timers" for Timers.',
    );
  });
});

// ── Slice 5: the fixes ─────────────────────────────────────────────────────

describe("Wrench's quick fixes", () => {
  const service = (project: ProjectDoc) =>
    createWrenLanguageService({
      library: () => library,
      provider: wrenchLanguageProvider(() => project),
    });
  const at = (code: string, needle: string) => {
    const lines = code.slice(0, code.indexOf(needle)).split("\n");
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
  };

  test("Generate Event Handler on a control: Wrench wires it (a command)", () => {
    const code = "class Form1 is Form {\n  go() { entries.clear() }\n}\n";
    const list = service(form(code)).codeActions("f_1", {
      from: at(code, "entries"),
      to: at(code, "entries"),
    });
    const generate = list.filter((a) => a.group === "Generate Event Handler");
    expect(generate.map((a) => a.title)).toContain("ItemDoubleClick…");
    expect(generate.find((a) => a.title === "KeyDown…")?.command).toEqual({
      id: "language.newHandler",
      args: { unit: "f_1", object: "entries", event: "KeyDown" },
    });
  });

  test("an event wired to a method nobody wrote: write it, typed and imported", () => {
    const code = 'import "gui/form" for Form\nclass Form1 is Form {\n}\n';
    const p = form(code, (q) =>
      replaceForm(q, "f_1", setHandler(BUILTIN_CONTROLS, q.forms[0].doc, ["c_b"], "Click", "go")),
    );
    const [fix] = service(p).codeActions("f_1", { from: at(code, "Form1"), to: at(code, "Form1") });
    expect(fix.title).toBe("Write go(e as PressSample(of Button))");
    expect(
      requiredFixtureValue(
        fix.edit,
        "an event wired to a method nobody wrote: write it, typed and imported requires fix.edit",
      ).units[0].after,
    ).toBe(
      'import "gui/form" for Form\nimport "gui/toolkit" for PressSample, Button\nclass Form1 is Form {\n  go(e as PressSample(of Button)) {\n    \n  }\n}\n',
    );
  });
});
