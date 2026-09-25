// sdk/lib/sh/internal/parser.js — the shell's grammar seam (§10.1 of docs/terminal.md).
// The rest of the shell (expand.js, exec.js) depends on THIS module, not the
// parser package — swap the parser later and only this file changes.
//
// Parser: tree-sitter-bash (via web-tree-sitter), vendored at
// vendor/tree-sitter/. It yields a LOSSLESS concrete syntax tree that
// preserves quoting exactly — the property the executor needs and the reason
// we use it over bash-parser, whose word output collapses `*` / `'*'` / `"*"`
// / `\*` into the same text (so glob-suppression for `find . -name '*.txt'`
// couldn't be done correctly). In the CST: `'*'` → `raw_string`, `x*` →
// `word` (globbable), `"$H"` → `string > simple_expansion`, bare `$H` →
// `simple_expansion`. Expansions are nodes (not performed), so the executor
// resolves them against our async env/VFS itself.
//
// tree-sitter needs an async one-time init (load the runtime + grammar wasm);
// `parse` is synchronous after that. Loads headless under `bun test`.

import { Parser, Language } from "../../../../vendor/tree-sitter/web-tree-sitter.js";

// Resolve the grammar wasm relative to this module. Under Bun/node
// Language.load does fs.readFile, which wants a plain path (a file:// href
// errors ENOENT); in the browser it fetches, which wants the resolved URL.
const GRAMMAR_LOC = (() => {
  const url = new URL("../../../../vendor/tree-sitter/tree-sitter-bash.wasm", import.meta.url);
  return url.protocol === "file:" ? url.pathname : url.href;
})();

type ParserInstance = InstanceType<typeof Parser>;

let parserPromise: Promise<ParserInstance> | null = null;
let parser: ParserInstance | null = null;

/**
 * Initialize the parser once (idempotent). Loads the tree-sitter runtime
 * (web-tree-sitter.wasm, found next to its JS) and the bash grammar. Returns
 * the ready Parser. The shell awaits this at startup.
 * @returns {Promise<object>}
 */
export function initParser(): Promise<ParserInstance> {
  return (parserPromise ||= (async () => {
    await Parser.init();
    const language = await Language.load(GRAMMAR_LOC);
    const p = new Parser();
    p.setLanguage(language);
    parser = p;
    return p;
  })());
}

function requireParser() {
  if (!parser) throw new Error("shell parser not initialized — await initParser() first");
  return parser;
}

// The subset of a tree-sitter Node's shape that classifyError's tree walk
// needs. web-tree-sitter ships no .d.ts (see the module comment above), so
// its class members infer as implicit `any` — this hand-declared structural
// type is the boundary. (sdk/lib/sh/internal/expand.ts's CstNode is the analogous type
// for the expand/exec side; this one additionally needs endIndex, which
// expand/exec never read, so it isn't shared.)
type SyntaxNode = {
  isMissing: boolean;
  type: string;
  endIndex: number;
  childCount: number;
  child: (i: number) => SyntaxNode | null;
};

/**
 * Parse a command line into a tree-sitter tree. Caller owns the returned tree
 * and should `tree.delete()` it when done (the wasm-backed tree isn't GC'd).
 * Throws if the parser isn't initialized.
 * @param {string} src
 * @returns {object} a tree-sitter Tree (use `.rootNode` to walk the CST)
 */
export function parseScript(src: string): object {
  const tree = requireParser().parse(src);
  if (!tree) throw new Error("shell parser: parse() returned no tree");
  return tree;
}

/**
 * Walk a tree looking for the signals that tell an incomplete command (the
 * REPL should read another line → PS2) from a genuine syntax error:
 *   - a MISSING node (e.g. unclosed `$(`, dangling `|` awaiting an operand)
 *   - an ERROR node that runs to end-of-input (unterminated quote, half `for`/
 *     `if`) — the user can still finish it on the next line.
 * An ERROR that ends before EOF (e.g. a leading `|`) is a real error.
 */
function classifyError(root: SyntaxNode, srcLength: number) {
  let missing = false;
  let errorAtEnd = false;
  const stack: (SyntaxNode | null)[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.isMissing) missing = true;
    if (node.type === "ERROR" && node.endIndex >= srcLength) errorAtEnd = true;
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i));
  }
  return missing || errorAtEnd ? "incomplete" : "error";
}

/**
 * Parse for the interactive REPL, classifying the outcome:
 *   { status: 'ok', tree }            — complete + valid; caller deletes tree
 *   { status: 'incomplete' }          — needs another line (PS2 continuation)
 *   { status: 'error' }               — a genuine syntax error
 * The tree is deleted internally for the incomplete/error cases.
 * @param {string} src
 */
export function tryParse(src: string) {
  const tree = requireParser().parse(src);
  if (!tree) return { status: "error" };
  if (!tree.rootNode.hasError) return { status: "ok", tree };
  const status = classifyError(tree.rootNode, src.length);
  tree.delete();
  return { status };
}
