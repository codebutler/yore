#!/usr/bin/env bun
// Compile every app TypeScript file without DOM libraries. DOM implementation
// files listed in tsconfig.drivers.json are compiled separately with the DOM
// libraries, so only diagnostics from those exact files are filtered here.
// There is no second app-DOM inventory or source scanner.

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const driversConfig = JSON.parse(
  readFileSync(new URL("../tsconfig.drivers.json", import.meta.url), "utf8"),
);
const driverFiles = new Set(driversConfig.files);

const missingDrivers = driversConfig.files.filter(
  (file) => !existsSync(new URL(`../${file}`, import.meta.url)),
);
if (missingDrivers.length) {
  console.error("✗ no-DOM gate: tsconfig.drivers.json lists missing files:");
  for (const file of missingDrivers) console.error(`  ${file}`);
  process.exit(1);
}

const result = spawnSync("bun", ["--bun", "tsc", "-p", "tsconfig.nodom.json"], {
  encoding: "utf8",
});
const output = `${result.stdout || ""}${result.stderr || ""}`;
if (/error TS6053|error TS5083|error TS18003/.test(output)) {
  console.error("✗ no-DOM compiler configuration failed:\n");
  console.error(output.split("\n").slice(0, 20).join("\n"));
  process.exit(1);
}

const appErrors = output
  .split("\n")
  .filter((line) => /^js\/apps\/.*error TS/.test(line))
  .filter((line) => {
    const file = line.slice(0, line.indexOf("("));
    return !driverFiles.has(file);
  });

if (appErrors.length) {
  console.error("✗ no-DOM gate: non-driver app source failed the no-DOM compile.\n");
  for (const line of appErrors) console.error(`  ${line}`);
  process.exit(1);
}

console.log("✓ no-DOM gate: all non-driver app TypeScript is DOM-free.");
