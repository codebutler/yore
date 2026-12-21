// The desktop loads its modules straight into the browser, which resolves no
// package names: a runtime `import … from "zod"` (or `import("zod")`) in a
// module the page reaches fails there, while `bun test` resolves it from
// node_modules and passes. #2425 left one in sdk/wren/runtime/testing/fakes.ts,
// which took down Wrench's live design preview and its Test Explorer in the
// browser with no failing test. Third-party code is vendored and
// imported by path (vendor/<name>/<name>.mjs); type-only imports are erased
// and stay allowed, and so do `node:`/`bun:` modules, which only the native
// host's own files use. The bindings generator (sdk/wren/gen) is build-time
// tooling.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { transpileSource } from "./platform/transpile.ts";

const ROOT = join(import.meta.dir, "..");
const TREES = ["sdk", "apps", "shell"];
/** Build-time tooling under the trees, run by Bun and never loaded by a page. */
const TOOLING = ["sdk/wren/gen/"];
// Scan what the page receives: the service worker's own transpile
// (type-only imports erased, JSX compiled to h(...) calls).
const scanner = new Bun.Transpiler({ loader: "js" });

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "fixtures") sources(path, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.(test|typecheck)\.tsx?$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

test("no module the desktop loads imports a package by name", () => {
  const found: string[] = [];
  for (const tree of TREES)
    for (const file of sources(join(ROOT, tree))) {
      if (TOOLING.some((dir) => relative(ROOT, file).startsWith(dir))) continue;
      const text = readFileSync(file, "utf8");
      for (const { path } of scanner.scanImports(transpileSource(text, file)))
        if (!/^(\.{1,2}\/|\/|node:|bun:|https?:)/.test(path))
          found.push(`${relative(ROOT, file)}: ${path}`);
    }
  expect(found).toEqual([]);
});
