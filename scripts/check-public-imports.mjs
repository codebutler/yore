#!/usr/bin/env bun
// Public-imports gate (plan docs/superpowers/plans/2026-09-24-ts-tree-reorg.md
// § 2.1 rule 2, § 4.4): a program under apps/ imports only
//
//   - its own app directory,
//   - a PUBLIC module: sdk/{std,gui,system,net,lib}/** with no `internal/`
//     path segment,
//   - the Wren tooling programs use (PUBLIC_WREN below),
//   - vendor/.
//
// Everything else — sdk/platform (the private browser realization), a module
// under an internal/ directory, the rest of sdk/wren, shell/, another app —
// is a violation. Paths are judged in the reorganized layout
// (scripts/tree-imports.mjs virtualizes today's js/… paths through the map),
// so this gate means the same thing before, during and after the moves.
//
// The edges programs have today are listed in
// scripts/check-public-imports.ledger.json. The ledger is DELETE-ONLY: a new
// edge fails, and so does a listed edge that no longer exists. Fix an edge by
// importing the public module (add a re-export to the area's public file if
// it lacks one), then delete its line. `--write-ledger` re-seeds it and is
// for the reorg PRs only.

import { collectEdges, runLedgerGate } from "./tree-imports.mjs";

const PUBLIC_AREA = /^sdk\/(std|gui|system|net|lib)\//;
/** The Wren tooling a program may use: the VM, its language service, the
 *  outline and the diagnostics (plan § 4.4), and the app-facing modules of
 *  Wrench's run-time host (sdk/wren/runtime/). The
 *  rest of sdk/wren is private; add a module here only when it is a real
 *  program-facing API, never to silence the gate. */
const PUBLIC_WREN = new Set(
  [
    "index",
    "outline",
    "diagnostics",
    "reference",
    "compile-check",
    "code-outline-view",
    "droplets",
    "not-responding",
    "page-vm",
    "stdlib",
    "debug-protocol",
    "repl",
    "source-lines",
    "runtime/runtime",
    "runtime/project-model",
    "runtime/params",
    "runtime/form-model",
    "runtime/code-model",
    "runtime/command-model",
    "runtime/print-model",
    "runtime/print-view",
    "runtime/terminal-io",
    "runtime/object-model",
    "runtime/prelude",
    "runtime/layout",
    "runtime/state-looks",
    "runtime/form-chrome",
    "runtime/label-targets",
    "runtime/libraries",
    "runtime/controls/registry",
    "runtime/controls/project-controls",
    "runtime/controls/user-control",
    "runtime/controls/code-properties",
    "runtime/surface-model",
    "runtime/record-model",
    "runtime/tray-model",
    "runtime/repeater-model",
    "runtime/spec-model",
    "runtime/controls/types",
    "runtime/controls/appearance",
    "runtime/control-preview",
    "runtime/design-preview",
    "runtime/design-preview-debug",
    // The IDE hands Edit and Continue's planner to its runs (RunInfo).
    "runtime/edit-continue",
    "runtime/testing/runner",
    "runtime/testing/protocol",
    "runtime/testing/test-outline",
    "runtime/testing/snapshots",
  ].map((m) => `sdk/wren/${m}.ts`),
);
/** @param {string} to */
const isPublicWren = (to) => PUBLIC_WREN.has(to) || to.startsWith("sdk/wren/language/");

/** Why `to` is not importable from `from`, or null. */
/** @param {string} from @param {string} to */
export function publicImportViolation(from, to) {
  const app = /^apps\/([^/]+)\//.exec(from)?.[1];
  if (to.startsWith(`apps/${String(app)}/`) || to.startsWith("vendor/")) return null;
  if (to.startsWith("apps/")) return "another app's module";
  if (to.split("/").includes("internal")) return "an internal/ module";
  if (PUBLIC_AREA.test(to)) return null;
  if (isPublicWren(to)) return null;
  if (to.startsWith("sdk/platform/")) return "the private platform layer";
  if (to.startsWith("sdk/wren/")) return "Wren internals";
  if (to.startsWith("shell/")) return "the desktop shell";
  return "not a public module";
}

if (import.meta.main) {
  const root = process.cwd();
  const violations = collectEdges(root, /** @param {string} f */ (f) => f.startsWith("apps/"))
    .map((e) => ({ ...e, why: publicImportViolation(e.from, e.to) }))
    .filter((e) => e.why);
  const ok = runLedgerGate({
    root,
    name: "public-imports gate",
    ledgerFile: "scripts/check-public-imports.ledger.json",
    violations,
    explain:
      "a program imports a module that is not public. Import the area's public file (sdk/{std,gui,system,net,lib}, no internal/) instead.",
    ok: (n) =>
      `✓ public-imports gate: apps import public modules only, apart from ${String(n)} ledgered edges (delete-only).`,
  });
  if (!ok) process.exit(1);
}
