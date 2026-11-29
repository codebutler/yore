import { defined } from "./invariants.ts";
import { itemAt } from "../std/array.ts";
// The Wren formatter — pure, headless, bun-tested (format.test.ts). Format
// Document, Format Selection and format-on-save in every Wren editor
// (Wrench, Scribe, Slide's button scripts) come from here.
//
// Wren ends a statement at a line break, so the formatter never adds, moves
// or joins one: it re-indents, re-spaces within a line, collapses runs of
// blank lines and trims trailing space. Everything else passes through
// untouched — every token, every comment, the inside of every string (a
// `"""` raw string and a multi-line `"…"` keep their lines as written), each
// attribute line (`#!key = value`) after its indent. The style, measured
// against every shipped Wren text (format.test.ts reports the churn):
//
//   - two spaces per level: one level per LINE that opens brackets (a line
//     ending in `({` indents its body once), a line starting with closers
//     dedents to the line that opened them;
//   - a continuation line (after a trailing binary operator, or starting
//     with one or with `.`) one level deeper, or deeper still if it already
//     was (an aligned continuation keeps its alignment);
//   - one space around binary operators, `=`, `?` and a ternary `:`; after
//     `,` and a map's `:`; before `{`; none inside `()`/`[]`, around `.`,
//     `..` and `...`, after a unary `-`/`!`/`~`, or before a call's `(`
//     or a subscript's `[`; `{ … }` on one line has a space inside it, `{|x|`
//     block parameters none;
//   - at most one blank line in a row, none at the start or end of the text.
//
// Safety: the result is re-tokenized and compared with the source — the
// same tokens, comments and line breaks in the same order — and when they
// differ the source is returned unchanged, so a formatting bug can never
// change what the program means.

import { tokenize, type Token } from "./outline.ts";

export const INDENT = "  ";

/** One replacement, 1-BASED lines and columns, end exclusive (a
 *  CodeEditorTextEdit). */
export interface FormatEdit {
  readonly line: number;
  readonly col: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly text: string;
}

/** Lines a formatting is limited to, 1-based and inclusive. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
/** Punctuation a line may end in and continue on the next. */
const BINARY = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "&&",
  "||",
  "&",
  "|",
  "^",
  "<<",
  ">>",
  "=",
  "?",
  ":",
]);
/** Words after which an expression starts (a `-` there is unary, a `[` a
 *  list, a `(` a group). */
const EXPRESSION_WORDS = new Set([
  "return",
  "in",
  "is",
  "if",
  "while",
  "for",
  "var",
  "else",
  "import",
  "as",
]);

interface Open {
  readonly text: string;
  /** The indent level of the line that opened it. */
  readonly level: number;
  /** A class body: its lines are member declarations. */
  readonly classBody: boolean;
  /** A map literal (`{"a": 1}`), not a block. */
  readonly map: boolean;
  /** Ternary `?`s waiting for their `:` inside this bracket. */
  questions: number;
}

interface Formatted {
  readonly text: string;
  /** For each line of `text`, the 1-based line of the source it came from. */
  readonly origin: readonly number[];
}

function lineStartOf(source: string, offset: number): number {
  return source.lastIndexOf("\n", offset - 1) + 1;
}

/** The whitespace-only prefix of the line `offset` is on, before `offset`. */
function indentBefore(source: string, offset: number): string | null {
  const from = lineStartOf(source, offset);
  const prefix = source.slice(from, offset);
  return /^[ \t]*$/.test(prefix) ? prefix : null;
}

