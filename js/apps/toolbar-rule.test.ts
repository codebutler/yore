// The toolbar rule (.claude/rules/gui-apps.md, "Toolbars carry tools, not
// system commands"): no app puts Undo, Redo, History, the clipboard
// (Cut/Copy/Paste/Paste Special/Duplicate), Print, Options/Preferences/
// Settings or Help on a toolbar. Those commands live in the titlebar menu,
// the right-click menu and on keyboard shortcuts.
//
// A static scan, deliberately cheap: it reads every app source file and
// flags a button whose TOOLTIP names one of those commands — `.tooltip("…")`,
// a `tip:`/`tooltip:` option, or the `helper("icon", "Tooltip", …)` shape
// every app's local toolbar-button factory uses. Menu rows (`label: "Undo"`)
// are exactly where the commands belong, so labels are not scanned. Icons are
// not scanned either: Mail's Reply wears the undo glyph and Scribe's Step Over
// the redo glyph, and neither is Undo/Redo.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const APPS = new URL(".", import.meta.url).pathname;

/** A tooltip that names a system command: the command word first, then
 *  anything (an object noun, a shortcut hint). */
const FORBIDDEN =
  /^(Undo|Redo|History|Cut|Copy|Paste|Paste Special|Duplicate|Print|Options|Preferences|Settings|Help)\b/;

const TOOLTIP_SITES = [
  /\.tooltip\(\s*"([^"]+)"/g,
  /\b(?:tip|tooltip):\s*"([^"]+)"/g,
  /\b\w+\(\s*"[a-z0-9-]+",\s*"([^"]+)"/g,
];

/** Whole directories the rule does not apply to. */
const EXEMPT_APPS: Record<string, string> = {
  // Games: Undo is a game move, not an edit.
  solitaire: "game — Undo takes back a move",
  hearts: "game",
  // Pending: the wrench-toolbar-cleanup branch applies the rule to Wrench
  // (with the toolkit's menu-button and overflow work). Delete this entry
  // when that lands.
  wrench: "pending wrench-toolbar-cleanup",
};

/** Individual buttons whose tooltip starts with a command word but whose
 *  action is the app's own domain command, not the system one. */
const ALLOWED: Array<{ file: string; tooltip: string; why: string }> = [
  {
    file: "mail/view.ts",
    tooltip: "Copy full pubkey",
    why: "statusbar affordance that copies your own address, not an Edit ▸ Copy",
  },
  {
    file: "beacon/view.ts",
    tooltip: "Copy a link to your feed",
    why: "the Share Feed command; its result happens to go to the clipboard",
  },
  {
    file: "settings-yorenet/server-view.ts",
    tooltip: "History",
    why: "a per-row button in the Live KV table showing that key's stored values",
  },
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function violations(): string[] {
  const found: string[] = [];
  for (const path of sourceFiles(APPS)) {
    const file = relative(APPS, path);
    if (EXEMPT_APPS[file.split("/")[0]!]) continue;
    const text = readFileSync(path, "utf8");
    for (const site of TOOLTIP_SITES) {
      for (const match of text.matchAll(site)) {
        const tooltip = match[1]!;
        if (!FORBIDDEN.test(tooltip)) continue;
        if (ALLOWED.some((a) => a.file === file && a.tooltip === tooltip)) continue;
        const line = text.slice(0, match.index).split("\n").length;
        found.push(`${file}:${line} "${tooltip}"`);
      }
    }
  }
  return found;
}

describe("toolbar rule", () => {
  test("no app toolbar button is Undo/Redo/History/clipboard/Print/Options/Help", () => {
    expect(violations()).toEqual([]);
  });

  test("the scan catches the shapes it claims to", () => {
    const sample = [
      `.child(plainButton("undo", "Undo", () => {}))`,
      `new ToolButton().icon("clock").tooltip("History")`,
      `toolbarBtn({ icon: "printer", label: "Print", tip: "Print (Ctrl+P)" })`,
      `menuItem({ label: "Undo" })`,
    ].join("\n");
    const hits = TOOLTIP_SITES.flatMap((site) =>
      [...sample.matchAll(site)].map((m) => m[1]!).filter((t) => FORBIDDEN.test(t)),
    );
    expect(hits.sort()).toEqual(["History", "Print (Ctrl+P)", "Undo"]);
  });

  test("every allowlist entry still matches something", () => {
    for (const { file, tooltip } of ALLOWED) {
      expect(readFileSync(join(APPS, file), "utf8")).toContain(`"${tooltip}"`);
    }
  });
});
