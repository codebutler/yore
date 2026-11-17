#!/usr/bin/env bun
// Routing must use interface handles and CIDRs, never presentation labels.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = new URL("..", import.meta.url).pathname;
const roots = ["sdk/system/neighbors/internal/overlay.ts", "sdk/system/vnet/internal"];

/** @param {string} path @param {string[]} out */ function collect(path, out) {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) collect(join(path, name), out);
  } else if (path.endsWith(".ts") && !path.endsWith(".test.ts")) {
    out.push(path);
  }
}

/** @param {string} source */ function withoutComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map(/** @param {string} line */ (line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

/** @type {string[]} */
const files = [];
for (const root of roots) collect(join(repoRoot, root), files);
const offenders = files.filter((file) =>
  /\bwan0\b/.test(withoutComments(readFileSync(file, "utf8"))),
);

if (offenders.length) {
  console.error("\u2717 vnet route-name gate: presentation label `wan0` appears in routing code:");
  for (const file of offenders) console.error(`  ${relative(repoRoot, file)}`);
  process.exit(1);
}

console.log(
  `\u2713 vnet route-name gate: ${String(files.length)} routing files use handles/CIDRs, not names.`,
);
