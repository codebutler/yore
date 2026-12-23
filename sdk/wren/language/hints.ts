import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Inlay hints for one Wren unit — pure, headless, bun-tested (hints.test.ts).
// Labels drawn into the text that are not in it:
//
//   - parameter names before arguments, at calls into a known signature
//     (a generated binding's, a user method's): `Rect.new(x: 10, y: 20, …)`;
//   - the class of a `var` (or a `for` variable) after its name, when the
//     service is sure of it: `var when: Date = Date.now()`.
//
// Both ride the STRICT query diagnostics use (./diagnostics.ts): a receiver
// or value whose class could change under the code (assigned twice, a
// list's first item) gives no hint. A wrong parameter name is worse than
// none.
//
// What is left out, on purpose (each one read as noise on the shipped
// samples):
//   - an argument that already says the name — a variable, field or
//     property named like the parameter (`move(x, y)`, `_width`, `r.height`,
//     `a[0]`);
//   - a one-argument call, unless the argument is a bare `true`, `false`,
//     `null` or number (`show(true)` says nothing; `print("hi")` says it
//     all);
//   - a parameter the declaration does not name (a core primitive's `_`);
//   - a block or a map literal (`{|e| … }`, `{"title": …}` name their own
//     parameters and fields), and a subscript by the parameter's name
//     (`item["cents"]`);
//   - a counting loop's variable (`for (i in 0...n)` is a Num);
//   - a type the line already spells: `var c = Contact.new(…)`, and any
//     literal (`"…"`, `12`, `[…]`, `{…}`, `true`).

import { printType } from "../typing/print.ts";
import { className, isStaticType, widenLiterals } from "../typing/ops.ts";
import type { Token } from "../outline.ts";
import { positionOf, trailingBlock, type UnitScopes } from "./scopes.ts";
import type { IndexOccurrence } from "./symbols.ts";
import { WREN_KEYWORDS } from "../../std/wren-literal.ts";
import type {
  InlayHint,
  InlayHintOptions,
  LangClass,
  LangMember,
  Resolution,
  SourceUnit,
  Type,
} from "./types.ts";

/** What the hints need from the language service (a subset of the
 *  diagnostics' host). */
export interface HintsHost {
  unitNamed(id: string): SourceUnit | null;
  analyze(source: string): UnitScopes;
  /** The unit's index, up to date. Asked before `strict` runs. */
  occurrences(unit: string): readonly IndexOccurrence[];
  strict<T>(fn: () => T): T;
  valueBefore(unit: SourceUnit, end: number): Type | undefined;
  receiverAt(unit: SourceUnit, offset: number): Type | null;
  resolveAt(unit: SourceUnit, offset: number, parts: readonly string[]): Resolution | null;
  membersOf(type: Type): readonly { owner: LangClass; member: LangMember }[] | null;
  arityOf(owner: LangClass, member: LangMember): number | null;
  paramNames(member: LangMember): readonly string[];
  /** A type as hover spells it: `List<Entry>`. */
  typeName(type: Type): string;
}

const LITERAL_WORDS = new Set(["true", "false", "null"]);

/** The index of the bracket that closes the one opening at `open`. */
function closer(tokens: readonly Token[], open: number): number {
  const opened = checkedInvariant(tokens[open], "required tokens[open]").text;
  const shut = opened === "(" ? ")" : opened === "[" ? "]" : "}";
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind !== "punct") continue;
    if (t.text === opened) depth++;
    else if (t.text === shut && --depth === 0) return k;
  }
  return -1;
}

/** The arguments between `(` at `open` and `)` at `close`: token ranges
 *  [first, end) split at top-level commas. */
