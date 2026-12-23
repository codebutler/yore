import { defined } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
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

import { className, isStaticType, label, widenLiterals } from "../typing/ops.ts";
import { findClass, typeEnd, type Token } from "../outline.ts";
import { parseType } from "../typing/parse.ts";
import { nonNull, type Field } from "../typing/model.ts";
import { printType } from "../typing/print.ts";
import { memberTypes } from "./declared.ts";
import { tokenIndexFrom } from "./scopes.ts";
import { receiverClasses } from "../typing/ops.ts";
import { importSpans } from "./imports.ts";
import { isLibraryImport } from "../module-names.ts";
import { positionOf, trailingBlock, type UnitScopes } from "./scopes.ts";
import type { IndexOccurrence } from "./symbols.ts";
import { WREN_KEYWORDS } from "../../std/wren-literal.ts";
import type {
  TypingLevel,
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
  /** The certain type of the expression that is exactly tokens [from, to). */
  valueIn(unit: SourceUnit, from: number, to: number): Type | undefined;
  /** A parameter's declared type as a receiver sees it (its owner's type
   *  parameters replaced), or undefined when it has none. */
  paramType(
    found: { owner: LangClass; member: LangMember },
    via: Type,
    index: number,
  ): Type | undefined;
  /** Whether a value of `from` may go where `to` is declared (lenient
   *  wherever the types cannot settle it: typing/assign.ts). */
  assignable(from: Type, to: Type): boolean;
  /** How much the program's types are checked (§ 5.3). */
  typing(): TypingLevel;
  /** A record type's fields (a named record's read from its declaration),
   *  or null when the type is no record. */
  recordFields(type: Type): Readonly<Record<string, Field>> | null;
  /** What a name in an annotation means other than a class: a record. */
  named(name: string): Type | null;
}

/** The rules a typing level governs (§ 5.3); the rest are always on. */
const TYPE_CODES: ReadonlySet<DiagnosticCode> = new Set([
  "type-mismatch",
  "possibly-null",
  "not-callable",
  "untyped",
  "unknown-key",
  "missing-key",
]);

/** A finding at the program's level: Off drops the type rules; Strict makes
 *  a mismatch an error and possibly-null a warning, and reports untyped
 *  declarations; Standard leaves untyped out. */
function atLevel(d: LangDiagnostic, level: TypingLevel): LangDiagnostic | null {
  if (!TYPE_CODES.has(d.code)) return d;
  if (level === "off") return null;
  if (level === "standard") return d.code === "untyped" ? null : d;
  if (d.code === "type-mismatch" || d.code === "unknown-key") return { ...d, severity: "error" };
  if (d.code === "possibly-null") return { ...d, severity: "warning" };
  return d;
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
    const tok = itemAt(scopes.tokens, tokenIndexFrom(scopes.tokens, start));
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
  const wired = host
    .handlers(unitId)
    .filter((h): h is LangHandler & { method: string } => h.method !== null);
  if (!wired.length) return;
  const className = host.provider.handlerClass?.(unitId) ?? null;
  const cls = className ? findClass(scopes.outline, className) : null;
  if (!cls) return;
  const whose = (h: LangHandler) =>
    h.own ? `${cls.name}'s ${h.event}` : `${h.object}'s ${h.event}`;
  const missing = new Set<string>();
  for (const h of wired) {
    const method = h.method;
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
        { kind: "handler-stub", method, sample: h.sample, ...(h.extra ? { extra: h.extra } : {}) },
      );
      continue;
    }
    // What the event passes: its value, then any extras (a Repeater row's
    // item and index, F16 § 6.4); a handler declares a prefix of them.
    const passed = [h.sample, ...(h.extra ?? []).map((p) => p.replace(/^\w+ as /, ""))];
    if (m.parameters.length > passed.length) {
      report(
        m.start,
        m.start + method.length,
        "warning",
        "handler-mismatch",
        passed.length === 1
          ? `${method} handles ${whose(h)}, which passes one value: a handler takes one parameter.`
          : `${method} handles ${whose(h)}, which passes ${String(passed.length)} values (${(h.extra ?? []).join(", ")} after the event): a handler takes at most ${String(passed.length)} parameters.`,
      );
      continue;
    }
    const classOf = (text: string) => {
      const t = parseType(text);
      const classes = t ? receiverClasses(t) : null;
      return classes?.length === 1 ? defined(classes[0], "required classes[0]").name : undefined;
    };
    for (const [i, param] of m.parameters.entries()) {
      const sample = passed[i] ?? null;
      const want = param.type ? classOf(param.type.text) : undefined;
      const got = sample ? classOf(sample) : undefined;
      if (!param.type || !want || !got || !sample) continue;
      const ancestry = host.ancestry(got);
      if (!ancestry || ancestry.includes(want)) continue;
      report(
        param.type.start,
        param.type.end,
        "warning",
        "handler-mismatch",
        `${whose(h)} passes a ${got}, which is not a ${want}.`,
        [sample],
      );
    }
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

