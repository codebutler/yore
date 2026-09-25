#!/usr/bin/env node
// Generates apps/help/sdk-index.json — the catalog the Help app's
// "System APIs" section reads to build its Contents tree. Walks the shared
// tree (everything outside the apps: the sdk areas programs build on and the
// shell), excluding tests and vendored code, and records each module's path,
// title, one-line blurb, and exported names (used for cross-reference
// linkifying in the Help app).
//
// No build step runs in CI for the site itself. A `rebuild-catalogs` job on
// main regenerates this file after merge — do not commit it from a PR.
// `bun run build:help-index` still exists for local inspection.
// The script is deterministic (sorted) so re-running on a clean tree
// produces no diff.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { extractExports, extractHeader } from "../apps/help/api-doc.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The shared tree, in the reorganized layout (docs/superpowers/plans/2026-09-24-ts-tree-reorg.md). */
const SHARED_ROOTS = ["sdk/std", "sdk/system", "sdk/net", "sdk/lib", "sdk/wren", "shell"];
const OUT = join(ROOT, "apps/help/sdk-index.json");

// Friendly section labels + display order for known directories. Anything
// not listed falls back to its path and sorts alphabetically after these.
const GROUP_LABELS = {
  "sdk/std": "Standard library",
  "sdk/system": "System services",
  "sdk/net": "Network objects",
  "sdk/lib": "Libraries",
  shell: "Desktop shell",
  "sdk/system/files/internal": "Filesystem (VFS)",
  "shell/taskbar": "Taskbar & tray",
  "shell/desktop": "Desktop",
  "sdk/system/windows/internal": "Window manager",
  "sdk/net/yorelink/internal": "YoreLink",
  "sdk/system/scripting/internal": "Scripting",
  "sdk/system/mail/internal": "Mail service",
  "sdk/net/chat/internal": "Buzz service",
  "sdk/lib/cards": "Card engine",
  "sdk/lib/sh/internal": "Shell",
  "sdk/system/kernel/internal": "Linux kernel",
  "sdk/system/kernel/internal/tty": "TTY",
  "sdk/system/web/internal": "Net: web",
  "sdk/system/neighbors/internal": "Net: filesystem",
  "sdk/system/vnet/internal": "Virtual network",
  "sdk/wren": "Wren scripting",
  "sdk/lib/emulator/internal": "WASM worker",
  "sdk/lib/wasm-fs/internal": "WASM filesystem",
  "sdk/lib/linux/internal": "Linux runtime",
};
const GROUP_ORDER = Object.keys(GROUP_LABELS);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(ROOT, full);
    // sdk/wren/runtime is app code (Wrench and its made apps), not SDK surface.
    if (rel.startsWith("apps") || rel.startsWith("sdk/wren/runtime") || rel.includes("vendor"))
      continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(js|ts)$/.test(name) && !/\.test\.(js|ts)$/.test(name) && !name.endsWith(".d.ts"))
      out.push(rel);
  }
  return out;
}

// First sentence of the module header, with a leading "filename — " / ":"
// prefix stripped, collapsed to one line and trimmed to a blurb length.
function blurbFor(path, source) {
  const header = extractHeader(source).replace(/\s+/g, " ").trim();
  if (!header) return "";
  let text = header.split(/(?<=[.!?])\s/)[0];
  text = text.replace(/^[\w./-]+\.(js|ts)\s*[—:-]\s*/, "");
  return text.length > 120 ? text.slice(0, 117) + "…" : text;
}

const files = SHARED_ROOTS.flatMap((r) => walk(join(ROOT, r))).sort();
/** @type {Map<string, any[]>} */
const byDir = new Map();
for (const path of files) {
  const source = readFileSync(join(ROOT, path), "utf8");
  if (!/^export\s/m.test(source)) continue; // skip side-effect-only modules
  const dir = path.slice(0, path.lastIndexOf("/"));
  const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.(js|ts)$/, "");
  const exports = extractExports(source).map((e) => e.name);
  if (!byDir.has(dir)) byDir.set(dir, []);
  byDir.get(dir).push({ path, title, blurb: blurbFor(path, source), exports });
}

const dirs = [...byDir.keys()].sort((a, b) => {
  const ia = GROUP_ORDER.indexOf(a);
  const ib = GROUP_ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 1e9 : ia) - (ib === -1 ? 1e9 : ib);
  return a.localeCompare(b);
});

const groups = dirs.map((dir) => ({
  id: dir,
  label: GROUP_LABELS[dir] || dir,
  modules: byDir.get(dir).sort((a, b) => a.title.localeCompare(b.title)),
}));

const json = JSON.stringify({ groups }, null, 2) + "\n";
writeFileSync(OUT, json);
// Match the repo's oxfmt formatting so `format:check` stays green (oxfmt
// reflows JSON arrays to fit the line width, which raw JSON.stringify won't).
execFileSync("bunx", ["oxfmt", "--write", relative(ROOT, OUT)], { cwd: ROOT, stdio: "ignore" });
const count = groups.reduce((n, g) => n + g.modules.length, 0);
console.log(`Wrote ${relative(ROOT, OUT)} — ${count} modules across ${groups.length} groups.`);
