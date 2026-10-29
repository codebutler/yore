#!/usr/bin/env bun
// Compile every production program without lib.dom: the apps (apps), the
// shell, and the sdk areas programs build on (std, system, net, lib, wren;
// sdk/gui has its own gate). Renderer and native realization may live under
// sdk/platform; program code must consume only semantic value contracts.

import { spawnSync } from "node:child_process";
import { compilerFailure } from "./compiler-result.mjs";
import { NESTED_COMPILER_SIGNAL_EXIT_CODE } from "./typecheck-retry.mjs";

const result = spawnSync(
  "bun",
  ["--bun", "tsc", "-p", "tsconfig.programs-nodom.json", "--pretty", "false"],
  { encoding: "utf8" },
);
const output = `${result.stdout || ""}${result.stderr || ""}`;

const failure = compilerFailure(result);
if (failure) {
  console.error(failure);
  process.exit(result.signal ? NESTED_COMPILER_SIGNAL_EXIT_CODE : 1);
}

const programErrors = output
  .split("\n")
  .filter((line) => /^(apps|shell|sdk\/(std|system|net|lib|wren))\/.*error TS/.test(line));
if (programErrors.length) {
  console.error("✗ program no-DOM gate: production program code failed the no-DOM compile.\n");
  for (const line of programErrors) console.error(`  ${line}`);
  process.exit(1);
}

console.log(
  "✓ program no-DOM gate: all production program TypeScript (apps, shell, sdk/{std,system,net,lib,wren}) is DOM-free.",
);
