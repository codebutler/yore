#!/usr/bin/env bun
// Titlebar-menu gate.
//
// A window has no titlebar menu: its title opens the Command Palette, and
// every action is a `Command` the window declares (`window.addCommand`,
// `window.titleCommands`, the toolbar slot). The hooks that once gave a
// window a menu of its own — a document's `extraMenuItems`, the
// `titleMenu` mount option, `installAuxiliaryTitleMenu`, `Window.menu()` —
// are deleted, and so is the palette's bridge that listed their rows. Menubars
// (a row of File / Edit / View / Help … buttons that open menus) are banned
// too. This gate keeps all of it from coming back.
//
// It scans the sources under apps/, sdk/ and shell/. Comment lines are not
// code; tests are skipped (a test asserting that an app no longer passes
// `extraMenuItems` names it in a string). There is no ledger: zero hits.
// Everything else that opens a menu is fine — `Button.menu`, `popupMenu`,
// `openMenu`, `Command.submenu`, DockLayout and Select menus, the tray.
// Wired into `bun run typecheck`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["apps", "sdk", "shell"].map((name) => join(ROOT, name)).filter(existsSync);
const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs"];
const RULE = '.claude/rules/gui-apps.md § "Commands, the title palette and toolbars"';
const MENUBAR_LABELS = ["File", "Edit", "View", "Help", "Movie", "Emulation"];

/** Per-line patterns, each with what to do instead. */
const LINE_RULES = [
  {
    pattern: /\b(extraMenuItems|installAuxiliaryTitleMenu|setTitleMenu|bindLegacyTitleMenu)\b/,
    message: "titlebar-menu hook: give the window Commands and list them with titleCommands",
  },
  {
    pattern: /\btitleMenu\??\s*:/,
    message: "the titleMenu option is gone: every window's title opens its Command Palette",
  },
  {
    pattern: /\b(window|win)\s*\??\.\s*menu\s*\(/,
    message: "Window.menu() is gone: declare Commands with window.addCommand",
  },
];

// The start of a chain whose `.menu(` link is banned: a Button with a
// menubar label, and a Window built in place.
const MENUBAR = new RegExp(
  `new\\s+Button\\s*\\(\\s*(["'\`])(${MENUBAR_LABELS.join("|")})\\1\\s*\\)`,
  "g",
);
const NEW_WINDOW = /new\s+Window\s*\(/g;

/** A comment line (`//`, a block comment's `*` or opener). */
const isComment = (line) => /^\s*(\/\/|\/\*|\*)/.test(line);

/** The index just past the parenthesis matching the one at `open`, or -1. */
function pastParens(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

/** Whether the method chain that starts at `from` (just past a call) has a
 *  `.menu(…)` link; it ends at the first character that is not `.name` or
 *  `.name(…)`. */
function chainHasMenu(source, from) {
  const link = /^\s*\??\.\s*([A-Za-z_$][\w$]*)\s*/;
  let at = from;
  for (;;) {
    const match = link.exec(source.slice(at));
    if (!match) return false;
    at += match[0].length;
    if (source[at] !== "(") continue;
    if (match[1] === "menu") return true;
    at = pastParens(source, at);
    if (at < 0) return false;
  }
}

/**
 * The titlebar-menu hooks in one source file: `{ line, message }` for each
 * (1-based line), in source order.
 * @param {string} source
 * @returns {{ line: number; message: string }[]}
 */
export function findTitlebarMenuHooks(source) {
  const lines = source.split("\n");
  /** @type {{ line: number; message: string }[]} */
  const hits = [];
  const add = (line, message) => {
    if (isComment(lines[line - 1]) || hits.some((hit) => hit.line === line)) return;
    hits.push({ line, message: `${message} (${RULE})` });
  };
  lines.forEach((text, index) => {
    const rule = LINE_RULES.find(({ pattern }) => pattern.test(text));
    if (rule) add(index + 1, rule.message);
  });
  const lineOf = (index) => source.slice(0, index).split("\n").length;
  for (const match of source.matchAll(MENUBAR)) {
    if (chainHasMenu(source, match.index + match[0].length))
      add(lineOf(match.index), `a "${match[2]}" menu button is a menubar: make its items Commands`);
  }
  for (const match of source.matchAll(NEW_WINDOW)) {
    const end = pastParens(source, match.index + match[0].length - 1);
    if (end > 0 && chainHasMenu(source, end))
      add(lineOf(match.index), "Window.menu() is gone: declare Commands with window.addCommand");
  }
  return hits.sort((a, b) => a.line - b.line);
}

/** @param {string} dir @returns {string[]} */
function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "vendor") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.test\.[cm]?[jt]sx?$/.test(name)) continue;
    else if (EXTENSIONS.some((extension) => name.endsWith(extension))) out.push(path);
  }
  return out;
}

if (import.meta.main) {
  const offenders = [];
  for (const dir of DIRS) {
    for (const file of sources(dir)) {
      for (const hit of findTitlebarMenuHooks(readFileSync(file, "utf8")))
        offenders.push(`${file.slice(ROOT.length)}:${hit.line}: ${hit.message}`);
    }
  }
  if (offenders.length) {
    console.error("✗ titlebar-menu gate: windows have no titlebar menus and no menubars:");
    for (const offender of offenders) console.error("  " + offender);
    process.exit(1);
  }
  console.log("✓ titlebar-menu gate: no titlebar-menu hooks or menubars.");
}
