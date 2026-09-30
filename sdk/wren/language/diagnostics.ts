// Diagnostics for one Wren unit — pure, headless, bun-tested
// (diagnostics.test.ts). What the compiler cannot see and the program would
// only find out when a line runs: a member its receiver's class lacks, a
// call no overload takes, a name nothing declares, an import of a module
// that does not exist; plus what never runs at all (an unused variable, a
// member a control hides).
//
// Every rule reads one unit: its tokens, its symbol-index occurrences
// (./symbols.ts, brought up to date for that unit alone) and the language
// service's resolver (./service.ts hands it in as a DiagnosticsHost). Types
// come from a STRICT query — only what cannot change under the code: a class
// name, a control, `this`, a descriptor's return, a constructor, a variable
// assigned once. A variable assigned twice, a list's first item, a field
// written in two places: none of those types a receiver here, so nothing is
// reported about it. A false positive is worse than a miss.
//
// `localStorage["yore.wren.langDebug"]="1"` traces each unit's diagnostics
// with the time they took (`[wren-lang] diagnostics`).

import { className, isStaticType, label } from "../typing/ops.ts";
import { findClass, typeEnd, type Token } from "../outline.ts";
import { parseType } from "../typing/parse.ts";
import { tokenIndexFrom } from "./scopes.ts";
import { receiverClasses } from "../typing/ops.ts";
import { importSpans } from "./imports.ts";
import { isLibraryImport } from "../module-names.ts";
import { positionOf, trailingBlock, type UnitScopes } from "./scopes.ts";
import { WREN_KEYWORDS, type IndexOccurrence } from "./symbols.ts";
import type {
  DiagnosticCode,
  DiagnosticRepair,
  DiagnosticSeverity,
  LangClass,
  LangHandler,
  LangDiagnostic,
  LangMember,
  LanguageProvider,
  Resolution,
  SourceUnit,
  Type,
} from "./types.ts";

/** What the rules need from the language service. */
export interface DiagnosticsHost {
  readonly provider: LanguageProvider;
  /** Every module an import can name, with the classes it defines. */
  importableModules(): Readonly<Record<string, readonly string[]>>;
  /** The module a class must be imported from, or null (always in scope,
   *  or the program's own). */
  classModule(name: string): string | null;
  /** The names the program's imports bring into scope, seen from a unit:
   *  every program unit's (they share one module) and the unit's own. */
  programImports(unit: string): ReadonlySet<string>;
  unitNamed(id: string): SourceUnit | null;
  analyze(source: string): UnitScopes;
  /** The unit's index, up to date. Asked before `strict` runs. */
  occurrences(unit: string): readonly IndexOccurrence[];
  /** Run `fn` as one query whose types are only the certain ones. */
  strict<T>(fn: () => T): T;
  /** The class of the value the expression ending at token `end` has. */
  valueBefore(unit: SourceUnit, end: number): Type | undefined;
  /** What `this` is at an offset: the enclosing class (its class object in
   *  a static member), else the provider's receiver; null for none. */
  receiverAt(unit: SourceUnit, offset: number): Type | null;
  resolveAt(unit: SourceUnit, offset: number, parts: readonly string[]): Resolution | null;
  /** Every member of a class (inherited ones included) on one side, or null
   *  when its lineage has a class the service does not know — a member
   *  missing from an unknown class is no finding. */
  membersOf(type: Type): readonly { owner: LangClass; member: LangMember }[] | null;
  /** How many arguments a method takes; null when it cannot be counted
   *  (variadic, or an app verb's args map). */
  arityOf(owner: LangClass, member: LangMember): number | null;
  /** Its parameters' names, as its declaration spells them (`path`). */
  paramNames(member: LangMember): readonly string[];
  /** The names a class's descendants declare (a value typed as the class
   *  may be one of them). */
  definedBelow(className: string): ReadonlySet<string>;
  /** The unit's objects' events and the methods wired to them. */
  handlers(unit: string): readonly LangHandler[];
  /** A class's name and its ancestors', or null when one is not known. */
  ancestry(className: string): readonly string[] | null;
  /** Every name a type can be: the classes, the program's records, and
   *  the notation's own (`Any`, `Int`, …) — for did-you-mean. */
  typeNames(): readonly string[];
}

