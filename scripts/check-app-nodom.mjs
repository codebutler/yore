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
// the apps are DOM-free.

import { spawnSync } from "node:child_process";

const r = spawnSync("bunx", ["tsc", "-p", "tsconfig.nodom.json"], { encoding: "utf8" });
const out = `${r.stdout || ""}${r.stderr || ""}`;
const appErrors = out.split("\n").filter((l) => /^js\/apps\/.*error TS/.test(l));

if (appErrors.length) {
  console.error("✗ no-DOM gate: toolkit app source must not use the DOM.\n");
  for (const l of appErrors) console.error("  " + l);
  console.error(
    `\n${appErrors.length} DOM reference(s) in app source. Use a toolkit seam instead.`,
  );
  process.exit(1);
}
console.log("✓ no-DOM gate: toolkit apps (tsconfig.nodom.json files) are DOM-free.");