/** Where a program's own classes come from (not the core's or the desktop's). */
const OWN_ORIGINS: ReadonlySet<string> = new Set(["user", "project", "model"]);

/** Edit distance with adjacent transpositions (`txet` → `text` is one). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array<number>(n).fill(0)]);
  for (let j = 1; j <= n; j++) defined(d[0], "distance first row")[j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(
        defined(defined(d[i - 1], "distance row")[j], "distance cell") + 1,
        defined(defined(d[i], "distance row")[j - 1], "distance cell") + 1,
        defined(defined(d[i - 1], "distance row")[j - 1], "distance cell") + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, defined(defined(d[i - 2], "distance row")[j - 2], "distance cell") + 1);
      defined(d[i], "distance row")[j] = v;
    }
  return defined(defined(d[m], "distance row")[n], "distance cell");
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
    .filter((s) => s.d === defined(scored[0], "closest name").d)
    .slice(0, 3)
    .map((s) => s.name);
}

function didYouMean(names: readonly string[]): string {
  if (names.length === 0) return "";
  const last = defined(names[names.length - 1], "last suggested name");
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
  const last = defined(list[list.length - 1], "required list[list.length - 1]");
  const head =
    list.length === 1 ? String(last) : `${list.slice(0, -1).join(", ")} or ${String(last)}`;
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
    assignRule(host, unit, scopes, report);
    keyRule(host, unit, scopes, report);
    if (host.typing() === "strict") untypedRule(host, unit, scopes, report);
    const level = host.typing();
    return found.flatMap((d) => atLevel(d, level) ?? []);
  });
  out.push(...(host.provider.diagnostics?.(unitId) ?? []));
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return out.filter(
    (d, i) =>
      i === 0 ||
      d.start !== defined(out[i - 1], "required out[i - 1]").start ||
      d.end !== defined(out[i - 1], "required out[i - 1]").end ||
      d.code !== defined(out[i - 1], "required out[i - 1]").code,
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
  const opened = defined(tokens[open], "required tokens[open]").text;
  const shut = opened === "(" ? ")" : opened === "[" ? "]" : "}";
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const t = defined(tokens[k], "required tokens[k]");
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
  const next = itemAt(tokens, k + 1);
  if (next?.text === "=") return { kind: "assign" };
  if (next?.text === "(") {
    const close = closer(tokens, k + 1);
    if (close < 0) return null;
    let args = 0;
    if (close > k + 2) {
      args = 1;
      for (let j = k + 2, depth = 0; j < close; j++) {
        const x = defined(tokens[j], "required tokens[j]");
        if (x.kind !== "punct") continue;
        if (x.text === "(" || x.text === "[" || x.text === "{") depth++;
        else if (x.text === ")" || x.text === "]" || x.text === "}") depth--;
        else if (x.text === "," && depth === 0) args++;
      }
    }
    if (trailingBlock(tokens, close)) args++;
    return { kind: "call", args, parens: true, open: k + 1, close };
  }
  if (
    next?.text === "{" &&
    next.line === defined(tokens[k], "required tokens[k]").line &&
    blockCall
  )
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
                  start: defined(tokens[use.open], "required tokens[use.open]").start,
                  end: defined(tokens[use.close], "required tokens[use.close]").end,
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
            `${who}.${name} takes ${aritiesText(arities)}, not ${String(use.args)}.`,
            [],
            // Short of arguments, and no trailing block that would count as
            // the last one: the missing parameters go before the `)`.
            more.length && use.close !== undefined && !trailingBlock(tokens, use.close)
              ? {
                  kind: "add-args",
                  at: defined(tokens[use.close], "required tokens[use.close]").start,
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

  /** Each argument of a call against the one overload its count picks
   *  (type-mismatch): only a certain argument type, only a declared
   *  parameter type, only a receiver of one class. */
  const checkArguments = (
    at: Token,
    via: Type,
    named: readonly { owner: LangClass; member: LangMember }[],
    use: Use,
  ): void => {
    if (use.kind !== "call" || !className(via)) return;
    const fits = named.filter(
      (x) =>
        (x.member.kind === "method" || x.member.kind === "constructor") &&
        host.arityOf(x.owner, x.member) === use.args,
    );
    if (fits.length !== 1) return;
    const found = defined(fits[0], "required fits[0]");
    // A trailing block (`list.each {|a, b| … }`) against the Fn it is
    // given: more parameters than it is called with is not-callable.
    const block =
      use.close !== undefined
        ? trailingBlock(tokens, use.close)
          ? use.close + 1
          : -1
        : tokens.indexOf(at) + 1;
    if (block > 0 && tokens[block]?.text === "{") checkBlock(at, found, via, use.args - 1, block);
    if (use.open === undefined || use.close === undefined) return;
    const names = host.paramNames(found.member);
    argumentSpans(tokens, use.open, use.close).forEach(([from, to], i) => {
      const declared = host.paramType(found, via, i);
      if (!declared) return;
      if (mapLiteralFor(host, unit, tokens, from, to, declared, report)) return;
      const given = host.valueIn(unit, from, to);
      const actual = given && mismatch(host, tokens, from, to, given, declared);
      if (!actual) return;
      reportMismatch(
        tokens,
        from,
        to,
        actual,
        declared,
        `${at.text}'s ${names[i] ?? `argument ${String(i + 1)}`}`,
        report,
      );
    });
  };

  /** A block literal at `open` passed as parameter `index` of `found`. */
  const checkBlock = (
    at: Token,
    found: { owner: LangClass; member: LangMember },
    via: Type,
    index: number,
    open: number,
  ): void => {
    if (tokens[open + 1]?.text !== "|") return;
    // Each parameter is the first name after `|` or a `,` (an annotation's
    // words — `n as Num or Null` — are not parameters).
    const names: Token[] = [];
    let close = open + 2;
    let expecting = true;
    let depth = 0;
    for (
      ;
      close < tokens.length && defined(tokens[close], "required tokens[close]").text !== "|";
      close++
    ) {
      const x = defined(tokens[close], "required tokens[close]");
      if (x.text === "(") depth++;
      else if (x.text === ")") depth--;
      else if (x.text === "," && depth === 0) expecting = true;
      else if (expecting && x.kind === "ident") {
        names.push(x);
        expecting = false;
      }
    }
    const declared = host.paramType(found, via, index);
    const fn = declared && (nonNull(declared) ?? declared);
    if (fn?.kind !== "fn" || names.length <= fn.params.length) return;
    const given = fn.params.length;
    const kept = names.slice(0, given).map((n) => n.text);
    report(
      defined(tokens[open + 1], "required tokens[open + 1]").start,
      defined(tokens[close], "required tokens[close]").end,
      "warning",
      "not-callable",
      `${at.text} calls its block with ${given === 0 ? "nothing" : `${String(given)} value${given === 1 ? "" : "s"}`}; this block takes ${String(names.length)}.`,
      [],
      {
        kind: "edits",
        fixes: [
          {
            title: given === 0 ? "Remove the block's parameters" : `Keep |${kept.join(", ")}|`,
            spans: [
              {
                start: defined(tokens[open + 1], "required tokens[open + 1]").start,
                end: defined(tokens[close], "required tokens[close]").end,
                text: given === 0 ? "" : `|${kept.join(", ")}|`,
              },
            ],
          },
        ],
      },
    );
  };

  for (let k = 0; k < tokens.length; k++) {
    const t = defined(tokens[k], "required tokens[k]");
    if (t.kind !== "ident" || WREN_KEYWORDS.has(t.text)) continue;
    const o = byStart.get(t.start);
    // Not indexed (an attribute's name) or a declaration: nothing to check.
    if (!o || o.declaration) continue;
    const dotted = tokens[k - 1]?.text === ".";
    if (dotted) {
      const via = host.valueBefore(unit, k - 2);
      if (!via) continue;
      possiblyNull(unit, scopes, k, via, report);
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
      // Only its own class reaches a private member (F15 Decision 6).
      if (named.every((x) => x.member.private)) {
        const owner = defined(named[0], "required named[0]").owner.name;
        const self = host.receiverAt(unit, t.start);
        if (!self || className(self) !== owner) {
          report(
            t.start,
            t.end,
            "error",
            "private-member",
            `${t.text} is ${owner}'s own: only ${owner}'s code reaches it. Expose what a form needs (${owner}'s Exposed list, or a property in its code).`,
          );
          continue;
        }
      }
      checkShape(t, via, named, use);
      checkArguments(t, via, named, use);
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
      const callable = (n: string) => /^[a-z]/.test(n) && !n.endsWith("_");
      const locals = scopes.locals
        .filter((l) => l.kind !== "module" && l.from <= t.start && t.start <= l.to)
        .map((l) => l.name);
      // The program's own names (its members, a designer's controls, the
      // locals in scope) are the likelier slip than the library's, which
      // every widget inherits by the hundred: offer those only when none of
      // the program's is close.
      const own = [
        ...mine.filter((x) => OWN_ORIGINS.has(x.owner.origin)).map((x) => baseName(x.member.name)),
        ...locals,
      ].filter(callable);
      const all = [...mine.map((x) => baseName(x.member.name)), ...locals].filter(callable);
      const near = closestNames(t.text, own);
      const guess = near.length ? near : closestNames(t.text, all);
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
    if (named.length) {
      checkShape(t, side, named, use);
      checkArguments(t, side, named, use);
    }
  }
}

