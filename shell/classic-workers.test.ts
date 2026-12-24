// A CLASSIC worker (no `{ type: "module" }`) cannot contain a runtime `import`
// declaration: the browser throws "Cannot use import statement outside a
// module" when it parses the file. `import type` is fine — the transpiler
// erases it. Three engines' workers shipped a value import for two weeks (#971)
// and every launch blue-screened; nothing caught it because tsc accepts the file
// and bun never loads it as a classic script. This does.
import { expect, test } from "bun:test";
import { Glob } from "bun";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
/** `new URL("./x-worker.ts", import.meta.url)` — a worker source by name. */
const WORKER_URL = /new URL\(\s*["']([^"']*worker[^"']*\.tsx?)["']\s*,\s*import\.meta\.url\s*\)/g;

/** The argument text of every `new Worker(...)` call, parens balanced. */
function workerCalls(source: string): string[] {
  const calls: string[] = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf("new Worker(", from);
    if (at < 0) return calls;
    let depth = 0;
    let end = at + "new Worker".length;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    calls.push(source.slice(at, end + 1));
    from = end;
  }
}

/**
 * Worker sources a file spawns CLASSIC. A source named inside a
 * `{ type: "module" }` call is a module worker. Any other worker source in a
 * file that also makes a classic `new Worker(...)` call is treated as classic —
 * that covers the indirect shapes: a `const URL = new URL(...)` passed by name,
 * and a source that is fetched and re-spawned from a Blob (Machines' v86
 * worker, which the first version of this test could not see).
 */
function classicWorkerSources(source: string): string[] {
  // Bun's and Node's own Worker takes a module without being told.
  if (/import \{[^}]*\bWorker\b[^}]*\} from "node:worker_threads"/.test(source)) return [];
  const calls = workerCalls(source);
  const isModule = (call: string) => /type:\s*["']module["']/.test(call);
  if (!calls.some((call) => !isModule(call))) return [];
  const moduleText = calls.filter(isModule).join("\n");
  const targets = new Set<string>();
  for (const match of source.matchAll(WORKER_URL)) {
    const target = match[1];
    if (!moduleText.includes(target)) targets.add(target);
  }
  return [...targets];
}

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
  for (const dir of ["apps", "sdk", "shell"]) {
    for await (const file of new Glob("**/*.{ts,tsx}").scan({ cwd: resolve(ROOT, dir) })) {
      if (file.endsWith(".test.ts")) continue;
      const path = resolve(ROOT, dir, file);
      const source = await Bun.file(path).text();
      const targets = classicWorkerSources(source);
      for (const target of targets) {
        const workerPath = resolve(dirname(path), target);
        if (!(await Bun.file(workerPath).exists())) continue;
        classicWorkers++;
        const imports = runtimeImports(await Bun.file(workerPath).text());
        if (imports.length)
          offenders.push(`${workerPath.slice(ROOT.length + 1)}: ${String(imports[0])}`);
      }
    }
  }
  expect(classicWorkers).toBeGreaterThan(3); // the scan itself must keep finding them
  expect(offenders).toEqual([]);
});