/** A name in a type position that no class, record, type parameter or
 *  built-in type answers (unknown-type). A class a module defines but the
 *  program does not import is not-imported's, which offers the import. */
function unknownTypeRule(
  host: DiagnosticsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  report: Report,
) {
  let known: readonly string[] | null = null;
  for (const [start, role] of scopes.typeNames) {
    if (role !== "use") continue;
    const tok = scopes.tokens[tokenIndexFrom(scopes.tokens, start)];
    if (!tok || tok.start !== start) continue;
    if (host.resolveAt(unit, start, [tok.text])) continue;
    known ??= host.typeNames();
    const guess = closestNames(tok.text, known);
    report(
      start,
      tok.end,
      "error",
      "unknown-type",
      `No class, record or type parameter is named ${tok.text}.${didYouMean(guess)}`,
      guess,
    );
  }
}

/** Wired events: a method the handler class does not declare
 *  (missing-handler), and a wired method that cannot take its event
 *  (handler-mismatch) — more than one parameter, or a parameter annotated
 *  with a class the event's value is not. An unannotated parameter, or one
 *  whose type is more than a class (a union), is not checked. */
function handlerRule(host: DiagnosticsHost, unitId: string, scopes: UnitScopes, report: Report) {
  const wired = host.handlers(unitId).filter((h) => h.method !== null);
  if (!wired.length) return;
  const className = host.provider.handlerClass?.(unitId) ?? null;
  const cls = className ? findClass(scopes.outline, className) : null;
  if (!cls) return;
  const whose = (h: LangHandler) =>
    h.own ? `${cls.name}'s ${h.event}` : `${h.object}'s ${h.event}`;
  const missing = new Set<string>();
  for (const h of wired) {
    const method = h.method!;
    const m = cls.members.find((x) => x.name === method && x.kind === "method" && !x.isStatic);
    if (!m) {
      if (missing.has(method)) continue;
      missing.add(method);
      report(
        cls.nameStart,
        cls.nameStart + cls.name.length,
        "error",
        "missing-handler",
        `${whose(h)} is wired to ${method}, which ${cls.name} does not declare.`,
        [],
        { kind: "handler-stub", method, sample: h.sample },
      );
      continue;
    }
    if (m.parameters.length > 1) {
      report(
        m.start,
        m.start + method.length,
        "warning",
        "handler-mismatch",
        `${method} handles ${whose(h)}, which passes one value: a handler takes one parameter.`,
      );
      continue;
    }
    const param = m.parameters[0];
    const classOf = (text: string) => {
      const t = parseType(text);
      const classes = t ? receiverClasses(t) : null;
      return classes?.length === 1 ? classes[0]!.name : undefined;
    };
    const want = param?.type ? classOf(param.type.text) : undefined;
    const got = h.sample ? classOf(h.sample) : undefined;
    if (!param?.type || !want || !got) continue;
    const ancestry = host.ancestry(got);
    if (!ancestry || ancestry.includes(want)) continue;
    report(
      param.type.start,
      param.type.end,
      "warning",
      "handler-mismatch",
      `${whose(h)} passes a ${got}, which is not a ${want}.`,
      h.sample ? [h.sample] : [],
    );
  }
}

/** The iterator protocol every Sequence answers; the library documents it
 *  once and lists it nowhere. */
const PROTOCOL = new Set(["iterate", "iteratorValue"]);

/** A member's name without a setter's `=`. */
function baseName(name: string): string {
  return name.endsWith("=") && name.length > 1 && /^[A-Za-z_]/.test(name)
    ? name.slice(0, -1)
    : name;
}

// ── Did you mean ──────────────────────────────────────────────────────────

/** Edit distance with adjacent transpositions (`txet` → `text` is one). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array<number>(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0]![j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  return d[m]![n]!;
}

/** The names `name` is probably a slip of: the nearest ones — a different
 *  case first, then by edit distance (at most 1 for a short name, 2 for a
 *  longer one, 3 for a long one). At most three, and only the nearest. */
