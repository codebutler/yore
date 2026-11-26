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

test("in a Wren or YAML source, an unquoted /Home that starts a value is reported", () => {
  const source = [
    "        props:",
    "          persist: /Home/Library/Telnet/Favorites.json",
    "          persist: Favorites.json",
    "  - /Home/Documents",
    "// kept in /Home/Library/x",
    "var a = b/Home",
  ].join("\n");
  expect(findHomePaths(source, { unquoted: true }).map((hit) => hit.line)).toEqual([2, 4, 5]);
  // TypeScript keeps the quoted-only rule: an unquoted /Home there is
  // regex or division, never a path.
  expect(findHomePaths(source)).toEqual([]);
});

test("the gate reports a .wap's unquoted persist: /Home path", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const root = await mkdtemp(join(tmpdir(), "home-gate-"));
  await mkdir(join(root, "apps/x"), { recursive: true });
  await writeFile(join(root, "apps/x/x.wap"), "props:\n  persist: /Home/Library/X/a.json\n");
  const run = Bun.spawnSync([
    "bun",
    new URL("./check-home-paths.mjs", import.meta.url).pathname,
    "--root",
    root,
  ]);
  expect(run.exitCode).toBe(1);
  expect(run.stderr.toString()).toContain("apps/x/x.wap:2");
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
