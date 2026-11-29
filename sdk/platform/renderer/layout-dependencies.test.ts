import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import ts from "typescript-api";

function checkWithoutHostTypes(entries: readonly string[]) {
  const program = ts.createProgram(
    entries.map((entry) => fileURLToPath(new URL(entry, import.meta.url))),
    {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      strict: true,
      types: [],
      lib: ["lib.es2025.d.ts"],
    },
  );
  const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) => {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    return `${diagnostic.file?.fileName ?? "configuration"}: ${message}`;
  });
  expect(diagnostics).toEqual([]);
  const files = program.getSourceFiles().map((file) => file.fileName);
  expect(files.some((file) => file.includes("/node_modules/yjs/"))).toBe(false);
  expect(files.some((file) => file.endsWith("/renderer/types.ts"))).toBe(false);
}

test("Yoga layout and box geometry typecheck without browser or editor dependencies", () => {
  checkWithoutHostTypes(["./yoga-layout.ts", "./box-geometry.ts"]);
}, 30_000);

test("collaboration data typechecks without the Yjs implementation", () => {
  checkWithoutHostTypes(["../../gui/internal/text-collaboration-contract.ts"]);
}, 30_000);
