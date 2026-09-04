#!/usr/bin/env bun
// Compile every production program under js/ without lib.dom. Renderer and
// native realization may live under sdk/platform; js/ must consume only
// semantic value contracts.

import { spawnSync } from "node:child_process";

const result = spawnSync(
  "bun",
  ["--bun", "tsc", "-p", "tsconfig.programs-nodom.json", "--pretty", "false"],
  { encoding: "utf8" },
);
const output = `${result.stdout || ""}${result.stderr || ""}`;

if (/error TS6053|error TS5083|error TS18003/.test(output)) {
  console.error("✗ program no-DOM compiler configuration failed:\n");
  console.error(output.split("\n").slice(0, 20).join("\n"));
  process.exit(1);
}

const programErrors = output.split("\n").filter((line) => /^js\/.*error TS/.test(line));
if (programErrors.length) {
  console.error("✗ program no-DOM gate: production js/ failed the no-DOM compile.\n");
  for (const line of programErrors) console.error(`  ${line}`);
  process.exit(1);
}

console.log("✓ program no-DOM gate: all production js/ TypeScript is DOM-free.");
