import { defined } from "../../invariants.ts";
import { itemAt } from "../../../std/array.ts";
// Where a test file declares its suites, sections and tests — by token
// shape, not by running it: `Testie.test("…")` / `Testie.new("…")` opens a
// suite, `<x>.describe("…")` / `.context("…")` a section, `.test/.should/
// .must("…")` a test and `.skip("…")` (or `skip.test/should/must`) a skipped
// one. Braces track nesting so each row knows its path. Sections and tests
// are only marked inside a suite. Pure.
import { tokenize, type Token } from "../../outline.ts";

export interface TestMark {
  readonly line: number;
  readonly kind: "suite" | "section" | "test" | "skip";
  readonly name: string;
  readonly path: readonly string[];
}

const SECTION = new Set(["describe", "context"]);
const TEST = new Set(["test", "should", "must"]);

interface Scope {
  readonly name: string;
  readonly depth: number;
  readonly suite: boolean;
}

export function testOutline(source: string): TestMark[] {
  const tokens = tokenize(source);
  const out: TestMark[] = [];
  // Open scopes: each pushed at its `{` depth, popped when that brace closes.
  const scopes: Scope[] = [];
  let depth = 0;
  let parens = 0;
  // A matched call whose block `{` has not been seen. The block is the `{`
  // right after the call's closing `)`; braces inside the parentheses (an
  // options map) are not it.
  let pending: { name: string; suite: boolean; parens: number } | null = null;
  const literal = (t: Token | undefined): string | null =>
    t && t.kind === "string" && t.text.startsWith('"') ? t.text.slice(1, -1) : null;
  for (let i = 0; i < tokens.length; i++) {
    const t = defined(tokens[i], "required tokens[i]");
    if (t.kind === "punct") {
      if (t.text === "(") parens++;
      else if (t.text === ")") {
        parens = Math.max(0, parens - 1);
        if (pending && parens === pending.parens && tokens[i + 1]?.text !== "{") pending = null;
      } else if (t.text === "{") {
        depth++;
        if (pending && parens === pending.parens) {
          scopes.push({ name: pending.name, depth, suite: pending.suite });
          pending = null;
        }
      } else if (t.text === "}") {
        while (scopes.length && defined(scopes.at(-1), "scopes.at(-1) must exist").depth === depth)
          scopes.pop();
        depth = Math.max(0, depth - 1);
      }
      continue;
    }
    if (t.kind !== "ident") continue;
    const dot = itemAt(tokens, i - 1);
    const receiver = itemAt(tokens, i - 2);
    if (!dot || dot.text !== "." || !receiver || receiver.kind !== "ident") continue;
    if (tokens[i + 1]?.text !== "(") continue;
    const name = literal(tokens[i + 2]);
    if (name === null) continue;
    let kind: TestMark["kind"] | null = null;
    if (receiver.text === "Testie" && (t.text === "test" || t.text === "new")) kind = "suite";
    else if (SECTION.has(t.text)) kind = "section";
    else if (t.text === "skip" || (receiver.text === "skip" && TEST.has(t.text))) kind = "skip";
    else if (TEST.has(t.text)) kind = "test";
    if (!kind) continue;
    if (kind !== "suite" && !scopes.some((s) => s.suite)) continue;
    out.push({ line: t.line, kind, name, path: [...scopes.map((s) => s.name), name] });
    // A suite or section opens a scope at its block; a test's block is a leaf.
    if (kind === "suite" || kind === "section") {
      pending = { name, suite: kind === "suite", parens };
    }
  }
  return out;
}