export function closestNames(name: string, candidates: Iterable<string>): string[] {
  const lower = name.toLowerCase();
  const limit = name.length <= 3 ? 1 : name.length <= 6 ? 2 : 3;
  const scored: { name: string; d: number }[] = [];
  for (const c of new Set(candidates)) {
    if (c === name || !c) continue;
    const d = c.toLowerCase() === lower ? 0 : editDistance(lower, c.toLowerCase());
    if (d <= limit) scored.push({ name: c, d });
  }
  scored.sort((a, b) => a.d - b.d || a.name.localeCompare(b.name));
  return scored
    .filter((s) => s.d === scored[0]!.d)
    .slice(0, 3)
    .map((s) => s.name);
}

function didYouMean(names: readonly string[]): string {
  if (names.length === 0) return "";
  const last = names[names.length - 1]!;
  const list = names.length === 1 ? last : `${names.slice(0, -1).join(", ")} or ${last}`;
  return ` Did you mean ${list}?`;
}

function article(word: string): string {
  return /^[AEIOU]/.test(word) ? `an ${word}` : `a ${word}`;
}

/** "no arguments", "1 argument", "1 or 2 arguments". */
function aritiesText(arities: readonly number[]): string {
  const list = [...new Set(arities)].sort((a, b) => a - b);
  if (list.length === 1 && list[0] === 0) return "no arguments";
  const last = list[list.length - 1]!;
  const head = list.length === 1 ? `${last}` : `${list.slice(0, -1).join(", ")} or ${last}`;
  return `${head} argument${last === 1 && list.length === 1 ? "" : "s"}`;
}

// ── The rules ─────────────────────────────────────────────────────────────

export function unitDiagnostics(host: DiagnosticsHost, unitId: string): LangDiagnostic[] {
  const unit = host.unitNamed(unitId);
  if (!unit) return [];
  // The index first, in its own (ordinary) query: the strict one below must
  // not index anything, or the index would keep its narrower answers.
  const occurrences = host.occurrences(unitId);
  const scopes = host.analyze(unit.source);
  const out = host.strict(() => {
    const found: LangDiagnostic[] = [];
    const report = (
      from: number,
      to: number,
      severity: DiagnosticSeverity,
      code: DiagnosticCode,
      message: string,
      suggestions: readonly string[] = [],
      repair?: DiagnosticRepair,
    ) => {
      const pos = positionOf(scopes, from);
      found.push({
        unit: unitId,
        start: from,
        end: to,
        line: pos.line,
        col: pos.col,
        endCol: pos.col + (to - from),
        severity,
        code,
        message,
        ...(suggestions.length ? { suggestions: suggestions.map((text) => ({ text })) } : {}),
        ...(repair ? { repair } : {}),
      });
    };
    memberRules(host, unit, scopes, occurrences, report);
    unusedRule(unit, scopes, occurrences, report);
    hiddenMembers(host, scopes, report);
    importRule(host, scopes, report);
    notImportedRule(host, unitId, scopes, report);
    unknownTypeRule(host, unit, scopes, report);
    handlerRule(host, unitId, scopes, report);
    return found;
  });
  out.push(...(host.provider.diagnostics?.(unitId) ?? []));
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return out.filter(
    (d, i) =>
      i === 0 ||
      d.start !== out[i - 1]!.start ||
      d.end !== out[i - 1]!.end ||
      d.code !== out[i - 1]!.code,
  );
}

type Report = (
  from: number,
  to: number,
  severity: DiagnosticSeverity,
  code: DiagnosticCode,
  message: string,
  suggestions?: readonly string[],
  repair?: DiagnosticRepair,
) => void;

/** How a member is used where it is written. */
type Use =
  | {
      readonly kind: "call";
      readonly args: number;
      readonly parens: boolean;
      /** The `(` and `)` token indexes, when written with parentheses. */
      readonly open?: number;
      readonly close?: number;
    }
  | { readonly kind: "read" }
  | { readonly kind: "assign" };

/** The index of the bracket that closes the one opening at `open`. */
function closer(tokens: readonly Token[], open: number): number {
  const opened = tokens[open]!.text;
  const shut = opened === "(" ? ")" : opened === "[" ? "]" : "}";
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "punct") continue;
    if (t.text === opened) depth++;
    else if (t.text === shut && --depth === 0) return k;
  }
  return -1;
}

/** How the name at token `k` is used: a call (its arguments, a trailing
 *  block counted), an assignment, or a read. `blockCall` lets `name { … }`
 *  count as a call (after a dot; a bare `name {` may be a declaration).
 *  Null when the call never closes (half-typed). */
