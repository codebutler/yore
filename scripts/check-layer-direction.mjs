#!/usr/bin/env bun
// Layer-direction gate (plan docs/superpowers/plans/2026-09-24-ts-tree-reorg.md
// § 0 and § 4.4). The tiers, each importing only the tiers before it:
//
//   sdk/std → sdk/platform → sdk/gui → sdk/system → sdk/net, sdk/lib → sdk/wren → apps → shell
//
//   sdk/std       imports nothing but vendor/ (and itself)
//   sdk/platform  never imports system|net|lib|wren|apps|shell; sdk/gui only
//                 as `import type` (the platform-layering rule)
//   sdk/gui       never imports system|net|lib|wren|apps|shell
//   sdk/system    never imports net|lib|wren|apps|shell
//   sdk/net, lib  never import wren|apps|shell
//   sdk/wren      never imports apps|shell (the generated adapters call every
//                 service, so system/net/lib are fine)
//   apps, shell   are the public-imports gate's (apps) or unconstrained (shell,
//                 the composition root)
//
// Paths are judged in the reorganized layout: scripts/tree-imports.mjs
// virtualizes today's js/… paths through the committed map, so the rules and
// the ledger mean the same before, during and after the moves. Type-only
// imports count — layering is about dependency direction, not runtime cost.
// Tests and fixtures are exempt.
//
// Edges the tree has today are listed in
// scripts/check-layer-direction.ledger.json — most are the § 4.1 seams, whose
// PRs delete their lines. DELETE-ONLY: a new edge fails, and so does a listed
// edge that no longer exists. `--write-ledger` re-seeds it (reorg PRs only).

import { collectEdges, runLedgerGate } from "./tree-imports.mjs";

/** The tier of a virtual path, or null (vendor, docs, anything unmapped). */
/** @param {string} path */
export function tierOf(path) {
  const m = /^sdk\/(std|platform|gui|system|net|lib|wren)\//.exec(path);
  if (m) return m[1] === "net" || m[1] === "lib" ? m[1] : m[1];
  if (path.startsWith("apps/")) return "apps";
  if (path.startsWith("shell/")) return "shell";
  return null;
}

/** What each tier must not import. */
/** @type {Record<string, string[] | undefined>} */
const FORBIDDEN = {
  std: ["platform", "gui", "system", "net", "lib", "wren", "apps", "shell"],
  platform: ["system", "net", "lib", "wren", "apps", "shell"],
  gui: ["system", "net", "lib", "wren", "apps", "shell"],
  system: ["net", "lib", "wren", "apps", "shell"],
  net: ["wren", "apps", "shell"],
  lib: ["wren", "apps", "shell"],
  wren: ["apps", "shell"],
};

/** Why the edge breaks the ladder, or null. */
/** @param {string} from @param {string} to @param {boolean} typeOnly */
export function layerViolation(from, to, typeOnly) {
  const a = tierOf(from);
  const b = tierOf(to);
  if (!a || !b || a === b) return null;
  if (a === "platform" && b === "gui" && !typeOnly)
    return "sdk/platform imports sdk/gui at runtime (type-only is allowed)";
  if (FORBIDDEN[a]?.includes(b))
    return `sdk/${a} must not import ${b === "apps" || b === "shell" ? b : `sdk/${b}`}`;
  return null;
}

if (import.meta.main) {
  const root = process.cwd();
  const violations = collectEdges(root, /** @param {string} f */ (f) => f.startsWith("sdk/"))
    .map((e) => ({ ...e, why: layerViolation(e.from, e.to, e.typeOnly) }))
    .filter((e) => e.why);
  const ok = runLedgerGate({
    root,
    name: "layer-direction gate",
    ledgerFile: "scripts/check-layer-direction.ledger.json",
    violations,
    explain:
      "an import points up the tier ladder (std → platform → gui → system → net/lib → wren → apps → shell). Invert it (a hook the higher tier registers) or move the shared piece down.",
    ok: (n) =>
      `✓ layer-direction gate: every sdk/ import points down the tier ladder, apart from ${String(n)} ledgered edges (delete-only).`,
  });
  if (!ok) process.exit(1);
}
