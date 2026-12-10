// REPL plumbing for Script Editor. Two concerns:
//
// 1. Multi-line input. Wren is brace-delimited and statement terminators
//    are newlines or semicolons (with continuation if the line is clearly
//    incomplete). We use a simple bracket-balance scan that respects
//    strings and line comments — if the buffer's depth > 0 OR the last
//    non-whitespace, non-comment character is an operator that obviously
//    continues, keep accumulating. Otherwise dispatch to interpret().
//
// 2. Auto-print expressions. A bare `2 + 2` as a top-level statement is
//    legal Wren but discards the value, so we rewrite expressions to
//      var rN = (expr)\n if (rN != null) System.print(rN)
//    where N is a per-prompt counter. The unique name keeps subsequent
//    expressions from tripping Wren's "Variable rN is already declared".
//    Important: NOT `__rN` — a leading `__` makes Wren parse the name
//    as a static-field reference, valid only inside a class, so the
//    interpret would fail with "Cannot use a static field outside of a
//    class definition". Same trap that bit HOST_CLASS in sdk/wren/index.js.

// True if `src` has a non-zero open-bracket depth or a clear continuation
// operator at the end — the user is mid-expression, REPL should keep
// reading instead of dispatching.
export function needsMore(src: string) {
  const s = stripStringsAndComments(src);
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
  }
  if (depth > 0) return true;
  const trimmed = s.replace(/[ \t\r\n]+$/, "");
  if (
    trimmed.endsWith(",") ||
    trimmed.endsWith("+") ||
    trimmed.endsWith("-") ||
    trimmed.endsWith("*") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith("&&") ||
    trimmed.endsWith("||") ||
    trimmed.endsWith("=") ||
    trimmed.endsWith("\\")
  ) {
    return true;
  }
  return false;
}

// Replace string literals and line/block comments with spaces of the same
// length so brace-depth + ending-operator scans don't get fooled by
// braces / brackets inside text. Wren strings use double quotes with \"
// escapes; line comments are //…, block comments are /* … */.
function stripStringsAndComments(s: string) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      out += " ";
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\" && i + 1 < s.length) {
          out += "  ";
          i += 2;
        } else {
          out += " ";
          i++;
        }
      }
      if (i < s.length) {
        out += " ";
        i++;
      }
    } else if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") {
        out += " ";
        i++;
      }
    } else if (c === "/" && s[i + 1] === "*") {
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) {
        out += s[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < s.length) {
        out += "  ";
        i += 2;
      }
    } else {
      out += s.charAt(i);
      i++;
    }
  }
  return out;
}

const STMT_PREFIX =
  /^\s*(?:var\b|class\b|foreign\b|import\b|if\b|for\b|while\b|return\b|break\b|continue\b|System\.|System\b)/;

// True if the buffer looks like a bare expression we should rewrite as
// `var __r = (…); if (__r != null) System.print(__r)`. False for explicit
// statements (var/class/if/for/…) and assignments to a name.
export function looksLikeExpression(src: string) {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (STMT_PREFIX.test(trimmed)) return false;
  const stripped = stripStringsAndComments(trimmed);
  let depth = 0;
  for (let i = 0; i < stripped.length; i++) {
    const c = stripped[i];
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (
      depth === 0 &&
      c === "=" &&
      stripped[i + 1] !== "=" &&
      stripped[i - 1] !== "=" &&
      stripped[i - 1] !== "!" &&
      stripped[i - 1] !== "<" &&
      stripped[i - 1] !== ">"
    ) {
      return false;
    }
  }
  return true;
}

// Build the line(s) to actually feed to vm.interpret. `counter` lets each
// prompt get a unique result variable so subsequent expressions don't
// trip Wren's "Variable is already declared" error in the module.
export function buildInterpretSource(src: string, counter: number) {
  const plan = buildEvalSource(src, counter);
  if (plan.resultVar === null) return plan.source;
  return plan.source + buildPrintResultSource(plan.resultVar);
}

/** Split REPL evaluation from auto-printing so the caller can suppress the
 *  automatic print when evaluating an expression already wrote to stdout
 *  (e.g. a method ending in `System.print(...)`, which returns the printed
 *  value and would otherwise print twice). */
export function buildEvalSource(
  src: string,
  counter: number,
): { readonly source: string; readonly resultVar: string | null } {
  if (!looksLikeExpression(src)) return { source: src, resultVar: null };
  const resultVar = `replR${String(counter)}`;
  return { source: `var ${resultVar} = (${src})\n`, resultVar };
}

/** Emit the auto-print statement for a previously bound REPL result variable. */
export function buildPrintResultSource(resultVar: string): string {
  return `if (${resultVar} != null) System.print(${resultVar})\n`;
}

/** Format a per-prompt elapsed duration as a compact `[12ms]` annotation. */
export function formatReplTiming(elapsedMs: number): string {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  return `[${String(ms)}ms]`;
}

export interface ReplInterpretOptions {
  /** Monotonically increasing counter of stdout writes/characters emitted so
   *  far. If it grows while evaluating an expression, auto-printing the
   *  return value is suppressed to prevent double-printing. */
  readonly getStdoutCount: () => number;
  /** Optional clock in milliseconds (defaults to `performance.now`). */
  readonly now?: () => number;
}

export interface ReplInterpretResult {
  readonly rc: number;
  readonly elapsedMs: number;
  readonly timing: string;
  readonly suppressedAutoPrint: boolean;
}

/** Evaluate one REPL submission, suppressing duplicate auto-print when the
 *  expression wrote to stdout itself and measuring elapsed time. */
export async function interpretRepl(
  interpret: (source: string) => Promise<number>,
  source: string,
  counter: number,
  options: ReplInterpretOptions,
): Promise<ReplInterpretResult> {
  const clock = options.now ?? (() => performance.now());
  const plan = buildEvalSource(source, counter);
  const stdoutBefore = options.getStdoutCount();
  const start = clock();
  const rc = await interpret(plan.source);
  const elapsedMs = Math.max(0, clock() - start);
  let suppressedAutoPrint = false;
  if (rc === 0 && plan.resultVar !== null) {
    if (options.getStdoutCount() > stdoutBefore) {
      suppressedAutoPrint = true;
    } else {
      await interpret(buildPrintResultSource(plan.resultVar));
    }
  }
  return {
    rc,
    elapsedMs,
    timing: formatReplTiming(elapsedMs),
    suppressedAutoPrint,
  };
}

/** The host call a value evaluation reports through (`WrenVM.evaluateValue`):
 *  the value's text, then its class's name; a failure's error text. */
export const VALUE_CALL = "__wren.value";
export const VALUE_ERROR_CALL = "__wren.valueError";

/** Top-level source that evaluates `expression` and reports its value's
 *  text and class through VALUE_CALL, or its error through
 *  VALUE_ERROR_CALL. Inside fibers, so a failing expression aborts nothing
 *  else and its error is the answer. */
export function valueSource(expression: string): string {
  return [
    "Fiber.new {",
    "  var fiber_ = Fiber.new {",
    `    var value_ = (${expression})`,
    `    Host.call("${VALUE_CALL}", value_.toString)`,
    `    Host.call("${VALUE_CALL}", value_.type.name)`,
    "  }",
    "  fiber_.try()",
    `  if (fiber_.error != null) Host.call("${VALUE_ERROR_CALL}", fiber_.error.toString)`,
    "}.call()",
  ].join("\n");
}