function useAt(tokens: readonly Token[], k: number, blockCall: boolean): Use | null {
  const next = tokens[k + 1];
  if (next?.text === "=") return { kind: "assign" };
  if (next?.text === "(") {
    const close = closer(tokens, k + 1);
    if (close < 0) return null;
    let args = 0;
    if (close > k + 2) {
      args = 1;
      for (let j = k + 2, depth = 0; j < close; j++) {
        const x = tokens[j]!;
        if (x.kind !== "punct") continue;
        if (x.text === "(" || x.text === "[" || x.text === "{") depth++;
        else if (x.text === ")" || x.text === "]" || x.text === "}") depth--;
        else if (x.text === "," && depth === 0) args++;
      }
    }
    if (trailingBlock(tokens, close)) args++;
    return { kind: "call", args, parens: true, open: k + 1, close };
  }
  if (next?.text === "{" && next.line === tokens[k]!.line && blockCall)
    return { kind: "call", args: 1, parens: false };
  return { kind: "read" };
}

/** Whether a member's `this` side is its class (a static or a constructor). */
function onClass(m: LangMember): boolean {
  return m.isStatic || m.kind === "constructor";
}

function memberRules(
  host: DiagnosticsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  occurrences: readonly IndexOccurrence[],
  report: Report,
): void {
  const tokens = scopes.tokens;
  const byStart = new Map(occurrences.map((o) => [o.start, o]));

  /** Whether a member declares `name` anywhere (a parameter, `var`, loop
   *  variable or block parameter): then a bare use of it is never reported,
   *  wherever the scope rules would put it. */
  const declaredNear = (name: string, offset: number): boolean => {
    const cls = scopes.outline.classes.find(
      (c) => offset >= c.open && offset <= (c.close ?? c.end),
    );
    const m = cls?.members.find((x) => offset >= x.start && offset <= x.end);
    const [from, to] = m ? [m.start, m.end] : [0, scopes.source.length];
    return scopes.locals.some(
      (l) => l.name === name && l.kind !== "module" && l.at.start >= from && l.at.start < to,
    );
  };

  /** Check a use of `name` against the members of `via` that bear it. */
  const checkShape = (
    at: Token,
    via: Type,
    members: readonly { owner: LangClass; member: LangMember }[],
    use: Use,
  ): void => {
    const overloads: { arity: number; params: readonly string[] }[] = [];
    const name = at.text;
    // Only a receiver of one class is checked: a union is never reported.
    const who = className(via);
    if (!who) return;
    // A subclass may declare the name again with another shape.
    if (!isStaticType(via) && host.definedBelow(who).has(name)) return;
    const methods: { owner: LangClass; member: LangMember }[] = [];
    const getters: LangMember[] = [];
    const setters: LangMember[] = [];
    for (const x of members) {
      const { member } = x;
      if (member.kind === "setter") setters.push(member);
      else if (member.kind === "getter" || member.kind === "constant") getters.push(member);
      else methods.push(x);
    }
    const arities: number[] = [];
    for (const m of methods) {
      const n = host.arityOf(m.owner, m.member);
      if (n === null) return; // variadic (`Fn.call(...)`)
      arities.push(n);
      overloads.push({ arity: n, params: host.paramNames(m.member) });
    }
    overloads.sort((a, b) => a.arity - b.arity);
    switch (use.kind) {
      case "assign":
        if (setters.length === 0 && getters.length > 0 && methods.length === 0)
          report(at.start, at.end, "error", "wrong-arity", `${who}.${name} is read-only.`);
        return;
      case "read":
        if (getters.length === 0 && setters.length === 0 && methods.length > 0)
          report(
            at.start,
            at.end,
            "error",
            "wrong-arity",
            `${who}.${name} is a method: call it with ${arities.includes(0) ? `${name}()` : "parentheses"}.`,
            [],
            // A trailing block is an argument already: no parentheses there.
            { kind: "add-parens", at: at.end, params: overloads[0]?.params ?? [] },
          );
        return;
      case "call":
        if (arities.includes(use.args)) return;
        // `"abc".count()`: the getter was meant, whatever else is named so.
        if (use.parens && use.args === 0 && getters.length > 0) {
          report(
            at.start,
            at.end,
            "error",
            "wrong-arity",
            `${who}.${name} is a property: read it without parentheses.`,
            [],
            use.open !== undefined && use.close !== undefined
              ? {
                  kind: "strip-parens",
                  start: tokens[use.open]!.start,
                  end: tokens[use.close]!.end,
                }
              : undefined,
          );
          return;
        }
        if (methods.length > 0) {
          const more = overloads.filter((o) => o.arity > use.args);
          report(
            at.start,
            at.end,
            "error",
            "wrong-arity",
            `${who}.${name} takes ${aritiesText(arities)}, not ${use.args}.`,
            [],
            // Short of arguments, and no trailing block that would count as
            // the last one: the missing parameters go before the `)`.
            more.length && use.close !== undefined && !trailingBlock(tokens, use.close)
              ? {
                  kind: "add-args",
                  at: tokens[use.close]!.start,
                  written: use.args,
                  overloads: more.map((o) => o.params),
                }
              : undefined,
          );
          return;
        }
        if (getters.length > 0)
          report(
            at.start,
            at.end,
            "error",
            "wrong-arity",
            `${who}.${name} is a property; it takes no arguments.`,
          );
    }
  };

  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "ident" || WREN_KEYWORDS.has(t.text)) continue;
    const o = byStart.get(t.start);
    // Not indexed (an attribute's name) or a declaration: nothing to check.
    if (!o || o.declaration) continue;
    const dotted = tokens[k - 1]?.text === ".";
    if (dotted) {
      const via = host.valueBefore(unit, k - 2);
      if (!via) continue;
      const viaName = className(via);
      if (!viaName) continue;
      const all = host.membersOf(via);
      if (!all) continue;
      const use = useAt(tokens, k, true);
      if (!use) continue;
      const named = all.filter((x) => baseName(x.member.name) === t.text);
      if (named.length === 0) {
        if (PROTOCOL.has(t.text)) continue;
        if (!isStaticType(via) && host.definedBelow(viaName).has(t.text)) continue;
        const names = all
          .map((x) => baseName(x.member.name))
          .filter((n) => /^[A-Za-z_]/.test(n) && !n.endsWith("_"));
        const guess = closestNames(t.text, names);
        const what = isStaticType(via) ? `class ${viaName}` : viaName;
        report(
          t.start,
          t.end,
          "error",
          "unknown-member",
          `${what} has no member named ${t.text}.${didYouMean(guess)}`,
          guess,
        );
        continue;
      }
      checkShape(t, via, named, use);
      continue;
    }
    // A bare name: Wren sends a lowercase name nothing declares to `this`.
    if (!/^[a-z]/.test(t.text)) continue;
    const self = host.receiverAt(unit, t.start);
    const selfName = self ? className(self) : undefined;
    if (!self || !selfName) continue;
    if (o.key.startsWith("send:")) {
      if (declaredNear(t.text, t.start)) continue;
      const mine = host.membersOf(self);
      const other = host.membersOf(
        isStaticType(self)
          ? { kind: "class", name: selfName }
          : { kind: "class", name: selfName, static: true },
      );
      if (!mine || !other) continue;
      // Wren resolves the send at run time on either side it is written
      // from; the service's implicit this looks at both, so does this.
      if ([...mine, ...other].some((x) => baseName(x.member.name) === t.text)) continue;
      if (host.definedBelow(selfName).has(t.text)) continue;
      const names = [
        ...mine.map((x) => baseName(x.member.name)),
        ...scopes.locals
          .filter((l) => l.kind !== "module" && l.from <= t.start && t.start <= l.to)
          .map((l) => l.name),
      ].filter((n) => /^[a-z]/.test(n) && !n.endsWith("_"));
      const guess = closestNames(t.text, names);
      report(
        t.start,
        t.end,
        "error",
        "unknown-name",
        `${selfName} has no member named ${t.text}; this line fails when it runs.${didYouMean(guess)}`,
        guess,
      );
      continue;
    }
    // A bare call of a member of this: its arguments.
    if (tokens[k + 1]?.text !== "(") continue;
    const r = host.resolveAt(unit, t.start, [t.text]);
    if (r?.kind !== "member" || !r.member) continue;
    const side: Type = onClass(r.member)
      ? { kind: "class", name: selfName, static: true }
      : { kind: "class", name: selfName };
    const all = host.membersOf(side);
    const use = useAt(tokens, k, false);
    if (!all || !use) continue;
    const named = all.filter((x) => baseName(x.member.name) === t.text);
    if (named.length) checkShape(t, side, named, use);
  }
}