function argumentsOf(tokens: readonly Token[], open: number, close: number): [number, number][] {
  const out: [number, number][] = [];
  if (close <= open + 1) return out;
  let first = open + 1;
  for (let j = open + 1, depth = 0; j <= close; j++) {
    const x = checkedInvariant(tokens[j], "required tokens[j]");
    if (j === close || (x.kind === "punct" && x.text === "," && depth === 0)) {
      out.push([first, j]);
      first = j + 1;
      continue;
    }
    if (x.kind !== "punct") continue;
    if (x.text === "(" || x.text === "[" || x.text === "{") depth++;
    else if (x.text === ")" || x.text === "]" || x.text === "}") depth--;
  }
  return out;
}

/** The names an argument already spells: a lone name, the last name of a
 *  chain (`r.height`), fields' underscores off — and, for a subscript, what
 *  it indexes (`a[0]`) and a string key (`item["cents"]`). */
function spelledNames(tokens: readonly Token[], [first, end]: [number, number]): string[] {
  const out: string[] = [];
  let last = end - 1;
  // Back over the subscripts to what they index.
  while (last > first && tokens[last]?.text === "]") {
    const key = itemAt(tokens, last - 1);
    if (itemAt(tokens, last - 2)?.text === "[" && key?.kind === "string")
      out.push(key.text.replace(/^"|"$/g, ""));
    let depth = 0;
    let k = last;
    for (; k >= first; k--) {
      const x = checkedInvariant(tokens[k], "required tokens[k]").text;
      if (x === "]") depth++;
      else if (x === "[" && --depth === 0) break;
    }
    last = k - 1;
  }
  const name = itemAt(tokens, last);
  if (last < first || name?.kind !== "ident") return out;
  for (let j = first; j < last; j++) {
    const x = checkedInvariant(tokens[j], "required tokens[j]");
    const chain = x.kind === "ident" || (x.kind === "punct" && x.text === ".");
    if (!chain) return out;
  }
  out.push(name.text.replace(/^_+/, ""));
  return out;
}

/** A range written in the loop head: `for (i in 0...count)` counts. */
function walksRange(tokens: readonly Token[], [first, end]: readonly [number, number]): boolean {
  for (let j = first, depth = 0; j < end; j++) {
    const x = checkedInvariant(tokens[j], "required tokens[j]");
    if (x.kind !== "punct") continue;
    if (x.text === "(" || x.text === "[" || x.text === "{") depth++;
    else if (x.text === ")" || x.text === "]" || x.text === "}") depth--;
    else if (depth === 0 && (x.text === ".." || x.text === "...")) return true;
  }
  return false;
}

/** A value a one-argument call's reader cannot place: a flag, a number. */
function bareLiteral(tokens: readonly Token[], [first, end]: [number, number]): boolean {
  if (end - first === 2 && checkedInvariant(tokens[first], "required tokens[first]").text === "-")
    return checkedInvariant(tokens[first + 1], "required tokens[first + 1]").kind === "number";
  if (end - first !== 1) return false;
  const t = checkedInvariant(tokens[first], "required tokens[first]");
  return t.kind === "number" || LITERAL_WORDS.has(t.text);
}

/** Whether the value tokens [first, end) already spell `className`: a
 *  literal, or `className.new(…)`. */
function spellsType(tokens: readonly Token[], [first, end]: readonly [number, number]): boolean {
  const t = itemAt(tokens, first);
  if (!t) return true;
  if (t.kind === "string" || t.kind === "number" || LITERAL_WORDS.has(t.text)) return true;
  if (t.kind === "punct" && (t.text === "[" || t.text === "{")) return true;
  return (
    t.kind === "ident" &&
    /^[A-Z]/.test(t.text) &&
    tokens[first + 1]?.text === "." &&
    tokens[first + 2]?.text === "new" &&
    first + 3 < end
  );
}

