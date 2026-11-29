#!/usr/bin/env bun
// Renderer-host gate (renderer-boundary audit D7; .claude/rules/platform-layering.md
// § "Renderer-boundary rules", rule 4).
//
// sdk/system, sdk/net, sdk/lib and shell/ do not import
// sdk/platform/renderer/dom/. The tier ladder allows it (platform sits below
// all four), but the DOM renderer is one host's realization: a service or a
// piece of shell chrome that imports it cannot run on the native (Skia)
// desktop, and it reads DOM state where a renderer-neutral contract belongs
// (accent-prefs.ts reading renderer/dom/theme.ts, the window services reading
// the DOM WindowHandle).
//
// shell/ is covered even though it is the composition root. The composition
// root may reach any tier and any internal; that is the ladder's exemption,
// not a host's. shell/ runs on both hosts (desktop-session.ts is the native
// desktop's chrome too), so a shell file that imports the DOM renderer is a
// browser-only file inside shared chrome. Where the browser host is chosen
// (main.ts, boot.ts) the edges are the boot-composition split (audit E1), and
// they leave when one host-neutral boot binds a host.
//
// Type-only imports count: a contract typed by a DOM-renderer module is bound
// to that host just the same. Tests and fixtures are exempt.
//
// Today's edges are listed in scripts/check-renderer-dom-imports.ledger.json,
// each noting the audit finding whose fix deletes it. DELETE-ONLY: a new edge
// fails, and so does a listed edge that no longer exists. `--write-ledger`
// re-seeds it (keeping notes); use it only to delete lines, never to add.

import { collectEdges, runLedgerGate } from "./tree-imports.mjs";

const FROM = /^(sdk\/(system|net|lib)|shell)\//;
const DOM_RENDERER = "sdk/platform/renderer/dom/";

/** Why the edge breaks the rule, or null. */
/** @param {string} from @param {string} to */
export function rendererDomViolation(from, to) {
  if (!FROM.test(from) || !to.startsWith(DOM_RENDERER)) return null;
  return `${from
    .split("/")
    .slice(0, from.startsWith("shell/") ? 1 : 2)
    .join("/")} must not import the DOM renderer`;
}

if (import.meta.main) {
  const root = process.cwd();
  const violations = collectEdges(root, (f) => FROM.test(f))
    .map((e) => ({ ...e, why: rendererDomViolation(e.from, e.to) }))
    .filter((e) => e.why);
  const ok = runLedgerGate({
    root,
    name: "renderer-dom-imports gate",
    ledgerFile: "scripts/check-renderer-dom-imports.ledger.json",
    violations,
    explain:
      "sdk/system, sdk/net, sdk/lib and shell must not import sdk/platform/renderer/dom/ (it binds shared code to the browser host). Read a renderer-neutral contract under sdk/platform/ instead, or have the DOM host bind a seam at boot.",
    ok: (n) =>
      `✓ renderer-dom-imports gate: sdk/system|net|lib and shell avoid renderer/dom/, apart from ${String(n)} ledgered edges (delete-only).`,
  });
  if (!ok) process.exit(1);
}