function format(source: string): Formatted {
  const tokens = tokenize(source, { trivia: true });
  const stack: Open[] = [];
  // Ternary `?`s outside any bracket, waiting for their `:`.
  let questions = 0;
  let out = "";
  const origin: number[] = [];
  let line = 1; // the source line of the token being written
  let breaks = 0; // line breaks since the last token
  let prev: Token | undefined; // the previous token on this output line
  let prevCode: Token | undefined; // the previous token, not a comment
  let prevUnary = false;
  let prevClosedParams = false;
  let lineLevel = 0;
  // Written as the source has them, after the indent.
  let verbatim = false;
  // A line directly inside a class body: a member's declaration.
  let memberLine = false;
  // Inside `{|a, b|`: the `|` that opened them was written.
  let inParams = false;
  let firstOfLine = 0;
  // The `{` just written opened a map; the `:` just written was a map's.
  let openedMap = false;
  let bodyOpened = false;
  let mapColon = false;

  const unaryAt = (k: number): boolean => {
    const t = defined(tokens[k], "required tokens[k]");
    if (t.kind !== "punct" || (t.text !== "-" && t.text !== "!" && t.text !== "~")) return false;
    const p = prevCode;
    if (!p) return true;
    if (p.kind === "punct") return !CLOSERS.has(p.text) && !prevClosedParams;
    return p.kind === "ident" && EXPRESSION_WORDS.has(p.text);
  };
  const pendingQuestions = () => {
    const top = itemAt(stack, stack.length - 1);
    return top ? top.questions : questions;
  };

  /** The separator between `a` and `b`, two tokens on one line. */
  const gap = (a: Token, b: Token, k: number): string => {
    const original = source.slice(a.end, b.start);
    if (verbatim) return original;
    if (b.kind === "comment" || a.kind === "comment") return original.length ? original : " ";
    const at = a.kind === "punct" ? a.text : "";
    const bt = b.kind === "punct" ? b.text : "";
    if (prevUnary) return "";
    if (at === "{" && bt === "}") return "";
    if (bt === "," || bt === ")" || bt === "]") return "";
    if (at === "(" || at === "[") return "";
    if (at === "." || bt === "." || at === ".." || bt === ".." || at === "..." || bt === "...")
      return "";
    // A setter's declaration: `text=(value)`.
    if (memberLine && bt === "=" && tokens[k + 1]?.text === "(") return "";
    if (memberLine && at === "=" && bt === "(") return "";
    if (at === "{" && bt === "|") return "";
    if (inParams && (at === "|" || bt === "|")) return "";
    // `{"a": 1}`, but `{ block }`.
    if (at === "{") return openedMap ? "" : " ";
    if (bt === "}") return stack[stack.length - 1]?.map ? "" : " ";
    if (bt === "{") return " ";
    if (bt === "(") {
      if (a.kind === "ident") return EXPRESSION_WORDS.has(a.text) ? " " : "";
      return at === ")" || at === "]" ? "" : " ";
    }
    if (bt === "[") {
      if (a.kind === "ident") return EXPRESSION_WORDS.has(a.text) ? " " : "";
      return at === ")" || at === "]" || at === "}" || a.kind === "string" ? "" : " ";
    }
    // A map's `key: value` (an aligned value stays aligned); a ternary's
    // `a ? b : c`.
    if (bt === ":") return pendingQuestions() > 0 ? " " : "";
    if (at === ":" && mapColon) return /^ +$/.test(original) ? original : " ";
    return " ";
  };

  const write = (text: string) => {
    out += text;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) origin.push(++line);
  };

  for (let k = 0; k < tokens.length; k++) {
    const t = defined(tokens[k], "required tokens[k]");
    if (t.kind === "newline") {
      breaks++;
      line++;
      continue;
    }
    if (breaks > 0 || origin.length === 0) {
      firstOfLine = k;
      // A new line: at most one blank line before it, none at the start.
      if (origin.length === 0) origin.push(line);
      else {
        const kept = Math.min(breaks, 2);
        for (let b = 0; b < kept; b++) {
          out += "\n";
          origin.push(line - (kept - 1 - b));
        }
      }
      breaks = 0;
      bodyOpened = false;
      prev = undefined;
      prevUnary = false;
      inParams = false;
      // Leading closers pop before this line's level is known.
      let closers = 0;
      for (let j = k; j < tokens.length; j++) {
        const x = defined(tokens[j], "required tokens[j]");
        if (x.kind === "punct" && CLOSERS.has(x.text)) closers++;
        else break;
      }
      const depth = Math.max(0, stack.length - closers);
      const top = depth > 0 ? stack[depth - 1] : undefined;
      let level = top ? top.level + 1 : 0;
      const written = (indentBefore(source, t.start) ?? "").replace(/\t/g, INDENT);
      memberLine = top?.classBody === true && closers === 0;
      const continued =
        closers === 0 &&
        !memberLine &&
        ((prevCode?.kind === "punct" && BINARY.has(prevCode.text) && !prevClosedParams) ||
          (t.kind === "punct" && (t.text === "." || (BINARY.has(t.text) && t.text !== "-"))));
      let indent = INDENT.repeat(level);
      // Inside a `(` or `[` opened on an earlier line the bracket already
      // indents the continuation.
      if (continued && (!top || top.text === "{")) {
        level += 1;
        indent = INDENT.repeat(level);
        // An aligned continuation keeps its alignment.
        if (written.length > indent.length) indent = written;
      }
      lineLevel = level;
      // Attributes (`#!key = value`) and operator declarations (`+(other)`,
      // `[index]=(value)`, `-`) keep their spacing.
      verbatim = t.text === "#" || (memberLine && t.kind === "punct");
      out += indent;
      if (t.kind === "comment" && t.text.includes("\n"))
        write(reindentBlock(t.text, indent.length - written.length));
      else write(t.kind === "comment" ? t.text.trimEnd() : t.text);
    } else {
      out += gap(defined(prev, "prev must exist"), t, k);
      write(t.kind === "comment" ? trimLines(t.text) : t.text);
    }
    // An operator's declaration keeps its spacing up to its body.
    if (verbatim && t.text === "{" && tokens[firstOfLine]?.text !== "#") verbatim = false;
    // After writing t.
    const unary = unaryAt(k);
    mapColon = t.text === ":" && pendingQuestions() === 0;
    const closedParams = inParams && t.text === "|";
    if (t.kind === "punct") {
      if (OPENERS.has(t.text)) {
        // A bracket nests one level below its line, or below the lines that
        // continue it (the body of an `if (a &&\n b) {` is one level in).
        const top = itemAt(stack, stack.length - 1);
        stack.push({
          text: t.text,
          level: Math.min(lineLevel, top ? top.level + 1 : 0),
          classBody: t.text === "{" && isClassHead(tokens, k),
          // A member line's first `{` is its body, whatever precedes it.
          map: t.text === "{" && !(memberLine && !bodyOpened) && expressionAfter(prevCode),
          questions: 0,
        });
      } else if (CLOSERS.has(t.text)) {
        stack.pop();
      } else if (t.text === "?") {
        const top = itemAt(stack, stack.length - 1);
        if (top) top.questions++;
        else questions++;
      } else if (t.text === ":") {
        const top = itemAt(stack, stack.length - 1);
        if (top && top.questions > 0) top.questions--;
        else if (!top && questions > 0) questions--;
      } else if (t.text === "|") {
        if (prev?.text === "{" && !inParams) inParams = true;
        else if (inParams) inParams = false;
      }
    }
    openedMap = t.text === "{" && stack.at(-1)?.map === true;
    if (t.text === "{") bodyOpened = true;
    if (t.kind !== "comment") {
      prevUnary = unary;
      prevClosedParams = closedParams;
      prevCode = t;
    }
    prev = t;
  }
  // The text ends with a line break when the source did.
  if (out.length > 0 && /\n[ \t\r]*$/.test(source)) {
    out += "\n";
    origin.push(line);
  }
  if (origin.length === 0) origin.push(1);
  return { text: out, origin };
}

