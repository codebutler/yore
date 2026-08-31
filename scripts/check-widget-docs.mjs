// Widget-docs gate: every widget the toolkit exports MUST be named in
// .claude/rules/gui-apps.md, so the "grep the rules before hand-rolling"
// habit actually finds it. This is the systemic fix for the drift that let
// agents hand-roll widgets that already existed: DataTable/SearchField/
// SelectList/WebView shipped in sdk/gui/toolkit.ts but were never added to the
// rules (which still listed them as "not yet built"), so a porting agent read
// the doc, believed they didn't exist, and rebuilt them by hand. Add a widget
// to the toolkit → name it in gui-apps.md in the SAME change, or this fails.
// Wired into `bun run typecheck` next to the no-DOM + toolkit-purity gates.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const TOOLKIT = join(ROOT, "sdk", "gui", "toolkit.ts");
const RULES = join(ROOT, ".claude", "rules", "gui-apps.md");

// Genuinely internal base classes / plumbing that apps never name directly.
// Keep this list SHORT and justified — the default is "document it".
const INTERNAL = new Set([
  "Widget", // the abstract base (still mentioned in the doc, but exempt on principle)
]);

const toolkit = readFileSync(TOOLKIT, "utf8");
const rules = readFileSync(RULES, "utf8");

const declared = [...toolkit.matchAll(/export class (\w+) extends \w+/g)].map((match) => match[1]);
const reexported = [
  ...toolkit.matchAll(/export\s*\{\s*R\w+\s+as\s+(\w+)\s*\}\s*from\s*"\.\/widgets\//g),
].map((match) => match[1]);
const exported = [...new Set([...declared, ...reexported])].filter((name) => !INTERNAL.has(name));

// A widget is "documented" if its name appears as a whole word anywhere in
// the rules file (the Table family is covered by its collective enumeration).
const undocumented = exported.filter((name) => !new RegExp(`\\b${name}\\b`).test(rules));

if (undocumented.length) {
  console.error(
    "✗ widget-docs gate: toolkit widgets missing from .claude/rules/gui-apps.md — name each in the components list so agents find it before hand-rolling:",
  );
  for (const name of undocumented) console.error("  " + name);
  process.exit(1);
}
console.log(`✓ widget-docs gate: all ${exported.length} toolkit widgets are named in gui-apps.md.`);
