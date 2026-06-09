// js/shell/parser.js — the shell's grammar seam (§10.1 of docs/terminal.md).
// A thin wrapper over the vendored bash-parser so the rest of the shell
// (expand.js, exec.js) depends on THIS module, not the parser package — swap
// the parser later (a real sh.wasm, §21) and only this file changes.
//
// bash-parser yields a real executable AST (Pipeline / Command / Redirect /
// LogicalExpression / Subshell / For / If / CommandExpansion …) with
// expansions *marked, not performed* — `$VAR`/`$(…)`/globs stay as nodes
// carrying their original text + location, so the executor resolves them
// against our async env/VFS itself. (shell-quote was rejected: it expands
// eagerly and flattens structure.) We write only the executor.
//
// Pure, browser-free — loads headless under `bun test` (the vendored bundle is
// plain JS, no node builtins).

import { parse } from "../../vendor/bash-parser/bash-parser.mjs";

// bash-parser distinguishes *incomplete* input (the REPL should read another
// line → PS2) from a genuine syntax error. Incomplete cases throw "Unclosed …"
// (an open quote / `$(`) or "Unexpected 'EOF'" (a half-finished compound like
// `for x in a` or a dangling `|`). Any other "Unexpected '<TOKEN>'" is a real
// error.
const INCOMPLETE_PATTERNS = [/Unclosed /, /Unexpected 'EOF'/];

function isIncompleteMessage(message) {
  return INCOMPLETE_PATTERNS.some((re) => re.test(message));
}

/**
 * Parse a complete command line into an AST. Throws on any parse error
 * (incomplete OR malformed) — use tryParse for the interactive REPL.
 * @param {string} src
 * @returns {object} the bash-parser Script node ({ type: 'Script', commands })
 */
export function parseScript(src) {
  return parse(src);
}

/**
 * Parse for the interactive REPL, classifying the outcome:
 *   { status: 'ok', ast }              — a complete, valid command
 *   { status: 'incomplete', reason }   — needs another line (PS2 continuation)
 *   { status: 'error', message }       — a genuine syntax error
 * @param {string} src
 */
export function tryParse(src) {
  try {
    return { status: "ok", ast: parse(src) };
  } catch (e) {
    const message = String(e?.message ?? e);
    if (isIncompleteMessage(message)) {
      return { status: "incomplete", reason: message.split("\n")[0] };
    }
    return { status: "error", message };
  }
}