/** Each argument's token range [from, to) between a call's parentheses. */
function argumentSpans(tokens: readonly Token[], open: number, close: number): [number, number][] {
  const out: [number, number][] = [];
  if (close <= open + 1) return out;
  let from = open + 1;
  let depth = 0;
  for (let k = open + 1; k < close; k++) {
    const x = defined(tokens[k], "required tokens[k]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") depth--;
    else if (x === "," && depth === 0) {
      out.push([from, k]);
      from = k + 1;
    }
  }
  out.push([from, close]);
  return out;
}

/** Whether `actual` going where `declared` is checked is a mismatch the
 *  checker can settle. A lone literal token is checked as that literal
 *  (`"round"` fits `"butt" or "round"`); a String or Num whose value is not
 *  known fits a union of their literals (it may be one of them); and Null
 *  is possibly-null's, not this rule's (Standard). */
function mismatch(
  host: DiagnosticsHost,
  tokens: readonly Token[],
  from: number,
  to: number,
  actual: Type,
  declared: Type,
): Type | null {
  let value = nonNull(actual) ?? actual;
  const lone = to === from + 1 ? defined(tokens[from], "required tokens[from]") : null;
  if (lone?.kind === "string" && !lone.text.includes("%(") && lone.text.startsWith('"'))
    value = { kind: "literal", value: lone.text.slice(1, -1) };
  else if (lone?.kind === "number" && Number.isFinite(Number(lone.text)))
    value = { kind: "literal", value: Number(lone.text) };
  // A value that is not a lone literal may be any of its class's values:
  // it is checked against the literals widened to their classes (a
  // `List(of String)` fits a `List(of "bold" or "italic")`).
  const target = unrecorded(value.kind === "literal" ? declared : widenLiterals(declared));
  if (host.assignable(value, target)) return null;
  return value;
}

