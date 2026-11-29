// The toolbar rule (.claude/rules/gui-apps.md, "Commands, the title palette
// and toolbars"): no app puts Undo, Redo, History, the clipboard
// (Cut/Copy/Paste/Paste Special/Duplicate), Print, Options/Preferences/
// Settings or Help on a toolbar BY DEFAULT. Those commands live in the title
// palette (`window.titleCommands`), the right-click menu and on keyboard
// shortcuts; a user may still place any command from Customize Toolbar.
//
// Two scans. (1) Every `window.toolbar([defaults…], …)` call's defaults array:
// a default must not be an `edit.*`, `doc.*`, `window.*` or `toolbar.*` system
// command, nor an id ending `.print`, `.print-setup`, `.options`,
// `.preferences`, `.help` or `.settings`. (2) The tooltip scan below.
//
// A command PLACED on a toolbar is checked by the defaults scan (by id). A
// secondary toolbar built with `command.toolButton()` takes its tooltip from
// the command's label, so the tooltip scan skips command DECLARATIONS
// (`new Command("id", "Print…")`, and the declaration helpers named in
// COMMAND_DECLARATORS) — a label there is not a button — and a third scan
// fails a `new Command(…, "<forbidden label>")…toolButton()` chain written in
// one expression. A command held in a variable and placed elsewhere is out of
// reach of a static scan; the defaults scan and review cover that.
//
// Known holes (a cheap scan, not a parser): single-quoted ids, a defaults
// array held in a variable (`toolbar(DEFAULTS)`) and ids built from template
// strings are not seen.
//
// A static scan, deliberately cheap: it reads every app source file and
// flags a button whose TOOLTIP names one of those commands — `.tooltip("…")`,
// a `tip:`/`tooltip:` option, or the `helper("icon", "Tooltip", …)` shape
// every app's local toolbar-button factory uses. Menu rows (`label: "Undo"`)
// are exactly where the commands belong, so labels are not scanned. Icons are
// not scanned either: Mail's Reply wears the undo glyph and Scribe's Step Over
// the redo glyph, and neither is Undo/Redo.

import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const APPS = new URL(".", import.meta.url).pathname;

/** A tooltip that names a system command: the command word first, then
 *  anything (an object noun, a shortcut hint). */
const FORBIDDEN =
  /^(Undo|Redo|History|Cut|Copy|Paste|Paste Special|Duplicate|Print|Options|Preferences|Settings|Help)\b/;

/** Callees whose `(id, "Label", …)` call DECLARES a command rather than making
 *  a toolbar button; the two-string-call site skips them so `.tooltip(` and
 *  `tip:` stay fully checked everywhere. */
const COMMAND_DECLARATORS = ["Command", "declare", "designerEdit"];

const TOOLTIP_SITES = [
  /\.tooltip\(\s*"([^"]+)"/g,
  /\b(?:tip|tooltip):\s*"([^"]+)"/g,
  new RegExp(
    `\\b(?!(?:${COMMAND_DECLARATORS.join("|")})\\()\\w+\\(\\s*"[a-z0-9-]+",\\s*"([^"]+)"`,
    "g",
  ),
];

/** A command declared and turned into a button in one expression. */
const COMMAND_TOOL_BUTTON = /new Command\(\s*[^,]+,\s*"([^"]+)"\s*\)[^;]*?\.toolButton\(/g;

/** A `.toolbar([ … ], …)` call whose first argument is an array literal. */
const TOOLBAR_DEFAULTS = /\.toolbar\(\s*\[([^\]]*)\]/g;

/** A toolbar default that is a system command, or a Print/Options/Help id
 *  (`a.print`, or a compound one such as `a.project-preferences`). */
const FORBIDDEN_DEFAULT =
  /^(?:(?:edit|doc|window|toolbar)\.|.*[.-](?:print|print-setup|options|preferences|help|settings)$)/;

