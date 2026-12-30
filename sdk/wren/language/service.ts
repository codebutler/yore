import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// The Wren language service — pure, headless, bun-tested. One resolver for
// every code-intelligence feature of a Wren editor: what a hover says, where
// Go to Definition goes, and what completion offers after a name or a dot.
// All three walk the same classes with the same rules, so they cannot
// disagree.
//
// Project-agnostic: the Wren core, pc's desktop library and the app classes
// come from the library (./library.ts); the program's own files and its
// runtime's object model come from the app's LanguageProvider (./types.ts).
//
// A name resolves, innermost first:
//   `this` / `super`          the enclosing class, or the provider's receiver
//   a local or parameter      its `var`, loop, block or method parameter
//   a field (`_x`, `__x`)     the enclosing class's
//   a lowercase name          the enclosing class's member (Wren's implicit this)
//   a provider global         a control, `Forms`…
//   a class                   the program's, the provider's, the library's
//   an uppercase name         the enclosing class's member, as a last resort
// and each `.name` after it is a member of the previous step's class
// (inherited ones included). A value's class comes from its declaration —
// `var bill = Bill.new()`, `_x = Files.read(p)` — or a member's known return.
//
// `localStorage["yore.wren.langDebug"]="1"` traces every query as
// `[wren-lang]` lines.

import { readLocalStorage } from "../../platform/storage.ts";
import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorCompletionType,
} from "../../gui/toolkit.ts";
import {
  type OutlineAttribute,
  type OutlineClass,
  type OutlineRecord,
  type OutlineMember,
  type Token,
  type TypeSpan,
} from "../outline.ts";
import {
  analyzeUnit,
  visibleLocal,
  offsetOf,
  positionOf,
  tokenIndexFrom,
  trailingBlock,
  type LocalName,
  type UnitScopes,
} from "./scopes.ts";
import type { WrenLibrary } from "./library.ts";
import { createSymbolIndex, type SymbolIndex } from "./symbols.ts";
import { classSource, recordSource } from "./declaration-source.ts";
import { memberHead } from "./heads.ts";
import { guardTable, narrowAt, type GuardTable } from "./narrowing.ts";
import { printType } from "../typing/print.ts";
import { unitDiagnostics } from "./diagnostics.ts";
import { semanticTokens } from "./semantic.ts";
import { inlayHints } from "./hints.ts";
import { codeActionsAt, fixableLines } from "./actions.ts";
import { importedNames, importInsertion, parseImports } from "./imports.ts";
import { annotationType, classTypes, memberTypes, typeParamsIn, type Named } from "./declared.ts";
import {
  ANY,
  classObject,
  cls as classType,
  mayBeNull,
  NULL,
  nonNull,
  sameType,
  type Field,
} from "../typing/model.ts";
import { defaultArgument, type TypeEnv } from "../typing/members.ts";
import { Bindings, close, unify } from "../typing/infer.ts";
import { assignable } from "../typing/assign.ts";
import {
  asSeenFrom,
  className as classNameOf,
  isStaticType,
  iterated as iteratedIn,
  label,
  receiver,
  receiverClasses,
  subscriptElement,
} from "../typing/ops.ts";
import {
  MAP_OPENERS,
  argumentOptions,
  keysWritten,
  openString,
  stepIn,
  type ArgumentCompletions,
  type ArgumentStep,
} from "./arguments.ts";
import { IMPORTABLE_MODULES } from "../reference.ts";
import type {
  CodeAction,
  Declaration,
  Definition,
  DocumentHighlight,
  HoverDoc,
  InlayHint,
  InlayHintOptions,
  LangClass,
  LangDiagnostic,
  LangGlobal,
  LangHandler,
  LangMember,
  LangParam,
  LanguageProvider,
  Position,
  Range,
  ReferencesResult,
  RenamePlan,
  Resolution,
  SemanticToken,
  SignatureHelp,
  SignatureInfo,
  SourceUnit,
  SymbolInfo,
  Type,
  WorkspaceSymbol,
  TypingLevel,
} from "./types.ts";

export function langDebug(...args: unknown[]): void {
  if (readLocalStorage("yore.wren.langDebug") === "1") console.debug("[wren-lang]", ...args);
}

const EMPTY_NAMES: ReadonlySet<string> = new Set();

/** The unit id of a class's generated declaration. */
export function declarationUnit(className: string): string {
  return `decl:${className}`;
}
/** The class a declaration unit declares, or null for any other unit. */
export function declarationClass(unit: string): string | null {
  return unit.startsWith("decl:") ? unit.slice(5) : null;
}

export interface WrenLanguageService {
  /** Resolve a name or dotted chain at a position in a unit. */
  resolve(unit: string, expression: string, at: Position): Resolution | null;
  hover(unit: string, expression: string, at: Position): HoverDoc | null;
  definition(unit: string, expression: string, at: Position): Definition | null;
  /** Every name a unit's editor may complete, for `CodeEditor.completions`. */
  completionScope(unit: string): CodeEditorCompletionScope;
  /** The certain type of a unit's whole text read as ONE expression (a
   *  Properties formula, F16 § 11.2), or null when nothing is certain. */
  expressionType(unit: string): Type | null;
  /** Whether a class's one-argument `name(value)` takes a value of `type`
   *  (`Text.text` takes a String, a Run or a list of them). False when the
   *  class has no such member or does not say what it takes. */
  setterTakes(className: string, name: string, type: Type): boolean;
  /** A class with no user source, as read-only Wren. */
  declaration(className: string): Declaration | null;
  /** The class by name, whoever defined it. */
  classNamed(name: string): LangClass | null;
  /** The symbol written at a position (the caret on or just after a
   *  name), or null. */
  symbolAt(unit: string, at: Position): SymbolInfo | null;
  /** Every place the symbol at a position is declared or used, across the
   *  provider's whole program. */
  references(unit: string, at: Position): ReferencesResult | null;
  /** Whether the symbol at a position can be renamed: it, or why not. */
  prepareRename(
    unit: string,
    at: Position,
  ): { readonly symbol: SymbolInfo } | { readonly error: string };
  /** Every edit renaming the symbol at a position to `name` takes, or why
   *  it cannot. Nothing is applied: the editor applies the plan. */
  rename(unit: string, at: Position, name: string): RenamePlan;
  /** References and a rename plan for a symbol named by its key — what a
   *  designer renames (a control no code mentions yet). */
  referencesOf(symbol: SymbolInfo): ReferencesResult;
  renameSymbol(symbol: SymbolInfo, name: string): RenamePlan;
  /** How many times a unit was (re)indexed — the perf tests' counter. */
  readonly indexStats: { readonly reindexed: number };
  /** The call the caret is inside, with every overload: signature help.
   *  Null outside an argument list or when the callee is unknown. */
  signatureHelp(unit: string, at: Position): SignatureHelp | null;
  /** The values the argument at a position takes, when a binding declares
   *  them: an enum's literals, a record's keys. Null elsewhere. */
  argumentCompletions(unit: string, at: Position): ArgumentCompletions | null;
  /** Every occurrence, in the same unit, of the symbol at a position:
   *  document highlight. Empty when the caret is on no symbol. */
  documentHighlights(unit: string, at: Position): readonly DocumentHighlight[];
  /** One unit's problems (./diagnostics.ts), in source order. Only that
   *  unit's index is brought up to date: cheap enough per keystroke. */
  diagnostics(unit: string): readonly LangDiagnostic[];
  /** Every unit's problems, by unit id in the provider's order — for a
   *  Problems list; ask it on save or when typing pauses. */
  problems(): ReadonlyMap<string, readonly LangDiagnostic[]>;
  /** Quick fixes for the problems on a range's lines, then the
   *  refactorings that apply there (./actions.ts). */
  codeActions(unit: string, range: Range): readonly CodeAction[];
  /** The lines of these diagnostics (one unit's) that have a quick fix:
   *  where the editor draws lightbulbs. */
  fixableLines(unit: string, diagnostics: readonly LangDiagnostic[]): readonly number[];
  /** Everything the program declares — classes, members, fields, module
   *  variables, the provider's controls — for Go to Symbol in Project. */
  workspaceSymbols(): readonly WorkspaceSymbol[];
  /** The same for one unit: Go to Symbol in File. */
  documentSymbols(unit: string): readonly WorkspaceSymbol[];
  /** What each identifier of a unit is (./semantic.ts): semantic colouring.
   *  Only that unit's index is brought up to date. */
  semanticTokens(unit: string): readonly SemanticToken[];
  /** Parameter names and inferred types drawn into a unit (./hints.ts). */
  inlayHints(unit: string, options: InlayHintOptions): readonly InlayHint[];
}

export interface LanguageServiceOptions {
  /** How much the program's types are checked (§ 5.3): Wrench's project
   *  setting, else the desktop's (./editor-prefs.ts); Standard when absent. */
  readonly typing?: () => TypingLevel;
  /** The library (read on each query, so a late load just takes effect). */
  readonly library: () => WrenLibrary | null;
  readonly provider: LanguageProvider;
}

// ── Per-source analysis, memoized ─────────────────────────────────────────

const analyses = new Map<string, UnitScopes>();
/** How much source the analyses kept cover, in characters. Counted by size,
 *  not by unit: a project's bound rows are units of a line each, hundreds of
 *  them, and every query reads them all. Holding fewer than the project has
 *  would analyze every one again on every query. */
const ANALYSES_MAX = 2_000_000;
let analysesSize = 0;
function analyze(source: string): UnitScopes {
  let a = analyses.get(source);
  if (a) {
    // Newest last: what no query has read for longest goes first.
    analyses.delete(source);
    analyses.set(source, a);
  } else {
    const started = performance.now();
    a = analyzeUnit(source);
    langDebug("analyze", {
      bytes: source.length,
      tokens: a.tokens.length,
      ms: performance.now() - started,
    });
    analyses.set(source, a);
    analysesSize += source.length;
    for (const old of analyses.keys()) {
      if (analysesSize <= ANALYSES_MAX || old === source) break;
      analyses.delete(old);
      analysesSize -= old.length;
    }
  }
  return a;
}

/** The item (in source order, not overlapping) whose [from, to] holds
 *  `offset` — a binary search: every identifier of a unit asks. */
function around<T>(
  items: readonly T[],
  offset: number,
  from: (item: T) => number,
  to: (item: T) => number,
): T | null {
  let lo = 0;
  let hi = items.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (from(checkedInvariant(items[mid], "required items[mid]")) <= offset) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const item = best >= 0 ? checkedInvariant(items[best], "required items[best]") : null;
  return item && offset <= to(item) ? item : null;
}

/** An analysis's locals by name: resolving a name reads only its own. */
/** A unit's narrowing guards (./narrowing.ts), read once per analysis. */
const guardTables = new WeakMap<UnitScopes, GuardTable>();
function guardsOf(scopes: UnitScopes): GuardTable {
  let table = guardTables.get(scopes);
  if (!table) {
    const last = scopes.tokens.at(-1);
    table = guardTable(scopes.tokens, last ? last.end + 1 : 0);
    guardTables.set(scopes, table);
  }
  return table;
}

/** Where each name is assigned (`name = …`, not after a dot), per
 *  analysis. */
const assignments = new WeakMap<UnitScopes, Map<string, number[]>>();
function assignmentsOf(scopes: UnitScopes): ReadonlyMap<string, readonly number[]> {
  let byName = assignments.get(scopes);
  if (!byName) {
    byName = new Map();
    const t = scopes.tokens;
    for (let k = 0; k < t.length; k++) {
      const x = checkedInvariant(t[k], "required t[k]");
      if (x.kind !== "ident" || t[k + 1]?.text !== "=" || t[k - 1]?.text === ".") continue;
      const list = byName.get(x.text);
      if (list) list.push(x.start);
      else byName.set(x.text, [x.start]);
    }
    assignments.set(scopes, byName);
  }
  return byName;
}

/** `//` lines directly above a line: its documentation. */
function leadingComment(scopes: UnitScopes, line: number): string {
  const { source, lineStarts } = scopes;
  const out: string[] = [];
  for (let n = line - 1; n >= 1; n--) {
    const from = lineStarts[n - 1] ?? source.length;
    const next = itemAt(lineStarts, n);
    const text = source.slice(from, next === undefined ? undefined : next - 1).trim();
    if (!text.startsWith("//")) break;
    out.unshift(text.replace(/^\/\/+\s?/, ""));
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/** A `#deprecated` attribute's text ("" with none), or undefined. */
function deprecation(attributes: readonly OutlineAttribute[]): string | undefined {
  const a = attributes.find((x) => x.name === "deprecated");
  return a ? (a.value ?? "") : undefined;
}

function outlineMember(
  unit: SourceUnit,
  scopes: UnitScopes,
  cls: OutlineClass,
  m: OutlineMember,
  named?: Named,
): LangMember {
  const getter = m.kind === "getter" || (m.isStatic && !m.parens && !m.name.endsWith("="));
  const kind =
    m.kind === "constructor"
      ? "constructor"
      : m.kind === "setter" || m.name.endsWith("=")
        ? "setter"
        : getter
          ? "getter"
          : "method";
  const head = getter
    ? m.name
    : `${m.name.replace(/=$/, "")}${m.name.endsWith("=") ? "=" : ""}(${m.params.join(", ")})`;
  const display =
    kind === "constructor" ? `construct ${head}` : m.isStatic ? `static ${head}` : head;
  const base = m.name.replace(/=$/, "");
  let nameTok: Token | undefined;
  for (let k = tokenIndexFrom(scopes.tokens, m.start); k < scopes.tokens.length; k++)
    if (checkedInvariant(scopes.tokens[k], "required scopes.tokens[k]").text === base) {
      nameTok = scopes.tokens[k];
      break;
    }
  const pos = positionOf(scopes, nameTok?.start ?? m.start);
  const description = leadingComment(scopes, m.startLine);
  const deprecated = deprecation(m.attributes);
  // Its parameters and result, each typed when its annotation names a
  // class (its parse, type parameters in scope).
  const declared = memberTypes(cls, m, named);
  const params = m.parameters.map((p, i): LangParam => {
    const type = declared.params[i];
    return type ? { name: p.name, type } : { name: p.name };
  });
  const { returns, typeParams } = declared;
  return {
    name: m.name,
    kind,
    isStatic: m.isStatic,
    display,
    ...(params.length ? { params } : {}),
    ...(returns ? { returns } : {}),
    ...(typeParams ? { typeParams } : {}),
    ...(description ? { description } : {}),
    definition: { kind: "source", unit: unit.id, line: pos.line, col: pos.col },
    ...(m.foreign ? { foreign: true } : {}),
    ...(!returns && m.returnsNothing && kind !== "constructor" && kind !== "setter"
      ? { returnsNothing: true }
      : {}),
    ...(!returns && m.expressionBody && kind !== "constructor" && kind !== "setter"
      ? { resultExpression: m.expressionBody }
      : {}),
    ...(deprecated !== undefined ? { deprecated } : {}),
  };
}

/** A class written in source the service can read: the program's own, or
 *  a project it imports. */
function fromSource(cls: LangClass): boolean {
  return cls.origin === "user" || cls.origin === "project";
}

function userClass(
  unit: SourceUnit,
  scopes: UnitScopes,
  cls: OutlineClass,
  named?: Named,
): LangClass {
  // Its generics: `class SortedList(of T as Item) is List(of T)`.
  const { typeParams, superclassType } = classTypes(cls, named);
  const pos = positionOf(scopes, cls.nameStart);
  const description = leadingComment(scopes, cls.startLine);
  const deprecated = deprecation(cls.attributes);
  return {
    name: cls.name,
    ...(deprecated !== undefined ? { deprecated } : {}),
    origin: "user",
    superclass: cls.superclass ?? "Object",
    ...(superclassType ? { superclassType } : {}),
    ...(typeParams.length ? { typeParams } : {}),
    ...(description ? { description } : {}),
    members: cls.members.map((m) => outlineMember(unit, scopes, cls, m, named)),
    definition: { kind: "source", unit: unit.id, line: pos.line, col: pos.col },
  };
}

const COMPARISON = new Set(["==", "!=", "<", ">", "<=", ">=", "&&", "||", "is", "?"]);

/** The one type every item has (a literal's element, § 3.8), or undefined
 *  when they differ or there are none. */
function oneClass(types: readonly Type[]): Type | undefined {
  const first = itemAt(types, 0);
  if (!first) return undefined;
  return types.every((t) => sameType(t, first)) ? first : undefined;
}

/** A type as the service spells it: `List<Control>` (./typing/ops.ts). */
const typeName = label;
function key(type: Type): string {
  return `${isStaticType(type) ? "class" : "instance"}:${label(type)}`;
}

/** Words that open a parenthesis without calling anything. */
const NOT_CALLS = new Set(["if", "while", "for", "return", "is", "in", "var"]);

/** A chain as written, subscripts kept as `[]` steps:
 *  `Contacts.all[0].name` → Contacts, all, [], name. Null when it is not
 *  one. */
export function chainParts(expression: string): string[] | null {
  const parts: string[] = [];
  const n = expression.length;
  let k = 0;
  while (k < n) {
    const name = /^[A-Za-z_]\w*/.exec(expression.slice(k));
    if (!name) return null;
    parts.push(name[0]);
    k += name[0].length;
    while (expression[k] === "[") {
      let depth = 0;
      let j = k;
      for (; j < n; j++) {
        if (expression[j] === "[") depth++;
        else if (expression[j] === "]" && --depth === 0) break;
      }
      if (j >= n) return null;
      // A plain string-literal key is kept: a record's field (T9).
      const inner = expression.slice(k + 1, j);
      const literal = /^"([^"\\%]*)"$/.exec(inner);
      parts.push(literal ? `[]${JSON.stringify(literal[1])}` : "[]");
      k = j + 1;
    }
    if (k === n) break;
    if (expression[k] !== ".") return null;
    k++;
  }
  return parts.length ? parts : null;
}