export function inlayHints(
  host: HintsHost,
  unitId: string,
  options: InlayHintOptions,
): InlayHint[] {
  const unit = host.unitNamed(unitId);
  if (!unit || (!options.parameters && !options.types)) return [];
  // The index first, in its own (ordinary) query, as diagnostics do.
  const occurrences = host.occurrences(unitId);
  const scopes = host.analyze(unit.source);
  const tokens = scopes.tokens;
  const out: InlayHint[] = [];
  const hint = (offset: number, kind: InlayHint["kind"], label: string, insert?: string) => {
    const pos = positionOf(scopes, offset);
    out.push({ offset, line: pos.line, col: pos.col, kind, label, ...(insert ? { insert } : {}) });
  };

  host.strict(() => {
    if (options.parameters) {
      const byStart = new Map(occurrences.map((o) => [o.start, o]));
      for (let k = 0; k < tokens.length; k++) {
        const t = checkedInvariant(tokens[k], "required tokens[k]");
        if (t.kind !== "ident" || WREN_KEYWORDS.has(t.text)) continue;
        if (tokens[k + 1]?.text !== "(") continue;
        const o = byStart.get(t.start);
        if (!o || o.declaration || o.possible) continue;
        const close = closer(tokens, k + 1);
        if (close < 0) continue;
        const args = argumentsOf(tokens, k + 1, close);
        if (args.length === 0) continue;
        const block = trailingBlock(tokens, close) ? 1 : 0;
        const arity = args.length + block;
        // What is called: a member of the value before the dot, or of this.
        let candidates: readonly { owner: LangClass; member: LangMember }[] | null = null;
        if (tokens[k - 1]?.text === ".") {
          const via = host.valueBefore(unit, k - 2);
          candidates = via ? host.membersOf(via) : null;
        } else {
          const r = host.resolveAt(unit, t.start, [t.text]);
          const self = r?.kind === "member" && r.member ? host.receiverAt(unit, t.start) : null;
          if (self && r?.member) {
            const onClass = r.member.isStatic || r.member.kind === "constructor";
            const name = className(self);
            if (name)
              candidates = host.membersOf(
                onClass ? { kind: "class", name, static: true } : { kind: "class", name },
              );
          }
        }
        const found = candidates?.find(
          (c) =>
            c.member.name === t.text &&
            c.member.kind !== "getter" &&
            c.member.kind !== "setter" &&
            host.arityOf(c.owner, c.member) === arity,
        );
        if (!found) continue;
        if (
          args.length === 1 &&
          !block &&
          !bareLiteral(tokens, checkedInvariant(args[0], "required args[0]"))
        )
          continue;
        const names = host.paramNames(found.member);
        args.forEach((range, i) => {
          const name = names[i];
          if (!name || /^arg\d+$/.test(name)) return;
          // A map literal names its own fields; a block its own parameters.
          if (checkedInvariant(tokens[range[0]], "required tokens[range[0]]").text === "{") return;
          const lower = name.toLowerCase();
          if (spelledNames(tokens, range).some((n) => n.toLowerCase() === lower)) return;
          hint(
            checkedInvariant(tokens[range[0]], "required tokens[range[0]]").start,
            "parameter",
            `${name}:`,
          );
        });
      }
    }
    if (options.types) {
      for (const l of scopes.locals) {
        // A written annotation already says it.
        if (l.kind === "param" || l.annotation) continue;
        const value = l.init ?? l.iterates;
        if (!value) continue;
        if (l.init && spellsType(tokens, l.init)) continue;
        if (l.iterates && walksRange(tokens, l.iterates)) continue;
        const type = host.resolveAt(unit, l.at.start, [l.name])?.type;
        // Only a class is worth a hint: `Any` and a type parameter say
        // nothing a reader can use.
        if (!type || isStaticType(type) || !className(type)) continue;
        // An enum's values are Strings: `List<String>`, not every value.
        // Written in, it is the whole type in the notation (Null included).
        const shown = widenLiterals(type);
        hint(l.at.end, "type", `: ${host.typeName(shown)}`, ` as ${printType(shown)}`);
      }
    }
  });
  out.sort((a, b) => a.offset - b.offset);
  return out;
}
