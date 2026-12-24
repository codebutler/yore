import { expect, test } from "bun:test";
import { docsOnly } from "./ci-scope.mjs";

test("prose and workflow files need no lint, compile or tests", () => {
  expect(
    docsOnly([
      ".claude/rules/ci-workflows.md",
      ".github/workflows/ci.yml",
      "CLAUDE.md",
      "blog/2026-12-24-a-post.md",
      "blog/assets/a-post/shot.png",
      "docs/linux-desktop.md",
    ]),
  ).toBe(true);
});

test("one file a gate or test reads runs everything", () => {
  for (const file of [
    "docs/wren/SIGNATURES.md", // generated, checked by typecheck
    "docs/buzz-scripting.md", // its Wren examples run
    "docs/superpowers/plans/2026-09-24-ts-tree-map.json",
    "apps/calc/help.md",
    "sdk/gui/toolkit.ts",
    "scripts/ci-scope.mjs",
    "package.json",
    "index.html",
  ]) {
    expect(docsOnly(["blog/2026-12-24-a-post.md", file]), file).toBe(false);
  }
  expect(docsOnly([])).toBe(false);
});
