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
  if (!looksLikeExpression(src)) return src;
  const v = `replR${String(counter)}`;
  return `var ${v} = (${src})\nif (${v} != null) System.print(${v})\n`;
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
