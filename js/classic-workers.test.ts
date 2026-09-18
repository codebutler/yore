// A CLASSIC worker (no `{ type: "module" }`) cannot contain a runtime `import`
// declaration: the browser throws "Cannot use import statement outside a
// module" when it parses the file. `import type` is fine — the transpiler
// erases it. BoxedWine's worker shipped a value import for two weeks (#971) and
// every launch blue-screened; nothing caught it because tsc accepts the file
// and bun never loads it as a classic script. This does.
import { expect, test } from "bun:test";
import { Glob } from "bun";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const SPAWN =
  /new Worker\(\s*new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)\s*(,\s*\{[^}]*\})?\s*\)/g;
const URL_CONST = /const (\w+) = new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;

/** Runtime import/export-from declarations at the start of a line. */
function runtimeImports(source: string): string[] {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  for (const match of stripped.matchAll(/^import\s+(?!type\b)[^;]*?from\s+["'][^"']+["']/gm)) {
    found.push(match[0].replace(/\s+/g, " ").slice(0, 80));
  }
  for (const match of stripped.matchAll(/^import\s+["'][^"']+["']/gm)) found.push(match[0]);
  return found;
}

test("no classic worker contains a runtime import declaration", async () => {
  const offenders: string[] = [];
  let classicWorkers = 0;
  for (const dir of ["js", "sdk"]) {
    for await (const file of new Glob("**/*.{ts,tsx}").scan({ cwd: resolve(ROOT, dir) })) {
      if (file.endsWith(".test.ts")) continue;
      const path = resolve(ROOT, dir, file);
      const source = await Bun.file(path).text();
      const targets: string[] = [];
      for (const match of source.matchAll(SPAWN)) {
        if (!/type:\s*["']module["']/.test(match[2] ?? "")) targets.push(match[1] ?? "");
      }
      // `const WORKER_URL = new URL("./x.ts", import.meta.url)` … `new Worker(WORKER_URL)`
      for (const match of source.matchAll(URL_CONST)) {
        const classic = new RegExp(`new Worker\\(\\s*${match[1]}\\s*\\)`).test(source);
        if (classic) targets.push(match[2] ?? "");
      }
      for (const target of targets) {
        const workerPath = resolve(dirname(path), target);
        if (!(await Bun.file(workerPath).exists())) continue;
        classicWorkers++;
        const imports = runtimeImports(await Bun.file(workerPath).text());
        if (imports.length) offenders.push(`${workerPath.slice(ROOT.length + 1)}: ${imports[0]}`);
      }
    }
  }
  expect(classicWorkers).toBeGreaterThan(3); // the scan itself must keep finding them
  expect(offenders).toEqual([]);
});
