import { expect, test } from "bun:test";
import ts from "typescript-api";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectGlyphsGraph } from "./glyphs-graph.mjs";

const root = resolve(import.meta.dir, "../../..");

test("real Glyphs factory retains its lifecycle and assets without desktop/Wren/widget catalogs", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(root, "apps/glyphs/index.ts")],
    target: "bun",
    write: false,
    metafile: true,
  });
  expect(result.success).toBe(true);
  const files = Object.keys(result.metafile.inputs);
  for (const file of [
    "apps/glyphs/index.ts",
    "apps/glyphs/view.ts",
    "apps/glyphs/store.ts",
    "sdk/system/windows/internal/toolkit-app.ts",
    "sdk/gui/internal/widgets/sidebar.ts",
    "sdk/gui/internal/widgets/tile-grid.ts",
  ])
    expect(files).toContain(file);
  expect(files.some((file) => /^(shell\/|sdk\/wren\/)/.test(file))).toBe(false);
  expect(files).not.toContain("sdk/system/windows/toolkit-app.ts");
  expect(files).not.toContain("sdk/gui/toolkit.ts");
  expect(files.length).toBeLessThan(300);
});

test("Glyphs type-only imports cannot reintroduce the broad toolkit or browser realization", () => {
  const graph = inspectGlyphsGraph(root);
  expect(graph.failures).toEqual([]);
  // `failures` names what must stay out; this only catches a sudden jump.
  expect(graph.files.length).toBeLessThan(330);
  expect(graph.edges.some((edge) => edge.typeOnly)).toBe(true);
  for (const dependency of [
    'import type { Window } from "../../../sdk/gui/toolkit.ts";',
    'export type { AppFactoryContext } from "../../../sdk/system/apps.ts";',
  ]) {
    const fixture = join(root, "scripts/native/scriptc/glyphs-graph-test.fixture.ts");
    try {
      writeFileSync(fixture, dependency);
      expect(
        inspectGlyphsGraph(root, ["scripts/native/scriptc/glyphs-graph-test.fixture.ts"]).failures
          .length,
      ).toBeGreaterThan(0);
    } finally {
      rmSync(fixture, { force: true });
    }
  }
});

test("targeted Glyphs project excludes DOM, worker and implicit ambient globals", () => {
  const config = ts.readConfigFile(
    join(root, "tsconfig.glyphs.nodom.json"),
    ts.sys.readFile.bind(ts.sys),
  );
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  expect(parsed.errors).toEqual([]);
  expect(parsed.options.types).toEqual([]);
  expect(parsed.options.lib.some((lib) => /dom|webworker/.test(lib))).toBe(false);
  expect(parsed.options.strict).toBe(true);
  expect(parsed.options.noUncheckedIndexedAccess).toBe(true);
  expect(parsed.fileNames).toHaveLength(3);
  const directory = mkdtempSync(join(tmpdir(), "glyphs-forbidden-globals-"));
  try {
    const file = join(directory, "globals.ts");
    writeFileSync(
      file,
      "export {}; document; window; self; navigator; Worker; HTMLElement; OffscreenCanvas; indexedDB; Bun; process;",
    );
    const program = ts.createProgram([file], parsed.options);
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.file?.fileName === file);
    for (const name of [
      "document",
      "window",
      "self",
      "navigator",
      "Worker",
      "HTMLElement",
      "OffscreenCanvas",
      "indexedDB",
      "Bun",
      "process",
    ])
      expect(
        errors.some((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " ").includes(`'${name}'`),
        ),
      ).toBe(true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
