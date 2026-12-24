import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { covers, failingFiles, GUEST_PATHS, issueBody, shouldRun } from "./nightly.mjs";

test("a night runs only when main moved past the last green one", () => {
  expect(shouldRun({ event: "schedule", head: "b", lastGreen: "a" })).toBe(true);
  expect(shouldRun({ event: "schedule", head: "a", lastGreen: "a" })).toBe(false);
  expect(shouldRun({ event: "schedule", head: "a", lastGreen: null })).toBe(true);
  expect(shouldRun({ event: "workflow_dispatch", head: "a", lastGreen: "a" })).toBe(true);
});

/** @param {string[]} lines */
const jobLog = (lines) => lines.map((l) => `2026-12-24T09:20:00.1234567Z ${l}`).join("\n");

test("reads the failing files out of a job's log", () => {
  const log = jobLog([
    "##[group]apps/a/one.test.ts:",
    "(pass) fine [1.00ms]",
    "##[endgroup]",
    "##[group]sdk/two.test.ts:",
    "(fail) broken [2.00ms]",
    "##[endgroup]",
    "##[group]sdk/slow.test.ts:",
    "(fail) slow [15000.00ms]",
    "  ^ this test timed out after 15000ms.",
    "✗ sdk/three.test.ts (worker crashed: SIGSEGV)",
    " 1 pass",
    " 2 fail",
  ]);
  expect(failingFiles(log)).toEqual(["sdk/slow.test.ts", "sdk/three.test.ts", "sdk/two.test.ts"]);
  expect(failingFiles(`${log}\n${jobLog(["Isolated single-worker rerun: passed."])}`)).toEqual([
    "sdk/three.test.ts",
    "sdk/two.test.ts",
  ]);
});

test("the issue names jobs, files and commits, and mentions nobody", () => {
  const body = issueBody({
    sha: "bbb",
    since: "aaa",
    runUrl: "https://example.test/run",
    jobs: [
      {
        name: "ci / check (checks, xs)",
        url: "https://example.test/job",
        steps: ["test"],
        files: ["sdk/two.test.ts"],
      },
    ],
    commits: [{ sha: "ccc", title: "fix: `x` for @someone (#12)" }],
    moreCommits: 3,
  });
  expect(body).toContain("[ci / check (checks, xs)](https://example.test/job): test");
  expect(body).toContain("- `sdk/two.test.ts`");
  expect(body).toContain("- ccc `fix: 'x' for @someone (#12)`");
  expect(body).toContain("and 3 more");
});

test("a guest runs when something it covers changed, or when nobody knows", () => {
  const { debian, persistence } = GUEST_PATHS;
  expect(covers(debian, ["apps/linux/view.ts"])).toBe(true);
  expect(covers(debian, ["vendor/unkernel/kernel.wasm"])).toBe(true);
  expect(covers(persistence, ["vendor/unkernel/kernel.wasm"])).toBe(false);
  expect(covers(persistence, ["sdk/lib/linux.ts.bak", "apps/linux-notes.md"])).toBe(false);
  expect(covers(debian, [])).toBe(false);
  expect(covers(debian, null)).toBe(true);
});

test("every path a guest run watches exists", () => {
  const root = join(import.meta.dir, "..");
  for (const path of Object.values(GUEST_PATHS).flat())
    expect(existsSync(join(root, path)), path).toBe(true);
});
