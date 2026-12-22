import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { buildOutline, createHelpReference, loadMarkdown } from "../../apps/help/store.ts";
import { createWrenCatalog } from "../../apps/help/wren-store.ts";
import { loadWrenLibrary } from "../../sdk/wren/language/library.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import { desktopContentFiles } from "./desktop-content.ts";
import { repository } from "./scriptc/standalone/build.ts";

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repository, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);
const content = desktopContentFiles(tracked);

test("a packaged desktop's Help opens every page from what the package carries", async () => {
  const carried = new Set(content);
  const missing = new Set<string>();
  const read = (path: string) => {
    if (!carried.has(path)) {
      missing.add(path);
      return Promise.reject(new Error(`not carried: ${path}`));
    }
    return readFile(join(repository, path), "utf8");
  };
  const wren = createWrenCatalog(APP_TABLE, read);
  await wren.ensureLoaded();
  const reference = createHelpReference(async (path) => JSON.parse(await read(path)) as unknown);
  await reference.ensureLoaded();
  let pages = 0;
  for (const language of ["ts", "wren"] as const) {
    const outline = buildOutline(APP_TABLE, reference.catalog(), language, wren);
    pages += outline.leaves.length;
    for (const leaf of outline.leaves)
      await loadMarkdown(leaf.id, APP_TABLE, reference.catalog(), language, wren, read).catch(
        () => undefined,
      );
  }
  await loadWrenLibrary(read, APP_TABLE);
  expect([...missing].sort()).toEqual([]);
  expect(pages).toBeGreaterThan(200);
}, 120_000);

test("a packaged desktop carries only the docs something reads", () => {
  const docs = content.filter((path) => path.startsWith("docs/"));
  expect(docs).toContain("docs/terminal.md");
  expect(docs).toContain("docs/wren/index.md");
  const unread = /^docs\/(?:superpowers|gecko|repros|wrench|wren\/declarations)\//;
  expect(docs.filter((path) => unread.test(path))).toEqual([]);
});

test("a package that runs its workers from source keeps the TypeScript", () => {
  expect(content.some((path) => path.endsWith(".ts"))).toBe(false);
  const source = desktopContentFiles(tracked, { typescript: true });
  expect(source).toContain("shell/app-table.ts");
  expect(source.some((path) => path.endsWith(".test.ts"))).toBe(false);
});

test("declared content that is not tracked fails the build", () => {
  expect(() => desktopContentFiles(tracked.filter((path) => path !== "README.md"))).toThrow(
    "not a tracked file: README.md",
  );
});
