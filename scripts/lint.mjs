#!/usr/bin/env bun
// `bun run lint` (and lint:fix, lint:strict): Oxlint over apps, sdk, shell and
// scripts, one part after another.
//
// The type-aware half (tsgolint) needs more memory the more files one run has.
// The whole tree at once peaked at 4.4 GB, and the CI runner's container has
// 4500 MiB; GOMEMLIMIT is a target for Go's collector, not a cap.
// Each part is a process of its own, so its memory goes back before the next
// one starts: the largest peaks at 2.7 GB. A part says which files are
// reported on. apps, sdk, shell and scripts have a tsconfig each, and a file is
// still checked in the program of its own one, with everything it imports.
//
// Every part runs, whatever the ones before it found, and the worst exit code
// counts. Options go to each part as they are (`--fix`, `--config …`). With
// paths (`bun run lint sdk/gui/menu.ts`), one run lints those and nothing else.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/** The folders of `sdk/` that are a part each. Whatever else `sdk/` holds is one
 *  more part, so a new folder there is linted without an edit here. */
const LARGE_SDK = ["platform", "system", "wren"];

/** What each run lints, as paths from the repository's root.
 *  @param {readonly string[]} sdkEntries what `sdk/` holds
 *  @returns {string[][]} */
export function lintParts(sdkEntries) {
  const inSdk = (/** @type {boolean} */ large) =>
    sdkEntries.filter((name) => LARGE_SDK.includes(name) === large).map((name) => `sdk/${name}`);
  return [["apps"], ...inSdk(true).map((path) => [path]), inSdk(false), ["shell"], ["scripts"]];
}

/** Oxlint's options whose value may be an argument of its own. */
const TAKES_VALUE =
  /^(-[cAWDf]|--(config|tsconfig|allow|warn|deny|ignore-path|ignore-pattern|max-warnings|format|debug|threads|report-unused-disable-directives-severity))$/;

/** Whether the arguments name what to lint, instead of the whole tree.
 *  @param {readonly string[]} args */
export function namesPaths(args) {
  return args.some((arg, at) => !arg.startsWith("-") && !TAKES_VALUE.test(args[at - 1] ?? ""));
}

/** @param {string[]} part @param {string[]} args @returns {number} its exit code */
function lint(part, args) {
  const result = spawnSync(
    fileURLToPath(new URL("../node_modules/.bin/oxlint", import.meta.url)),
    ["--threads=2", ...args, ...part],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, GOMEMLIMIT: "2GiB", GOMAXPROCS: "2" },
    },
  );
  if (result.error) throw result.error;
  return result.status ?? 128 + constants.signals[result.signal ?? "SIGKILL"];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (namesPaths(args)) process.exit(lint([], args));
  let worst = 0;
  for (const part of lintParts(readdirSync(`${root}sdk`))) {
    const started = performance.now();
    console.log(`lint ${part.join(" ")}`);
    const code = lint(part, args);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(`lint ${part.join(" ")}: exit ${String(code)}, ${seconds}s`);
    worst = Math.max(worst, code);
  }
  process.exit(worst);
}