/** A `var` inside a block that nothing reads or writes. Not a parameter —
 *  a method's are its signature, and a block's say what its caller passes
 *  (Wren has no `_` name to opt out with: `_x` is a field, and `{|_x| }`
 *  does not compile). Not a loop variable, which must be written. Not a
 *  module variable: another unit may read it, and Scribe's console reads
 *  the script's after a run. */
function unusedRule(
  unit: SourceUnit,
  scopes: UnitScopes,
  occurrences: readonly IndexOccurrence[],
  report: Report,
): void {
  const uses = new Map<string, number>();
  for (const o of occurrences) uses.set(o.key, (uses.get(o.key) ?? 0) + 1);
  const tokens = scopes.tokens;
  const indexOf = new Map(tokens.map((t, i) => [t.start, i]));
  for (const l of scopes.locals) {
    if (l.kind !== "local" || l.name.startsWith("_")) continue;
    const k = indexOf.get(l.at.start) ?? -1;
    if (tokens[k - 1]?.text !== "var") continue;
    const pos = positionOf(scopes, l.at.start);
    if ((uses.get(`local:${unit.id}:${pos.line}:${pos.col}`) ?? 0) > 1) continue;
    report(
      l.at.start,
      l.at.end,
      "warning",
      "unused-variable",
      `${l.name} is never used.`,
      [],
      unusedRepair(scopes, k),
    );
  }
}

