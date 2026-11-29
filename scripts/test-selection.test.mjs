import { expect, test } from "bun:test";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { selectTestPaths } from "./test-selection.mjs";

const unrelatedPR = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "pull_request_target",
  CI_MIGRATION_TESTS: "false",
};
const paths = [
  "apps/",
  "sdk/",
  "shell/",
  "scripts/migrate-tree.test.js",
  "./scripts/migrate-toolkit-class-imports.test.js",
  "scripts/toolkit-migration-contract.test.js",
  "scripts/tree-gates.test.js",
  "scripts/migrate-future.test.js",
  "--timeout=15000",
];

test("an unrelated PR omits only known migration fixtures, keeping contracts and flags", () => {
  expect(selectTestPaths(paths, unrelatedPR)).toEqual([
    "apps/",
    "sdk/",
    "shell/",
    "scripts/toolkit-migration-contract.test.js",
    "scripts/tree-gates.test.js",
    "scripts/migrate-future.test.js",
    "--timeout=15000",
  ]);
});

test("local runs, pushes and dispatches keep all tests even with a false filter", () => {
  for (const event of [undefined, "push", "workflow_dispatch", "pull_request"])
    expect(selectTestPaths(paths, { ...unrelatedPR, GITHUB_EVENT_NAME: event })).toEqual(paths);
  expect(selectTestPaths(paths, { ...unrelatedPR, GITHUB_ACTIONS: undefined })).toEqual(paths);
});

test("changed inputs and missing or unexpected filter outputs keep all tests", () => {
  for (const changed of [undefined, "", "true", "FALSE", "0"])
    expect(selectTestPaths(paths, { ...unrelatedPR, CI_MIGRATION_TESTS: changed })).toEqual(paths);
});

const workflowSchema = z.object({
  jobs: z.object({
    checks: z.object({
      steps: z.array(
        z.object({
          id: z.string().optional(),
          with: z.object({ filters: z.string().optional() }).optional(),
        }),
      ),
    }),
  }),
});
const workflow = workflowSchema.parse(
  Bun.YAML.parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")),
);
const filterStep = workflow.jobs.checks.steps.find((step) => step.id === "migrations");
if (!filterStep?.with?.filters) throw new Error("expected migration filter step");
const patterns = z
  .object({ migrations: z.array(z.string()) })
  .parse(Bun.YAML.parse(filterStep.with.filters))
  .migrations.map((pattern) => new Bun.Glob(pattern));
/** @param {string} path */
const triggersMigrations = (path) => patterns.some((pattern) => pattern.match(path));

test("the workflow selects migration fixtures when tooling or compiler inputs change", () => {
  for (const path of [
    ".github/workflows/ci.yml",
    "scripts/migrate-tree.mjs",
    "scripts/tree-map.mjs",
    "scripts/migrate-widgets-lib.mjs",
    "scripts/migrate-toolkit-class-imports.test.js",
    "scripts/test-selection.mjs",
    "scripts/test-preload.js",
    "sdk/gui/widget-kernel.ts",
    "sdk/std/color.ts",
    "sdk/system/windows.ts",
    "vendor/codemirror.mjs",
    "patches/example.patch",
    "tsconfig.json",
    "tsconfig.gui.nodom.json",
    "jsconfig.json",
    "package.json",
    "bun.lock",
    "bun.lockb",
    "bunfig.toml",
    "docs/superpowers/plans/2026-09-24-ts-tree-map.json",
  ])
    expect(triggersMigrations(path), path).toBe(true);
  for (const path of ["apps/calc/engine.ts", "shell/taskbar/index.ts", "blog/new-post.md"])
    expect(triggersMigrations(path), path).toBe(false);
});

test("the default suite includes both the selector and the unconditional live-tree contracts", () => {
  const pkg = z
    .object({ scripts: z.object({ test: z.string() }) })
    .parse(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")));
  const selected = selectTestPaths(pkg.scripts.test.split(" ").slice(2), unrelatedPR);
  expect(selected).toContain("scripts/toolkit-migration-contract.test.js");
  expect(selected).toContain("scripts/test-selection.test.mjs");
  expect(selected.some((path) => /^scripts\/migrate-.*\.test\.js$/.test(path))).toBe(false);
});