/** The index of the bracket that opens the one closing at `close`, or -1. */
function openerOf(tokens: readonly Token[], close: number): number {
  const shut = tokens[close]?.text;
  const open = shut === ")" ? "(" : shut === "]" ? "[" : shut === "}" ? "{" : null;
  if (!open) return -1;
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    const x = checkedInvariant(tokens[k], "required tokens[k]").text;
    if (checkedInvariant(tokens[k], "required tokens[k]").kind !== "punct") continue;
    if (x === shut) depth++;
    else if (x === open && --depth === 0) return k;
  }
  return -1;
}

/** The index of the bracket that closes the one opening at `open` (or the
 *  end when it never closes). */
function closerOf(tokens: readonly Token[], open: number): number {
  const opened = tokens[open]?.text;
  const shut = opened === "(" ? ")" : opened === "[" ? "]" : opened === "{" ? "}" : null;
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    const x = checkedInvariant(tokens[k], "required tokens[k]").text;
    if (checkedInvariant(tokens[k], "required tokens[k]").kind !== "punct") continue;
    if (x === opened) depth++;
    else if (x === shut && --depth === 0) return k;
  }
  return tokens.length;
}

/** Where the value expression ending at token `idx` starts: back over
 *  names, dots, calls, subscripts and a leading parenthesized group
 *  (`(0...n).map`). */
function chainStart(tokens: readonly Token[], idx: number): number {
  let k = idx;
  for (;;) {
    const t = itemAt(tokens, k);
    if (!t) return k + 1;
    if (t.text === ")" || t.text === "]") {
      const o = openerOf(tokens, k);
      if (o < 0) return k + 1;
      const before = itemAt(tokens, o - 1);
      const continues =
        before &&
        (before.text === ")" ||
          before.text === "]" ||
          (before.kind === "ident" && !NOT_CALLS.has(before.text)) ||
          // A string's subscript: `"abc"[0].bytes`.
          (before.kind === "string" && t.text === "]"));
      if (continues) {
        k = o - 1;
        continue;
      }
      return o;
    }
    if (t.kind === "ident" || t.kind === "number" || t.kind === "string") {
      if (tokens[k - 1]?.text === ".") {
        k -= 2;
        continue;
      }
      return k;
    }
    return k + 1;
  }
}

/** Words before a `[` that make it a list literal, not a subscript. */
const NOT_INDEXED = new Set([...NOT_CALLS, "else"]);

/** Does the `[` at `tokens[k]` index the value before it (`items[0]`,
 *  `f()[0]`, `m["k"][0]`, `"abc"[0]`) rather than open a list literal?
 *  A value on an earlier line ends its statement there. */
function indexes(tokens: readonly Token[], k: number): boolean {
  const before = itemAt(tokens, k - 1);
  if (!before || before.line !== checkedInvariant(tokens[k], "required tokens[k]").line)
    return false;
  if (before.kind === "ident") return !NOT_INDEXED.has(before.text);
  // `if (ready) [1]`: a statement's condition, not a value.
  if (before.text === ")") {
    const word = itemAt(tokens, openerOf(tokens, k - 1) - 1);
    return !(word?.kind === "ident" && NOT_INDEXED.has(word.text));
  }
  return before.kind === "string" || before.text === "]";
}

/** The label's parameter spans: the names (and types) between its first
 *  parenthesis — or, for a subscript head (`[name as String]`), its
 *  opening bracket — and the one that closes it, split at top-level
 *  commas. */
function parameterSpans(label: string, from: number): { start: number; end: number }[] {
  let open = label[from] === "[" ? from : label.indexOf("(", from);
  if (open < 0) return [];
  // A generic method's own parameters come first: `map(of U)(fn as …)`.
  if (label.startsWith("(of ", open)) {
    const close = closingOf(label, open);
    if (close < 0 || label[close + 1] !== "(") return [];
    open = close + 1;
  }
  const spans: { start: number; end: number }[] = [];
  let depth = 0;
  let start = open + 1;
  const push = (end: number) => {
    let a = start;
    let b = end;
    while (a < b && label[a] === " ") a++;
    while (b > a && label[b - 1] === " ") b--;
    if (b > a) spans.push({ start: a, end: b });
  };
  for (let k = open; k < label.length; k++) {
    const ch = label[k];
    if (ch === '"') {
      // A literal type (`"left" or "right"`): its text is not structure.
      const end = label.indexOf('"', k + 1);
      if (end < 0) break;
      k = end;
    } else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth === 0) {
        push(k);
        break;
      }
    } else if (ch === "," && depth === 1) {
      push(k);
      start = k + 1;
    }
  }
  return spans;
}

/** The index of the bracket closing the one at `open` in a label, or -1. */
function closingOf(label: string, open: number): number {
  let depth = 0;
  for (let k = open; k < label.length; k++) {
    const ch = label[k];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && --depth === 0) return k;
  }
  return -1;
}

/** A member's parameter names as its declaration spells them — `path` in
 *  `read(path: path)`; a core `_` becomes `arg1`, `arg2`… (a placeholder
 *  an Add Missing Arguments fix writes). */
function paramNames(m: LangMember): string[] {
  const names = m.params
    ? m.params.map((p) => p.name)
    : parameterSpans(m.display, 0).map((s) => m.display.slice(s.start, s.end));
  return names.map((raw, i) => {
    const name = checkedInvariant(raw.split(/:| as /)[0], "required raw.split(/:| as /)[0]").trim();
    return /^[a-z][A-Za-z0-9_]*$/.test(name) ? name : `arg${String(i + 1)}`;
  });
}

/** How many parameters a member takes (this arity). */
function arityOf(m: LangMember): number {
  return m.params?.length ?? parameterSpans(m.display, 0).length;
}

/** The same, or null for a variadic member (the core collapses
 *  `call()`…`call(_,…16)` into one `call(...)`). */
function fixedArity(m: LangMember): number | null {
  return m.display.includes("...") ? null : arityOf(m);
}