/** Punctuation a value may hold and still do nothing when dropped: no
 *  call, no member read, no assignment. */
const PURE_PUNCT = new Set([
  "[",
  "]",
  "{",
  "}",
  "(",
  ")",
  ",",
  ":",
  "+",
  "-",
  "*",
  "/",
  "%",
  "!",
  "~",
  "<",
  ">",
  "<=",
  ">=",
  "==",
  "!=",
  "&&",
  "||",
  "?",
  "..",
  "...",
]);

/** The statement `var name [as Type] [= value]` whose name is token `k`:
 *  where it starts and ends, where its value is, and whether that value is
 *  pure (literals, names and operators — dropping it drops no effect). */
function unusedRepair(scopes: UnitScopes, k: number): DiagnosticRepair {
  const tokens = scopes.tokens;
  const source = scopes.source;
  const start = tokens[k - 1]!.start;
  // The `=` follows the name, or its annotation.
  const eq =
    tokens[k + 1]?.text === "as" && tokens[k + 1]!.line === tokens[k]!.line
      ? Math.max(typeEnd(tokens, k + 2), k + 2)
      : k + 1;
  if (tokens[eq]?.text !== "=")
    return { kind: "unused", start, end: tokens[eq - 1]!.end, value: null, pure: true };
  const first = eq + 1;
  let depth = 0;
  let last = first;
  for (let j = first; j < tokens.length; j++) {
    const t = tokens[j]!;
    if (j > first && depth === 0) {
      const prev = tokens[j - 1]!;
      const broke = source.slice(prev.end, t.start).includes("\n");
      // A line break ends the statement unless an operator continues it.
      if (broke && !(prev.kind === "punct" && CONTINUES.has(prev.text))) break;
    }
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[" || t.text === "{") depth++;
      else if (t.text === ")" || t.text === "]" || t.text === "}") {
        if (depth === 0) break; // the block the statement is in closes
        depth--;
      }
    }
    last = j;
  }
  const value = { start: tokens[first]?.start ?? start, end: tokens[last]?.end ?? start };
  let pure = true;
  for (let j = first; j <= last && pure; j++) {
    const t = tokens[j]!;
    const next = tokens[j + 1];
    if (t.kind === "string") pure = !t.text.includes("%(");
    else if (t.kind === "ident")
      pure = j === last || (next!.text !== "(" && next!.text !== "{" && next!.text !== ".");
    else if (t.kind === "punct") pure = PURE_PUNCT.has(t.text);
  }
  return { kind: "unused", start, end: value.end, value, pure };
}

/** An operator a line may end in and the statement go on. */
const CONTINUES = new Set([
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
  ".",
  "..",
  "...",
  ",",
]);

/** A member of the user's class that one the runtime adds (a control's
 *  getter) hides: it never runs. */
function hiddenMembers(host: DiagnosticsHost, scopes: UnitScopes, report: Report): void {
  const members = host.provider.classMembers;
  if (!members) return;
  for (const cls of scopes.outline.classes) {
    const added = new Map<string, LangMember>();
    for (const m of members(cls.name))
      if (m.definition?.kind === "provider") added.set(baseName(m.name), m);
    if (added.size === 0) continue;
    for (const m of cls.members) {
      if (m.isStatic || m.kind === "constructor") continue;
      const name = baseName(m.name);
      const hit = added.get(name);
      if (!hit) continue;
      const tok = scopes.tokens.find(
        (t) => t.start >= m.start && t.start < (m.bodyStart ?? m.end) && t.text === name,
      );
      if (!tok) continue;
      const what = hit.returns
        ? article(className(hit.returns) ?? label(hit.returns))
        : "an object";
      report(
        tok.start,
        tok.end,
        "warning",
        "hidden-member",
        `${name} is ${what} on ${cls.name}; this member is hidden by it and never runs.`,
      );
    }
  }
}

/** A class a module defines, used where the program imports it from
 *  nowhere: it is not in scope (every generated class is reached through
 *  its module's import). Program-wide: the program's units share one
 *  module, so an import in any of them brings the name in. */
function notImportedRule(
  host: DiagnosticsHost,
  unitId: string,
  scopes: UnitScopes,
  report: Report,
): void {
  const tokens = scopes.tokens;
  const imported = host.programImports(unitId);
  const spans = importSpans(tokens);
  const declared = new Set(scopes.locals.filter((l) => l.kind === "module").map((l) => l.name));
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind !== "ident" || !/^[A-Z]/.test(t.text)) continue;
    if (tokens[k - 1]?.text === "." || tokens[k - 1]?.text === "class") continue;
    if (imported.has(t.text) || declared.has(t.text)) continue;
    if (spans.some(([a, b]) => t.start >= a && t.end <= b)) continue;
    const module = host.classModule(t.text);
    if (!module) continue;
    report(
      t.start,
      t.end,
      "error",
      "not-imported",
      `${t.text} is in module "${module}": add import "${module}" for ${t.text}.`,
      [],
      { kind: "import", module },
    );
  }
}

