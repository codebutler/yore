#!/usr/bin/env bun
// JSX-scope gate: JSX is allowed only in a .tsx that imports the React
// bindings (sdk/gui/react.ts).
//
// The transpilers (sw.js, sdk/platform/transpile.ts, Vite) compile JSX in any
// .tsx to `h(…)` calls with the classic runtime, so a file's JSX works only if
// it imports `h` itself. Native toolkit views are fluent widget builders, not
// JSX (.claude/rules/gui-apps.md); React is a second, opt-in way to write a
// view over the same widgets. This gate keeps JSX inside that opt-in: a .tsx
// whose JSX does not come with an import of sdk/gui/react.ts fails here,
// naming the file, instead of failing at load with "h is not defined".
// A file "has JSX" when Sucrase can parse it only with the jsx transform on.
// Wired into `bun run typecheck`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { transform } from "../vendor/sucrase/sucrase.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["apps", "sdk", "shell"]
  .map((name) => join(ROOT, name))
  .filter((dir) => existsSync(dir));

/** @param {string} dir @returns {string[]} */
function tsxFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "vendor") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

/** Whether a .tsx source contains JSX. @param {string} source @param {string} file */
export function hasJsx(source, file) {
  try {
    transform(source, { transforms: ["typescript"], disableESTransforms: true, filePath: file });
    return false;
  } catch {
    transform(source, {
      transforms: ["typescript", "jsx"],
      disableESTransforms: true,
      filePath: file,
    });
    return true;
  }
}

/** Whether a source imports the React bindings. @param {string} source */
export function importsReactBindings(source) {
  return /^\s*import\s[\s\S]*?from\s+["'][^"']*sdk\/gui\/react\.ts["']/m.test(source);
}

const offenders = [];
for (const dir of DIRS) {
  for (const file of tsxFiles(dir)) {
    const source = readFileSync(file, "utf8");
    if (hasJsx(source, file) && !importsReactBindings(source)) offenders.push(relative(ROOT, file));
  }
}

if (offenders.length > 0) {
  console.error("JSX outside the React bindings (import h and Fragment from sdk/gui/react.ts):");
  for (const file of offenders) console.error(`  ${file}`);
  process.exit(1);
}
