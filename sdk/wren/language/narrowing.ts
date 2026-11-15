import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Narrowing (docs/superpowers/plans/2026-09-29-wren-type-hints.md § 5.2,
// slice T8): what a test the code itself makes proves about a variable
// after it. Pure, over one unit's tokens.
//
//   if (x == null) return          x is not null for the rest of the block
//   if (x != null) { … }           x is not null inside
//   if (x is Button) x.tint()      x is a Button there
//   x == null ? a : x.name         x != null && x.name      x == null || x.name
//
// It is a forward reading of the token stream, not a control-flow graph: a
// guard makes a REGION of the source (character offsets) where one name is
// narrowed, and an assignment to the name inside the region ends it. Only
// what the test proves is used; anything the reader does not recognize
// narrows nothing.

import type { Token } from "../outline.ts";
import { cls, nonNull, type Type } from "../typing/model.ts";

/** One name narrowed over a region of the source. */
export interface Guard {
  readonly name: string;
  /** Offsets: narrowed at `from <= offset < to`. */
  readonly from: number;
  readonly to: number;
  /** `nonNull`: `Null` is gone; else the class the test proved. */
  readonly narrows:
    | { readonly kind: "nonNull" }
    | { readonly kind: "is"; readonly className: string };
}

export interface GuardTable {
  readonly guards: readonly Guard[];
  /** Where each name is assigned (`x = …`), by name. */
  readonly assignments: ReadonlyMap<string, readonly number[]>;
}

const EXITS = new Set(["return", "break", "continue"]);

/** The index of the bracket that closes the one at `open`, or -1. */
function closing(t: readonly Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < t.length; k++) {
    const x = checkedInvariant(t[k], "required t[k]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") {
      depth--;
      if (depth === 0) return k;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** The innermost `{` enclosing token `k`, or -1 at the top level. */
function enclosingBrace(t: readonly Token[], k: number): number {
  let depth = 0;
  for (let j = k - 1; j >= 0; j--) {
    const x = checkedInvariant(t[j], "required t[j]").text;
    if (x === "}" || x === ")" || x === "]") depth++;
    else if (x === "(" || x === "[") depth = Math.max(0, depth - 1);
    else if (x === "{") {
      if (depth === 0) return j;
      depth--;
    }
  }
  return -1;
}

/** The last token of the statement starting at `k` on one line: up to the
 *  line's end, or a closing bracket that is not the statement's own. */
function statementEnd(t: readonly Token[], k: number): number {
  const line = checkedInvariant(t[k], "required t[k]").line;
  let depth = 0;
  let last = k;
  for (let j = k; j < t.length && checkedInvariant(t[j], "required t[j]").line === line; j++) {
    const x = checkedInvariant(t[j], "required t[j]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") {
      if (depth === 0) break;
      depth--;
    }
    last = j;
  }
  return last;
}

/** A null or class test on one name: `x == null`, `null == x`, `x != null`,
 *  `x is Button`, the three tokens at `k`. */
function testAt(
  t: readonly Token[],
  k: number,
): ({ name: string; op: "==" | "!=" } | { name: string; op: "is"; className: string }) | null {
  const a = itemAt(t, k);
  const op = itemAt(t, k + 1);
  const b = itemAt(t, k + 2);
  if (!a || !op || !b) return null;
  if (op.text === "is" && a.kind === "ident" && b.kind === "ident" && /^[A-Z]/.test(b.text))
    return { name: a.text, op: "is", className: b.text };
  if (op.text !== "==" && op.text !== "!=") return null;
  if (a.kind === "ident" && b.text === "null" && a.text !== "null")
    return { name: a.text, op: op.text };
  if (a.text === "null" && b.kind === "ident" && b.text !== "null")
    return { name: b.text, op: op.text };
  return null;
}

/** Whether token `k` starts a statement that leaves the block: `return`,
 *  `break`, `continue` or `Fiber.abort(…)`. */
function exits(t: readonly Token[], k: number): boolean {
  const x = t[k]?.text;
  if (x && EXITS.has(x)) return true;
  return x === "Fiber" && t[k + 1]?.text === "." && t[k + 2]?.text === "abort";
}

/** Whether a `{…}` body always leaves: one of its own statements (not a
 *  nested block's) is a `return`, `break`, `continue` or `Fiber.abort`. */
function blockExits(t: readonly Token[], open: number, close: number): boolean {
  let depth = 0;
  for (let j = open + 1; j < close; j++) {
    const x = checkedInvariant(t[j], "required t[j]").text;
    const starts =
      j === open + 1 ||
      checkedInvariant(t[j - 1], "required t[j - 1]").line <
        checkedInvariant(t[j], "required t[j]").line;
    if (depth === 0 && starts && exits(t, j)) return true;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") depth--;
  }
  return false;
}

/** Every guard in a unit's tokens, and where each name is assigned. */
export function guardTable(t: readonly Token[], sourceEnd: number): GuardTable {
  const guards: Guard[] = [];
  const assignments = new Map<string, number[]>();
  const narrowTo = (test: NonNullable<ReturnType<typeof testAt>>): Guard["narrows"] =>
    test.op === "is" ? { kind: "is", className: test.className } : { kind: "nonNull" };
  const add = (name: string, from: number, to: number, narrows: Guard["narrows"]) => {
    if (to > from) guards.push({ name, from, to, narrows });
  };
  for (let k = 0; k < t.length; k++) {
    const tok = checkedInvariant(t[k], "required t[k]");
    // `x = …` (not `==`, not a `var` declaration, not a member `.x =`).
    if (
      tok.kind === "ident" &&
      t[k + 1]?.text === "=" &&
      t[k - 1]?.text !== "." &&
      t[k - 1]?.text !== "var"
    ) {
      const list = assignments.get(tok.text) ?? [];
      list.push(tok.start);
      assignments.set(tok.text, list);
    }
    // if (TEST) BODY  /  if (TEST && …) BODY
    if (tok.text === "if" && t[k + 1]?.text === "(") {
      const close = closing(t, k + 1);
      if (close < 0) continue;
      const test = testAt(t, k + 2);
      if (!test) continue;
      // `if (x != null && …)` narrows its body; `if (x == null || …)
      // return` what follows (if x were null, the test holds and it leaves).
      const whole = close === k + 5;
      const conjunct = t[k + 5]?.text === "&&";
      const disjunct = t[k + 5]?.text === "||";
      if (!whole && !conjunct && !disjunct) continue;
      const bodyStart = close + 1;
      const body = itemAt(t, bodyStart);
      if (!body) continue;
      const braced = body.text === "{";
      const bodyEnd = braced ? closing(t, bodyStart) : statementEnd(t, bodyStart);
      if (bodyEnd < 0) continue;
      const inside = {
        from: braced ? body.end : checkedInvariant(t[close], "required t[close]").end,
        to: checkedInvariant(t[bodyEnd], "required t[bodyEnd]").end,
      };
      const positive = test.op === "!=" || test.op === "is";
      if (positive) {
        if (whole || conjunct) add(test.name, inside.from, inside.to, narrowTo(test));
        continue;
      }
      if (!whole && !disjunct) continue;
      // `if (x == null) … else …`: the else is the non-null branch.
      let after = bodyEnd + 1;
      if (t[after]?.text === "else") {
        const elseStart = after + 1;
        const elseTok = itemAt(t, elseStart);
        if (elseTok) {
          const elseBraced = elseTok.text === "{";
          const elseEnd = elseBraced ? closing(t, elseStart) : statementEnd(t, elseStart);
          if (elseEnd >= 0) {
            add(
              test.name,
              elseBraced ? elseTok.end : checkedInvariant(t[after], "required t[after]").end,
              checkedInvariant(t[elseEnd], "required t[elseEnd]").end,
              {
                kind: "nonNull",
              },
            );
            after = elseEnd + 1;
          }
        }
      }
      // `if (x == null) return`: not null for the rest of the block.
      if (!(braced ? blockExits(t, bodyStart, bodyEnd) : exits(t, bodyStart))) continue;
      const brace = enclosingBrace(t, k);
      const blockEnd = brace < 0 ? sourceEnd : itemAt(t, closing(t, brace))?.start;
      if (blockEnd === undefined) continue;
      add(test.name, checkedInvariant(t[bodyEnd], "required t[bodyEnd]").end, blockEnd, {
        kind: "nonNull",
      });
      continue;
    }
    // Expressions: `x != null && …`, `x == null || …`, `x == null ? a : …`,
    // `x != null ? … : b`, `x is C && …`.
    const test = tok.kind === "ident" || tok.text === "null" ? testAt(t, k) : null;
    if (!test) continue;
    const next = itemAt(t, k + 3);
    if (!next) continue;
    const end = checkedInvariant(t[statementEnd(t, k)], "required t[statementEnd(t, k)]").end;
    const nonNullSide = test.op === "!=" || test.op === "is";
    if ((next.text === "&&" && nonNullSide) || (next.text === "||" && test.op === "==")) {
      add(test.name, next.end, end, narrowTo(test));
    } else if (next.text === "?") {
      // The `:` at this depth.
      let depth = 0;
      let colon = -1;
      for (
        let j = k + 4;
        j < t.length && checkedInvariant(t[j], "required t[j]").line === next.line;
        j++
      ) {
        const x = checkedInvariant(t[j], "required t[j]").text;
        if (x === "(" || x === "[" || x === "{") depth++;
        else if (x === ")" || x === "]" || x === "}") depth--;
        else if (x === ":" && depth === 0) {
          colon = j;
          break;
        }
        if (depth < 0) break;
      }
      if (colon < 0) continue;
      if (nonNullSide)
        add(
          test.name,
          next.end,
          checkedInvariant(t[colon], "required t[colon]").start,
          narrowTo(test),
        );
      else
        add(test.name, checkedInvariant(t[colon], "required t[colon]").end, end, {
          kind: "nonNull",
        });
    }
  }
  return { guards, assignments };
}

/** A variable's type at `offset`, narrowed by every guard over it that
 *  follows its declaration (`declared`) with no assignment between the
 *  guard and the use. `type` undefined (untyped) narrows only by `is`. */
export function narrowAt(
  table: GuardTable,
  name: string,
  declared: number,
  offset: number,
  type: Type | undefined,
): Type | undefined {
  let out = type;
  const assigned = table.assignments.get(name) ?? [];
  for (const g of table.guards) {
    if (g.name !== name || g.from <= declared || offset < g.from || offset >= g.to) continue;
    if (assigned.some((at) => at >= g.from && at < offset)) continue;
    out = g.narrows.kind === "is" ? cls(g.narrows.className) : out && (nonNull(out) ?? out);
  }
  return out;
}
