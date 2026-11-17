// Toolkit-purity gate: app code never constructs a DOM element by tag name.
// `new Widget("span")`, `new Widget("yore-sidebar-item")`, etc. are banned in
// apps/**/*.ts — every element an app renders must come from a named
// sdk/gui/toolkit.ts component (Span, Sidebar, Table, ContentFrame, …). If a
// primitive is missing, ADD IT TO THE TOOLKIT — that's the whole point.
// Only the toolkit itself (sdk/gui/) and the DOM boundary (sdk/system/windows/toolkit-app.ts)
// may pass tag names. Wired into `bun run typecheck` next to the no-DOM gate.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const APPS_DIR = join(ROOT, "apps");

/** @param {string} dir @returns {string[]} */
function tsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(p);
  }
  return out;
}

const offenders = [];
// The Wrench runtime is app code shared by Wrench and its made apps.
for (const file of [...tsFiles(APPS_DIR), ...tsFiles(join(ROOT, "sdk", "wren", "runtime"))]) {
  const src = readFileSync(file, "utf8");
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(\/\/|\*)/.test(lines[i])) continue; // comments aren't calls
    // Raw tag construction — every element comes from a named component.
    if (/new\s+Widget\s*\(/.test(lines[i])) {
      offenders.push(`${file.slice(ROOT.length)}:${String(i + 1)}: ${lines[i].trim()}`);
    }
    // The public rootCss escape is retired. Apps express styling through
    // fluent methods or a named widget that owns its sheet internally.
    if (/\.rootCss\s*\(/.test(lines[i])) {
      offenders.push(
        `${file.slice(ROOT.length)}:${String(i + 1)}: ${lines[i].trim()} (app-side rootCss)`,
      );
    }
  }
}

if (offenders.length) {
  console.error(
    "✗ toolkit-purity gate: raw `new Widget(tag)` / retired `.rootCss()` in app code — use a named toolkit component instead (add one to sdk/gui/toolkit.ts if it's missing):",
  );
  for (const o of offenders) console.error("  " + o);
  process.exit(1);
}

// No-dom-host gate: the classic `dom-host.js` DOM-bridge file is fully retired
// (the unification pass converted every one into a typed app-local `.ts`
// driver whose native ownership is explicit — atlas/viewer/machines/filer/…).
// A reappearing `dom-host.js` means an app is smuggling untyped DOM code back
// in, invisible to the strict `.ts` typecheck — fail loudly so it becomes a
// typed driver instead.
const domHosts = [];
for (const name of readdirSync(APPS_DIR)) {
  const appDir = join(APPS_DIR, name);
  if (!statSync(appDir).isDirectory()) continue;
  for (const f of readdirSync(appDir)) {
    if (f === "dom-host.js") domHosts.push(`apps/${name}/${f}`);
  }
}
if (domHosts.length) {
  console.error(
    "✗ no-dom-host gate: classic dom-host.js DOM bridges are retired — convert to a typed app-local .ts driver with explicit native ownership (see apps/filer/filer-window.ts):",
  );
  for (const d of domHosts) console.error("  " + d);
  process.exit(1);
}

console.log("✓ toolkit-purity gate: no raw new Widget(tag) or retired rootCss in apps.");
console.log("✓ no-dom-host gate: no classic dom-host.js DOM bridges remain.");
