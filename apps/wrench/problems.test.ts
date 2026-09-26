// Wrench's problems through the one Wren language service: the service's
// rules over a form's controls (a misspelt control, a member a control
// hides, a member a control's class lacks) and the provider's own rule (a
// handler-shaped method nothing calls). The shipped samples' gate is
// sdk/wren/language/diagnostics.test.ts.

import { beforeAll, describe, expect, test } from "bun:test";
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
  let doc = addControl(p.forms[0]!.doc, "Button", { rect: { x: 10, y: 10 }, id: "c_b" }).doc;
  doc = addControl(doc, "ListBox", { rect: { x: 10, y: 60 }, id: "c_l" }).doc;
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
    .map((d: LangDiagnostic) => `${d.line}:${d.col} ${d.severity} ${d.code} ${d.message}`);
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
      "3:3 warning hidden-member entries is a ListBox on Form1; this member is hidden by it and never runs.",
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
    Forms.Form1.button1.caption = "x"
  }
}
`;
    expect(problems(form(code))).toEqual([
      "4:13 error unknown-member Button has no member named txet. Did you mean text?",
      "5:13 error unknown-member ListBox has no member named itms. Did you mean items?",
      "6:25 error unknown-member Button has no member named caption.",
    ]);
    // Renamed in the designer, the code still says button1.
    const renamed = form(
      `import "gui/form" for Form
class Form1 is Form {\n  go() { button1.text = "Go" }\n}\n`,
      (p) => replaceForm(p, "f_1", renameControl(p.forms[0]!.doc, "c_b", "okButton")),
    );
    expect(problems(renamed)).toEqual([
      "3:10 error unknown-name Form1 has no member named button1; this line fails when it runs. Did you mean okButton?",
    ]);
  });

  test("the provider's rule: a handler-shaped method no event calls, at its name", () => {
    const code = `import "gui/form" for Form
class Form1 is Form {
  Buton1_Click() {}
  Form1_Load() {}
  button1_Click() {}
  shared_Click() {}
}
`;
    const assigned = (p: ProjectDoc) =>
      replaceForm(p, "f_1", setHandler(p.forms[0]!.doc, ["c_b"], "Click", "shared_Click"));
    expect(problems(form(code, assigned))).toEqual([
      "3:3 warning unreachable-handler No control named Buton1 on Form1; this method never runs.",
      "4:3 warning unreachable-handler The form's events are Form_Load, whatever the form is called; Form1_Load never runs.",
    ]);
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
    return { line: lines.length, col: lines[lines.length - 1]!.length + 1 };
  };

  test("a handler named after the form: rename it to Form_…, through the rename engine", () => {
    const code = "class Form1 is Form {\n  Form1_Load() {}\n}\n";
    const p = form(code);
    const svc = service(p);
    const [fix] = svc.codeActions("f_1", {
      from: at(code, "Form1_Load"),
      to: at(code, "Form1_Load"),
    });
    expect(fix!.title).toBe("Rename to Form_Load");
    expect(fix!.rename).toEqual({ unit: "f_1", at: { line: 2, col: 3 }, name: "Form_Load" });
    const plan = svc.rename("f_1", fix!.rename!.at, fix!.rename!.name!);
    expect(plan.ok && plan.units[0]!.after).toBe("class Form1 is Form {\n  Form_Load() {}\n}\n");
  });

  test("a control that does not exist: rename to the closest one's, or add it", () => {
    const code = "class Form1 is Form {\n  buton1_Click() {}\n  quitNow_Click() {}\n}\n";
    const svc = service(form(code));
    const titles = (needle: string) =>
      svc
        .codeActions("f_1", { from: at(code, needle), to: at(code, needle) })
        .map((a) => [a.title, a.command?.args ?? a.rename?.name]);
    expect(titles("buton1_Click")).toEqual([
      ["Rename to button1_Click", "button1_Click"],
      ["Add a Button named buton1", { unit: "f_1", type: "Button", name: "buton1" }],
    ]);
    expect(titles("quitNow_Click")).toEqual([
      ["Add a Button named quitNow", { unit: "f_1", type: "Button", name: "quitNow" }],
    ]);
  });

  test("Generate Event Handler on a control, into the form's class", () => {
    const code = "class Form1 is Form {\n  go() { entries.clear() }\n}\n";
    const list = service(form(code)).codeActions("f_1", {
      from: at(code, "entries"),
      to: at(code, "entries"),
    });
    const titles = list.filter((a) => a.group === "Generate Event Handler").map((a) => a.title);
    expect(titles).toContain("entries_ItemDoubleClick(e)");
    expect(titles).toContain("entries_KeyDown(e)");
    const dbl = list.find((a) => a.title === "entries_ItemDoubleClick(e)")!;
    expect(dbl.edit!.units[0]!.after).toContain("  entries_ItemDoubleClick(e) {\n    \n  }\n}\n");
  });
});