/** Default-arrangement entries that are allowed anyway, with the reason. */
const ALLOWED_DEFAULTS: Array<{ file: string; id: string; why: string }> = [
  {
    file: "wrench/view.ts",
    id: "wrench.project-preferences",
    why: "project settings, a domain command",
  },
  {
    file: "machines/view.ts",
    id: "machines.settings",
    why: "per-machine hardware settings",
  },
];

/** Whole directories the rule does not apply to. */
const EXEMPT_APPS: Record<string, string> = {
  // Games: Undo is a game move, not an edit.
};

/** Individual domain commands and explicitly requested layout exceptions. */
const ALLOWED: Array<{ file: string; tooltip: string; why: string }> = [
  {
    file: "buzz/buddy-list-view.ts",
    tooltip: "Preferences",
    why: "requested Buzz layout: Preferences replaces Sign Off in the footer; Sign Out moves to status",
  },
  {
    file: "mail/view.ts",
    tooltip: "Copy full pubkey",
    why: "statusbar affordance that copies your own address, not an Edit ▸ Copy",
  },
  {
    file: "settings-yorenet/server-view.ts",
    tooltip: "History",
    why: "a per-row button in the Live KV table showing that key's stored values",
  },
  {
    file: "atlas/layers-tree.ts",
    tooltip: "History",
    why: "not a button: the History disc's group row in the Layers tree (group(id, label, rows))",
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

/** Source files the defaults scan reads: app TypeScript and Wren programs. */
function programFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...programFiles(path));
    else if (/\.(wap|wrench|wren)$/.test(name)) out.push(path);
  }
  return out;
}

/** The ids a defaults array literal names (string literals only). */
function defaultIds(arrayBody: string): string[] {
  return [...arrayBody.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function defaultViolations(
  root = APPS,
  allowed: typeof ALLOWED_DEFAULTS = ALLOWED_DEFAULTS,
): string[] {
  const found: string[] = [];
  for (const path of [...sourceFiles(root), ...programFiles(root)]) {
    const file = relative(root, path);
    if (EXEMPT_APPS[file.split("/")[0]]) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(TOOLBAR_DEFAULTS)) {
      for (const id of defaultIds(match[1])) {
        if (!FORBIDDEN_DEFAULT.test(id)) continue;
        if (allowed.some((a) => a.file === file && a.id === id)) continue;
        const line = text.slice(0, match.index).split("\n").length;
        found.push(`${file}:${String(line)} default "${id}"`);
      }
    }
  }
  return found;
}

function violations(allowed: typeof ALLOWED = ALLOWED): string[] {
  const found: string[] = [];
  for (const path of sourceFiles(APPS)) {
    const file = relative(APPS, path);
    if (EXEMPT_APPS[file.split("/")[0]]) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(COMMAND_TOOL_BUTTON)) {
      const label = match[1];
      if (!FORBIDDEN.test(label)) continue;
      const line = text.slice(0, match.index).split("\n").length;
      found.push(`${file}:${String(line)} toolButton() of command "${String(label)}"`);
    }
    for (const site of TOOLTIP_SITES) {
      for (const match of text.matchAll(site)) {
        const tooltip = match[1];
        if (!FORBIDDEN.test(tooltip)) continue;
        if (allowed.some((a) => a.file === file && a.tooltip === tooltip)) continue;
        const line = text.slice(0, match.index).split("\n").length;
        found.push(`${file}:${String(line)} "${String(tooltip)}"`);
      }
    }
  }
  return found;
}