export function createWrenLanguageService(opts: LanguageServiceOptions): WrenLanguageService {
  const { provider } = opts;
  // Every type a completion row has named, by key: a `List<Control>` row is
  // built from its Type when a scope first needs it.
  const knownTypes = new Map<string, Type>();
  // Keyed by what answers a member (./typing/ops.ts receiver): `Num or
  // Null`, a Num literal set and Num share one row, as they share members.
  const typeKey = (type: Type): string => {
    const shown = receiver(type) ?? type;
    const k = key(shown);
    if (!knownTypes.has(k)) knownTypes.set(k, shown);
    return k;
  };

  // ── Classes ──────────────────────────────────────────────────────────────
  // A query (one hover, definition or completion scope) reads the program's
  // classes many times; `inQuery` computes them once per query. A unit's own
  // classes are kept between queries until its source changes, and each
  // change bumps `userGeneration` so rows derived from them are rebuilt.
  interface QueryMemo {
    user?: Map<string, LangClass>;
    project?: Map<string, LangClass>;
    provider?: Map<string, LangClass>;
    members: Map<string, { owner: LangClass; member: LangMember }[]>;
    globals: Map<string, readonly LangGlobal[]>;
    handlers: Map<string, readonly LangHandler[]>;
    /** Inferred classes of locals and fields, by declaration id. */
    inferred: Map<string, Type | undefined>;
    /** The app modules' classes the program imports, by bound name. */
    appImports?: Map<string, LangClass>;
  }
  let memo: QueryMemo | null = null;
  /** Diagnostics ask for types that cannot change under the code
   *  (./diagnostics.ts): no class from a list's first item or from what is
   *  added to it, none for a variable or field assigned more than once, and
   *  none for an expression the chain walk does not wholly read. */
  function inQuery<T>(fn: () => T): T {
    if (memo) return fn();
    memo = { members: new Map(), globals: new Map(), handlers: new Map(), inferred: new Map() };
    try {
      return fn();
    } finally {
      memo = null;
    }
  }
  const unitClasses = new Map<string, { source: string; records: string; classes: LangClass[] }>();

  // ── Records (T9, § 3.5): `record Contact { name as String }` in any unit
  // of the program makes `as Contact` a record type. Signatures hold it by
  // name (`shallowRecord`), and its fields are read by name where used
  // (`recordFields`), so a unit's cached classes depend only on which
  // record names exist.
  let recordMemo: {
    key: string;
    table: Map<string, { unit: SourceUnit; rec: OutlineRecord }>;
  } | null = null;
  function recordTable(): Map<string, { unit: SourceUnit; rec: OutlineRecord }> {
    const table = new Map<string, { unit: SourceUnit; rec: OutlineRecord }>();
    for (const unit of provider.units())
      for (const rec of analyze(unit.source).outline.records)
        if (!table.has(rec.name)) table.set(rec.name, { unit, rec });
    const key = [...table.keys()].sort().join(",");
    if (recordMemo?.key === key) {
      // The same names: keep the table (its records may have new fields,
      // which `recordFields` reads fresh).
      recordMemo.table = table;
      return table;
    }
    recordMemo = { key, table };
    return table;
  }
  function recordKey(): string {
    recordTable();
    // The library's records resolve once it lands (and name classes too).
    return `${recordMemo?.key ?? ""}|${opts.library() ? "lib" : ""}`;
  }
  // A class of that name wins over a record (checked from the outlines and
  // the library directly: the user classes are what this helps build).
  const aClassIsNamed = (name: string): boolean =>
    !!opts.library()?.classes.has(name) ||
    provider.units().some((u) => analyze(u.source).outline.classes.some((c) => c.name === name));
  // A program's own record by name (its fields read where used); else a
  // record the bindings take or give, whole (T9b).
  const shallowRecord: Named = (name) => {
    if (aClassIsNamed(name)) return null;
    if (recordTable().has(name)) return { kind: "record", name, fields: {} };
    return opts.library()?.records.get(name) ?? null;
  };
  /** `type` with each named record's fields filled in from its declaration,
   *  `depth` records deep (a record may name itself). */
  function filledRecords(type: Type, depth: number): Type {
    if (depth <= 0) return type;
    switch (type.kind) {
      case "record": {
        const fields = recordFields(type) ?? type.fields;
        return {
          ...type,
          fields: Object.fromEntries(
            Object.entries(fields).map(([k, f]) => [
              k,
              { ...f, type: filledRecords(f.type, depth - 1) },
            ]),
          ),
        };
      }
      case "union":
        return { kind: "union", of: type.of.map((t) => filledRecords(t, depth)) };
      case "class":
        return type.args?.length
          ? { ...type, args: type.args.map((t) => filledRecords(t, depth)) }
          : type;
      default:
        return type;
    }
  }
  /** A named record's fields, read from its declaration; a record type
   *  given inline (a binding's) is its own. */
  function recordFields(type: Type): Readonly<Record<string, Field>> | null {
    const t = nonNull(type) ?? type;
    // A value class a binding also takes as a record: its twin's keys.
    if (t.kind === "class" && !t.static && classNamed(t.name)?.origin !== "user") {
      const twin = opts.library()?.twins?.get(t.name);
      return twin?.kind === "record" ? twin.fields : null;
    }
    if (t.kind !== "record") return null;
    if (Object.keys(t.fields).length || !t.name) return t.fields;
    const found = recordTable().get(t.name);
    if (!found) return t.fields;
    const own = new Set(found.rec.typeParams.map((p) => p.name));
    const fields: Record<string, Field> = {};
    for (const f of found.rec.fields) {
      const type = (f.type && annotationType(f.type.text, own, shallowRecord)) ?? ANY;
      // A key whose value may be null may be missing (`phone as String or Null`).
      fields[f.name] = mayBeNull(type) && type.kind !== "any" ? { type, optional: true } : { type };
    }
    return fields;
  }
  let userGeneration = 0;
  function userClasses(): Map<string, LangClass> {
    if (memo?.user) return memo.user;
    const out = new Map<string, LangClass>();
    for (const unit of provider.units()) {
      if (unit.scratch || unit.imported) continue;
      let cached = unitClasses.get(unit.id);
      const records = recordKey();
      if (cached?.source !== unit.source || cached.records !== records) {
        const scopes = analyze(unit.source);
        cached = {
          source: unit.source,
          records,
          classes: scopes.outline.classes.map((cls) => userClass(unit, scopes, cls, shallowRecord)),
        };
        unitClasses.set(unit.id, cached);
        userGeneration++;
      }
      for (const cls of cached.classes) if (!out.has(cls.name)) out.set(cls.name, cls);
    }
    if (memo) memo.user = out;
    return out;
  }
  /** The classes of the projects the program imports (Wrench libraries):
   *  built from their source like the program's, but another module's. */
  function projectClasses(): Map<string, LangClass> {
    if (memo?.project) return memo.project;
    const out = new Map<string, LangClass>();
    for (const unit of provider.units()) {
      const from = unit.imported;
      if (!from) continue;
      let cached = unitClasses.get(unit.id);
      const records = recordKey();
      if (cached?.source !== unit.source || cached.records !== records) {
        const scopes = analyze(unit.source);
        cached = {
          source: unit.source,
          records,
          classes: scopes.outline.classes.map(
            (cls): LangClass => ({
              ...userClass(unit, scopes, cls, shallowRecord),
              origin: "project",
              module: from.module,
              library: from.library,
            }),
          ),
        };
        unitClasses.set(unit.id, cached);
        userGeneration++;
      }
      for (const cls of cached.classes) if (!out.has(cls.name)) out.set(cls.name, cls);
    }
    if (memo) memo.project = out;
    return out;
  }
  function providerClasses(): Map<string, LangClass> {
    if (memo?.provider) return memo.provider;
    const out = new Map((provider.classes?.() ?? []).map((c) => [c.name, c]));
    if (memo) memo.provider = out;
    return out;
  }
  function classNamed(name: string): LangClass | null {
    return (
      userClasses().get(name) ??
      providerClasses().get(name) ??
      projectClasses().get(name) ??
      appImports().get(name) ??
      opts.library()?.classes.get(name) ??
      null
    );
  }
  /** The classes of apps' own modules (`import "buzz" for Chat`) the
   *  program imports, by the name each is bound to. Such a class may share
   *  its name with a library class; the import says which one is meant. */
  function appImports(): Map<string, LangClass> {
    if (memo?.appImports) return memo.appImports;
    const out = new Map<string, LangClass>();
    const modules = opts.library()?.modules;
    if (modules?.size)
      for (const unit of provider.units())
        for (const i of parseImports(analyze(unit.source).tokens)) {
          const own = modules.get(i.module);
          if (!own) continue;
          for (const n of i.names) {
            const cls = own.get(n.source);
            if (cls) out.set(n.name, cls);
          }
        }
    if (memo) memo.appImports = out;
    return out;
  }
  /** The module a class must be imported from: the library's, unless the
   *  program or the provider declares a class of that name. */
  function classModule(name: string): string | null {
    if (userClasses().has(name) || providerClasses().has(name)) return null;
    return (
      projectClasses().get(name)?.module ??
      appImports().get(name)?.module ??
      opts.library()?.classes.get(name)?.module ??
      null
    );
  }
  /** Every module an import can name: the fixed ones, and the library's
   *  (the scriptable apps' module). */
  function importableModules(): Readonly<Record<string, readonly string[]>> {
    const out: Record<string, string[]> = {};
    for (const [m, names] of Object.entries(IMPORTABLE_MODULES)) out[m] = [...names];
    for (const cls of [...(opts.library()?.classes.values() ?? []), ...projectClasses().values()])
      if (cls.module && !(out[cls.module] ?? []).includes(cls.name))
        (out[cls.module] ??= []).push(cls.name);
    for (const [module, own] of opts.library()?.modules ?? []) out[module] = [...own.keys()];
    return out;
  }
  /** The names the program imports, seen from `unitId`: every program
   *  unit's imports (one module) and the unit's own (a REPL prompt's). */
  function programImports(unitId: string): Set<string> {
    const out = new Set<string>();
    for (const unit of provider.units())
      if ((!unit.scratch && !unit.imported) || unit.id === unitId)
        for (const n of importedNames(analyze(unit.source).tokens)) out.add(n);
    return out;
  }
  function globalsOf(unit: string): readonly LangGlobal[] {
    const cached = memo?.globals.get(unit);
    if (cached) return cached;
    const out = provider.globals?.(unit) ?? [];
    memo?.globals.set(unit, out);
    return out;
  }
  function handlersOf(unit: string): readonly LangHandler[] {
    const cached = memo?.handlers.get(unit);
    if (cached) return cached;
    const out = provider.handlers?.(unit) ?? [];
    memo?.handlers.set(unit, out);
    return out;
  }
  /** Generics' view of the classes the service knows (./typing/members.ts):
   *  their type parameters and the superclass with its arguments. */
  const env: TypeEnv = {
    classDecl(name) {
      const c = classNamed(name);
      if (!c) return null;
      const superclass: Type | undefined =
        c.superclassType ?? (c.superclass ? classType(c.superclass) : undefined);
      return {
        name,
        ...(c.typeParams?.length ? { params: c.typeParams } : {}),
        ...(superclass ? { superclass } : {}),
        ...(c.origin !== "user" && opts.library()?.twins?.has(name) ? { record: true } : {}),
      };
    },
  };
  /** A class's own members plus what the provider adds to it — first: they
   *  are the run class's, so they win over the source's namesakes. */
  function ownMembers(cls: LangClass): readonly LangMember[] {
    const extra = cls.origin === "user" ? (provider.classMembers?.(cls.name) ?? []) : [];
    return extra.length ? [...extra, ...cls.members] : cls.members;
  }
  /** `cls` and its superclasses, nearest first. A class object (`static`)
   *  also answers Class's and Object's instance members. */
  function lineage(className: string): LangClass[] {
    const out: LangClass[] = [];
    const seen = new Set<string>();
    let name: string | null = className;
    while (name && !seen.has(name)) {
      seen.add(name);
      const cls = classNamed(name);
      if (!cls) break;
      out.push(cls);
      name = cls.superclass;
    }
    if (!seen.has("Object")) {
      const object = classNamed("Object");
      if (object) out.push(object);
    }
    return out;
  }
  /** The same class on the other side: its class object for an instance,
   *  an instance for its class object (Wren's implicit `this` sends). */
  function otherSide(type: Type): Type | null {
    const name = classNameOf(type);
    if (!name) return null;
    return isStaticType(type) ? classType(name) : classObject(name);
  }
  /** The members a value of `type` answers: one class's (Null dropped, a
   *  refinement its class), or those every alternative of a union has. */
  function membersOf(type: Type): { owner: LangClass; member: LangMember }[] {
    const classes = receiverClasses(type);
    if (!classes) return [];
    const per = classes.map((c) => classMembers(c.name, c.static));
    if (per.length === 1) return checkedInvariant(per[0], "required per[0]");
    const rest = per.slice(1).map((l) => new Set(l.map((x) => x.member.name)));
    return checkedInvariant(per[0], "required per[0]").filter((x) =>
      rest.every((names) => names.has(x.member.name)),
    );
  }
  function classMembers(
    className: string,
    isStatic: boolean,
  ): { owner: LangClass; member: LangMember }[] {
    const id = `${isStatic ? "class" : "instance"}:${className}`;
    const cached = memo?.members.get(id);
    if (cached) return cached;
    const out: { owner: LangClass; member: LangMember }[] = [];
    const seen = new Set<string>();
    const add = (owner: LangClass, member: LangMember) => {
      const id = member.name;
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ owner, member });
    };
    for (const cls of lineage(className))
      for (const m of ownMembers(cls)) {
        const onClass = m.isStatic || m.kind === "constructor";
        if (onClass === isStatic) add(cls, m);
      }
    // A class object is an instance of Class.
    if (isStatic)
      for (const cls of lineage("Class")) for (const m of cls.members) if (!m.isStatic) add(cls, m);
    memo?.members.set(id, out);
    return out;
  }
  function memberOf(type: Type, name: string): { owner: LangClass; member: LangMember } | null {
    return membersOf(type).find((x) => x.member.name === name) ?? null;
  }

  // ── Units and contexts ───────────────────────────────────────────────────
  function unitNamed(id: string): SourceUnit | null {
    const cls = declarationClass(id);
    if (cls !== null) {
      const decl = declaration(cls);
      return decl ? { id, source: decl.source, label: cls } : null;
    }
    return provider.units().find((u) => u.id === id) ?? null;
  }

  /** A call as written: the token indices of its argument list's brackets
   *  and of a trailing block's braces, read in `ctx`. */
  interface CallSite {
    readonly ctx: Context;
    readonly paren?: readonly [number, number];
    readonly block?: readonly [number, number];
  }
  interface Context {
    readonly unit: SourceUnit;
    readonly scopes: UnitScopes;
    readonly offset: number;
    readonly cls: OutlineClass | null;
    readonly member: OutlineMember | null;
    /** Types being inferred, so a self-referential `var x = x.y` ends. */
    readonly inferring: Set<string>;
  }
  function contextAt(unit: SourceUnit, offset: number, inferring = new Set<string>()): Context {
    const scopes = analyze(unit.source);
    const cls = around(
      scopes.outline.classes,
      offset,
      (c) => c.open,
      (c) => c.close ?? c.end,
    );
    const member = cls
      ? around(
          cls.members,
          offset,
          (m) => m.start,
          (m) => m.end,
        )
      : null;
    return { unit, scopes, offset, cls, member, inferring };
  }
  function isStaticContext(ctx: Context): boolean {
    return Boolean(ctx.member?.isStatic);
  }

  function sourceDef(ctx: Context, tok: Token): Definition {
    const pos = positionOf(ctx.scopes, tok.start);
    return { kind: "source", unit: ctx.unit.id, line: pos.line, col: pos.col };
  }

  /** The class of the value tokens [from, to) produce, when it is plain. */
  function inferTokens(ctx: Context, from: number, to: number): Type | undefined {
    const t = ctx.scopes.tokens;
    const first = itemAt(t, from);
    if (!first || from >= to) return undefined;
    const skip = (k: number) => Math.min(closerOf(t, k) + 1, to);
    /** The end of a list item or map entry starting at `k`. */
    const itemEnd = (k: number, close: number) => {
      let depth = 0;
      for (; k < close; k++) {
        const x = checkedInvariant(t[k], "required t[k]").text;
        if (x === "(" || x === "[" || x === "{") depth++;
        else if (x === ")" || x === "]" || x === "}") depth--;
        else if (x === "," && depth === 0) break;
      }
      return k;
    };
    let base: Type | undefined;
    let k = from;
    const parts: string[] = [];
    // Which parts were called (`b.text("x")`), with what: a property's
    // fluent setter gives back its receiver, and a generic's arguments come
    // from what it is given (`Signal.new(0)`).
    const calls: CallSite[] = [];
    const called = (i: number, span: "paren" | "block", open: number) => {
      const close = closerOf(t, open);
      if (i < 0 || close < 0) return;
      calls[i] = { ...(calls[i] ?? { ctx }), [span]: [open, close] };
    };
    if (first.kind === "number" && (t[from + 1]?.text === ".." || t[from + 1]?.text === "...")) {
      // `0...n`: a Range of numbers (nothing chains off it unparenthesized).
      return { kind: "class", name: "Range", args: [classType("Num")] };
    } else if (first.kind === "string") {
      base = classType("String");
      k = from + 1;
    } else if (first.kind === "number") {
      base = classType("Num");
      k = from + 1;
    } else if (first.text === "true" || first.text === "false") {
      base = classType("Bool");
      k = from + 1;
    } else if (first.text === "[") {
      k = skip(from);
      // A list's element: only when EVERY item is certain and of one class
      // (design § 3.8); a first item says nothing about the others.
      const items: Type[] = [];
      let certain = k - 1 > from + 1;
      for (let j = from + 1; certain && j < k - 1; ) {
        const end = itemEnd(j, k - 1);
        const one = inferTokens(ctx, j, end);
        if (one) items.push(one);
        else certain = false;
        j = end + 1;
      }
      const element = certain ? oneClass(items) : undefined;
      base = element ? { kind: "class", name: "List", args: [element] } : classType("List");
    } else if (first.text === "{") {
      k = skip(from);
      // A map's key and value types: each certain when every entry's is,
      // and of one class (a literal's keys are usually Strings).
      const keys: Type[] = [];
      const values: Type[] = [];
      let keysCertain = k - 1 > from + 1;
      let valuesCertain = keysCertain;
      for (let j = from + 1; (keysCertain || valuesCertain) && j < k - 1; ) {
        const end = itemEnd(j, k - 1);
        let colon = -1;
        for (let c = j, depth = 0; c < end; c++) {
          const x = checkedInvariant(t[c], "required t[c]").text;
          if (x === "(" || x === "[" || x === "{") depth++;
          else if (x === ")" || x === "]" || x === "}") depth--;
          else if (x === ":" && depth === 0) {
            colon = c;
            break;
          }
        }
        const key = colon < 0 ? undefined : inferTokens(ctx, j, colon);
        const value = colon < 0 ? undefined : inferTokens(ctx, colon + 1, end);
        if (key) keys.push(key);
        else keysCertain = false;
        if (value) values.push(value);
        else valuesCertain = false;
        j = end + 1;
      }
      const key = (keysCertain ? oneClass(keys) : undefined) ?? ANY;
      const value = (valuesCertain ? oneClass(values) : undefined) ?? ANY;
      base =
        key.kind === "any" && value.kind === "any"
          ? classType("Map")
          : { kind: "class", name: "Map", args: [key, value] };
    } else if (first.text === "(") {
      k = skip(from);
      base = inferTokens(ctx, from + 1, k - 1);
      if (!base) return undefined;
    } else {
      if (first.kind !== "ident") return undefined;
      parts.push(first.text);
      k = from + 1;
    }
    for (;;) {
      if (t[k]?.text === "(" && k < to) {
        called(parts.length - 1, "paren", k);
        k = skip(k);
      }
      if (t[k]?.text === "{" && k < to) {
        called(parts.length - 1, "block", k);
        k = skip(k);
      }
      if (t[k]?.text === "[" && k < to) {
        // A string-literal key (`c["name"]`) is kept: a record's field.
        const key = itemAt(t, k + 1);
        const literal =
          key?.kind === "string" && t[k + 2]?.text === "]" && !key.text.includes("%(")
            ? key.text.slice(1, -1)
            : null;
        k = skip(k);
        parts.push(literal === null ? "[]" : `[]${JSON.stringify(literal)}`);
        continue;
      }
      if (t[k]?.text === "." && t[k + 1]?.kind === "ident" && k + 1 < to) {
        parts.push(checkedInvariant(t[k + 1], "required t[k + 1]").text);
        k += 2;
        continue;
      }
      break;
    }
    // A comparison makes it something else.
    if (k < to && COMPARISON.has(checkedInvariant(t[k], "required t[k]").text)) return undefined;
    // So may any operator; a certain answer reads the whole expression.
    if (k < to) return undefined;
    if (base) return walkType(base, parts, calls);
    const at = contextAt(ctx.unit, first.start, ctx.inferring);
    return resolveChain(at, parts, calls)?.type;
  }
  /** The class after `.a.b` (or `[]`) from a value of class `type`. */
  function walkType(
    type: Type,
    names: readonly string[],
    calls: readonly (CallSite | undefined)[] = [],
  ): Type | undefined {
    let r: Type | undefined = type;
    for (const [i, name] of names.entries()) {
      if (!r) return undefined;
      r = step(r, name, calls[i])?.type;
    }
    return r;
  }
  /** One step of a chain from a value of class `via`: a member, or a
   *  subscript (`[]`) into a List's or Map's elements. */
  function step(via: Type, name: string, site?: CallSite): Resolution | null {
    const called = site !== undefined;
    if (name.startsWith("[]")) {
      // A record read by a string literal gives that field's type; any
      // other key, or a key it lacks, gives nothing (§ 3.5).
      const fields = recordFields(via);
      if (fields) {
        const key = name.length > 2 ? (JSON.parse(name.slice(2)) as string) : null;
        const field = key === null ? undefined : fields[key];
        if (!field) return null;
        return { kind: "member", name: "[]", type: field.type };
      }
      const found = memberOf(via, "[]");
      // A List's element, a Map's value (through the ancestors), else what
      // a class's own `[]` declares it gives.
      const element =
        subscriptElement(via, env) ??
        (found?.member.returns
          ? asSeenFrom(found.member.returns, via, found.owner.name, env)
          : undefined);
      if (!element) return null;
      return {
        kind: "member",
        name,
        type: element,
        ...(found ? { owner: found.owner, member: found.member } : {}),
        ...(found?.member.definition ? { definition: found.member.definition } : {}),
      };
    }
    const found = memberOf(via, name);
    if (!found) return null;
    const r = asMember(found, via, site);
    const m = found.member;
    // A fluent member gives back what it was called on (a Button's
    // `text("OK")` is the Button, not the Widget that declares it); a
    // property of the same name reads as the property.
    if (m.fluent && (called || m.kind === "method")) return { ...r, type: via };
    return called && m.callReturns
      ? { ...r, type: asSeenFrom(m.callReturns, via, found.owner.name, env) }
      : r;
  }
  /** Infer once per query: `compute` runs under the cycle guard for `id`. */
  function inferOnce(ctx: Context, id: string, compute: () => Type | undefined): Type | undefined {
    if (ctx.inferring.has(id)) return undefined;
    if (memo?.inferred.has(id)) return memo.inferred.get(id);
    ctx.inferring.add(id);
    try {
      const type = compute();
      // Only an answer reached without a cycle guard cutting it short is
      // the answer.
      if (memo && ctx.inferring.size === 1) memo.inferred.set(id, type);
      return type;
    } finally {
      ctx.inferring.delete(id);
    }
  }
  function inferInit(ctx: Context, id: string, init?: readonly [number, number]): Type | undefined {
    if (!init) return undefined;
    return inferOnce(ctx, id, () => inferTokens(ctx, init[0], init[1]));
  }
  /** Whether `name` is assigned in [from, to) anywhere but at `declared`.
   *  One pass per analysis finds every assignment (a module variable's
   *  range is the whole unit, and strict queries ask per identifier). */
  function reassigned(ctx: Context, name: string, from: number, to: number, declared: number) {
    return (assignmentsOf(ctx.scopes).get(name) ?? []).some(
      (at) => at !== declared && at >= from && at < to,
    );
  }
  /** The member a user class's member overrides: the nearest ancestor's of
   *  the same name, side and arity (design § 3.9). */
  function overridden(
    className: string,
    name: string,
    isStatic: boolean,
    arity: number,
  ): LangMember | undefined {
    const seen = new Set([className]);
    for (
      let at = classNamed(className)?.superclass ?? null;
      at && !seen.has(at);
      at = classNamed(at)?.superclass ?? null
    ) {
      seen.add(at);
      const cls = classNamed(at);
      if (!cls) return undefined;
      const found = ownMembers(cls).find(
        (m) => m.name === name && m.isStatic === isStatic && arityOf(m) === arity,
      );
      if (found) return found;
    }
    return undefined;
  }
  /** A local's class. Anything annotated is its annotation, whatever else
   *  is assigned to it (its parse). A method's parameter with none
   *  takes the overridden member's declared one (design § 3.9); a block
   *  parameter's is what the callee passes it; a loop variable's is its
   *  sequence's element; else its declaration's value's. */
  function localType(ctx: Context, l: LocalName): Type | undefined {
    const id = `${ctx.unit.id}:${String(l.at.start)}`;
    if (l.annotation)
      return annotationType(l.annotation.text, typeParamsIn(ctx.cls, ctx.member), shallowRecord);
    if (l.kind === "param" && !l.block) return overriddenParamType(ctx, l);
    if (l.kind === "param")
      return l.block ? inferOnce(ctx, id, () => blockParamType(ctx, l)) : undefined;
    if (l.iterates) {
      const [a, b] = l.iterates;
      return inferOnce(ctx, id, () => {
        const walked = inferTokens(ctx, a, b);
        return walked ? iteratedIn(walked, env) : undefined;
      });
    }
    // Assigned again, its first value may not be its last (§ 3.8).
    if (reassigned(ctx, l.name, l.from, l.to, l.at.start)) return undefined;
    return inferInit(ctx, id, l.init);
  }
  /** An unannotated method parameter's class: the overridden member's
   *  declared parameter at its position. */
  function overriddenParamType(ctx: Context, l: LocalName): Type | undefined {
    const m = ctx.member;
    if (!ctx.cls || !m) return undefined;
    const index = m.parameters.findIndex((p) => p.name === l.name);
    if (index < 0) return undefined;
    const over = overridden(ctx.cls.name, m.name, m.isStatic, m.parameters.length);
    return over?.params?.[index]?.type;
  }
  /** A field's class: its declaration line (`_items as List(of Item)`),
   *  and nothing else — an assignment anywhere in the class may change it
   *  (design § 3.8). */
  function fieldType(
    cls: OutlineClass,
    f: { readonly name: string; readonly annotation?: TypeSpan },
  ): Type | undefined {
    if (!f.annotation) return undefined;
    return annotationType(
      f.annotation.text,
      f.name.startsWith("__") ? new Set() : typeParamsIn(cls, null),
      shallowRecord,
    );
  }
  /** A block parameter's class: what the member the block is handed to
   *  calls it with — a descriptor's `fn({ e: Event })`, or a core Sequence
   *  method's element (`list.map {|x| … }`). */
  function blockParamType(ctx: Context, l: LocalName): Type | undefined {
    if (!l.block) return undefined;
    const t = ctx.scopes.tokens;
    let end = l.block.open - 1;
    let args = 0;
    if (t[end]?.text === ")") {
      const open = openerOf(t, end);
      if (open < 0) return undefined;
      if (open + 1 < end) {
        args = 1;
        for (let k = open + 1, depth = 0; k < end; k++) {
          const x = checkedInvariant(t[k], "required t[k]").text;
          if (x === "(" || x === "[" || x === "{") depth++;
          else if (x === ")" || x === "]" || x === "}") depth--;
          else if (x === "," && depth === 0) args++;
        }
      }
      end = open - 1;
    }
    const name = itemAt(t, end);
    if (name?.kind !== "ident") return undefined;
    let via: Type | undefined;
    if (t[end - 1]?.text === ".") {
      const start = chainStart(t, end - 2);
      via = inferTokens(
        contextAt(ctx.unit, checkedInvariant(t[start], "required t[start]").start, ctx.inferring),
        start,
        end - 1,
      );
    } else via = receiverType(contextAt(ctx.unit, name.start, ctx.inferring)) ?? undefined;
    if (!via) return undefined;
    const members = overloadsOf(via, name.text);
    const takes =
      members.find((m) => arityOf(m.member) === args + 1) ??
      members.find((m) => m.member.params?.some((p) => p.blockParams));
    const block = takes?.member.params?.[args] ?? takes?.member.params?.at(-1);
    if (!takes || !block) return undefined;
    // What the block is called with: a binding's block parameters, or a
    // declared block's (`f as Fn(T)`, core.wren's `each`), seen from the
    // receiver — then the method's own type parameters from the call's
    // other arguments (`reduce(0) {|sum, x| … }`, a widget's
    // `each(names) {|name| … }`).
    const fn = block.type && nonNull(asSeenFrom(block.type, via, takes.owner.name, env));
    const passed = block.blockParams?.[l.block.index];
    const given = passed
      ? asSeenFrom(passed, via, takes.owner.name, env)
      : fn?.kind === "fn"
        ? fn.params[l.block.index]
        : undefined;
    if (!given) return undefined;
    const paren: [number, number] | undefined =
      t[l.block.open - 1]?.text === ")"
        ? [openerOf(t, l.block.open - 1), l.block.open - 1]
        : undefined;
    const bindings = takes.member.typeParams
      ? callBindings(
          takes,
          via,
          { ctx: contextAt(ctx.unit, name.start, ctx.inferring), ...(paren ? { paren } : {}) },
          false,
        ).map
      : undefined;
    const type = close(given, takes.member.typeParams ?? [], bindings);
    return type.kind === "any" ? undefined : type;
  }
  /** Every arity of a member, nearest class first. */
  function overloadsOf(type: Type, name: string): { owner: LangClass; member: LangMember }[] {
    const out: { owner: LangClass; member: LangMember }[] = [];
    const arities = new Set<number>();
    for (const c of receiverClasses(type) ?? [])
      for (const cls of lineage(c.name))
        for (const m of ownMembers(cls)) {
          if (m.name !== name) continue;
          const onClass = m.isStatic || m.kind === "constructor";
          if (onClass !== c.static) continue;
          if (m.kind !== "method" && m.kind !== "constructor") continue;
          const arity = arityOf(m);
          if (arities.has(arity)) continue;
          arities.add(arity);
          out.push({ owner: cls, member: m });
        }
    return out;
  }
  /** What a member gives back as declared: its annotation, a binding's
   *  result, or (for a user override with none) the overridden member's.
   *  A body is never read (§ 3.8). */
  function inferMember(owner: LangClass, member: LangMember): Type | undefined {
    if (member.returns) return member.returns;
    if (!fromSource(owner) || member.definition?.kind !== "source") return undefined;
    // An override says what it returns by what it overrides (§ 3.9). A
    // body says nothing certain, except one that can only give back null.
    const declared = overridden(owner.name, member.name, member.isStatic, arityOf(member))?.returns;
    if (declared) return declared;
    if (member.returnsNothing) return NULL;
    return member.resultExpression
      ? expressionResult(member.definition.unit, member.resultExpression)
      : undefined;
  }
  /** Members whose one-line body is being typed, so `a { b }` / `b { a }`
   *  ends instead of recursing. */
  const typingBodies = new Set<string>();
  /** The certain type of a one-line body's expression, or undefined. */
  function expressionResult(
    unitId: string,
    [start, end]: readonly [number, number],
  ): Type | undefined {
    const key = `${unitId}:${String(start)}`;
    const unit = unitNamed(unitId);
    if (!unit || typingBodies.has(key)) return undefined;
    typingBodies.add(key);
    try {
      const tokens = analyze(unit.source).tokens;
      const from = tokenIndexFrom(tokens, start);
      let to = from;
      while (to < tokens.length && checkedInvariant(tokens[to], "required tokens[to]").end <= end)
        to++;
      return inferTokens(contextAt(unit, start), from, to);
    } finally {
      typingBodies.delete(key);
    }
  }

  // ── Resolution ───────────────────────────────────────────────────────────
  function receiverType(ctx: Context): Type | null {
    if (ctx.cls) {
      const onClass = isStaticContext(ctx) && ctx.member?.kind !== "constructor";
      return onClass ? classObject(ctx.cls.name) : classType(ctx.cls.name);
    }
    const receiver = provider.receiver?.(ctx.unit.id);
    return receiver ? classType(receiver) : null;
  }
  function asMember(
    found: { owner: LangClass; member: LangMember },
    via: Type,
    site?: CallSite,
  ): Resolution {
    const { owner, member } = found;
    // A constructor makes an instance of the class it is called on; any other
    // member's declared type is seen from the receiver (its arguments fill
    // the owner's type parameters: a PressSample(of Button)'s source), and
    // a generic method's own parameters from what the call gives it.
    const declared = member.kind === "constructor" ? undefined : inferMember(owner, member);
    const viaClass = classNameOf(via);
    const type =
      member.kind === "constructor"
        ? viaClass
          ? constructed(found, viaClass, site)
          : undefined
        : declared &&
          close(
            asSeenFrom(declared, via, owner.name, env),
            member.typeParams ?? [],
            site && member.typeParams ? callBindings(found, via, site).map : undefined,
          );
    return {
      kind: "member",
      name: member.name,
      owner,
      member,
      ...(type ? { type } : {}),
      definition: member.definition ?? {
        kind: "declaration",
        className: owner.name,
        member: member.name,
      },
    };
  }
  /** What a constructor call makes: its declared result, else an instance
   *  of the class — with the class's type arguments from what was passed
   *  (`Signal.new(0)` is a `Signal(of Num)`), or bare when nothing was. */
  function constructed(
    found: { owner: LangClass; member: LangMember },
    className: string,
    site: CallSite | undefined,
  ): Type {
    const { member } = found;
    const classParams = classNamed(className)?.typeParams ?? [];
    const bindings = site
      ? callBindings(found, classObject(className), site).map
      : new Map<string, Type>();
    const declared = member.returns;
    if (declared?.kind === "class" && declared.args?.length)
      return close(declared, [...classParams, ...(member.typeParams ?? [])], bindings);
    if (!classParams.some((p) => bindings.has(p.name))) return classType(className);
    return classType(
      className,
      classParams.map((p) => bindings.get(p.name) ?? defaultArgument(p)),
    );
  }
  /** Each argument's token span (without the commas) in a call's
   *  parentheses. */
  function argumentSpans(
    t: readonly Token[],
    paren: readonly [number, number],
  ): [number, number][] {
    const out: [number, number][] = [];
    const [open, shut] = paren;
    if (shut <= open + 1) return out;
    let from = open + 1;
    for (let k = from, depth = 0; k <= shut; k++) {
      const x = checkedInvariant(t[k], "required t[k]").text;
      if (k === shut || (x === "," && depth === 0)) {
        out.push([from, k]);
        from = k + 1;
      } else if (x === "(" || x === "[" || x === "{") depth++;
      else if (x === ")" || x === "]" || x === "}") depth--;
    }
    return out;
  }
  /** What a one-line block gives: its body's type when the body is one
   *  expression on the block's line (Wren returns it); a block on several
   *  lines gives what its `return` says, which is not read. */
  function blockResult(ctx: Context, block: readonly [number, number]): Type | undefined {
    const t = ctx.scopes.tokens;
    const [open, shut] = block;
    if (
      checkedInvariant(t[shut], "required t[shut]").line !==
      checkedInvariant(t[open], "required t[open]").line
    )
      return undefined;
    let from = open + 1;
    if (t[from]?.text === "|") {
      from++;
      while (from < shut && checkedInvariant(t[from], "required t[from]").text !== "|") from++;
      from++;
    }
    if (from >= shut) return undefined;
    return inferTokens(
      contextAt(ctx.unit, checkedInvariant(t[from], "required t[from]").start, ctx.inferring),
      from,
      shut,
    );
  }
  /** A call's type arguments (a generic method's own, and for a
   *  constructor its class's), from the types of what it is given: each
   *  argument, then a trailing block's result (§ 3.4). `withBlock: false`
   *  leaves the block out, for typing the block's own parameters. */
  function callBindings(
    found: { owner: LangClass; member: LangMember },
    via: Type,
    site: CallSite,
    withBlock = true,
  ): Bindings {
    const m = found.member;
    const params = [
      ...(m.typeParams ?? []),
      ...(m.kind === "constructor" ? (found.owner.typeParams ?? []) : []),
    ];
    const into = new Bindings(new Set(params.map((p) => p.name)));
    if (!params.length) return into;
    const t = site.ctx.scopes.tokens;
    const declared = (i: number) => {
      const p = m.params?.[i]?.type;
      return p && asSeenFrom(p, via, found.owner.name, env);
    };
    const args = site.paren ? argumentSpans(t, site.paren) : [];
    args.forEach(([from, to], i) => {
      const p = declared(i);
      const actual = p && inferTokens(site.ctx, from, to);
      if (p && actual) unify(p, actual, into, env);
    });
    if (withBlock && site.block) {
      const p = declared(args.length);
      const fn = p && nonNull(p);
      if (fn?.kind === "fn" && fn.returns) {
        const result = blockResult(site.ctx, site.block);
        if (result) unify(fn.returns, result, into, env);
      }
    }
    return into;
  }
  function asClass(cls: LangClass): Resolution {
    return {
      kind: "class",
      name: cls.name,
      cls,
      type: classObject(cls.name),
      definition: cls.definition ?? { kind: "declaration", className: cls.name },
    };
  }

  /** The names the notation gives meaning without a class (design § 3.3,
   *  § 3.7). */
  const BUILTIN_TYPES: Readonly<Record<string, string>> = {
    Any: "Any value, written deliberately: nothing about it is checked.",
    Int: "A Num that is whole. Checked as Num; a literal like 1.5 is not an Int.",
    FilePath: "A String naming a file. Checked as String.",
    Printable: "Any value, shown as text.",
    Bytes: "A String used as bytes. Checked as String.",
  };
  /** A name in a type position that is not a class: a type parameter in
   *  scope, a record the program declares, or a built-in type name. */
  function typeNameAt(ctx: Context, name: string): Resolution | null {
    // The name's token: the one the caret is in (a caret mid-word is past
    // its start), or the one starting there.
    const i = tokenIndexFrom(ctx.scopes.tokens, ctx.offset);
    const tok = [itemAt(ctx.scopes.tokens, i), itemAt(ctx.scopes.tokens, i - 1)].find(
      (t) => t && t.start <= ctx.offset && ctx.offset <= t.end && t.text === name,
    );
    const at = tok ? tok.start : ctx.offset;
    if (!ctx.scopes.typeNames.has(at)) return null;
    const outline = ctx.scopes.outline;
    const source = (start: number): Definition => {
      const pos = positionOf(ctx.scopes, start);
      return { kind: "source", unit: ctx.unit.id, line: pos.line, col: pos.col };
    };
    const paramType = (
      p: { name: string; start: number; bound: TypeSpan | null },
      owner: string,
      inScope: ReadonlySet<string>,
    ): Resolution => {
      const bound = p.bound ? annotationType(p.bound.text, inScope) : undefined;
      return {
        kind: "type",
        name,
        definition: source(p.start),
        typeName: { kind: "param", owner, ...(bound ? { bound } : {}) },
      };
    };
    // A type parameter: the member's own, then its class's (instance side),
    // then a record's — the nearest declaration wins.
    for (const c of outline.classes) {
      if (at < c.start || at > c.end) continue;
      const m = c.members.find((x) => at >= x.start && at <= x.end);
      const inScope = typeParamsIn(c, m);
      const own = m?.typeParams.find((p) => p.name === name);
      if (own && m) return paramType(own, `${c.name}.${m.name}`, inScope);
      const cp = c.typeParams.find((p) => p.name === name);
      if (cp && !m?.isStatic) return paramType(cp, c.name, inScope);
    }
    for (const r of outline.records) {
      if (at < r.start || at > r.end) continue;
      const rp = r.typeParams.find((p) => p.name === name);
      if (rp) return paramType(rp, r.name, new Set(r.typeParams.map((p) => p.name)));
    }
    // A record, in any unit of the program.
    for (const unit of provider.units()) {
      const scopes = unit.id === ctx.unit.id ? ctx.scopes : analyze(unit.source);
      const rec = scopes.outline.records.find((r) => r.name === name);
      if (!rec) continue;
      const pos = positionOf(scopes, rec.nameStart);
      return {
        kind: "type",
        name,
        definition: { kind: "source", unit: unit.id, line: pos.line, col: pos.col },
        typeName: {
          kind: "record",
          fields: rec.fields
            .map((f) => (f.type ? `${f.name} as ${f.type.text}` : f.name))
            .join(", "),
        },
      };
    }
    // A record the bindings take or give (T9b): its declaration is generated.
    const libraryRecord = !classNamed(name) ? opts.library()?.records.get(name) : undefined;
    if (libraryRecord?.kind === "record")
      return {
        kind: "type",
        name,
        definition: { kind: "declaration", className: name },
        typeName: {
          kind: "record",
          fields: Object.entries(libraryRecord.fields)
            .map(([key, f]) => `${key} as ${printType(f.type)}`)
            .join(", "),
        },
      };
    const builtin = BUILTIN_TYPES[name];
    if (builtin && !classNamed(name))
      return { kind: "type", name, typeName: { kind: "builtin", description: builtin } };
    return null;
  }

  function resolveHead(ctx: Context, name: string): Resolution | null {
    if (/^[A-Z]/.test(name)) {
      const type = typeNameAt(ctx, name);
      if (type) return type;
    }
    if (name === "this" || name === "super") {
      const self = receiverType(ctx);
      const selfName = self ? classNameOf(self) : undefined;
      if (!self || !selfName) return null;
      const cls = classNamed(selfName);
      const type =
        name === "super"
          ? cls?.superclass
            ? isStaticType(self)
              ? classObject(cls.superclass)
              : classType(cls.superclass)
            : null
          : self;
      if (!type) return null;
      return {
        kind: "this",
        name,
        type,
        ...(cls?.definition ? { definition: cls.definition } : {}),
      };
    }
    // Locals: the innermost visible declaration before the position.
    const local = visibleLocal(ctx.scopes, name, ctx.offset);
    if (local) {
      // Narrowed at this use by the guards before it (§ 5.2): a local, a
      // parameter or a loop variable — never a module variable, which any
      // method may assign.
      const declared = localType(ctx, local);
      const type =
        local.kind === "module"
          ? declared
          : narrowAt(guardsOf(ctx.scopes), name, local.at.start, ctx.offset, declared);
      return {
        kind: local.kind === "param" ? "param" : "local",
        name,
        ...(type ? { type } : {}),
        definition: sourceDef(ctx, local.at),
      };
    }
    if (name.startsWith("_") && ctx.cls) {
      const field = ctx.scopes.fields.get(ctx.cls.name)?.find((f) => f.name === name);
      if (field) {
        const type = fieldType(ctx.cls, field);
        return {
          kind: "field",
          name,
          ...(type ? { type } : {}),
          definition: sourceDef(ctx, field.at),
        };
      }
    }
    const self = receiverType(ctx);
    const lower = /^[a-z_]/.test(name);
    const implicit = (): Resolution | null => {
      if (!self) return null;
      const found =
        memberOf(self, name) ??
        (() => {
          const other = otherSide(self);
          return other ? memberOf(other, name) : null;
        })();
      return found ? asMember(found, self) : null;
    };
    if (lower) {
      const m = implicit();
      if (m) return m;
    }
    const global = globalsOf(ctx.unit.id).find((g) => g.name === name);
    if (global)
      return {
        kind: "global",
        name,
        global,
        ...(global.type ? { type: global.type } : {}),
        ...(global.definition ? { definition: global.definition } : {}),
      };
    const cls = classNamed(name);
    if (cls) return asClass(cls);
    if (!lower) {
      const m = implicit();
      if (m) return m;
    }
    return null;
  }

  /** `calls[i]`: part i was called (`b.text("x")`), which only a token
   *  walk knows; an expression as written names reads. */
  function resolveChain(
    ctx: Context,
    parts: readonly string[],
    calls: readonly (CallSite | undefined)[] = [],
  ): Resolution | null {
    const [head, ...rest] = parts;
    if (!head) return null;
    let r = resolveHead(ctx, head);
    for (const [i, name] of rest.entries()) {
      if (!r?.type) return null;
      r = step(r.type, name, calls[i + 1]);
    }
    return r;
  }

  function resolve(unitId: string, expression: string, at: Position): Resolution | null {
    const unit = unitNamed(unitId);
    const parts = chainParts(expression);
    if (!unit || !parts) return null;
    const scopes = analyze(unit.source);
    const ctx = contextAt(unit, offsetOf(scopes, at.line, at.col));
    const r = resolveChain(ctx, parts);
    langDebug("resolve", {
      unit: unitId,
      expression,
      at,
      kind: r?.kind ?? null,
      type: r?.type ?? null,
      definition: r?.definition ?? null,
    });
    return r;
  }

  // ── Hover ────────────────────────────────────────────────────────────────
  function typeLabel(type: Type | undefined): string {
    return type ? (isStaticType(type) ? `class ${String(classNameOf(type))}` : typeName(type)) : "";
  }
  /** `name as List(of Contact)` — the notation — or, for a class object,
   *  `name: class Button` (a class is a value, not a type). */
  function typedName(name: string, type: Type | undefined): string {
    if (!type) return name;
    return isStaticType(type) ? `${name}: ${typeLabel(type)}` : `${name} as ${typeLabel(type)}`;
  }
  function lineOfDef(def: Definition | undefined): string {
    return def?.kind === "source" ? `line ${String(def.line)}` : "";
  }
  function deprecatedNote(text: string | undefined): string {
    return text === undefined ? "" : text ? `Deprecated: ${text}` : "Deprecated.";
  }
  function hoverOf(r: Resolution): HoverDoc | null {
    const typed = typedName("", r.type);
    switch (r.kind) {
      case "type": {
        const t = r.typeName;
        if (!t) return null;
        if (t.kind === "builtin") return { text: `(type) ${r.name}`, detail: t.description ?? "" };
        if (t.kind === "record")
          return {
            text: `record ${r.name} { ${t.fields ?? ""} }`,
            detail:
              r.definition?.kind === "source"
                ? `A Map with these keys; declared on ${lineOfDef(r.definition)}.`
                : "A Map with these keys; the desktop library's.",
          };
        return {
          text: `(type parameter) ${r.name}${t.bound ? ` as ${typeLabel(t.bound)}` : ""}`,
          detail: `Of ${t.owner ?? "its declaration"}; declared on ${lineOfDef(r.definition)}.`,
        };
      }
      case "local":
      case "param": {
        const what = r.kind === "param" ? "parameter" : "variable";
        return {
          text: `(${what}) ${r.name}${typed}`,
          detail: `Declared on ${lineOfDef(r.definition)}.`,
        };
      }
      case "field":
        return {
          text: `(field) ${r.name}${typed}`,
          detail: `${r.name.startsWith("__") ? "A static field" : "A field"}, first assigned on ${lineOfDef(r.definition)}.`,
        };
      case "this": {
        const clsName = r.type ? classNameOf(r.type) : undefined;
        const cls = clsName ? classNamed(clsName) : null;
        return {
          text: typedName(r.name, r.type),
          ...(cls?.description ? { detail: cls.description } : {}),
          ...helpOf(cls),
        };
      }
      case "class": {
        const cls = r.cls;
        if (!cls) throw new Error(`Resolved class ${r.name} has no declaration`);
        const lineageText =
          cls.superclass && cls.superclass !== "Object" ? ` is ${cls.superclass}` : "";
        const where =
          fromSource(cls) && cls.definition?.kind === "source"
            ? `Declared in ${unitNamed(cls.definition.unit)?.label ?? cls.definition.unit}, ${lineOfDef(cls.definition)}.`
            : cls.library
              ? `${cls.library}.`
              : "";
        const detail = [deprecatedNote(cls.deprecated), cls.description, where]
          .filter(Boolean)
          .join("\n");
        return {
          text: `class ${cls.name}${lineageText}`,
          ...(detail ? { detail } : {}),
          ...helpOf(cls),
        };
      }
      case "member": {
        const { owner, member } = r;
        if (!owner || !member) return null;
        // A constructor makes an instance of the class the call names (a
        // subclass included), and says so — the library's typed one-liner
        // carries no result of its own, since `construct` cannot be
        // annotated. It is read on that class, and is not `static`.
        const ctor = member.kind === "constructor";
        const made = r.type && !isStaticType(r.type) ? r.type : undefined;
        const on = (ctor ? made && classNameOf(made) : undefined) || owner.name;
        const head = (
          member.typed
            ? `${member.typed}${ctor && made ? ` as ${printType(made)}` : ""}`
            : memberHead(member, {
                ...(made ? { returns: made } : {}),
                ...(ctor ? { constructorResult: true } : {}),
              })
        ).replace(/^(static|construct) /, "");
        const text = `${member.isStatic && !ctor ? "static " : ""}${on}.${head}`;
        const where =
          fromSource(owner) && member.definition?.kind === "source"
            ? `Declared in ${owner.name}, ${lineOfDef(member.definition)}.`
            : "";
        const detail = [deprecatedNote(member.deprecated), member.description, where]
          .filter(Boolean)
          .join("\n");
        return { text, ...(detail ? { detail } : {}), ...helpOf(owner) };
      }
      case "global": {
        const g = r.global as LangGlobal;
        const clsName = g.type ? classNameOf(g.type) : undefined;
        const cls = clsName ? classNamed(clsName) : null;
        const text = g.detail ?? typedName(g.name, g.type);
        const detail = g.description ?? cls?.description;
        return { text, ...(detail ? { detail } : {}), ...helpOf(cls) };
      }
    }
  }
  function helpOf(cls: LangClass | null | undefined): { help?: HoverDoc["help"] } {
    return cls?.help ? { help: cls.help } : {};
  }

  // ── Completion ───────────────────────────────────────────────────────────
  function completionMember(
    owner: LangClass,
    m: LangMember,
    via: Type,
  ): CodeEditorCompletionMember {
    // A fluent member gives back its receiver (arguments and all); a
    // constructor an instance; anything else its declared type, seen from
    // the receiver (./typing/ops.ts asSeenFrom).
    const viaClass = classNameOf(via);
    const seen = (t: Type | undefined) => t && asSeenFrom(t, via, owner.name, env);
    const type =
      m.fluent && m.kind === "method"
        ? via
        : m.kind === "constructor"
          ? viaClass
            ? classType(viaClass)
            : undefined
          : seen(inferMember(owner, m));
    const callType = m.fluent ? via : seen(m.callReturns);
    return {
      name: m.name,
      kind:
        m.kind === "event"
          ? "event"
          : m.kind === "getter" || m.kind === "constant"
            ? "property"
            : "method",
      // A constructor's row says what the call makes (`new() as Button`).
      detail: `${m.typed ?? m.display.replace(/^(static|construct) /, "")}${
        m.kind === "constructor" && viaClass ? ` as ${viaClass}` : ""
      }`,
      ...(m.description || owner.name
        ? { info: [m.description, owner.name].filter(Boolean).join("\n\n") }
        : {}),
      ...(type ? { type: typeKey(type) } : {}),
      ...(callType ? { callType: typeKey(callType) } : {}),
    };
  }
  /** A type's completion rows; its private members only for `own` rows
   *  (`this` inside its own class). */
  function typeRows(type: Type, own = false): CodeEditorCompletionType {
    // What `x[i]` gives: a List's element, a Map's value, else what the
    // class's own `[]` declares (a generated subscript), as step() reads it.
    const indexed = isStaticType(type) ? undefined : memberOf(type, "[]");
    const element = isStaticType(type)
      ? undefined
      : (subscriptElement(type, env) ??
        (indexed?.member.returns
          ? asSeenFrom(indexed.member.returns, type, indexed.owner.name, env)
          : undefined));
    const rows = membersOf(type)
      // Setters complete through their getter; events are handlers, not calls.
      .filter(
        ({ member }) =>
          member.kind !== "setter" &&
          member.kind !== "event" &&
          member.name !== "[]" &&
          member.name !== "[]=" &&
          /^[A-Za-z_]/.test(member.name) &&
          (own || !member.private),
      )
      .map(({ owner, member }) => completionMember(owner, member, type));
    return {
      name: own ? ownTypeKey(type) : typeKey(type),
      members: rows,
      ...(element ? { element: typeKey(element) } : {}),
    };
  }
  /** Completion rows per class, kept while the classes they come from are
   *  the same objects (and, for rows through the program's own classes, the
   *  program has not changed). */
  const rowCache = new Map<
    string,
    {
      lineage: readonly LangClass[];
      generation: number;
      added: string;
      rows: CodeEditorCompletionType;
    }
  >();
  /** What the provider adds to a program's classes in a lineage (a
   *  designer's controls and tray items), as a signature: a control dropped
   *  on a form changes no source, and its rows must still be built again. */
  function providerAdded(chain: readonly LangClass[]): string {
    let out = "";
    for (const c of chain)
      if (c.origin === "user")
        for (const m of provider.classMembers?.(c.name) ?? [])
          out += `${c.name}.${m.name}:${m.kind}:${m.returns ? key(m.returns) : ""};`;
    return out;
  }
  function cachedRows(type: Type): CodeEditorCompletionType {
    const chain = (receiverClasses(type) ?? []).flatMap((c) => lineage(c.name));
    const generation = chain.some(fromSource) ? userGeneration : -1;
    const added = providerAdded(chain);
    const hit = rowCache.get(key(type));
    if (
      hit &&
      hit.generation === generation &&
      hit.added === added &&
      hit.lineage.length === chain.length &&
      hit.lineage.every((c, i) => c === chain[i])
    )
      return hit.rows;
    const rows = typeRows(type);
    rowCache.set(key(type), { lineage: chain, generation, added, rows });
    return rows;
  }

  /** The completion key of a class's rows as its own code sees them. */
  const ownTypeKey = (type: Type) => `${typeKey(type)} (own)`;

  function completionScope(unitId: string): CodeEditorCompletionScope {
    const unit = unitNamed(unitId);
    const library = opts.library();
    const all = new Map<string, LangClass>();
    for (const [n, c] of library?.classes ?? []) all.set(n, c);
    for (const [n, c] of projectClasses()) all.set(n, c);
    for (const [n, c] of providerClasses()) all.set(n, c);
    for (const [n, c] of userClasses()) all.set(n, c);

    const types = new Map<string, CodeEditorCompletionType>();
    for (const name of all.keys())
      for (const type of [classType(name), classObject(name)])
        types.set(typeKey(type), cachedRows(type));

    const symbols: CodeEditorCompletionSymbol[] = [];
    // A class a module defines that the program does not import yet is
    // still offered: accepting it adds the import.
    const imported = unit ? programImports(unit.id) : new Set<string>();
    const unitScopes = unit ? analyze(unit.source) : null;
    for (const cls of all.values()) {
      if (cls.name.endsWith("_")) continue;
      const module = classModule(cls.name);
      // A scratch prompt runs in the existing program. It cannot add a
      // source-file import to that program by accepting a completion.
      if (unit?.scratch && module && !imported.has(cls.name)) continue;
      let importEdit: CodeEditorCompletionSymbol["additionalEdits"];
      if (module && unit && !unit.scratch && unitScopes && !imported.has(cls.name)) {
        const span = importInsertion(unit.source, unitScopes.tokens, module, cls.name);
        const from = positionOf(unitScopes, span.start);
        const to = positionOf(unitScopes, span.end);
        importEdit = [
          { line: from.line, col: from.col, endLine: to.line, endCol: to.col, text: span.text },
        ];
      }
      symbols.push({
        name: cls.name,
        kind: "class",
        detail:
          module && !unit?.scratch
            ? `${cls.library ?? cls.name} — import "${module}"`
            : (cls.library ?? (cls.origin === "user" ? "class" : cls.name)),
        ...(cls.description ? { info: cls.description } : {}),
        members: [],
        type: typeKey(classObject(cls.name)),
        ...(importEdit ? { additionalEdits: importEdit } : {}),
      });
    }
    for (const g of provider.globals?.(unitId) ?? []) {
      symbols.push({
        name: g.name,
        kind: g.kind === "class" ? "class" : "object",
        ...(g.detail ? { detail: g.detail } : g.type ? { detail: typeLabel(g.type) } : {}),
        ...(g.description ? { info: g.description } : {}),
        members: [],
        ...(g.type ? { type: typeKey(g.type) } : {}),
      });
    }
    if (unit) {
      const scopes = analyze(unit.source);
      const lineOf = (offset: number) => positionOf(scopes, offset).line;
      const receiver = provider.receiver?.(unitId);
      if (receiver)
        symbols.push({
          name: "this",
          kind: "object",
          detail: receiver,
          members: [],
          type: typeKey(classType(receiver)),
        });
      for (const cls of scopes.outline.classes) {
        const lines = { from: cls.startLine, to: cls.endLine };
        const self = classType(cls.name);
        // Inside its own class, `this` reaches its private members too.
        const hasPrivate = membersOf(self).some((x) => x.member.private);
        if (hasPrivate) types.set(ownTypeKey(self), typeRows(self, true));
        const selfKey = hasPrivate ? ownTypeKey(self) : typeKey(self);
        symbols.push({
          name: "this",
          kind: "object",
          detail: cls.name,
          members: [],
          type: selfKey,
          lines,
        });
        // Wren's implicit this: the class's own methods by bare name.
        for (const m of [
          ...(types.get(selfKey)?.members ?? []),
          ...(types.get(typeKey(classObject(cls.name)))?.members ?? []),
        ])
          if (/^[a-z_]/.test(m.name) && m.name !== "new")
            symbols.push({
              name: m.name,
              kind: "function",
              ...(m.detail ? { detail: m.detail } : {}),
              ...(m.info ? { info: m.info } : {}),
              members: [],
              ...(m.type ? { type: m.type } : {}),
              lines,
            });
        // A static member's `this` is the class.
        for (const m of cls.members)
          if (m.isStatic)
            symbols.push({
              name: "this",
              kind: "object",
              detail: `class ${cls.name}`,
              members: [],
              type: typeKey(classObject(cls.name)),
              lines: { from: m.startLine, to: m.endLine },
            });
        for (const f of scopes.fields.get(cls.name) ?? []) {
          const type = fieldType(cls, f);
          symbols.push({
            name: f.name,
            kind: "object",
            detail: typedName(f.name, type),
            members: [],
            ...(type ? { type: typeKey(type) } : {}),
            lines,
          });
        }
      }
      for (const l of scopes.locals) {
        const ctx = contextAt(unit, l.kind === "param" ? l.from : l.at.start);
        const type = localType(ctx, l);
        symbols.push({
          name: l.name,
          kind: "object",
          detail: type ? typedName(l.name, type) : l.kind === "param" ? "parameter" : "variable",
          members: [],
          ...(type ? { type: typeKey(type) } : {}),
          lines: { from: lineOf(l.kind === "module" ? 0 : l.at.start), to: lineOf(l.to) },
        });
      }
    }
    // Rows for every type a row or symbol leads to that no class name gave:
    // `List<Control>` after `controls`, `Control` after its `[]`.
    const pending: string[] = [];
    const need = (k: string | undefined) => {
      if (k && !types.has(k)) pending.push(k);
    };
    for (const sym of symbols) need(sym.type);
    for (const rows of types.values()) {
      need(rows.element);
      for (const m of rows.members) need(m.type);
    }
    while (pending.length) {
      const k = pending.pop();
      if (k === undefined) break;
      const type = knownTypes.get(k);
      if (types.has(k) || !type) continue;
      const rows = cachedRows(type);
      types.set(k, rows);
      need(rows.element);
      for (const m of rows.members) need(m.type);
    }
    return {
      symbols,
      types: [...types.values()],
      ...(unit ? { sourceDocument: unit.source } : {}),
    };
  }

  // ── Signature help ───────────────────────────────────────────────────────
  /** The way to call one member, as the popup shows it. */
  function signatureOf(owner: LangClass, m: LangMember, via: Type): SignatureInfo {
    const prefix = `${m.kind === "constructor" ? (classNameOf(via) ?? owner.name) : owner.name}.`;
    // In the notation, seen from the receiver (`List(of Num).add(item as
    // Num)`); a core primitive's names come from its page's heading, and an
    // unannotated override's result from what it overrides.
    // A constructor makes an instance of the class the call names, whether
    // or not the library typed its signature.
    const ctor = m.kind === "constructor";
    const made = ctor ? classType(classNameOf(via) ?? owner.name) : undefined;
    const returns = made ?? (m.typed ? undefined : inferMember(owner, m));
    const head = (
      m.typed
        ? `${m.typed}${made ? ` as ${printType(made)}` : ""}`
        : memberHead(m, {
            seen: (t) => asSeenFrom(t, via, owner.name, env),
            ...(returns ? { returns } : {}),
            ...(ctor ? { constructorResult: true } : {}),
          })
    ).replace(/^(static|construct) /, "");
    const label = `${prefix}${head}`;
    return {
      label,
      parameters: parameterSpans(label, prefix.length),
      ...(m.description ? { documentation: m.description } : {}),
    };
  }
  /** The token index of the last token that starts before `offset`. */
  function tokenBefore(tokens: readonly Token[], offset: number): number {
    let k = -1;
    for (let lo = 0, hi = tokens.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (checkedInvariant(tokens[mid], "required tokens[mid]").start < offset) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return k;
  }

  /** From token `k` back to the unmatched `(` it is an argument of: the
   *  parenthesis, which argument, and the map and list literals between it
   *  and `k` (innermost first) — `{` frames only when `maps` is set, since
   *  signature help stands down inside a brace. With `subscripts`, a `[`
   *  that indexes a value (`items[`, `a.b()[`) encloses `k` like a call's
   *  `(`; a `[` anywhere else opens a list literal. Null in a block's body,
   *  or when no call encloses `k` before `floor`. */
  function enclosingCall(
    tokens: readonly Token[],
    k: number,
    floor: number,
    maps: boolean,
    subscripts = false,
  ): { open: number; argument: number; frames: number[] } | null {
    let depth = 0;
    let commas = 0;
    const frames: number[] = [];
    for (; k >= 0 && checkedInvariant(tokens[k], "required tokens[k]").start >= floor; k--) {
      const tok = checkedInvariant(tokens[k], "required tokens[k]");
      if (tok.kind !== "punct") continue;
      const x = tok.text;
      if (x === ")" || x === "]" || x === "}") depth++;
      else if (x === "(" || x === "[" || x === "{") {
        if (depth > 0) {
          depth--;
          continue;
        }
        if (x === "(" || (x === "[" && subscripts && indexes(tokens, k))) break;
        // A brace after a value opens a block: its body is statements.
        if (x === "{" && (!maps || !MAP_OPENERS.has(tokens[k - 1]?.text ?? ""))) return null;
        // The commas so far were the literal's own.
        frames.push(k);
        commas = 0;
      } else if (x === "," && depth === 0) commas++;
    }
    if (k < 0 || checkedInvariant(tokens[k], "required tokens[k]").start < floor) return null;
    if (
      checkedInvariant(tokens[k], "required tokens[k]").text !== "(" &&
      !(subscripts && checkedInvariant(tokens[k], "required tokens[k]").text === "[")
    )
      return null;
    return { open: k, argument: commas, frames };
  }

  /** What the call whose `(` is `tokens[open]` calls: every overload of the
   *  member, nearest class first, and the type it is called on. */
  function calleeAt(
    unit: SourceUnit,
    tokens: readonly Token[],
    open: number,
  ): { via: Type; found: { owner: LangClass; member: LangMember }[] } | null {
    // A subscript (`items[`): the indexed value's `[]` overloads.
    if (tokens[open]?.text === "[") {
      const start = chainStart(tokens, open - 1);
      if (start >= open) return null;
      const via = inferTokens(
        contextAt(unit, checkedInvariant(tokens[start], "required tokens[start]").start),
        start,
        open,
      );
      const found = via ? overloadsOf(via, "[]") : [];
      if (!via || found.length === 0) return null;
      found.sort((a, b) => arityOf(a.member) - arityOf(b.member));
      return { via, found };
    }
    const name = itemAt(tokens, open - 1);
    if (name?.kind !== "ident" || NOT_CALLS.has(name.text) || name.text === "super") return null;
    let via: Type | null | undefined;
    let found: { owner: LangClass; member: LangMember }[] = [];
    const ctx = contextAt(unit, name.start);
    if (tokens[open - 2]?.text === ".") {
      const start = chainStart(tokens, open - 3);
      via = inferTokens(
        contextAt(unit, checkedInvariant(tokens[start], "required tokens[start]").start),
        start,
        open - 2,
      );
      if (via) found = overloadsOf(via, name.text);
    } else {
      const r = resolveHead(ctx, name.text);
      if (r?.kind === "member" && r.owner && r.member) {
        const self = receiverType(ctx);
        const onClass = r.member.isStatic || r.member.kind === "constructor";
        const selfName = self ? classNameOf(self) : undefined;
        via = selfName ? (onClass ? classObject(selfName) : classType(selfName)) : null;
        if (via) found = overloadsOf(via, name.text);
      }
    }
    if (!via || found.length === 0) return null;
    found.sort((a, b) => arityOf(a.member) - arityOf(b.member));
    return { via, found };
  }

  /** The overload the call's arguments match: the smallest arity at least
   *  the arguments written (those after the caret, and a trailing block,
   *  count too), or the largest. */
  function activeOverload(
    tokens: readonly Token[],
    open: number,
    argument: number,
    found: readonly { member: LangMember }[],
  ): number {
    const close = closerOf(tokens, open);
    let written = 0;
    if (close > open + 1) {
      written = 1;
      for (let j = open + 1, d = 0; j < close; j++) {
        const x = checkedInvariant(tokens[j], "required tokens[j]").text;
        if (x === "(" || x === "[" || x === "{") d++;
        else if (x === ")" || x === "]" || x === "}") d--;
        else if (x === "," && d === 0) written++;
      }
    }
    if (close >= 0 && trailingBlock(tokens, close)) written++;
    // An empty call matches the overload with no parameters.
    const need = written === 0 ? 0 : Math.max(written, argument + 1);
    const active = found.findIndex((f) => arityOf(f.member) >= need);
    return active < 0 ? found.length - 1 : active;
  }

  function signatureHelp(unitId: string, at: Position): SignatureHelp | null {
    const unit = unitNamed(unitId);
    if (!unit) return null;
    const scopes = analyze(unit.source);
    const tokens = scopes.tokens;
    const offset = offsetOf(scopes, at.line, at.col);
    const here = contextAt(unit, offset);
    // Never look past the member (or class, or file) the caret is in.
    const floor = here.member?.bodyStart ?? (here.cls ? here.cls.open + 1 : 0);
    // A string or comment the caret is inside is no place for help.
    const k = tokenBefore(tokens, offset);
    if (
      k >= 0 &&
      checkedInvariant(tokens[k], "required tokens[k]").kind === "string" &&
      checkedInvariant(tokens[k], "required tokens[k]").end > offset
    )
      return null;
    let call = enclosingCall(tokens, k, floor, false, true);
    let callee = call && calleeAt(unit, tokens, call.open);
    // A subscript whose `[]` is unknown (an untyped value, a class without
    // one) is an argument like any other: help for the call around it. A
    // list literal resets the argument count, so scanning on from before
    // its `[` counts the outer call's arguments.
    while (
      call &&
      !callee &&
      checkedInvariant(tokens[call.open], "required tokens[call.open]").text === "["
    ) {
      call = enclosingCall(tokens, call.open - 1, floor, false, true);
      callee = call && calleeAt(unit, tokens, call.open);
    }
    if (!call || !callee) return null;
    const { via, found } = callee;
    const active = activeOverload(tokens, call.open, call.argument, found);
    const arity = arityOf(checkedInvariant(found[active], "required found[active]").member);
    const pos = positionOf(
      scopes,
      checkedInvariant(tokens[call.open], "required tokens[call.open]").start,
    );
    return {
      line: pos.line,
      col: pos.col,
      signatures: found.map((f) => signatureOf(f.owner, f.member, via)),
      active,
      activeParameter: call.argument < arity ? call.argument : -1,
    };
  }

  // ── Argument completions ─────────────────────────────────────────────────
  /** The values an argument of a binding call takes, where the caret is:
   *  an enum's literals, a record's keys (and, inside a record, its
   *  fields' values), through list and map literals. Null anywhere else. */
  /** The names a type can be, where the caret starts or is typing one:
   *  after `as` in a declaration, after `of` in `(of`, after `or` in a type
   *  — type parameters in scope first, then records, the notation's own
   *  names, and classes. Null anywhere else. */
  function typeNameCompletions(
    unit: SourceUnit,
    scopes: UnitScopes,
    offset: number,
  ): ArgumentCompletions | null {
    const tokens = scopes.tokens;
    let k = tokenBefore(tokens, offset);
    let from = offset;
    const word = itemAt(tokens, k);
    if (word?.kind === "ident" && word.end === offset && !/^(as|of|or)$/.test(word.text)) {
      from = word.start;
      k--;
    }
    const prev = itemAt(tokens, k);
    if (prev?.kind !== "ident" || !/^(as|of|or)$/.test(prev.text)) return null;
    let first = k;
    while (
      first > 0 &&
      checkedInvariant(tokens[first - 1], "required tokens[first - 1]").line === prev.line
    )
      first--;
    if (tokens[first]?.text === "import") return null;
    if (prev.text === "of" && tokens[k - 1]?.text !== "(") return null;
    if (prev.text === "or") {
      let typed = false;
      for (let j = first; j < k; j++)
        if (checkedInvariant(tokens[j], "required tokens[j]").text === "as") typed = true;
      if (!typed) return null;
    }
    const options: ArgumentCompletions["options"][number][] = [];
    const seen = new Set<string>();
    const add = (label: string, detail: string) => {
      if (seen.has(label) || label.endsWith("_")) return;
      seen.add(label);
      options.push({ label, kind: "value", detail });
    };
    const c = scopes.outline.classes.find((x) => offset >= x.start && offset <= x.end);
    const m = c?.members.find((x) => offset >= x.start && offset <= x.end);
    for (const p of m?.typeParams ?? []) add(p.name, "type parameter");
    if (c && !m?.isStatic) for (const p of c.typeParams) add(p.name, "type parameter");
    for (const r of scopes.outline.records)
      if (offset >= r.start && offset <= r.end)
        for (const p of r.typeParams) add(p.name, "type parameter");
    for (const u of provider.units())
      for (const r of (u.id === unit.id ? scopes : analyze(u.source)).outline.records)
        add(r.name, "record");
    for (const name of Object.keys(BUILTIN_TYPES)) add(name, "type");
    for (const [name] of userClasses()) add(name, "class");
    for (const [name] of projectClasses()) add(name, "class");
    for (const [name] of providerClasses()) add(name, "class");
    for (const [name] of opts.library()?.classes ?? []) add(name, "class");
    const pos = positionOf(scopes, from);
    return { line: pos.line, col: pos.col, inString: false, exclusive: true, options };
  }

  function argumentCompletions(unitId: string, at: Position): ArgumentCompletions | null {
    const unit = unitNamed(unitId);
    if (!unit) return null;
    const scopes = analyze(unit.source);
    const tokens = scopes.tokens;
    const offset = offsetOf(scopes, at.line, at.col);
    const typed = typeNameCompletions(unit, scopes, offset);
    if (typed) return typed;
    const here = contextAt(unit, offset);
    const floor = here.member?.bodyStart ?? (here.cls ? here.cls.open + 1 : 0);
    let k = tokenBefore(tokens, offset);
    const tok = k >= 0 ? checkedInvariant(tokens[k], "required tokens[k]") : null;
    // Where the word being completed starts, and whether it is inside quotes.
    let from = offset;
    let inString = false;
    if (tok && tok.kind === "string" && openString(tok, offset)) {
      if (!/^"\w*$/.test(unit.source.slice(tok.start, offset))) return null;
      from = tok.start + 1;
      inString = true;
      k--;
    } else if (tok && tok.end >= offset && tok.kind !== "punct") {
      if (tok.kind !== "ident" || tok.end !== offset) return null;
      from = tok.start;
      k--;
    }
    // `c["…` on a record: its keys (T9).
    if (inString && tokens[k]?.text === "[" && k > 0) {
      const start = chainStart(tokens, k - 1);
      const via =
        start <= k - 1
          ? inferTokens(
              contextAt(unit, checkedInvariant(tokens[start], "required tokens[start]").start),
              start,
              k,
            )
          : undefined;
      const fields = via && recordFields(via);
      if (fields) {
        const pos = positionOf(scopes, from);
        return {
          line: pos.line,
          col: pos.col,
          inString: true,
          exclusive: true,
          options: Object.entries(fields).map(([name, field]) => ({
            label: name,
            kind: "key" as const,
            detail: field.optional
              ? `optional ${printType(nonNull(field.type) ?? field.type)}`
              : printType(field.type),
          })),
        };
      }
    }
    const call = enclosingCall(tokens, k, floor, true);
    if (!call) return null;
    const callee = calleeAt(unit, tokens, call.open);
    if (!callee) return null;
    const { found } = callee;
    const member = checkedInvariant(
      found[activeOverload(tokens, call.open, call.argument, found)],
      "required found[activeOverload(tokens, call.open, call.argument, found)]",
    ).member;
    const given = member.params?.[call.argument]?.type;
    if (!given) return null;
    // A program's record is held by name: its fields, for the options.
    const declared = filledRecords(given, 3);
    // Each literal between the call and the caret, outermost first.
    const steps: ArgumentStep[] = [];
    const frames = [...call.frames].reverse();
    for (let i = 0; i < frames.length; i++) {
      const openAt = checkedInvariant(frames[i], "required frames[i]");
      const until =
        i + 1 < frames.length ? checkedInvariant(frames[i + 1], "required frames[i + 1]") : k + 1;
      const step = stepIn(tokens, openAt, until);
      if (!step) return null;
      steps.push(step);
    }
    const lastFrame = frames.at(-1);
    if (steps.at(-1)?.kind === "key" && lastFrame === undefined)
      throw new Error("Record-key completion has no argument frame");
    const written =
      steps.at(-1)?.kind === "key" && lastFrame !== undefined ? keysWritten(tokens, lastFrame) : [];
    const options = argumentOptions(declared, steps, { inString, written });
    if (options.length === 0) return null;
    const pos = positionOf(scopes, from);
    const exclusive = inString || steps.at(-1)?.kind === "key";
    return { line: pos.line, col: pos.col, inString, exclusive, options };
  }

  // ── Declarations ─────────────────────────────────────────────────────────
  const declarations = new Map<LangClass, Declaration>();
  function declaration(className: string): Declaration | null {
    const cls = classNamed(className);
    if (!cls) return recordDeclaration(className);
    if (fromSource(cls)) return null;
    const cached = declarations.get(cls);
    if (cached) return cached;
    // Real annotated Wren (T7), printed as docs/wren/declarations/ is.
    const header = [`// ${cls.name} — ${cls.library ?? "library"}.`, ""];
    const body = classSource(cls);
    const lines: string[] = [...header, ...body.lines];
    const at = new Map([...body.at].map(([id, line]) => [id, header.length + line + 1]));
    lines.push("");
    const decl: Declaration = {
      className: cls.name,
      unit: declarationUnit(cls.name),
      source: lines.join("\n"),
      ...(cls.help ? { help: cls.help } : {}),
      lineOf(member, isStatic) {
        return (
          at.get(`${isStatic ? "static " : ""}${member}`) ??
          at.get(member) ??
          at.get(`static ${member}`) ??
          null
        );
      },
    };
    declarations.set(cls, decl);
    return decl;
  }

  /** A library record's declaration tab: `record Name { … }` (T9b). */
  const recordDeclarations = new Map<string, Declaration>();
  function recordDeclaration(name: string): Declaration | null {
    const rec = opts.library()?.records.get(name);
    if (rec?.kind !== "record") return null;
    const cached = recordDeclarations.get(name);
    if (cached) return cached;
    const header = [`// ${name} — a desktop library record.`, ""];
    const decl: Declaration = {
      className: name,
      unit: declarationUnit(name),
      source: [...header, ...recordSource(rec), ""].join("\n"),
      lineOf: () => null,
    };
    recordDeclarations.set(name, decl);
    return decl;
  }

  // ── The symbol index (./symbols.ts) ──────────────────────────────────────
  // What the program declares and every place it is used, resolved by the
  // same rules as the rest of this file.
  const index: SymbolIndex = createSymbolIndex({
    trace: (phase, details) => {
      langDebug(phase, details);
    },
    provider,
    library: opts.library,
    units: () => provider.units(),
    unitNamed,
    analyze,
    inQuery,
    classNamed,
    lineage,
    ownMembers,
    handlers: handlersOf,
    globals: globalsOf,
    userClasses: () => [...userClasses().values()],
    providerClasses: () => [...providerClasses().values()],
    resolveAt(unit, offset, parts) {
      return resolveChain(contextAt(unit, offset), parts);
    },
    enclosingClass(unit, offset) {
      return contextAt(unit, offset).cls?.name ?? null;
    },
    receiver: (unit) => provider.receiver?.(unit) ?? null,
  });

  /** In a generated declaration (`decl:Timer`): the class or member whose
   *  declaration line the position is on — Find All References and Rename
   *  from a declaration tab ask about what it declares. */
  function declaredSymbolAt(unit: string, at: Position): SymbolInfo | null {
    const className = declarationClass(unit);
    const decl = className ? declaration(className) : null;
    const cls = className ? classNamed(className) : null;
    if (!decl || !cls) return null;
    const lines = decl.source.split("\n");
    if ((lines[at.line - 1] ?? "").startsWith("class ")) return index.symbolFor(asClass(cls));
    const member = cls.members.find(
      (m) => decl.lineOf(m.name, m.isStatic || m.kind === "constructor") === at.line,
    );
    return member
      ? index.symbolFor({ kind: "member", name: member.name, owner: cls, member })
      : null;
  }

  // ── Diagnostics (./diagnostics.ts) ───────────────────────────────────────
  /** A class whose every ancestor the service knows. */
  function lineageKnown(className: string): boolean {
    const seen = new Set<string>();
    let name: string | null = className;
    while (name && !seen.has(name)) {
      seen.add(name);
      const cls = classNamed(name);
      if (!cls) return false;
      name = cls.superclass;
    }
    return classNamed("Object") !== null;
  }
  /** Names each class's descendants declare (for one strict query): a
   *  value typed as a Control may be a Button, and `this` in a base class
   *  may be a subclass that has what the base lacks. */
  let below: Map<string, Set<string>> | null = null;
  /** Every member by side, per strict query (null: an unknown ancestor). */
  const everyMember = new Map<string, readonly { owner: LangClass; member: LangMember }[] | null>();
  function definedBelow(className: string): ReadonlySet<string> {
    if (!below) {
      const found = new Map<string, Set<string>>();
      const all = new Map<string, LangClass>(opts.library()?.classes ?? []);
      for (const [n, c] of projectClasses()) all.set(n, c);
      for (const [n, c] of providerClasses()) all.set(n, c);
      for (const [n, c] of userClasses()) all.set(n, c);
      for (const cls of all.values()) {
        const names = ownMembers(cls).map((m) => m.name.replace(/=$/, ""));
        for (const ancestor of lineage(cls.name).slice(1)) {
          let set = found.get(ancestor.name);
          if (!set) found.set(ancestor.name, (set = new Set()));
          for (const n of names) set.add(n);
        }
      }
      below = found;
    }
    return below.get(className) ?? EMPTY_NAMES;
  }
  const diagnosticsHost = {
    provider,
    importableModules,
    classModule: (name: string) => inQuery(() => classModule(name)),
    programImports: (unit: string) => inQuery(() => programImports(unit)),
    definedBelow,
    unitNamed,
    analyze,
    occurrences: (unit: string) => index.occurrencesIn(unit),
    /** One query with its own caches of descendants' and members' names
     *  (every query is certain now; the name predates that). */
    strict<T>(fn: () => T): T {
      return inQuery(() => {
        below = null;
        everyMember.clear();
        try {
          return fn();
        } finally {
          below = null;
          everyMember.clear();
        }
      });
    },
    valueIn(unit: SourceUnit, from: number, to: number): Type | undefined {
      const t = analyze(unit.source).tokens;
      if (from < 0 || to > t.length || from >= to) return undefined;
      return inferTokens(
        contextAt(unit, checkedInvariant(t[from], "required t[from]").start),
        from,
        to,
      );
    },
    paramType(found: { owner: LangClass; member: LangMember }, via: Type, index: number) {
      const p = found.member.params?.[index]?.type;
      return p && asSeenFrom(p, via, found.owner.name, env);
    },
    assignable: (from: Type, to: Type) => assignable(from, to, env),
    typing: () => opts.typing?.() ?? "standard",
    recordFields: (type: Type) => recordFields(type),
    named: (name: string) => shallowRecord(name),
    valueBefore(unit: SourceUnit, end: number): Type | undefined {
      const t = analyze(unit.source).tokens;
      if (end < 0 || end >= t.length) return undefined;
      const start = chainStart(t, end);
      if (start > end) return undefined;
      return inferTokens(
        contextAt(unit, checkedInvariant(t[start], "required t[start]").start),
        start,
        end + 1,
      );
    },
    receiverAt: (unit: SourceUnit, offset: number) => receiverType(contextAt(unit, offset)),
    resolveAt: (unit: SourceUnit, offset: number, parts: readonly string[]) =>
      resolveChain(contextAt(unit, offset), parts),
    membersOf(type: Type) {
      const k = key(type);
      const cached = everyMember.get(k);
      if (cached) return cached;
      const found = allMembersOf(type);
      everyMember.set(k, found);
      return found;
    },
    handlers: (unit: string) => handlersOf(unit),
    typeNames(): readonly string[] {
      const names = new Set<string>(Object.keys(BUILTIN_TYPES));
      for (const [n] of opts.library()?.classes ?? []) names.add(n);
      for (const [n] of projectClasses()) names.add(n);
      for (const [n] of providerClasses()) names.add(n);
      for (const [n] of userClasses()) names.add(n);
      for (const unit of provider.units())
        for (const r of analyze(unit.source).outline.records) names.add(r.name);
      return [...names].filter((n) => !n.endsWith("_"));
    },
    ancestry(className: string): readonly string[] | null {
      return lineageKnown(className) ? lineage(className).map((c) => c.name) : null;
    },
    // An app's verbs take an args map (scripting/dictionary.ts), whatever
    // names the library shows for its fields: never counted.
    arityOf: (owner: LangClass, m: LangMember) => (owner.origin === "app" ? null : fixedArity(m)),
    paramNames,
  };
  /** Every member a receiver of ONE class answers, for the diagnostics
   *  (null: an unknown ancestor, or not one class — a union is never
   *  checked). */
  function allMembersOf(type: Type): { owner: LangClass; member: LangMember }[] | null {
    const name = classNameOf(type);
    const isStatic = isStaticType(type);
    if (!name || !lineageKnown(name)) return null;
    const out: { owner: LangClass; member: LangMember }[] = [];
    for (const cls of lineage(name))
      for (const m of ownMembers(cls))
        if ((m.isStatic || m.kind === "constructor") === isStatic)
          out.push({ owner: cls, member: m });
    // A class object is an instance of Class.
    if (isStatic) {
      if (!lineageKnown("Class")) return null;
      for (const cls of lineage("Class"))
        for (const m of cls.members) if (!m.isStatic) out.push({ owner: cls, member: m });
    }
    return out;
  }

  function diagnosticsOf(unit: string): readonly LangDiagnostic[] {
    if (declarationClass(unit) !== null) return [];
    const started = performance.now();
    const list = unitDiagnostics(diagnosticsHost, unit);
    langDebug("diagnostics", {
      unit,
      count: list.length,
      ms: Math.round((performance.now() - started) * 10) / 10,
    });
    return list;
  }

  // ── Semantic tokens (./semantic.ts) and inlay hints (./hints.ts) ─────────
  const semanticHost = {
    unitNamed,
    analyze,
    occurrences: (unit: string) => index.occurrencesIn(unit),
    symbolIn: (unit: string, k: string) => index.symbolIn(unit, k),
    classNamed: (name: string) => inQuery(() => classNamed(name)),
    ownMembers: (cls: LangClass) => inQuery(() => ownMembers(cls)),
  };
  const hintsHost = {
    ...diagnosticsHost,
    typeName: (type: Type) => typeName(nonNull(type) ?? type),
  };
  function timed<T extends readonly unknown[]>(what: string, unit: string, run: () => T): T {
    const started = performance.now();
    const list = run();
    langDebug(what, {
      unit,
      count: list.length,
      ms: Math.round((performance.now() - started) * 10) / 10,
    });
    return list;
  }

  // ── Code actions (./actions.ts) and symbols ──────────────────────────────
  const actionsHost = {
    valueIn: (unit: SourceUnit, from: number, to: number) =>
      diagnosticsHost.strict(() => diagnosticsHost.valueIn(unit, from, to)),
    declaredTypeAt: (unit: SourceUnit, offset: number) =>
      diagnosticsHost.strict(() => {
        const tokens = analyze(unit.source).tokens;
        const t = itemAt(tokens, tokenIndexFrom(tokens, offset));
        return t ? diagnosticsHost.resolveAt(unit, t.start, [t.text])?.type : undefined;
      }),
    provider,
    classModule: (name: string) => inQuery(() => classModule(name)),
    unitNamed,
    analyze,
    diagnostics: diagnosticsOf,
    handlers: (unit: string) => inQuery(() => handlersOf(unit)),
  };

  /** What one unit declares, for Go to Symbol. */
  function symbolsOf(unit: SourceUnit): WorkspaceSymbol[] {
    const scopes = analyze(unit.source);
    const out: WorkspaceSymbol[] = [];
    const at = (offset: number): Definition => {
      const pos = positionOf(scopes, offset);
      return { kind: "source", unit: unit.id, line: pos.line, col: pos.col };
    };
    for (const cls of scopes.outline.classes) {
      out.push({
        name: cls.name,
        kind: provider.classRole?.(cls.name) ?? "class",
        definition: at(cls.nameStart),
        unit: unit.id,
      });
      const seen = new Set<string>();
      for (const m of cls.members) {
        const name = m.name.replace(/=$/, "");
        if (!/^[A-Za-z_]/.test(name)) continue;
        const kind =
          m.kind === "constructor"
            ? "constructor"
            : m.kind === "getter" || m.kind === "setter" || m.name.endsWith("=") || !m.parens
              ? "property"
              : "method";
        const id = `${kind}:${m.isStatic ? "s" : "i"}:${name}:${String(kind === "property" ? "" : m.params.length)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        let nameAt = m.start;
        for (let k = tokenIndexFrom(scopes.tokens, m.start); k < scopes.tokens.length; k++)
          if (checkedInvariant(scopes.tokens[k], "required scopes.tokens[k]").text === name) {
            nameAt = checkedInvariant(scopes.tokens[k], "required scopes.tokens[k]").start;
            break;
          }
        out.push({ name, kind, container: cls.name, definition: at(nameAt), unit: unit.id });
      }
      for (const f of scopes.fields.get(cls.name) ?? [])
        out.push({
          name: f.name,
          kind: "field",
          container: cls.name,
          definition: at(f.at.start),
          unit: unit.id,
        });
      for (const m of provider.classMembers?.(cls.name) ?? [])
        if (m.definition?.kind === "provider")
          out.push({
            name: m.name,
            kind: "control",
            container: cls.name,
            definition: m.definition,
            unit: unit.id,
          });
    }
    for (const l of scopes.locals)
      if (l.kind === "module")
        out.push({ name: l.name, kind: "variable", definition: at(l.at.start), unit: unit.id });
    return out;
  }

  return {
    codeActions(unit, range) {
      const started = performance.now();
      const list = declarationClass(unit) !== null ? [] : codeActionsAt(actionsHost, unit, range);
      langDebug("codeActions", {
        unit,
        range,
        titles: list.map((a) => (a.disabled ? `(${a.title}: ${a.disabled})` : a.title)),
        ms: Math.round((performance.now() - started) * 10) / 10,
      });
      return list;
    },
    fixableLines: (unit, diagnostics) =>
      declarationClass(unit) !== null ? [] : fixableLines(actionsHost, unit, diagnostics),
    workspaceSymbols: () => provider.units().flatMap((u) => symbolsOf(u)),
    documentSymbols(unit) {
      const u = declarationClass(unit) === null ? unitNamed(unit) : null;
      return u ? symbolsOf(u) : [];
    },
    diagnostics: diagnosticsOf,
    semanticTokens: (unit) =>
      declarationClass(unit) !== null
        ? []
        : timed("semanticTokens", unit, () => inQuery(() => semanticTokens(semanticHost, unit))),
    inlayHints: (unit, options) =>
      declarationClass(unit) !== null
        ? []
        : timed("inlayHints", unit, () => inlayHints(hintsHost, unit, options)),
    problems() {
      const out = new Map<string, readonly LangDiagnostic[]>();
      for (const unit of provider.units())
        if ((!unit.scratch || unit.formula) && !unit.imported)
          out.set(unit.id, diagnosticsOf(unit.id));
      return out;
    },
    resolve: (unit, expression, at) => inQuery(() => resolve(unit, expression, at)),
    hover(unit, expression, at) {
      const doc = inQuery(() => {
        const r = resolve(unit, expression, at);
        return r ? hoverOf(r) : null;
      });
      langDebug("hover", { unit, expression, doc });
      return doc;
    },
    definition(unit, expression, at) {
      const r = inQuery(() => resolve(unit, expression, at));
      langDebug("definition", { unit, expression, definition: r?.definition ?? null });
      return r?.definition ?? null;
    },
    expressionType(unitId) {
      const unit = unitNamed(unitId);
      if (!unit) return null;
      const type = inQuery(() => {
        const scopes = analyze(unit.source);
        const tokens = scopes.tokens;
        let to = tokens.length;
        while (
          to > 0 &&
          (checkedInvariant(tokens[to - 1], "required tokens[to - 1]").text === "" ||
            checkedInvariant(tokens[to - 1], "required tokens[to - 1]").text === "\n")
        )
          to--;
        if (to === 0) return null;
        const ctx = contextAt(unit, 0);
        return inferTokens(ctx, 0, to) ?? null;
      });
      langDebug("expressionType", { unit: unitId, type });
      return type;
    },
    setterTakes: (className, name, type) =>
      inQuery(() => {
        const takes = overloadsOf({ kind: "class", name: className }, name).find(
          (o) => arityOf(o.member) === 1,
        )?.member.params?.[0]?.type;
        return takes !== undefined && assignable(type, takes, env);
      }),
    completionScope(unit) {
      const started = performance.now();
      const scope = inQuery(() => completionScope(unit));
      langDebug("completionScope", {
        unit,
        ms: Math.round(performance.now() - started),
        symbols: scope.symbols.length,
        types: scope.types?.length ?? 0,
      });
      return scope;
    },
    declaration: (className) => inQuery(() => declaration(className)),
    classNamed: (name) => inQuery(() => classNamed(name)),
    symbolAt: (unit, at) =>
      declarationClass(unit) !== null
        ? inQuery(() => declaredSymbolAt(unit, at))
        : index.symbolAt(unit, at),
    references(unit, at) {
      const started = performance.now();
      let result: ReferencesResult | null;
      if (declarationClass(unit) !== null) {
        const symbol = inQuery(() => declaredSymbolAt(unit, at));
        result = symbol ? index.referencesOf(symbol) : null;
      } else result = index.references(unit, at);
      langDebug("references", {
        unit,
        at,
        symbol: result?.symbol.key ?? null,
        count: result?.references.length ?? 0,
        ms: Math.round(performance.now() - started),
      });
      return result;
    },
    prepareRename(unit, at) {
      if (declarationClass(unit) === null) return index.prepareRename(unit, at);
      const symbol = inQuery(() => declaredSymbolAt(unit, at));
      if (!symbol) return { error: "Put the caret on a member's line to rename it." };
      return symbol.fixed ? { error: symbol.fixed } : { symbol };
    },
    argumentCompletions(unit, at) {
      const started = performance.now();
      const found = inQuery(() => argumentCompletions(unit, at));
      langDebug("argumentCompletions", {
        unit,
        at,
        options: found?.options.map((o) => o.label) ?? null,
        ms: +(performance.now() - started).toFixed(2),
      });
      return found;
    },
    signatureHelp(unit, at) {
      const help = inQuery(() => signatureHelp(unit, at));
      langDebug("signatureHelp", {
        unit,
        at,
        signatures: help?.signatures.map((x) => x.label) ?? null,
        active: help?.active ?? null,
        parameter: help?.activeParameter ?? null,
      });
      return help;
    },
    documentHighlights(unit, at) {
      const started = performance.now();
      const marks = index.highlights(unit, at);
      langDebug("documentHighlights", {
        unit,
        at,
        count: marks.length,
        ms: Math.round((performance.now() - started) * 10) / 10,
      });
      return marks;
    },
    referencesOf: (symbol) => index.referencesOf(symbol),
    renameSymbol: (symbol, name) => index.renameSymbol(symbol, name),
    indexStats: index.stats,
    rename(unit, at, name) {
      const declared =
        declarationClass(unit) !== null ? inQuery(() => declaredSymbolAt(unit, at)) : null;
      const plan = declared
        ? index.renameSymbol(declared, name)
        : declarationClass(unit) !== null
          ? ({ ok: false, error: "Put the caret on a member's line to rename it." } as const)
          : index.rename(unit, at, name);
      langDebug("rename", {
        unit,
        at,
        name,
        ok: plan.ok,
        ...(plan.ok
          ? { symbol: plan.symbol.key, units: plan.units.map((u) => [u.unit, u.edits.length]) }
          : { error: plan.error }),
      });
      return plan;
    },
  };
}
