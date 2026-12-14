import { requiredProperty } from "../../sdk/std/testing/required.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// A form's commands and popups in the Wren language service: each command is a
// `Command` getter with a Run slot typed CommandRunEvent, each popup a `Menu`
// getter. (language-provider.test.ts runs the same over every shipped sample.)

import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { completionMembersAt } from "../../sdk/platform/renderer/code-editor-completion.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { AppsRegistry } from "../../sdk/system/scripting/internal/dictionary-model.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import { addCommand, addPopup, setCommandProp } from "../../sdk/wren/runtime/command-model.ts";
import { blankProject, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { wrenchLanguageProvider } from "./language-provider.ts";

const ROOT = join(import.meta.dir, "../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
});

function serviceFor(project: ProjectDoc) {
  return createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
  });
}

function cell(
  svc: ReturnType<typeof serviceFor>,
  p: ProjectDoc,
  unit: string,
  lineText: string,
  expr: string,
) {
  const source = requiredFixtureValue(
    p.forms.find((f) => f.id === unit),
    "apps/wrench/command-language.test.ts requires p.forms.find((f) => f.id === unit)",
  ).doc.code;
  const lines = source.split("\n");
  const line = lines.findIndex((l) => l.includes(lineText)) + 1;
  const pos = {
    line,
    col:
      lines[line - 1].indexOf(lineText) +
      lineText.indexOf(
        requiredFixtureValue(
          expr.split(".").pop(),
          'apps/wrench/command-language.test.ts requires expr.split(".").pop()',
        ),
      ) +
      1,
  };
  const members = completionMembersAt(svc.completionScope(unit), expr.split("."), pos.line);
  return {
    definition: svc.definition(unit, expr, pos),
    hover: svc.hover(unit, expr, pos),
    members: members?.map((m) => m.name) ?? null,
    pos,
  };
}

describe("a form's commands and popups (Plan 4)", () => {
  function commandProject(): ProjectDoc {
    const p = blankProject();
    const form = p.forms[0];
    const code = [
      'import "gui/toolkit" for Window',
      'import "gui/commands" for CommandRunEvent',
      "class Window1 is Window {",
      "  saveRun(e as CommandRunEvent) {",
      "    var tag = e.command.tag",
      '    save.label = "Saved"',
      "    System.print([tag, context.items()])",
      "  }",
      "}",
      "",
    ].join("\n");
    const { doc: withSave } = addCommand(form.doc, {
      parent: null,
      id: "k_save",
      name: "save",
      text: "Save",
    });
    const { doc: withPopup } = addPopup(withSave, { id: "p_ctx", name: "context" });
    const doc = setCommandProp(withPopup, "k_save", "handler", "saveRun");
    return { ...p, forms: [{ ...form, doc: { ...doc, code } }] };
  }

  test("a command is a getter typed Command; a popup, one typed Menu", () => {
    const p = commandProject();
    const members = requiredProperty(
      wrenchLanguageProvider(() => p),
      "classMembers",
      "a command is a getter typed Command; a popup, one typed Menu requires stable method classMembers",
    ).classMembers("Window1");
    expect(members.find((m) => m.name === "save")).toMatchObject({
      kind: "getter",
      typed: "save: Command",
      returns: { kind: "class", name: "Command" },
      definition: { kind: "provider", ref: "control:f_1:k_save" },
    });
    expect(members.find((m) => m.name === "context")).toMatchObject({
      typed: "context: Menu",
      returns: { kind: "class", name: "Menu" },
      definition: { kind: "provider", ref: "control:f_1:p_ctx" },
    });
  });

  test("a command's Run slot is typed CommandRunEvent and shows what it runs", () => {
    const slots = requiredProperty(
      wrenchLanguageProvider(() => commandProject()),
      "handlers",
      "a command's Run slot is typed CommandRunEvent and shows what it runs requires stable method handlers",
    ).handlers("f_1");
    expect(slots.find((h) => h.object === "save")).toMatchObject({
      event: "Run",
      method: "saveRun",
      sample: "CommandRunEvent",
    });
    expect(slots.some((h) => h.object === "context")).toBe(false);
  });

  test("the handler type-checks, e.command is a Command, and its names resolve", () => {
    const p = commandProject();
    const svc = serviceFor(p);
    expect(svc.diagnostics("f_1")).toEqual([]);
    const command = cell(svc, p, "f_1", "var tag = e.command.tag", "e.command");
    expect(command.members).toEqual<unknown>(expect.arrayContaining(["tag", "label", "run"]));
    const save = cell(svc, p, "f_1", 'save.label = "Saved"', "save");
    expect(save.hover?.text).toContain("Command");
    expect(save.definition).toEqual({ kind: "provider", ref: "control:f_1:k_save" });
  });

  test("a rename keeps M2's rule across commands, popups and controls", () => {
    const p = commandProject();
    const svc = serviceFor(p);
    const at = { line: 6, col: 6 };
    expect(svc.symbolAt("f_1", at)?.name).toBe("save");
    expect(svc.prepareRename("f_1", at)).toMatchObject({ symbol: { name: "save" } });
    const popupConflict: unknown = expect.stringMatching(/already a popup named context/);
    expect(svc.rename("f_1", at, "context")).toMatchObject({
      ok: false,
      error: popupConflict,
    });
  });
});
