#!/usr/bin/env bun
// No-DOM gate for toolkit apps (sandbox-readiness — docs/app-isolation.md §5).
//
// A toolkit app's own source (js/apps/<id>/*.ts) must never touch the DOM:
// it builds UI through the sdk/gui toolkit and reaches the system only through
// typed seams (tooltip/menu/dialog helpers). The toolkit itself and the
// gui-app bridge ARE the DOM boundary and legitimately use it.
//
// We compile the listed app files under a no-DOM lib (es2022 + webworker, so
// console/setTimeout exist but document/HTMLElement/Element do not). tsc also
// pulls in the imported toolkit/bridge, which error as expected — so we assert
// only on diagnostics whose file lives under js/apps/. Zero app-file errors =
// the apps are DOM-free. (js/lib/toy-shell.ts, the #627 Phase 3 §2
// program-layer frame every nodom toy game reaches transitively, has its OWN
// narrower textual "no DOM type names" contract — a document/window VALUE
// read is fine there — enforced by scripts/check-toyshell-dom.mjs instead;
// widening this tsc-level filter to js/lib/ would wrongly fail it.)
//
// DOM DRIVERS are the one documented exception (the ".hostEl() host + driver"
// seam in .claude/rules/gui-apps.md): a '<name>-window.ts'/'screen-host.ts'/
// engine-driver file is reached transitively from its app's index.ts/view.ts
// even though it isn't in tsconfig.nodom.json's `files` list, so it would
// otherwise still surface (now-genuine) DOM-type errors here once retyped
// against tsconfig.drivers.json's real 'dom' lib. tsconfig.drivers.json's
// `files` list is the single source of truth for "is this file a driver" —
// read it directly rather than keeping a second copy of the list in sync.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const driversConfig = JSON.parse(
  readFileSync(new URL("../tsconfig.drivers.json", import.meta.url)),
);
const driverFiles = new Set(driversConfig.files);

// A missing `files` entry makes tsc bail with TS6053 BEFORE the semantic
// check, so every "error line under js/apps/" filter below would see nothing
// and the gate would pass VACUOUSLY. That exact failure mode hid ~160 real
// DOM references for months (files converted .js→.ts without updating the
// list). Refuse to run against a rotted list, in either config.
const nodomConfig = JSON.parse(readFileSync(new URL("../tsconfig.nodom.json", import.meta.url)));
for (const [name, files] of [
  ["tsconfig.nodom.json", nodomConfig.files],
  ["tsconfig.drivers.json", driversConfig.files],
]) {
  const missing = files.filter((f) => !existsSync(new URL(`../${f}`, import.meta.url)));
  if (missing.length) {
    console.error(
      `✗ no-DOM gate: ${name} lists ${missing.length} nonexistent file(s) — fix the list:`,
    );
    for (const f of missing) console.error("  " + f);
    process.exit(1);
  }
}

const r = spawnSync("bun", ["--bun", "tsc", "-p", "tsconfig.nodom.json"], {
  encoding: "utf8",
});
const out = `${r.stdout || ""}${r.stderr || ""}`;
if (/error TS6053|error TS5083|error TS18003/.test(out)) {
  console.error(
    "✗ no-DOM gate: tsc reported a config/file-resolution error — the semantic check did not run:\n",
  );
  console.error(out.split("\n").slice(0, 20).join("\n"));
  process.exit(1);
}
const appErrors = out
  .split("\n")
  .filter((l) => /^js\/apps\/.*error TS/.test(l))
  .filter((l) => {
    const file = l.slice(0, l.indexOf("("));
    return !driverFiles.has(file);
  });

if (appErrors.length) {
  console.error("✗ no-DOM gate: toolkit app source must not use the DOM.\n");
  for (const l of appErrors) console.error("  " + l);
  console.error(
    `\n${appErrors.length} DOM reference(s) in app source. Use a toolkit seam instead.`,
  );
  process.exit(1);
}
console.log("✓ no-DOM gate: toolkit apps (tsconfig.nodom.json files) are DOM-free.");