/** `type` with every record shape made `Any`: a record's keys are T9's
 *  (unknown-key, missing-key), and a value class of the same shape (a
 *  generated `DesignItem`) crosses where one is declared. */
function unrecorded(type: Type): Type {
  switch (type.kind) {
    case "record":
      return { kind: "any" };
    case "union":
      return { kind: "union", of: type.of.map(unrecorded) };
    case "class":
      return type.args?.length ? { ...type, args: type.args.map(unrecorded) } : type;
    case "fn":
      return type.returns
        ? { kind: "fn", params: type.params.map(unrecorded), returns: unrecorded(type.returns) }
        : { kind: "fn", params: type.params.map(unrecorded) };
    default:
      return type;
  }
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A map literal (exactly tokens [from, to)) where a record is expected
 *  (§ 3.5): each string-literal key against the record's fields
 *  (unknown-key, with did you mean), each value against its field's type,
 *  and each required field it lacks (missing-key, with Add the key). True
 *  when it was such a literal, so the caller checks nothing more. */
function mapLiteralFor(
  host: DiagnosticsHost,
  unit: SourceUnit,
  tokens: readonly Token[],
  from: number,
  to: number,
  declared: Type,
  report: Report,
): boolean {
  if (tokens[from]?.text !== "{" || closer(tokens, from) !== to - 1) return false;
  const fields = host.recordFields(declared);
  if (!fields) return false;
  const seen = new Set<string>();
  let entryStart = from + 1;
  const entries: [number, number][] = [];
  for (let k = from + 1, depth = 0; k < to - 1; k++) {
    const x = defined(tokens[k], "required tokens[k]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") depth--;
    else if (x === "," && depth === 0) {
      entries.push([entryStart, k]);
      entryStart = k + 1;
    }
  }
  if (entryStart < to - 1) entries.push([entryStart, to - 1]);
  const names = Object.keys(fields);
  for (const [a, b] of entries) {
    const key = itemAt(tokens, a);
    if (key?.kind !== "string" || tokens[a + 1]?.text !== ":" || key.text.includes("%(")) continue;
    const name = key.text.slice(1, -1);
    seen.add(name);
    const field = propertyAt(fields, name);
    if (!field) {
      const guess = closestNames(name, names);
      report(
        key.start,
        key.end,
        "warning",
        "unknown-key",
        `${recordName(declared)} has no key "${name}".${didYouMean(guess.map((g) => `"${g}"`))}`,
        guess.map((g) => `"${g}"`),
      );
      continue;
    }
    if (a + 2 >= b) continue;
    const value = host.valueIn(unit, a + 2, b);
    const actual = value && mismatch(host, tokens, a + 2, b, value, field.type);
    if (actual) reportMismatch(tokens, a + 2, b, actual, field.type, `"${name}"`, report);
  }
  const missing = names.filter(
    (n) => !defined(fields[n], "required fields[n]").optional && !seen.has(n),
  );
  if (missing.length) {
    const close = defined(tokens[to - 1], "required tokens[to - 1]");
    const added = missing
      .map((n) => `"${n}": ${placeholder(defined(fields[n], "required fields[n]").type)}`)
      .join(", ");
    report(
      tokens[from].start,
      tokens[from].end,
      "warning",
      "missing-key",
      `${recordName(declared)} needs ${missing.map((n) => `"${n}"`).join(", ")}.`,
      [],
      {
        kind: "edits",
        fixes: [
          {
            title: `Add ${missing.map((n) => `"${n}"`).join(", ")}`,
            spans: [
              {
                start: close.start,
                end: close.start,
                text: `${entries.length ? ", " : ""}${added}`,
              },
            ],
          },
        ],
      },
    );
  }
  return true;
}

/** A record's name for a message: its declaration's (or its twin value
 *  class's), else "This record". */
function recordName(type: Type): string {
  const t = nonNull(type) ?? type;
  if (t.kind === "class") return t.name;
  return t.kind === "record" && t.name ? t.name : "This record";
}

/** A value to fill a missing key with, by its type. */
function placeholder(type: Type): string {
  const t = nonNull(type) ?? type;
  if (t.kind === "literal") return JSON.stringify(t.value);
  if (t.kind === "union") {
    const lit = t.of.find((x) => x.kind === "literal");
    if (lit?.kind === "literal") return JSON.stringify(lit.value);
  }
  if (t.kind !== "class") return "null";
  if (t.name === "String" || t.name === "FilePath") return '""';
  if (t.name === "Num" || t.name === "Int") return "0";
  if (t.name === "Bool") return "false";
  if (t.name === "List") return "[]";
  if (t.name === "Map") return "{}";
  return "null";
}

/** `x["key"]` on a record where `key` is no field of it (unknown-key). */
function keyRule(
  host: DiagnosticsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  report: Report,
): void {
  const tokens = scopes.tokens;
  for (let k = 1; k < tokens.length - 2; k++) {
    if (defined(tokens[k], "required tokens[k]").text !== "[") continue;
    const key = defined(tokens[k + 1], "required tokens[k + 1]");
    if (
      key.kind !== "string" ||
      defined(tokens[k + 2], "required tokens[k + 2]").text !== "]" ||
      key.text.includes("%(")
    )
      continue;
    const before = defined(tokens[k - 1], "required tokens[k - 1]");
    // A subscript follows a value; `[` after anything else opens a list.
    if (
      !(
        before.kind === "ident" ||
        before.kind === "string" ||
        before.text === ")" ||
        before.text === "]"
      )
    )
      continue;
    if (WREN_KEYWORDS.has(before.text) && before.text !== "this") continue;
    const via = host.valueBefore(unit, k - 1);
    const fields = via && host.recordFields(via);
    if (!fields) continue;
    const name = key.text.slice(1, -1);
    // An empty key is one being typed.
    if (!name || propertyAt(fields, name)) continue;
    const guess = closestNames(name, Object.keys(fields));
    report(
      key.start,
      key.end,
      "warning",
      "unknown-key",
      `${recordName(via)} has no key "${name}".${didYouMean(guess.map((g) => `"${g}"`))}`,
      guess.map((g) => `"${g}"`),
    );
  }
}

/** A value's class as a message says it: a literal is its class. */
function said(type: Type): string {
  if (type.kind === "literal") return typeof type.value === "string" ? "String" : "Num";
  return label(type);
}

/** The one conversion that is obvious: a String wanted, a Num or Bool
 *  given — `.toString` (parenthesized when the value is more than a chain). */
function conversion(
  tokens: readonly Token[],
  from: number,
  to: number,
  actual: Type,
  declared: Type,
): { title: string; spans: { start: number; end: number; text: string }[] } | null {
  const wanted = nonNull(declared) ?? declared;
  const text = wanted.kind === "class" && !wanted.static ? wanted.name : "";
  if (text !== "String" && text !== "FilePath") return null;
  const given =
    actual.kind === "literal" ? said(actual) : actual.kind === "class" ? actual.name : "";
  if (given !== "Num" && given !== "Int" && given !== "Bool") return null;
  const chain = tokens
    .slice(from, to)
    .every((t) => t.kind !== "punct" || t.text === "." || t.text === "(" || t.text === ")");
  const start = defined(tokens[from], "required tokens[from]").start;
  const end = defined(tokens[to - 1], "required tokens[to - 1]").end;
  return {
    title: "Convert with .toString",
    spans: chain
      ? [{ start: end, end, text: ".toString" }]
      : [
          { start, end: start, text: "(" },
          { start: end, end, text: ").toString" },
        ],
  };
}

function reportMismatch(
  tokens: readonly Token[],
  from: number,
  to: number,
  actual: Type,
  declared: Type,
  where: string,
  report: Report,
  annotation?: { start: number; end: number },
): void {
  const fixes: { title: string; spans: { start: number; end: number; text: string }[] }[] = [];
  const convert = conversion(tokens, from, to, actual, declared);
  if (convert) fixes.push(convert);
  if (annotation) {
    const written = printType(
      actual.kind === "literal" ? { kind: "class", name: said(actual) } : actual,
    );
    fixes.push({
      title: `Change the annotation to ${written}`,
      spans: [{ start: annotation.start, end: annotation.end, text: written }],
    });
  }
  report(
    defined(tokens[from], "required tokens[from]").start,
    defined(tokens[to - 1], "required tokens[to - 1]").end,
    "warning",
    "type-mismatch",
    `${capitalized(article(said(actual)))} does not fit ${where}, which is ${article(said(declared))}.`,
    [],
    fixes.length ? { kind: "edits", fixes } : undefined,
  );
}

/** The token range [from, to) of a value that runs to its line's end
 *  (brackets balanced), from token `k`. */
function valueToLineEnd(tokens: readonly Token[], k: number): [number, number] {
  const line = tokens[k]?.line;
  let depth = 0;
  let j = k;
  for (; j < tokens.length && defined(tokens[j], "required tokens[j]").line === line; j++) {
    const x = defined(tokens[j], "required tokens[j]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") {
      if (depth === 0) break;
      depth--;
    }
  }
  return [k, j];
}

/** Whether the `{` at `open` is a block literal (`list.each {`, `Fn.new {`,
 *  `{|x| …}`), not a control structure's or a member's body: a `return`
 *  inside one returns from the block. */
function isBlockLiteral(tokens: readonly Token[], open: number): boolean {
  if (tokens[open + 1]?.text === "|") return true;
  const before = itemAt(tokens, open - 1);
  if (!before) return false;
  if (before.text === "else") return false;
  if (before.text === ")") {
    // `if (…) {`, `while (…) {`, `for (…) {` — or a call's `f(x) {`.
    let depth = 0;
    for (let j = open - 1; j >= 0; j--) {
      const x = defined(tokens[j], "required tokens[j]").text;
      if (x === ")") depth++;
      else if (x === "(" && --depth === 0) {
        const head = tokens[j - 1]?.text;
        return !(head === "if" || head === "while" || head === "for");
      }
    }
    return false;
  }
  return before.kind === "ident" && !WREN_KEYWORDS.has(before.text);
}

/** Annotated variables, fields and results (type-mismatch): `var x as T =
 *  v`, `x = v` and `_f = v` where the declaration says a type, and
 *  `return v` in a member whose head says what it returns. */
function assignRule(
  host: DiagnosticsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  report: Report,
): void {
  const tokens = scopes.tokens;
  for (const l of scopes.locals) {
    if (!l.annotation || !l.init) continue;
    const declared = host.resolveAt(unit, l.at.start, [l.name])?.type;
    if (declared && mapLiteralFor(host, unit, tokens, l.init[0], l.init[1], declared, report))
      continue;
    const found = declared && host.valueIn(unit, l.init[0], l.init[1]);
    const actual = found && mismatch(host, tokens, l.init[0], l.init[1], found, declared);
    if (!declared || !actual) continue;
    reportMismatch(tokens, l.init[0], l.init[1], actual, declared, l.name, report, l.annotation);
  }
  for (let k = 0; k < tokens.length; k++) {
    const t = defined(tokens[k], "required tokens[k]");
    // `x = v` / `_f = v` (not `==`, not a member `.x = v`, not `var x =`).
    if (
      t.kind === "ident" &&
      tokens[k + 1]?.text === "=" &&
      tokens[k - 1]?.text !== "." &&
      tokens[k - 1]?.text !== "var"
    ) {
      const [from, to] = valueToLineEnd(tokens, k + 2);
      if (from >= to) continue;
      let declared: Type | undefined;
      let annotation: { start: number; end: number } | undefined;
      if (t.text.startsWith("_")) {
        const cls = scopes.outline.classes.find(
          (c) => t.start >= c.open && t.start <= (c.close ?? c.end),
        );
        const field = cls && scopes.fields.get(cls.name)?.find((f) => f.name === t.text);
        if (!field?.annotation) continue;
        declared = host.resolveAt(unit, t.start, [t.text])?.type;
        annotation = field.annotation;
      } else {
        const decl = itemAt(
          scopes.locals
            .filter(
              (l) =>
                l.name === t.text &&
                t.start >= l.from &&
                t.start <= l.to &&
                (l.kind === "module" || l.at.start <= t.start),
            )
            .sort((a, b) => b.from - a.from),
          0,
        );
        if (!decl?.annotation) continue;
        // The declared type, not a narrowed one: an assignment may undo it.
        declared = host.resolveAt(unit, decl.at.start, [decl.name])?.type;
        annotation = decl.annotation;
      }
      if (declared && mapLiteralFor(host, unit, tokens, from, to, declared, report)) continue;
      const found = declared && host.valueIn(unit, from, to);
      const actual = found && declared && mismatch(host, tokens, from, to, found, declared);
      if (!declared || !actual) continue;
      reportMismatch(tokens, from, to, actual, declared, t.text, report, annotation);
      continue;
    }
    if (t.text !== "return") continue;
    const cls = scopes.outline.classes.find(
      (c) => t.start >= c.open && t.start <= (c.close ?? c.end),
    );
    const m = cls?.members.find(
      (x) => x.bodyStart !== null && t.start > x.bodyStart && t.start < (x.bodyEnd ?? x.end),
    );
    if (!cls || !m?.returns) continue;
    // A return inside a block literal returns from the block.
    let inBlock = false;
    for (
      let j = k - 1, depth = 0;
      j >= 0 && defined(tokens[j], "required tokens[j]").start >= (m.bodyStart ?? 0);
      j--
    ) {
      const x = defined(tokens[j], "required tokens[j]").text;
      if (x === "}") depth++;
      else if (x === "{") {
        if (depth > 0) depth--;
        else if (isBlockLiteral(tokens, j)) {
          inBlock = true;
          break;
        }
      }
    }
    if (inBlock) continue;
    const [from, to] = valueToLineEnd(tokens, k + 1);
    if (from >= to || defined(tokens[from], "required tokens[from]").line !== t.line) continue;
    const declared = memberTypes(cls, m, (name) => host.named(name)).returns;
    if (declared && mapLiteralFor(host, unit, tokens, from, to, declared, report)) continue;
    const found = declared && host.valueIn(unit, from, to);
    const actual = found && mismatch(host, tokens, from, to, found, declared);
    if (!declared || !actual) continue;
    reportMismatch(tokens, from, to, actual, declared, `${m.name}'s result`, report, m.returns);
  }
}

/** The named members a null answers: Object's (`toString`, `type`, `is`). */
const NULL_MEMBERS = new Set(["toString", "type", "is"]);

/** Strict (§ 5.3): a method's parameter, a field, or a public method's or
 *  getter's result with no type written. Each is info with Add annotation:
 *  ` as ` where the type goes (type completion opens after `as `). An
 *  override's are its overridden member's (§ 3.9), a setter's result and
 *  a constructor's are not results, a body that can only give back null
 *  is Null's (`returnsNothing`), a one-line body whose value is certain is
 *  that value's, and a `_`-private member is its class's business. */
function untypedRule(
  host: DiagnosticsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  report: Report,
): void {
  const add = (at: number, name: string, what: string) => {
    report(at, at + name.length, "info", "untyped", `${what} has no type.`, [], {
      kind: "edits",
      fixes: [
        {
          title: "Add annotation…",
          spans: [{ start: at + name.length, end: at + name.length, text: " as " }],
        },
      ],
    });
  };
  for (const cls of scopes.outline.classes) {
    for (const m of cls.members) {
      if (m.name.replace(/=$/, "").endsWith("_")) continue;
      for (const p of m.parameters) if (!p.type) add(p.start, p.name, `Parameter ${p.name}`);
      const result =
        m.kind === "method" ||
        m.kind === "getter" ||
        (m.kind === "static" && !m.name.endsWith("="));
      if (result && !m.returns && !m.returnsNothing && m.bodyStart !== null) {
        // A one-line body whose value is certain says its own type.
        if (m.expressionBody) {
          const [start, end] = m.expressionBody;
          const from = tokenIndexFrom(scopes.tokens, start);
          let to = from;
          while (
            to < scopes.tokens.length &&
            defined(scopes.tokens[to], "expression token").end <= end
          )
            to++;
          if (host.valueIn(unit, from, to)) continue;
        }
        // After the head: the parameter list's close, or the name.
        const head = scopes.tokens.find(
          (t) => t.start >= m.start && t.text === m.name.replace(/=$/, ""),
        );
        if (!head) continue;
        let end = scopes.tokens.indexOf(head);
        if (scopes.tokens[end + 1]?.text === "(") {
          let depth = 0;
          for (let j = end + 1; j < scopes.tokens.length; j++) {
            const x = defined(scopes.tokens[j], "required scopes.tokens[j]").text;
            if (x === "(") depth++;
            else if (x === ")" && --depth === 0) {
              end = j;
              break;
            }
          }
        }
        const tok = defined(scopes.tokens[end], "required scopes.tokens[end]");
        report(head.start, head.end, "info", "untyped", `${m.name}'s result has no type.`, [], {
          kind: "edits",
          fixes: [
            { title: "Add annotation…", spans: [{ start: tok.end, end: tok.end, text: " as " }] },
          ],
        });
      }
    }
    for (const f of scopes.fields.get(cls.name) ?? [])
      if (!f.annotation && !f.name.endsWith("_")) add(f.at.start, f.name, `Field ${f.name}`);
  }
}

/** Tokens that end a line in the middle of a statement: the next line
 *  continues it, so no guard can be put before it. */
const LINE_CONTINUES = new Set([
  ",",
  "(",
  "[",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&&",
  "||",
  "?",
  ":",
  "=",
  "==",
  "!=",
  "<",
  ">",
  "<=",
  ">=",
  ".",
  "..",
  "...",
]);

/** `x.name` where `x` — a local or parameter, the variables that narrow
 *  (§ 5.2) — may be null here and the member is not one Null has. A module
 *  variable or field is never reported: nothing the code writes can prove
 *  it non-null (any method may assign it), so the warning could not be
 *  answered. The fix puts `if (x == null) return` before the statement, in
 *  a member body, when the statement starts its line. */
function possiblyNull(
  unit: SourceUnit,
  scopes: UnitScopes,
  k: number,
  via: Type,
  report: Report,
): void {
  const tokens = scopes.tokens;
  const recv = itemAt(tokens, k - 2);
  const member = defined(tokens[k], "required tokens[k]");
  if (!recv || recv.kind !== "ident" || tokens[k - 3]?.text === ".") return;
  // An explicit `or Null`: Any may be null too, but says nothing.
  const nullable =
    via.kind === "union" && via.of.some((x) => x.kind === "class" && x.name === "Null");
  if (!nullable || !nonNull(via)) return;
  const decl = itemAt(
    scopes.locals
      .filter(
        (l) =>
          l.name === recv.text &&
          recv.start >= l.from &&
          recv.start <= l.to &&
          (l.kind === "module" || l.at.start <= recv.start),
      )
      .sort((a, b) => b.from - a.from),
    0,
  );
  if (!decl || decl.kind === "module") return;
  // What a null answers (Null's and Object's named members, the core's).
  if (NULL_MEMBERS.has(member.text)) return;
  const source = unit.source;
  const lineStart = source.lastIndexOf("\n", recv.start - 1) + 1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? "";
  const first = tokens.findIndex((t) => t.start >= lineStart);
  const inMember = scopes.outline.classes.some((c) =>
    c.members.some(
      (m) => m.bodyStart !== null && recv.start > m.bodyStart && recv.start < (m.bodyEnd ?? m.end),
    ),
  );
  const startsLine =
    first >= 0 &&
    !LINE_CONTINUES.has(defined(tokens[first], "required tokens[first]").text) &&
    !(
      first > 0 &&
      LINE_CONTINUES.has(defined(tokens[first - 1], "required tokens[first - 1]").text) &&
      defined(tokens[first - 1], "required tokens[first - 1]").line <
        defined(tokens[first], "required tokens[first]").line
    );
  const guard = `if (${recv.text} == null) return`;
  report(
    member.start,
    member.end,
    "info",
    "possibly-null",
    `${recv.text} may be null here: its type is ${label(via)}.`,
    [],
    inMember && startsLine
      ? {
          kind: "edits",
          fixes: [
            {
              title: `Add ${guard}`,
              spans: [{ start: lineStart, end: lineStart, text: `${indent}${guard}\n` }],
            },
          ],
        }
      : undefined,
  );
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
    if ((uses.get(`local:${unit.id}:${String(pos.line)}:${String(pos.col)}`) ?? 0) > 1) continue;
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
  const start = defined(tokens[k - 1], "required tokens[k - 1]").start;
  // The `=` follows the name, or its annotation.
  const eq =
    tokens[k + 1]?.text === "as" &&
    defined(tokens[k + 1], "required tokens[k + 1]").line ===
      defined(tokens[k], "required tokens[k]").line
      ? Math.max(typeEnd(tokens, k + 2), k + 2)
      : k + 1;
  if (tokens[eq]?.text !== "=")
    return {
      kind: "unused",
      start,
      end: defined(tokens[eq - 1], "required tokens[eq - 1]").end,
      value: null,
      pure: true,
    };
  const first = eq + 1;
  let depth = 0;
  let last = first;
  for (let j = first; j < tokens.length; j++) {
    const t = defined(tokens[j], "required tokens[j]");
    if (j > first && depth === 0) {
      const prev = defined(tokens[j - 1], "required tokens[j - 1]");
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
    const t = defined(tokens[j], "required tokens[j]");
    const next = tokens[j + 1];
    if (t.kind === "string") pure = !t.text.includes("%(");
    else if (t.kind === "ident")
      pure =
        j === last ||
        (defined(next, "required next").text !== "(" &&
          defined(next, "required next").text !== "{" &&
          defined(next, "required next").text !== ".");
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
  const members = host.provider.classMembers?.bind(host.provider);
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
    const t = defined(tokens[k], "required tokens[k]");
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
    if (
      defined(tokens[k], "required tokens[k]").text !== "import" ||
      defined(tokens[k], "required tokens[k]").kind !== "ident"
    )
      continue;
    const path = itemAt(tokens, k + 1);
    if (path?.kind !== "string" || path.text.startsWith('"""')) continue;
    const name = path.text.slice(1, path.text.endsWith('"') ? -1 : undefined);
    // Another project (a `.wrench` library) is a file, not a module the VM
    // links: the editor that knows where the program lives resolves it.
    if (isLibraryImport(name)) continue;
    const names = propertyAt(importable, name);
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
      const v = defined(tokens[j], "required tokens[j]");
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
