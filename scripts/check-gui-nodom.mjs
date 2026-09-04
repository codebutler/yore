#!/usr/bin/env bun
// Compile the complete production sdk/gui package without lib.dom.

import { spawnSync } from "node:child_process";

const result = spawnSync("bun", ["--bun", "tsc", "-p", "tsconfig.gui.nodom.json"], {
  encoding: "utf8",
});
const output = `${result.stdout || ""}${result.stderr || ""}`;

if (result.status !== 0) {
  console.error("✗ GUI no-DOM gate: semantic core failed to compile:\n");
  console.error(output);
  process.exit(result.status ?? 1);
}

console.log("✓ GUI no-DOM gate: all production sdk/gui sources compile without lib.dom.");