/** A comment's text without the space that ends its lines. */
function trimLines(text: string): string {
  return text.includes("\n")
    ? text
        .split("\n")
        .map((l) => l.trimEnd())
        .join("\n")
    : text.trimEnd();
}

/** Shift a block comment's continuation lines by `shift` columns (never
 *  past their own start). */
function reindentBlock(text: string, shift: number): string {
  const lines = trimLines(text).split("\n");
  if (shift === 0) return lines.join("\n");
  return lines
    .map((l, i) => {
      if (i === 0 || l.trim() === "") return l;
      if (shift > 0) return " ".repeat(shift) + l;
      const lead = defined(/^[ \t]*/.exec(l), "/^[ \\t]*/.exec(l) must exist")[0].length;
      return l.slice(Math.min(lead, -shift));
    })
    .join("\n");
}

/** Whether an expression starts after `p` (so a `{` there is a map). */
function expressionAfter(p: Token | undefined): boolean {
  if (!p) return true;
  if (p.kind === "punct") return !CLOSERS.has(p.text) && p.text !== "|";
  return p.kind === "ident" && EXPRESSION_WORDS.has(p.text) && p.text !== "else";
}

/** Whether the `{` at token `k` opens a class body: its line reads
 *  `[foreign] class Name [is Base] {`. */
