#!/usr/bin/env bun
// Decides what a pull request's `check (checks, xs)` run has to do, from the
// changed-files list ci.yml wrote (CI_CHANGED_FILES_PATH). Writes `docs=true`
// to $GITHUB_OUTPUT when every changed file is prose or a workflow: nothing to
// lint, compile or test. Any doubt (no list, a truncated list, a path not
// named here) leaves the output unset, and every step runs.

import { appendFileSync } from "node:fs";
import { readChangedFilesFromEnv } from "./test-selection.mjs";

/** Prose under docs/ that a gate or a test does read: the Wren reference pages
 * and the scripting guides are compiled and run (sdk/wren/corpus.test.ts), and
 * docs/wren/SIGNATURES.md is generated. */
const DOCS_WITH_CODE = /^docs\/(wren\/|buzz-scripting\.md$|cross-app-scripting\.md$)/;

/** True for a file no lint, typecheck or test-suite result depends on, apart
 * from the nightly checks over the blog's pages and media.
 * @param {string} file */
export function isProseOrWorkflow(file) {
  if (file.startsWith("blog/") || file.startsWith(".github/") || file.startsWith(".claude/"))
    return true;
  if (!file.endsWith(".md") || DOCS_WITH_CODE.test(file)) return false;
  return file.startsWith("docs/") || !file.includes("/");
}

/** @param {string[]} files */
export function docsOnly(files) {
  return files.length > 0 && files.every(isProseOrWorkflow);
}

if (import.meta.main) {
  const changed = readChangedFilesFromEnv(process.env);
  if (!changed?.ok) {
    console.log(`Running every step: ${changed?.reason ?? "no changed-files list"}`);
  } else if (docsOnly(changed.files)) {
    console.log("Only prose and workflow files changed: skipping lint, typecheck and tests.");
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, "docs=true\n");
  } else {
    console.log("Code changed: running every step.");
  }
}
