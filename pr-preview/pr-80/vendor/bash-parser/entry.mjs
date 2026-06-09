// bash-parser (vorpaljs, MIT) — a bash → AST parser. The terminal's JS shell
// (js/shell/) uses it for the *grammar* layer only: it yields a real
// executable tree (Pipeline / Command / Redirect / LogicalExpression /
// Subshell / For / If / CommandExpansion …) where expansions are *marked, not
// performed* — `$VAR`/`$(…)`/globs parse to nodes that keep their original
// text + location, so the shell resolves them against our async env/VFS
// itself (see docs/terminal.md §10.1). It also throws distinguishable
// incomplete-input errors (`Unclosed "`, `Unexpected 'EOF'`) the REPL uses to
// drive PS2 continuation. We write only the executor; the parser is the
// off-the-shelf part. Pure JS (no node builtins) so it bundles self-contained
// and loads headless under `bun test`.
export { default as parse } from "bash-parser";