function isClassHead(tokens: readonly Token[], k: number): boolean {
  let j = k - 1;
  while (j >= 0 && defined(tokens[j], "required tokens[j]").kind !== "newline") j--;
  const first = itemAt(tokens, j + 1);
  const second = itemAt(tokens, j + 2);
  return (
    (first?.text === "class" && first.kind === "ident") ||
    (first?.text === "foreign" && second?.text === "class")
  );
}

// ── The safety check ─────────────────────────────────────────────────────

/** The source as the language sees it: tokens and comments in order, with
 *  a mark where one or more line breaks separate two of them. */
function shape(source: string): string[] {
  const out: string[] = [];
  let broke = false;
  for (const t of tokenize(source, { trivia: true })) {
    if (t.kind === "newline") {
      broke = out.length > 0;
      continue;
    }
    if (broke) out.push("\n");
    broke = false;
    out.push(
      t.kind === "comment"
        ? t.text
            .split("\n")
            .map((l) => l.trim())
            .join("\n")
        : t.text,
    );
  }
  return out;
}

function sameShape(a: string, b: string): boolean {
  const x = shape(a);
  const y = shape(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// ── Public API ───────────────────────────────────────────────────────────

/** The source formatted; the source itself when formatting would change
 *  anything but layout. */
export function formatWren(source: string): string {
  const { text } = format(source);
  return sameShape(source, text) ? text : source;
}

/** The edits that format `source` (or only `range`'s lines), as small as
 *  they can be: a changed line has only its changed middle replaced, so
 *  the caret, bookmarks and breakpoints on the rest of it stay put. None
 *  when it is already formatted. */
export function formatEdits(source: string, range?: LineRange): FormatEdit[] {
  const formatted = format(source);
  if (!sameShape(source, formatted.text)) return [];
  const before = source.split("\n");
  const after = formatted.text.split("\n");
  // The source lines the result keeps, with their new text.
  const kept = new Map<number, string>();
  for (let i = 0; i < after.length; i++) {
    const from = defined(formatted.origin[i], "required formatted.origin[i]");
    if (!kept.has(from)) kept.set(from, defined(after[i], "required after[i]"));
  }
  const inRange = (l: number) => !range || (l >= range.from && l <= range.to);
  const edits: FormatEdit[] = [];
  let l = 1;
  while (l <= before.length) {
    if (!inRange(l)) {
      l++;
      continue;
    }
    const next = kept.get(l);
    if (next === undefined) {
      // A run of removed (blank) lines goes with its line breaks.
      let end = l;
      while (end + 1 <= before.length && inRange(end + 1) && !kept.has(end + 1)) end++;
      if (end < before.length)
        edits.push({ line: l, col: 1, endLine: end + 1, endCol: 1, text: "" });
      else if (l > 1)
        edits.push({
          line: l - 1,
          col: defined(before[l - 2], "required before[l - 2]").length + 1,
          endLine: end,
          endCol: defined(before[end - 1], "required before[end - 1]").length + 1,
          text: "",
        });
      else
        edits.push({
          line: 1,
          col: 1,
          endLine: end,
          endCol: defined(before[end - 1], "required before[end - 1]").length + 1,
          text: "",
        });
      l = end + 1;
      continue;
    }
    const old = defined(before[l - 1], "required before[l - 1]");
    if (next !== old) {
      let p = 0;
      while (p < old.length && p < next.length && old[p] === next[p]) p++;
      let q = 0;
      while (
        q < old.length - p &&
        q < next.length - p &&
        old[old.length - 1 - q] === next[next.length - 1 - q]
      )
        q++;
      edits.push({
        line: l,
        col: p + 1,
        endLine: l,
        endCol: old.length - q + 1,
        text: next.slice(p, next.length - q),
      });
    }
    l++;
  }
  return edits;
}

/** Apply edits (1-based, non-overlapping) to a text: what an editor would
 *  show after them. */
export function applyFormatEdits(source: string, edits: readonly FormatEdit[]): string {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
  const offset = (line: number, col: number) =>
    Math.min(source.length, (starts[line - 1] ?? source.length) + col - 1);
  let out = source;
  for (const e of [...edits].sort((a, b) => b.line - a.line || b.col - a.col))
    out = out.slice(0, offset(e.line, e.col)) + e.text + out.slice(offset(e.endLine, e.endCol));
  return out;
}
