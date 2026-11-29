#!/usr/bin/env bun
/** @param {string|null|undefined} value */
function outputText(value) {
  return value ?? "";
}
// Read-only audit probes. Reports observations, not a replacement CI gate.
// Run from the repository root: bun scripts/audit-renderer-independence.mjs

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function run(args, env = process.env) {
  const result = spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env,
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return {
    status: result.status,
    signal: result.signal,
    error: result.error?.message,
    output: `${outputText(result.stdout)}${outputText(result.stderr)}`.trim(),
  };
}

const observations = {};
observations.recordingRenderer = run([
  "-e",
  `import { Button, Box } from "./sdk/gui/toolkit.ts";
   import { RecordingRenderer } from "./sdk/gui/widget-kernel.ts";
   const button = new Button("Audit");
   const renderer = new RecordingRenderer();
   const mounted = new Box().child(button).mount(renderer, "audit");
   const snapshot = renderer.mounts[0].root.children[0];
   renderer.commandResults.push({type:"rect",rect:{left:0,top:0,right:80,bottom:24,width:80,height:24}});
   button.text("Changed");
   button.measure();
   mounted.dispose();
   console.log(JSON.stringify({snapshot,patches:renderer.batches,commands:renderer.commands,
     lifecycle:button.lifecycle,document:typeof document,window:typeof window}));`,
]);

observations.browserImport = run([
  "-e",
  `import { viewport } from "./sdk/platform/viewport.ts";
   await import("./sdk/platform/renderer/dom/dom-ui-environment.ts");
   console.log(JSON.stringify({viewport: viewport(), document: typeof document, window: typeof window}));
   // Other browser implementations still have import-time jobs; this audit is
   // specifically checking that importing a renderer no longer selects a host.
   process.exit(0);`,
]);

observations.environmentDefaults = run([
  "-e",
  `import { viewport } from "./sdk/platform/viewport.ts";
   import { fontsReady } from "./sdk/platform/fonts.ts";
   await fontsReady();
   console.log(JSON.stringify({viewport:viewport(),fontsReady:"resolved",document:typeof document}));`,
]);

observations.deferredAutofocus = run([
  "-e",
  `import { Input } from "./sdk/gui/toolkit.ts";
   new Input().autofocus();
   await new Promise((resolve) => setTimeout(resolve, 10));`,
]);

observations.rawCompilers = {};
for (const config of [
  "tsconfig.gui.nodom.json",
  "tsconfig.nodom.json",
  "tsconfig.programs-nodom.json",
]) {
  const result = run(["--bun", "tsc", "-p", config, "--pretty", "false"]);
  const diagnostics = result.output.split("\n").filter((line) => /error TS\d+:/.test(line));
  observations.rawCompilers[config] = {
    status: result.status,
    signal: result.signal,
    error: result.error,
    diagnostics: diagnostics.length,
    programDiagnostics: diagnostics.filter(
      /** @param {string} line */ (line) => line.startsWith("js/"),
    ).length,
    sample: diagnostics.slice(0, 3),
    nonDiagnosticOutput: diagnostics.length ? undefined : result.output,
  };
}

// Simulate a failed compiler launcher without changing installed dependencies.
// The outer process uses the absolute Bun executable; only the gate's child
// command resolves this temporary launcher through PATH.
const scratch = mkdtempSync(join(tmpdir(), "yore-renderer-audit-"));
try {
  writeFileSync(
    join(scratch, "bun"),
    "#!/bin/sh\necho 'error: Script not found \"tsc\"' >&2\nexit 127\n",
    {
      mode: 0o755,
    },
  );
  const env = { ...process.env, PATH: `${scratch}:${process.env.PATH ?? ""}` };
  observations.failedCompilerLaunch = {};
  for (const script of ["check-programs-nodom.mjs", "check-gui-nodom.mjs"]) {
    observations.failedCompilerLaunch[script] = run([`scripts/${script}`], env);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(JSON.stringify(observations, null, 2));
