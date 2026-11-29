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
// It scans the sources under apps/, sdk/ and shell/:
// - TypeScript and JavaScript for the hooks, `window.menu(…)`, a
//   `new Window(…)` chain with `.menu(…)`, and a menubar button;
// - Wren (`.wren`, and the code in `.wap` / `.wrench` projects) for a
//   menubar button (`Button.new("File")…​.menu(…)` or `.menu = …`).
// A menubar button is matched by its LITERAL label in the constructor, with a
// `.menu` link in the same call chain. A label set later (`.text("File")`, a
// variable, a helper such as `menuButton("File", m)`) is not seen: the gate is
// a tripwire for the obvious form, not a proof. Comments are not code (whole
// comment lines and trailing `//` comments are ignored); tests are skipped (a
// test asserting that an app no longer passes `extraMenuItems` names it in a
// string). There is no ledger: zero hits. Everything else that opens a menu
// is fine — `Button.menu`, `popupMenu`, `openMenu`, `Command.submenu`,
// DockLayout and Select menus, the tray. Wired into `bun run typecheck`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["apps", "sdk", "shell"].map((name) => join(ROOT, name)).filter(existsSync);
const TS_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs"];
const WREN_EXTENSIONS = [".wren", ".wap", ".wrench"];
const RULE = '.claude/rules/gui-apps.md § "Commands, the title palette and toolbars"';
const MENUBAR_LABELS = ["File", "Edit", "View", "Help", "Movie", "Emulation"];

/** Per-line patterns (TypeScript), each with what to do instead. */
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

const LABELS = MENUBAR_LABELS.join("|");
// The start of a chain whose `.menu` link is banned: a Button with a menubar
// label (TypeScript `new Button("File")`, Wren `Button.new("File")`), and a
// TypeScript Window built in place.
const TS_MENUBAR = new RegExp(`new\\s+Button\\s*\\(\\s*(["'\`])(${LABELS})\\1\\s*\\)`, "g");
const WREN_MENUBAR = new RegExp(`\\bButton\\s*\\.\\s*new\\s*\\(\\s*(")(${LABELS})"\\s*\\)`, "g");
const NEW_WINDOW = /new\s+Window\s*\(/g;

/** A comment line (`//`, a block comment's `*` or opener). */
/** @param {string} line */
const isComment = (line) => /^\s*(\/\/|\/\*|\*)/.test(line);

/** Skips the string literal opening at `i`; returns the index of its closing quote. */
/** @param {string} source @param {number} i */
function skipString(source, i) {
  const quote = source[i];
  for (i++; i < source.length && source[i] !== quote; i++) if (source[i] === "\\") i++;
  return i;
}

/** The line without a trailing `//` comment (one inside a string stays). */
/** @param {string} line */
function stripLineComment(line) {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(line, i);
    else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

/** The index just past the bracket matching the one at `open` ("(" or "{"), or -1. */
/** @param {string} source @param {number} open */
function pastBrackets(source, open) {
  const [opener, closer] = source[open] === "{" ? ["{", "}"] : ["(", ")"];
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(source, i);
    else if (c === opener) depth++;
    else if (c === closer && --depth === 0) return i + 1;
  }
  return -1;
}

/** Whether the method chain that starts at `from` (just past a call) has a
 *  `.menu(…)` link (or, in Wren, `.menu = …`); it ends at the first
 *  character that is not `.name`, `.name(…)` or a Wren block `{ … }`. */
/** @param {string} source @param {number} from */
function chainHasMenu(source, from) {
  const link = /^\s*\??\.\s*([A-Za-z_$][\w$]*)\s*/;
  let at = from;
  for (;;) {
    const match = link.exec(source.slice(at));
    if (!match) return false;
    at += match[0].length;
    if (match[1] === "menu" && (source[at] === "(" || /^=(?!=)/.test(source.slice(at))))
      return true;
    while (source[at] === "(" || source[at] === "{") {
      at = pastBrackets(source, at);
      if (at < 0) return false;
      while (/\s/.test(source.at(at) ?? "")) at++;
    }
  }
}

/**
 * The titlebar-menu hooks in one source file: `{ line, message }` for each
 * (1-based line), in source order. `language` is the file's: "ts" (the
 * default, also JavaScript) or "wren" (`.wren`, `.wap`, `.wrench`).
 * @param {string} source
 * @param {"ts" | "wren"} [language]
 * @returns {{ line: number; message: string }[]}
 */
export function findTitlebarMenuHooks(source, language = "ts") {
  // The code with its comments blanked, line for line.
  const lines = source.split("\n").map((line) => (isComment(line) ? "" : stripLineComment(line)));
  const code = lines.join("\n");
  /** @type {{ line: number; message: string }[]} */
  const hits = [];
  /** @param {number} line @param {string} message */
  const add = (line, message) => {
    if (hits.some((hit) => hit.line === line)) return;
    hits.push({ line, message: `${message} (${RULE})` });
  };
  /** @param {number} index */
  const lineOf = (index) => code.slice(0, index).split("\n").length;
  const menubar = language === "wren" ? WREN_MENUBAR : TS_MENUBAR;
  if (language === "ts") {
    lines.forEach((text, index) => {
      const rule = LINE_RULES.find(({ pattern }) => pattern.test(text));
      if (rule) add(index + 1, rule.message);
    });
  }
  for (const match of code.matchAll(menubar)) {
    if (chainHasMenu(code, match.index + match[0].length))
      add(
        lineOf(match.index),
        `a "${String(match[2])}" menu button is a menubar: make its items Commands`,
      );
  }
  if (language === "ts") {
    for (const match of code.matchAll(NEW_WINDOW)) {
      const end = pastBrackets(code, match.index + match[0].length - 1);
      if (end > 0 && chainHasMenu(code, end))
        add(lineOf(match.index), "Window.menu() is gone: declare Commands with window.addCommand");
    }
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
    else if ([...TS_EXTENSIONS, ...WREN_EXTENSIONS].some((ext) => name.endsWith(ext)))
      out.push(path);
  }
  return out;
}

if (import.meta.main) {
  const offenders = [];
  for (const dir of DIRS) {
    for (const file of sources(dir)) {
      const language = WREN_EXTENSIONS.some((ext) => file.endsWith(ext)) ? "wren" : "ts";
      for (const hit of findTitlebarMenuHooks(readFileSync(file, "utf8"), language))
        offenders.push(`${file.slice(ROOT.length)}:${String(hit.line)}: ${hit.message}`);
    }
  }
  if (offenders.length) {
    console.error("✗ titlebar-menu gate: windows have no titlebar menus and no menubars:");
    for (const offender of offenders) console.error("  " + offender);
    process.exit(1);
  }
  console.log("✓ titlebar-menu gate: no titlebar-menu hooks or menubars.");
}