/** `import "x" for Y`: the module must be one the VM links, and Y one of
 *  its variables. */
function importRule(host: DiagnosticsHost, scopes: UnitScopes, report: Report): void {
  const tokens = scopes.tokens;
  const importable = host.importableModules();
  const modules = Object.keys(importable);
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k]!.text !== "import" || tokens[k]!.kind !== "ident") continue;
    const path = tokens[k + 1];
    if (path?.kind !== "string" || path.text.startsWith('"""')) continue;
    const name = path.text.slice(1, path.text.endsWith('"') ? -1 : undefined);
    // Another project (a `.wrench` library) is a file, not a module the VM
    // links: the editor that knows where the program lives resolves it.
    if (isLibraryImport(name)) continue;
    const names = importable[name];
    if (!names) {
      const guess = closestNames(name, modules);
      report(
        path.start,
        path.end,
        "error",
        "missing-import",
        `There is no module "${name}"; code in the same program needs no import.${didYouMean(guess.map((g) => `"${g}"`))}`,
        guess.map((g) => `"${g}"`),
      );
      continue;
    }
    let j = k + 2;
    if (tokens[j]?.text !== "for") continue;
    j++;
    while (tokens[j]?.kind === "ident") {
      const v = tokens[j]!;
      if (!names.includes(v.text)) {
        const guess = closestNames(v.text, names);
        report(
          v.start,
          v.end,
          "error",
          "missing-import",
          `Module "${name}" has no ${v.text}; it defines ${names.join(", ")}.${didYouMean(guess)}`,
          guess,
        );
      }
      j++;
      if (tokens[j]?.text === "as") j += 2;
      if (tokens[j]?.text !== ",") break;
      j++;
    }
  }
}
