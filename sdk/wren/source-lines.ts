// Where a Wren error line came from. Leaf module (no wasm, no DOM).
//
// The C shim compiles EVERY interpret into the one module "main" — the
// stdlib/host bootstrap and the user's source alike — and each interpret
// numbers its lines from 1. So a stack frame at `main:13` is either line 13
// of the user's script or line 13 of the bootstrap, and a frame's function
// name can't break the tie either (Wren reports `read(_)` for both
// `Files.read` and a user's own `static read(_)`).
//
// The ranges are made disjoint instead. The bootstrap occupies the first
// `bootstrap` lines. Each caller interpret is then compiled after its own
// pad of blank lines, and that pad only grows, so a later interpret's lines
// sit strictly above everything compiled before it. createVM maps each record
// back with the *active* interpret's pad (`attributeLine`): lines above it are
// that interpret's own and keep module "main"; lines at or below it — the
// bootstrap and every earlier interpret — keep their compiled number under
// LIBRARY_MODULE. A closure from a previous Run or REPL submission therefore
// cannot be blamed on the source being debugged now. The compile checker uses
// the same "above the prefix" rule for its declaration prelude (`userLine`).

/** Module label for the caller's own source. Wren's name for it. */
export const USER_MODULE = "main";
/** Module label createVM gives frames inside the stdlib/host bootstrap. */
export const LIBRARY_MODULE = "stdlib";
/** Module label for Wren's built-in classes, which the VM leaves unnamed. */
export const CORE_MODULE = "core";

/** Lines `text` occupies when compiled (a trailing newline opens one more). */
export function lineCount(text: string): number {
  return text.split("\n").length;
}

/** A compiled line back in the caller's numbering, or null if it falls in
 *  the first `offset` lines (the prefix). */
export function userLine(line: number, offset: number): number | null {
  return line > offset ? line - offset : null;
}

/** Wren accepts a shebang only at byte zero. Turn just that line into a
 *  comment before prefixing, so no user lines are added or removed.
 *
 *  The VM's rule is `#!/` (wren_compiler.c's lexer): a line-1 `#!name` is a
 *  runtime attribute, not a shebang, and commenting it out silently dropped
 *  that attribute from `Class.attributes`. */
export function withoutShebang(source: string): string {
  return source.startsWith("#!/") ? "//" + source.slice(2) : source;
}

/** Map one error record's (module, line) out of an offset compile. Records
 *  without a location (a runtime message: module "", line -1) pass through. */
export function attributeLine(
  module: string,
  line: number,
  offset: number,
): { module: string; line: number } {
  if (module !== USER_MODULE || line <= 0) return { module, line };
  const user = userLine(line, offset);
  return user === null ? { module: LIBRARY_MODULE, line } : { module: USER_MODULE, line: user };
}
