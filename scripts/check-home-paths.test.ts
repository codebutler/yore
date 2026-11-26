import { expect, test } from "bun:test";
import { findHomePaths } from "./check-home-paths.mjs";

test("every quoted /Home literal is reported with its line, comments included", () => {
  const source = [
    'const a = "/Home/Documents";',
    'const b = folder("documents");',
    "// see `/Home/Trash`",
  ].join("\n");
  expect(findHomePaths(source).map((hit) => hit.line)).toEqual([1, 3]);
});

test("a path built from a named folder passes", () => {
  expect(findHomePaths('const p = `${folder("home")}/x`;')).toEqual([]);
});

test("two hits on one line are one report", () => {
  expect(findHomePaths("copy('/Home/a', '/Home/b');")).toHaveLength(1);
});

test("the gate fails on a file with a hit, with no ledger to excuse it", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "home-gate-"));
  await mkdir(join(root, "apps/x"), { recursive: true });
  await writeFile(join(root, "apps/x/a.ts"), 'export const p = "/Home/Documents";\n');
  const run = Bun.spawnSync([
    "bun",
    new URL("./check-home-paths.mjs", import.meta.url).pathname,
    "--root",
    root,
  ]);
  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("apps/x/a.ts:1");
});
