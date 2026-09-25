// The #896 squash shipped `<<<<<<< HEAD` inside kernel-worker.js. That is a
// SyntaxError, so the module worker dies during load — before the in-worker
// fatal reporter registers — and kernel-host.js only logs "[object Event]".
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../../vendor/linux-wasm");

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

test("vendored linux-wasm engine must not contain merge conflict markers", () => {
  const hits: string[] = [];
  for (const f of walk(root)) {
    if (!/\.(js|md|mts)$/.test(f)) continue;
    const src = readFileSync(f, "utf8");
    if (/^<<<<<<< /m.test(src) || /^>>>>>>> /m.test(src)) hits.push(f.slice(root.length + 1));
  }
  expect(hits).toEqual([]);
});
