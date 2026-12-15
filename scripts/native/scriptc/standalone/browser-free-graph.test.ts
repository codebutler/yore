// A ScriptC build type-checks every module its entry reaches, type-only
// imports included, against ScriptC's own ES and Node declarations: there is
// no DOM. A browser realization reached from a packaged app's entry is a
// type error there (SC0001: no `Worker`, no `Navigator.serviceWorker`), so
// the build stops before it lowers anything. #2791 did exactly that: the app
// worker client, which every host runs, imported browser-module-worker.ts
// for the page's Blob-worker test, and Glyphs and Calc stopped building.
//
// ScriptC itself cannot run here (a macOS LLVM toolchain built from the
// fork), so this reads the same module graph with TypeScript's own
// resolution and holds it free of browser realizations.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript-api";
import { repository } from "./build.ts";
import { mainEntrySource, writeAppPackage } from "./build-app.ts";

/** Browser realizations: the page's host modules and bootstraps, and the
 *  DOM renderer. None has a meaning in a packaged app. */
const BROWSER_ONLY =
  /^(sdk\/platform\/browser-[^/]+\.ts|shell\/(browser|bootstrap)-[^/]+\.ts|sdk\/platform\/renderer\/dom\/.+)$/;

const options: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ESNext,
  allowJs: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  noEmit: true,
  lib: ["lib.es2025.d.ts"],
  types: [],
};

/** Each browser-only module `roots` reach, with one import chain to it. */
function browserModulesReached(roots: readonly string[]): string[] {
  const program = ts.createProgram({ rootNames: roots, options });
  const name = (file: string) => relative(repository, file).replaceAll("\\", "/");
  // Breadth first over the program's own files, so each chain is a shortest one.
  const parent = new Map<string, string | null>(roots.map((root) => [root, null]));
  const queue = [...roots];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const source = program.getSourceFile(file);
    if (!source) continue;
    for (const imported of ts.preProcessFile(source.text, true, true).importedFiles) {
      const target = ts.resolveModuleName(imported.fileName, file, options, ts.sys).resolvedModule
        ?.resolvedFileName;
      if (!target || parent.has(target) || target.includes("/node_modules/")) continue;
      parent.set(target, file);
      queue.push(target);
    }
  }
  const reached: string[] = [];
  for (const source of program.getSourceFiles()) {
    if (!BROWSER_ONLY.test(name(source.fileName))) continue;
    const chain: string[] = [];
    for (let at: string | null | undefined = source.fileName; at; at = parent.get(at))
      chain.unshift(name(at));
    reached.push(chain.join(" -> "));
  }
  return reached;
}

/** The entry build-app.ts writes for a ScriptC build of app `id`, and the
 *  worker entries ScriptC compiles beside it. */
async function scriptcRoots(id: string, dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const written = await writeAppPackage(id, join(dir, "package.ts"));
  const main = join(dir, "main.ts");
  writeFileSync(main, await mainEntrySource(written, { bun: false }));
  const standalone = (file: string) => fileURLToPath(new URL(file, import.meta.url));
  return [
    main,
    standalone("./bidi-worker.ts"),
    ...(written.kind === "wap" ? [standalone("./wren-worker.ts")] : []),
  ];
}

test("a ScriptC build of Glyphs or Calc reaches no browser realization", async () => {
  const dir = mkdtempSync(join(tmpdir(), "yore-scriptc-graph-"));
  try {
    const roots = [
      ...(await scriptcRoots("glyphs", join(dir, "glyphs"))),
      ...(await scriptcRoots("calc", join(dir, "calc"))),
      // The TypeScript reference Calc (calc/build.ts).
      fileURLToPath(new URL("../calc/main.ts", import.meta.url)),
    ];
    expect(browserModulesReached(roots)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);

test("the graph check sees a browser realization a type-only import reaches", () => {
  const dir = mkdtempSync(join(tmpdir(), "yore-scriptc-graph-"));
  try {
    const entry = join(dir, "entry.ts");
    const browser = join(repository, "sdk/platform/browser-module-worker.ts");
    writeFileSync(entry, `import type {} from ${JSON.stringify(browser)};\n`);
    expect(readFileSync(browser, "utf8")).toContain("Navigator");
    expect(browserModulesReached([entry])).toEqual([
      `${relative(repository, entry)} -> sdk/platform/browser-module-worker.ts`,
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
