import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  buildSelectionIndex,
  selectAffectedTests,
  selectTestPaths,
  selectTestPlan,
} from "./test-selection.mjs";

const REPO_ROOT = join(import.meta.dir, "..");

const legacyUnrelatedPR = {
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "pull_request_target",
  CI_MIGRATION_TESTS: "false",
};

const samplePaths = [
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

/** @param {Record<string, string>} files @param {(root: string) => void} fn */
function withTempRepo(files, fn) {
  const root = mkdtempSync(join(tmpdir(), "pc-test-selection-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("legacy migration filter fallback", () => {
  test("an unrelated PR without CI_CHANGED_FILES_PATH omits only known migration fixtures", () => {
    expect(selectTestPaths(samplePaths, legacyUnrelatedPR)).toEqual([
      "apps/",
      "sdk/",
      "shell/",
      "scripts/toolkit-migration-contract.test.js",
      "scripts/tree-gates.test.js",
      "scripts/migrate-future.test.js",
      "--timeout=15000",
    ]);
  });

  test("local runs, pushes and dispatches keep all tests even with a false legacy filter", () => {
    for (const event of [undefined, "push", "workflow_dispatch", "pull_request"])
      expect(
        selectTestPaths(samplePaths, { ...legacyUnrelatedPR, GITHUB_EVENT_NAME: event }),
      ).toEqual(samplePaths);
    expect(
      selectTestPaths(samplePaths, { ...legacyUnrelatedPR, GITHUB_ACTIONS: undefined }),
    ).toEqual(samplePaths);
  });

  test("changed inputs and missing or unexpected legacy filter outputs keep all tests", () => {
    for (const changed of [undefined, "", "true", "FALSE", "0"])
      expect(
        selectTestPaths(samplePaths, { ...legacyUnrelatedPR, CI_MIGRATION_TESTS: changed }),
      ).toEqual(samplePaths);
  });
});

describe("changed-file dependency graph selection (synthetic repo)", () => {
  const repoFiles = {
    "sdk/core.ts": "export const core = 1;\n",
    "sdk/mid.ts": 'import { core } from "./core.ts";\nexport const mid = core + 1;\n',
    "sdk/unrelated.ts": "export const unrelated = 2;\n",
    "sdk/core.test.ts": 'import { core } from "./core.ts";\nconsole.log(core);\n',
    "apps/alpha/view.ts":
      'import { mid } from "../../sdk/mid.ts";\n// mentions sdk/unrelated.test.ts in a comment\nexport const v = mid;\n',
    "apps/alpha/view.test.ts": 'import { v } from "./view.ts";\nconsole.log(v);\n',
    "apps/alpha/icon.svg": "<svg/>\n",
    "apps/beta/index.ts": 'export const load = () => import("./worker.ts");\n',
    "apps/beta/worker.ts": "export const w = 1;\n",
    "apps/beta/index.test.ts": 'import { load } from "./index.ts";\nconsole.log(load);\n',
    "apps/gamma/a.test.ts": "export {};\n",
    "apps/delta/b.test.ts": "export {};\n",
    "apps/epsilon/c.test.ts": "export {};\n",
    "sdk/unrelated.test.ts":
      'import { unrelated } from "./unrelated.ts";\nconsole.log(unrelated);\n',
    "vendor/widget/runtime.wasm": "wasm",
    "apps/beta/wasm-check.test.ts":
      'import { readFileSync } from "node:fs";\nreadFileSync("vendor/widget/runtime.wasm");\n',
    "test-fixtures/alpha/sample.txt": "hello\n",
    "apps/alpha/fixture.test.ts":
      'import { readdirSync } from "node:fs";\nreaddirSync("test-fixtures/alpha");\n',
    "docs/guide.md": "# Guide\n",
    "sdk/spawned.ts": "export const mid = 3;\n",
    "apps/zeta/spawn.test.ts":
      'spawnSync(process.execPath, ["--eval", `\n  import { mid } from "./sdk/spawned.ts";\n`]);\n',
  };

  test("follows static, transitive, and dynamic imports without comment false positives", () => {
    withTempRepo(repoFiles, (root) => {
      const coreResult = selectAffectedTests(["apps/", "sdk/"], ["sdk/core.ts"], root);
      expect(coreResult.full).toBe(false);
      expect(coreResult.selected).toEqual(["apps/alpha/view.test.ts", "sdk/core.test.ts"]);

      const workerResult = selectAffectedTests(["apps/", "sdk/"], ["apps/beta/worker.ts"], root);
      expect(workerResult.full).toBe(false);
      expect(workerResult.selected).toEqual(["apps/beta/index.test.ts"]);

      // A comment in apps/alpha/view.ts naming sdk/unrelated.test.ts must not link them.
      const alphaResult = selectAffectedTests(["apps/", "sdk/"], ["apps/alpha/view.ts"], root);
      expect(alphaResult.full).toBe(false);
      expect(alphaResult.selected).toEqual(["apps/alpha/view.test.ts"]);
    });
  });

  test("follows literal file and directory references in tests", () => {
    withTempRepo(repoFiles, (root) => {
      const vendorResult = selectAffectedTests(
        ["apps/", "sdk/"],
        ["vendor/widget/runtime.wasm"],
        root,
      );
      expect(vendorResult.full).toBe(false);
      expect(vendorResult.selected).toEqual(["apps/beta/wasm-check.test.ts"]);

      const fixtureResult = selectAffectedTests(
        ["apps/", "sdk/"],
        ["test-fixtures/alpha/sample.txt"],
        root,
      );
      expect(fixtureResult.full).toBe(false);
      expect(fixtureResult.selected).toEqual(["apps/alpha/fixture.test.ts"]);
    });
  });

  test("follows the imports of a program a test runs with --eval", () => {
    withTempRepo(repoFiles, (root) => {
      const result = selectAffectedTests(["apps/", "sdk/"], ["sdk/spawned.ts"], root);
      expect(result.full).toBe(false);
      expect(result.selected).toEqual(["apps/zeta/spawn.test.ts"]);
    });
  });

  test("falls back to owning subtree for deleted files and unreferenced non-JS assets", () => {
    withTempRepo(repoFiles, (root) => {
      const deletedResult = selectAffectedTests(["apps/", "sdk/"], ["apps/alpha/removed.ts"], root);
      expect(deletedResult.full).toBe(false);
      expect(deletedResult.selected).toEqual([
        "apps/alpha/fixture.test.ts",
        "apps/alpha/view.test.ts",
      ]);

      const assetResult = selectAffectedTests(["apps/", "sdk/"], ["apps/alpha/icon.svg"], root);
      expect(assetResult.full).toBe(false);
      expect(assetResult.selected).toEqual([
        "apps/alpha/fixture.test.ts",
        "apps/alpha/view.test.ts",
      ]);
    });
  });

  test("returns zero tests for unrelated markdown docs", () => {
    withTempRepo(repoFiles, (root) => {
      const docResult = selectAffectedTests(["apps/", "sdk/"], ["docs/guide.md"], root);
      expect(docResult.full).toBe(false);
      expect(docResult.selected).toEqual([]);
    });
  });

  test("falls back to full suite on global triggers, truncated diffs, bad JSON, and non-PR events", () => {
    withTempRepo(repoFiles, (root) => {
      for (const trigger of [
        "package.json",
        "bun.lock",
        "bunfig.toml",
        "tsconfig.json",
        "tsconfig.gui.nodom.json",
        "jsconfig.json",
        "patches/example.patch",
        ".github/workflows/ci.yml",
        "scripts/test-preload.js",
        "scripts/test-selection.mjs",
      ]) {
        const res = selectAffectedTests(["apps/", "sdk/"], [trigger], root);
        expect(res.full, trigger).toBe(true);
      }

      const changedPath = join(root, "changed.json");
      const prEnv = {
        GITHUB_ACTIONS: "true",
        GITHUB_EVENT_NAME: "pull_request_target",
        CI_CHANGED_FILES_PATH: changedPath,
      };

      writeFileSync(changedPath, JSON.stringify({ truncated: true, files: ["docs/guide.md"] }));
      expect(selectTestPlan(["apps/", "sdk/"], prEnv, { root }).mode).toBe("full");

      writeFileSync(changedPath, "not-json");
      expect(selectTestPlan(["apps/", "sdk/"], prEnv, { root }).mode).toBe("full");

      writeFileSync(
        changedPath,
        JSON.stringify({ truncated: false, files: ["apps/alpha/view.ts"] }),
      );
      const scopedPlan = selectTestPlan(["--timeout=15000", "apps/", "sdk/"], prEnv, { root });
      expect(scopedPlan.mode).toBe("scoped");
      expect(scopedPlan.flags).toEqual(["--timeout=15000"]);
      expect(scopedPlan.paths).toEqual(["apps/alpha/view.test.ts"]);

      for (const event of [undefined, "push", "workflow_dispatch", "pull_request"]) {
        expect(
          selectTestPlan(["apps/", "sdk/"], { ...prEnv, GITHUB_EVENT_NAME: event }, { root }).mode,
        ).toBe("full");
      }
    });
  });
});

describe("repository integration & ci.yml wiring", () => {
  const pkg = z
    .object({ scripts: z.object({ test: z.string() }) })
    .parse(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")));
  const suiteArgs = pkg.scripts.test.split(/\s+/).slice(2);
  /** @type {ReturnType<typeof buildSelectionIndex> | undefined} */
  let repoIndex;
  beforeAll(() => {
    repoIndex = buildSelectionIndex(suiteArgs, REPO_ROOT);
  }, 30_000);

  test("scopes a single-app change while retaining app/repo contract checks", () => {
    const res = selectAffectedTests(
      suiteArgs,
      ["apps/settings-display/view.ts"],
      REPO_ROOT,
      repoIndex,
    );
    expect(res.full).toBe(false);
    expect(res.selected.length).toBeGreaterThan(0);
    expect(res.selected.length).toBeLessThan(20);
    expect(res.selected).toContain("apps/toolbar-rule.test.ts");
    expect(res.selected).toContain("sdk/gui/focus-ring-rule.test.ts");
    expect(res.selected).toContain("scripts/toolkit-migration-contract.test.js");
    expect(res.selected).not.toContain("apps/wrench/samples.test.ts");
    expect(res.selected).not.toContain("scripts/atlas/tiger/disc.test.ts");

    // Editing manifest.ts itself still flows through shell/app-table.ts.
    const manifestRes = selectAffectedTests(
      suiteArgs,
      ["apps/settings-display/manifest.ts"],
      REPO_ROOT,
      repoIndex,
    );
    expect(manifestRes.full).toBe(false);
    expect(manifestRes.selected).toContain("shell/native-app-table.test.ts");
    // It reads APP_TABLE only inside the program it runs with --eval.
    expect(manifestRes.selected).toContain("shell/desktop-session-tray.test.ts");
  });

  test("selects contract and non-JS subsystem tests for config, workflows, Rust, and .wap edits", () => {
    const e2eRes = selectAffectedTests(
      suiteArgs,
      [".github/workflows/e2e.yml"],
      REPO_ROOT,
      repoIndex,
    );
    expect(e2eRes.full).toBe(false);
    expect(e2eRes.selected).toContain("scripts/e2e/check-guest-filter.test.js");

    const lintRes = selectAffectedTests(suiteArgs, [".oxlintrc.json"], REPO_ROOT, repoIndex);
    expect(lintRes.full).toBe(false);
    expect(lintRes.selected).toContain("scripts/lint-config.test.mjs");

    const rustRes = selectAffectedTests(
      suiteArgs,
      ["sdk/platform/native/yore-native/src/skia/metal.rs"],
      REPO_ROOT,
      repoIndex,
    );
    expect(rustRes.full).toBe(false);
    expect(rustRes.selected.some((p) => p.startsWith("sdk/platform/native/"))).toBe(true);
    expect(rustRes.selected.some((p) => p.startsWith("scripts/native/"))).toBe(true);

    const wapRes = selectAffectedTests(suiteArgs, ["apps/calc/calc.wap"], REPO_ROOT, repoIndex);
    expect(wapRes.full).toBe(false);
    expect(wapRes.selected).toContain("apps/wap-apps.test.ts");
    expect(wapRes.selected).toContain("sdk/wren/format.test.ts");

    const blogRes = selectAffectedTests(
      suiteArgs,
      ["blog/2026-12-05-three-errors-were-the-first-wave.md"],
      REPO_ROOT,
      repoIndex,
    );
    expect(blogRes.full).toBe(false);
    expect(blogRes.selected).toEqual([]);
  });

  test("ci.yml fetches PR changed files safely and passes CI_CHANGED_FILES_PATH to test", () => {
    const workflowSchema = z.object({
      jobs: z.object({
        checks: z.object({
          steps: z.array(
            z.object({
              id: z.string().optional(),
              name: z.string().optional(),
              if: z.string().optional(),
              "continue-on-error": z.boolean().optional(),
              env: z.record(z.string(), z.string()).optional(),
              run: z.string().optional(),
            }),
          ),
        }),
      }),
    });
    const workflow = workflowSchema.parse(
      Bun.YAML.parse(readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8")),
    );
    const steps = workflow.jobs.checks.steps;
    const fetchIdx = steps.findIndex((s) => s.id === "changed-files");
    const installIdx = steps.findIndex((s) => s.run?.includes("bun install"));
    const testStep = steps.find((s) => s.name === "test");

    expect(fetchIdx).toBeGreaterThan(-1);
    expect(installIdx).toBeGreaterThan(fetchIdx);
    const fetchStep = steps[fetchIdx];
    expect(fetchStep?.["continue-on-error"]).toBe(true);
    expect(fetchStep?.if).toContain("pull_request_target");
    expect(fetchStep?.run).toContain(">= 3000");
    expect(fetchStep?.run).toContain("previous_filename");
    expect(testStep?.env?.CI_CHANGED_FILES_PATH).toContain("steps.changed-files.outcome");
    expect(testStep?.env?.GITHUB_TOKEN).toBeUndefined();
  });
});