describe("toolbar rule", () => {
  test("no default toolbar arrangement holds a system command", () => {
    expect(defaultViolations()).toEqual([]);
  });

  test("the defaults scan catches the shapes it claims to", () => {
    const sample = [
      `window.toolbar(["text.preview", "edit.copy", "doc.save"], { id: "main" });`,
      `win.toolbar(["a.print", "a.tool", "window.close", "a.help"])`,
      `.toolbar(\n  ["wrench.project-preferences", "toolbar.customize", "a.print-setup"],\n)`,
      `window.toolbar(["text.preview", "text.find"], { id: "main" })`,
    ].join("\n");
    const hits = [...sample.matchAll(TOOLBAR_DEFAULTS)]
      .flatMap((m) => defaultIds(m[1]))
      .filter((id) => FORBIDDEN_DEFAULT.test(id));
    expect(hits.sort()).toEqual([
      "a.help",
      "a.print",
      "a.print-setup",
      "doc.save",
      "edit.copy",
      "toolbar.customize",
      "window.close",
      "wrench.project-preferences",
    ]);
  });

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
      [...sample.matchAll(site)].map((m) => m[1]).filter((t) => FORBIDDEN.test(t)),
    );
    expect(hits.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      "History",
      "Print (Ctrl+P)",
      "Undo",
    ]);
  });

  test("command declarations are skipped, but tooltips in the same file are not", () => {
    const sample = [
      `declare("print", "Print…", "Project", { icon: "printer" });`,
      `designerEdit("cut", "Cut", "cut");`,
      `new Command("wrench.x", "Copy")`,
      `new Button().tooltip("Copy")`,
      `helper("copy", "Copy", () => {})`,
    ].join("\n");
    const hits = TOOLTIP_SITES.flatMap((site) =>
      [...sample.matchAll(site)].map((m) => m[1]).filter((t) => FORBIDDEN.test(t)),
    );
    expect(hits.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual(["Copy", "Copy"]);
  });

  test("a forbidden command turned into a button in one expression is caught", () => {
    const bad = `const c = new Command("a.print", "Print…").icon("printer").toolButton();`;
    const ok = `const c = new Command("a.find", "Find").toolButton("tool");\nnew Command("a.print", "Print…").icon("x");`;
    expect([...bad.matchAll(COMMAND_TOOL_BUTTON)].map((m) => m[1])).toEqual(["Print…"]);
    expect([...ok.matchAll(COMMAND_TOOL_BUTTON)].map((m) => m[1])).toEqual(["Find"]);
  });

  test("the defaults walk reports a fixture and honours the allowlist", () => {
    const dir = mkdtempSync(join(tmpdir(), "toolbar-rule-"));
    try {
      mkdirSync(join(dir, "demo"));
      writeFileSync(
        join(dir, "demo", "view.ts"),
        `window.toolbar(["demo.tool", "demo.print", "edit.copy"], { id: "main" });\n`,
      );
      writeFileSync(join(dir, "demo", "p.wap"), `Window.new().toolbar(["demo.help"])\n`);
      expect(defaultViolations(dir, []).sort()).toEqual([
        'demo/p.wap:1 default "demo.help"',
        'demo/view.ts:1 default "demo.print"',
        'demo/view.ts:1 default "edit.copy"',
      ]);
      const allowed = [{ file: "demo/view.ts", id: "demo.print", why: "fixture" }];
      expect(defaultViolations(dir, allowed)).not.toContain('demo/view.ts:1 default "demo.print"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every allowlist entry excuses a violation the scan really finds", () => {
    // An entry the rule would not report anyway (its id or tooltip no longer
    // matches, or the call site is gone) is dead and must be deleted.
    const defaults = defaultViolations(APPS, []);
    for (const { file, id } of ALLOWED_DEFAULTS)
      expect({
        file,
        id,
        reported: defaults.some((v) => v.startsWith(`${file}:`) && v.endsWith(` default "${id}"`)),
      }).toEqual({ file, id, reported: true });
    const tooltips = violations([]);
    for (const { file, tooltip } of ALLOWED)
      expect({
        file,
        tooltip,
        reported: tooltips.some((v) => v.startsWith(`${file}:`) && v.endsWith(` "${tooltip}"`)),
      }).toEqual({ file, tooltip, reported: true });
  });
});
