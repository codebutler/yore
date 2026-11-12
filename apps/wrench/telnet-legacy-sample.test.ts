// The legacy Telnet sample (test-fixtures/wrench/legacy-samples/telnet.wrench),
// the Wrench project the shipped Telnet app grew from: its records, its tray
// Store's default data and Strict typing. The shipped app's own tests live in
// apps/telnet/telnet.wap.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "../../sdk/wren/runtime/project-model.ts";

const project = parseProject(
  readFileSync(
    new URL("../../test-fixtures/wrench/legacy-samples/telnet.wrench", import.meta.url),
    "utf8",
  ),
);

test("Telnet declares Favorite as a record, rather than a Wren module", () => {
  expect(
    project.records.find((record) => record.name === "Favorite")?.fields.map((field) => field.name),
  ).toEqual(["name", "host", "port", "description"]);
  expect(project.modules.some((module) => module.name === "Favorites")).toBe(false);
});

test("editing Store default data changes the dialog, including an empty favorites list", async () => {
  const { startTestRun } = await import("../../sdk/wren/runtime/test-run.ts");
  for (const rows of [
    [{ name: "Custom favorite", host: "example.org", port: 2323, description: "My server" }],
    [],
  ]) {
    const edited = {
      ...project,
      project: { ...project.project, startup: "f_connect" },
      forms: project.forms.map((form) =>
        form.id !== "f_connect"
          ? form
          : {
              ...form,
              doc: {
                ...form.doc,
                tray: form.doc.tray.map((item) => ({
                  ...item,
                  props: { ...item.props, initial: JSON.stringify(rows) },
                })),
              },
            },
      ),
    };
    const sample = await startTestRun(edited);
    try {
      expect(sample.get("Connect.favorites", "options")).toBe(rows.length ? "Custom favorite" : "");
      expect(sample.get("Connect.host", "value")).toBe(rows.length ? "example.org" : "");
      expect(sample.get("Connect.port", "value")).toBe(rows.length ? "2323" : "23");
      expect(sample.vm.errors()).toEqual([]);
    } finally {
      sample.vm.dispose();
    }
  }
});

test("every Telnet code unit passes Strict type checking", async () => {
  const { loadWrenLibrary } = await import("../../sdk/wren/language/library.ts");
  const { createWrenLanguageService } = await import("../../sdk/wren/language/service.ts");
  const { wrenchLanguageProvider } = await import("./language-provider.ts");
  const { APP_TABLE } = await import("../../shell/app-table.ts");
  const library = await loadWrenLibrary(
    (path) => Bun.file(new URL(`../../${path}`, import.meta.url)).text(),
    APP_TABLE,
  );
  const service = createWrenLanguageService({
    library: () => library,
    provider: wrenchLanguageProvider(() => project),
    typing: () => "strict",
  });
  for (const unit of [...project.forms, ...project.modules]) {
    expect({ unit: unit.id, diagnostics: service.diagnostics(unit.id) }).toEqual({
      unit: unit.id,
      diagnostics: [],
    });
  }
});
