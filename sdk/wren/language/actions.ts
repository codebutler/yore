import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Code actions for one Wren unit — pure, headless, bun-tested
// (actions.test.ts). Quick fixes for the diagnostics (./diagnostics.ts) and
// refactorings that need none: Extract Method, Generate Event Handler, Add
// Import. Each action is a closed value (types.ts CodeAction): edits the app
// applies as one named History step, a rename it runs through its rename
// path, or a command only it can carry out. Nothing here touches an editor.
//
// Fixes by rule:
//   unknown-member / unknown-name /
//   unknown-type                    Change to <suggestion>
//   missing-import                  Change to <module or name>
//   wrong-arity                     Remove the parentheses (a property called
//                                   as a method); Call name(…) (a method read
//                                   as a property); Add missing arguments
//   unused-variable                 Remove it (a pure value), or keep its
//                                   value as a statement
//   hidden-member                   Rename… (the Rename prompt)
//   missing-handler                 Write <method>(e as <event's class>)
//   handler-mismatch                Change to <event's class>
//
// `localStorage["yore.wren.langDebug"]="1"` traces each request (`[wren-lang]
// codeActions`).

import { printType } from "../typing/print.ts";
import { widenLiterals } from "../typing/ops.ts";
import type { Type } from "../typing/model.ts";
import { importedNames, importInsertion } from "./imports.ts";
import { ensureImports, typeClassNames } from "./type-imports.ts";
import { ensureMember, handlerParams } from "../members.ts";
import { findClass, tokenize, type Token } from "../outline.ts";
import { offsetOf, type LocalName, type UnitScopes } from "./scopes.ts";
import { interpolations } from "./symbols.ts";
import { WREN_KEYWORDS } from "../../std/wren-literal.ts";
import type {
  CodeAction,
  LangDiagnostic,
  LangHandler,
  LanguageProvider,
  Position,
  Range,
  SourceUnit,
  TextEdit,
  UnitEdit,
} from "./types.ts";

/** What the actions need from the language service. */
export interface ActionsHost {
  readonly provider: LanguageProvider;
  /** The module a class must be imported from, or null (always in scope). */
  classModule(name: string): string | null;
  unitNamed(id: string): SourceUnit | null;
  analyze(source: string): UnitScopes;
  diagnostics(unit: string): readonly LangDiagnostic[];
  handlers(unit: string): readonly LangHandler[];
  /** The certain type of the name declared by the token at an offset (a
   *  `var`, a loop variable, a parameter typed by what it overrides), or
   *  undefined. */
  declaredTypeAt(unit: SourceUnit, offset: number): Type | undefined;
  /** The certain type of the expression that is exactly tokens [from, to). */
  valueIn(unit: SourceUnit, from: number, to: number): Type | undefined;
}

// ── Edits ─────────────────────────────────────────────────────────────────

interface Span {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function lineStarts(source: string): number[] {
  const out = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

function positionIn(starts: readonly number[], offset: number): Position {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (checkedInvariant(starts[mid], "required starts[mid]") <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: offset - checkedInvariant(starts[lo], "required starts[lo]") + 1 };
}

/** One unit's replacements (offsets of its current text) as a UnitEdit. */
export function unitEdit(unit: SourceUnit, spans: readonly Span[]): UnitEdit {
  const starts = lineStarts(unit.source);
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const edits: TextEdit[] = sorted.map((s) => {
    const from = positionIn(starts, s.start);
    const to = positionIn(starts, s.end);
    return {
      start: s.start,
      end: s.end,
      line: from.line,
      col: from.col,
      ...(to.line !== from.line ? { endLine: to.line } : {}),
      endCol: to.col,
      text: s.text,
    };
  });
  let after = unit.source;
  for (const s of [...sorted].reverse())
    after = after.slice(0, s.start) + s.text + after.slice(s.end);
  return { unit: unit.id, label: unit.label ?? unit.id, edits, before: unit.source, after };
}

function editAction(
  unit: SourceUnit,
  title: string,
  label: string,
  spans: readonly Span[],
  extra: Partial<CodeAction> = {},
): CodeAction {
  return { title, kind: "quickfix", edit: { label, units: [unitEdit(unit, spans)] }, ...extra };
}

/** The span of the whole lines [start, end) sits on, when nothing else is
 *  on them — so removing the statement removes its lines. */
function wholeLines(source: string, start: number, end: number): { start: number; end: number } {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const eol = source.indexOf("\n", end);
  const lineEnd = eol < 0 ? source.length : eol;
  if (source.slice(lineStart, start).trim() || source.slice(end, lineEnd).trim())
    return { start, end };
  return { start: lineStart, end: eol < 0 ? source.length : eol + 1 };
}

// ── Quick fixes ───────────────────────────────────────────────────────────

/** The command an app runs to wire an object's event to a new method and
 *  write the method (Generate Event Handler): args `unit`, `object`,
 *  `event`. Only the app can edit its wiring. */
export const NEW_HANDLER_COMMAND = "language.newHandler";

function quickFixes(host: ActionsHost, unit: SourceUnit, d: LangDiagnostic): CodeAction[] {
  const name = unit.source.slice(d.start, d.end);
  const out: CodeAction[] = [];
  const fix = (title: string, label: string, spans: readonly Span[], preferred = false) =>
    out.push(editAction(unit, title, label, spans, { diagnostic: d, preferred }));
  switch (d.code) {
    case "unknown-member":
    case "unknown-key":
    case "unknown-name":
    case "unknown-type":
    case "missing-import": {
      const list = d.suggestions ?? [];
      for (const s of list)
        fix(
          `Change to ${s.text}`,
          `Change ${name} to ${s.text}`,
          [{ ...d, text: s.text }],
          list.length === 1,
        );
      break;
    }
    case "wrong-arity": {
      const r = d.repair;
      if (r?.kind === "strip-parens")
        fix(
          "Remove the parentheses",
          `Remove () after ${name}`,
          [{ start: r.start, end: r.end, text: "" }],
          true,
        );
      else if (r?.kind === "add-parens") {
        const call = `(${r.params.join(", ")})`;
        fix(
          `Call it: ${name}${call}`,
          `Call ${name}${call}`,
          [{ start: r.at, end: r.at, text: call }],
          true,
        );
      } else if (r?.kind === "add-args")
        r.overloads.forEach((params, i) => {
          const missing = params.slice(r.written);
          const text = (r.written > 0 ? ", " : "") + missing.join(", ");
          const what = `argument${missing.length === 1 ? "" : "s"} ${missing.join(", ")}`;
          fix(
            `Add missing ${what}`,
            `Add ${what} to ${name}`,
            [{ start: r.at, end: r.at, text }],
            i === 0,
          );
        });
      break;
    }
    case "unused-variable": {
      const r = d.repair;
      if (r?.kind !== "unused") break;
      if (r.pure) {
        const span = wholeLines(unit.source, r.start, r.end);
        fix(`Remove unused variable ${name}`, `Remove ${name}`, [{ ...span, text: "" }], true);
      } else if (r.value && !unit.source.startsWith("{", r.value.start))
        // Its value may do something (a call): it stays, as a statement.
        fix(`Remove ${name}, keep its value`, `Remove ${name}`, [
          { start: r.start, end: r.value.start, text: "" },
        ]);
      break;
    }
    case "hidden-member":
      out.push({
        title: `Rename ${name}…`,
        kind: "quickfix",
        diagnostic: d,
        preferred: true,
        rename: { unit: unit.id, at: { line: d.line, col: d.col } },
      });
      break;
    case "not-imported": {
      const r = d.repair;
      if (r?.kind !== "import") break;
      const title = `Add import "${r.module}" for ${name}`;
      const span = importInsertion(unit.source, tokenize(unit.source), r.module, name);
      fix(title, title, [span], true);
      break;
    }
    case "missing-handler": {
      const r = d.repair;
      const className = host.provider.handlerClass?.(unit.id) ?? null;
      if (r?.kind !== "handler-stub" || !className) break;
      const params = handlerParams(r.sample, r.extra);
      const withImports = ensureImports(unit.source, r.sample ? typeClassNames(r.sample) : []);
      const edit = ensureMember(withImports, className, "method", r.method, params);
      if (edit.source === unit.source) break;
      out.push(
        editAction(
          unit,
          `Write ${r.method}(${params.join(", ")})`,
          `Add ${r.method}`,
          [diffSpan(unit.source, edit.source)],
          { diagnostic: d, preferred: true, reveal: { unit: unit.id, at: edit.caret } },
        ),
      );
      break;
    }
    case "possibly-null":
    case "type-mismatch":
    case "not-callable":
    case "untyped":
    case "missing-key": {
      const r = d.repair;
      if (r?.kind !== "edits") break;
      r.fixes.forEach((f, i) => fix(f.title, f.title, f.spans, i === 0));
      break;
    }
    case "handler-mismatch": {
      const list = d.suggestions ?? [];
      for (const s of list)
        fix(`Change to ${s.text}`, `Change ${name} to ${s.text}`, [{ ...d, text: s.text }], true);
      break;
    }
  }
  return out;
}

// ── Refactorings ─────────────────────────────────────────────────────────

/** The index of the token at an offset (or just before it: the caret
 *  after a name), or -1. */
function tokenAt(tokens: readonly Token[], offset: number): number {
  for (let k = 0; k < tokens.length; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.start > offset) break;
    if (offset <= t.end) return k;
  }
  return -1;
}

/** Add Import: a class a module defines (`Random`, `Files`), named where no
 *  import brings it in. */
function addImport(
  host: ActionsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  at: number,
): CodeAction[] {
  const tokens = scopes.tokens;
  const k = tokenAt(tokens, at);
  const t = itemAt(tokens, k);
  if (!t || t.kind !== "ident" || !/^[A-Z]/.test(t.text) || tokens[k - 1]?.text === ".") return [];
  // Already imported (or declared here: `class Random`).
  if (importedNames(tokens).has(t.text)) return [];
  if (scopes.outline.classes.some((c) => c.name === t.text)) return [];
  if (scopes.locals.some((l) => l.kind === "module" && l.name === t.text)) return [];
  const module = host.classModule(t.text);
  if (!module) return [];
  const title = `Add import "${module}" for ${t.text}`;
  return [
    {
      title,
      kind: "refactor",
      preferred: true,
      edit: {
        label: title,
        units: [unitEdit(unit, [importInsertion(unit.source, tokens, module, t.text)])],
      },
    },
  ];
}

/** Add annotation: on a variable or parameter with none, whose type the
 *  service is sure of, write it (` as Contact`). An untyped name offers
 *  nothing: there is nothing certain to write (T8's untyped rule will). */
function addAnnotation(
  host: ActionsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  at: number,
): CodeAction[] {
  const local = scopes.locals.find((l) => at >= l.at.start && at <= l.at.end);
  if (!local || local.annotation) return [];
  const type = host.declaredTypeAt(unit, local.at.start);
  if (!type || (type.kind === "class" && type.static)) return [];
  const written = printType(type);
  const title = `Add annotation: as ${written}`;
  return [
    {
      title,
      kind: "refactor",
      edit: {
        label: title,
        units: [
          unitEdit(unit, [{ start: local.at.end, end: local.at.end, text: ` as ${written}` }]),
        ],
      },
    },
  ];
}

/** Convert map to record (T9, § 3.5): a `var` whose value is a map literal
 *  with string keys becomes a record declaration — each key with its
 *  value's certain type (literals widened: `"Ada"` is a String; unknown is
 *  Any) — and the var is annotated with it. The record goes above the
 *  statement, or above the class the statement is in (a record is a
 *  module's). Named after the var (`contact` → `Contact`); not offered when
 *  that name is taken. */
function convertMapToRecord(
  host: ActionsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  at: number,
): CodeAction[] {
  const tokens = scopes.tokens;
  const local = scopes.locals.find(
    (l) =>
      !l.annotation &&
      l.init &&
      at >= l.at.start &&
      at <= (tokens[l.init[1] - 1]?.end ?? l.at.end) &&
      tokens[l.init[0]]?.text === "{",
  );
  if (!local?.init) return [];
  const [from, to] = local.init;
  const entries: [number, number][] = [];
  let start = from + 1;
  for (let k = from + 1, depth = 0; k < to - 1; k++) {
    const x = checkedInvariant(tokens[k], "required tokens[k]").text;
    if (x === "(" || x === "[" || x === "{") depth++;
    else if (x === ")" || x === "]" || x === "}") depth--;
    else if (x === "," && depth === 0) {
      entries.push([start, k]);
      start = k + 1;
    }
  }
  if (start < to - 1) entries.push([start, to - 1]);
  if (!entries.length || tokens[to - 1]?.text !== "}") return [];
  const fields: string[] = [];
  for (const [a, b] of entries) {
    const key = itemAt(tokens, a);
    if (key?.kind !== "string" || tokens[a + 1]?.text !== ":" || key.text.includes("%(")) return [];
    const name = key.text.slice(1, -1);
    if (!/^[a-z_]\w*$/i.test(name)) return [];
    const value = a + 2 < b ? host.valueIn(unit, a + 2, b) : undefined;
    fields.push(`${name} as ${value ? printType(widenLiterals(value)) : "Any"}`);
  }
  const recordName = local.name.charAt(0).toUpperCase() + local.name.slice(1);
  const taken =
    scopes.outline.classes.some((c) => c.name === recordName) ||
    scopes.outline.records.some((r) => r.name === recordName) ||
    host.classModule(recordName) !== null;
  if (taken || !/^[A-Z]\w*$/.test(recordName)) return [];
  const cls = scopes.outline.classes.find(
    (c) => local.at.start >= c.start && local.at.start <= c.end,
  );
  const anchor = cls ? cls.start : local.at.start;
  const lineStart = unit.source.lastIndexOf("\n", anchor - 1) + 1;
  const title = `Convert map to record ${recordName}`;
  return [
    {
      title,
      kind: "refactor",
      edit: {
        label: title,
        units: [
          unitEdit(unit, [
            {
              start: lineStart,
              end: lineStart,
              text: `record ${recordName} { ${fields.join(", ")} }\n`,
            },
            { start: local.at.end, end: local.at.end, text: ` as ${recordName}` },
          ]),
        ],
      },
    },
  ];
}

/** Generate Event Handler: on an object the runtime raises events on (a
 *  control's name), or on the class that handles the unit's own events,
 *  each event with no method written yet. An event nothing is wired to is
 *  the app's to wire (NEW_HANDLER_COMMAND: it writes the method and the
 *  wiring); one wired to a method not written yet gets the method. */
function generateHandlers(
  host: ActionsHost,
  unit: SourceUnit,
  scopes: UnitScopes,
  at: number,
): CodeAction[] {
  const tokens = scopes.tokens;
  const k = tokenAt(tokens, at);
  const t = itemAt(tokens, k);
  if (!t || t.kind !== "ident") return [];
  const around = scopes.outline.classes.find((c) => at >= c.open && at <= (c.close ?? c.end));
  const className = host.provider.handlerClass?.(unit.id) ?? around?.name ?? null;
  if (!className) return [];
  const cls = findClass(scopes.outline, className);
  if (!cls) return [];
  const dotted = tokens[k - 1]?.text === ".";
  // `this.names` is the object as surely as `names` is.
  const ownObject = !dotted || tokens[k - 2]?.text === "this";
  const slots = host
    .handlers(unit.id)
    .filter((h) =>
      h.own
        ? t.start === cls.nameStart
        : ownObject && h.object === t.text && t.start !== cls.nameStart,
    );
  const declared = new Set(cls.members.map((m) => m.name));
  const out: CodeAction[] = [];
  for (const h of slots) {
    if (h.method === null) {
      out.push({
        title: `${h.event}…`,
        kind: "refactor",
        group: "Generate Event Handler",
        command: {
          id: NEW_HANDLER_COMMAND,
          args: { unit: unit.id, object: h.object, event: h.event },
        },
      });
      continue;
    }
    if (declared.has(h.method)) continue;
    const params = handlerParams(h.sample, h.extra);
    const withImports = ensureImports(unit.source, h.sample ? typeClassNames(h.sample) : []);
    const edit = ensureMember(withImports, className, "method", h.method, params);
    if (edit.source === unit.source) continue;
    const span = diffSpan(unit.source, edit.source);
    out.push({
      title: `${h.event}: ${h.method}(${params.join(", ")})`,
      kind: "refactor",
      group: "Generate Event Handler",
      edit: { label: `Add ${h.method}`, units: [unitEdit(unit, [span])] },
      reveal: { unit: unit.id, at: edit.caret },
    });
  }
  return out;
}

/** The one replacement that turns `a` into `b`. */
function diffSpan(a: string, b: string): Span {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return { start: p, end: a.length - q, text: b.slice(p, b.length - q) };
}

// ── Extract Method ────────────────────────────────────────────────────────

const STOP_WORDS = new Set([
  "return",
  "super",
  "class",
  "construct",
  "static",
  "import",
  "foreign",
]);
const EXPRESSION_STARTS = new Set(["var", "if", "while", "for", "return", "break", "continue"]);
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

function brokeBetween(source: string, a: Token | undefined, b: Token | undefined): boolean {
  if (!a || !b) return true;
  return source.slice(a.end, b.start).includes("\n");
}

/** The whitespace before `offset` on its line, when only whitespace is. */
function indentAt(source: string, offset: number): string {
  const lineStart = source.lastIndexOf("\n", offset - 1) + 1;
  const lead = source.slice(lineStart, offset);
  return /^[ \t]*$/.test(lead) ? lead : (/^[ \t]*/.exec(source.slice(lineStart))?.[0] ?? "");
}

function extractMethod(unit: SourceUnit, scopes: UnitScopes, range: Range): CodeAction | null {
  const source = unit.source;
  let from = offsetOf(scopes, range.from.line, range.from.col);
  let to = offsetOf(scopes, range.to.line, range.to.col);
  if (from === to) return null;
  const tokens = scopes.tokens;
  // Whole tokens only: a selection that starts or ends inside one grows.
  let i0 = tokens.findIndex((t) => t.end > from);
  let i1 = -1;
  for (let k = tokens.length - 1; k >= 0; k--)
    if (checkedInvariant(tokens[k], "required tokens[k]").start < to) {
      i1 = k;
      break;
    }
  if (i0 < 0 || i1 < i0) return null;
  from = checkedInvariant(tokens[i0], "required tokens[i0]").start;
  to = checkedInvariant(tokens[i1], "required tokens[i1]").end;
  const title = "Extract Method";
  const refuse = (why: string): CodeAction => ({ title, kind: "refactor", disabled: why });

  const cls = scopes.outline.classes.find((c) => from >= c.open && from <= (c.close ?? c.end));
  const member = cls?.members.find((m) => from >= m.start && from <= m.end) ?? null;
  if (
    cls &&
    (!member ||
      member.bodyStart === null ||
      from < member.bodyStart ||
      to > (member.bodyEnd ?? member.end))
  )
    return refuse("Select code inside a method.");
  if (!cls && scopes.outline.classes.some((c) => to >= c.open && from <= (c.close ?? c.end)))
    return refuse("Select code inside a method, or outside every class.");

  // Balanced brackets.
  let depth = 0;
  for (let k = i0; k <= i1; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind !== "punct") continue;
    if (t.text === "(" || t.text === "[" || t.text === "{") depth++;
    else if (t.text === ")" || t.text === "]" || t.text === "}") {
      if (--depth < 0) return refuse("Select whole statements or one expression.");
    }
  }
  if (depth !== 0) return refuse("Select whole statements or one expression.");

  const before = itemAt(tokens, i0 - 1);
  const after = itemAt(tokens, i1 + 1);
  const startsStatement =
    (brokeBetween(source, before, tokens[i0]) &&
      !(before?.kind === "punct" && CONTINUES.has(before.text))) ||
    before?.text === "{";
  const endsStatement =
    (brokeBetween(source, tokens[i1], after) &&
      !(
        checkedInvariant(tokens[i1], "required tokens[i1]").kind === "punct" &&
        CONTINUES.has(checkedInvariant(tokens[i1], "required tokens[i1]").text)
      )) ||
    after?.text === "}";
  const statements = startsStatement && endsStatement;

  let loops = 0;
  for (let k = i0; k <= i1; k++) {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind !== "ident") continue;
    if (t.text === "for" || t.text === "while") loops++;
    if (STOP_WORDS.has(t.text) && !(t.text === "super" && tokens[k + 1]?.text === "."))
      return refuse(`It holds ${t.text === "return" ? "a return" : `"${t.text}"`}.`);
    if ((t.text === "break" || t.text === "continue") && loops === 0)
      return refuse(`Its ${t.text} leaves a loop outside it.`);
  }
  if (!statements) {
    // One expression.
    const first = checkedInvariant(tokens[i0], "required tokens[i0]");
    const last = checkedInvariant(tokens[i1], "required tokens[i1]");
    if (
      checkedInvariant(tokens[i0], "required tokens[i0]").line !==
      checkedInvariant(tokens[i1], "required tokens[i1]").line
    )
      return refuse("Select whole statements or one expression.");
    if (first.kind === "ident" && EXPRESSION_STARTS.has(first.text))
      return refuse("Select whole statements or one expression.");
    if (before?.text === "." || (first.kind === "punct" && CONTINUES.has(first.text)))
      return refuse("Select whole statements or one expression.");
    if (last.kind === "punct" && CONTINUES.has(last.text))
      return refuse("Select one whole expression.");
    if (
      after &&
      ((after.text === "=" && i0 === i1) ||
        (after.text === "(" && i0 === i1 && first.kind === "ident"))
    )
      return refuse("Select one whole expression.");
    for (let k = i0, d = 0; k <= i1; k++) {
      const x = checkedInvariant(tokens[k], "required tokens[k]");
      if (x.text === "(" || x.text === "[" || x.text === "{") d++;
      else if (x.text === ")" || x.text === "]" || x.text === "}") d--;
      else if (x.text === "=" && d === 0) return refuse("It assigns: select one expression.");
    }
    // A function goes before the statement the expression is in, which
    // must be one a declaration can go before (not `} else …`).
    if (
      !cls &&
      checkedInvariant(
        tokens[firstOfStatement(source, tokens, i0)],
        "required tokens[firstOfStatement(source, tokens, i0)]",
      ).text === "}"
    )
      return refuse("Select whole statements, or an expression in a statement of its own.");
  }

  // ── Names: what it reads from outside, what it declares for after ─────
  const idents: Token[] = [];
  const later: Token[] = [];
  const addIdents = (list: Token[], k: number) => {
    const t = checkedInvariant(tokens[k], "required tokens[k]");
    if (t.kind === "ident") list.push(t);
    else if (t.kind === "string")
      for (const inner of interpolations(t)) list.push(...inner.filter((x) => x.kind === "ident"));
  };
  for (let k = i0; k <= i1; k++) addIdents(idents, k);
  for (let k = i1 + 1; k < tokens.length; k++) addIdents(later, k);
  const tokenIndex = new Map(tokens.map((t, i) => [t.start, i]));
  const prevText = (t: Token) => {
    const k = tokenIndex.get(t.start);
    return k === undefined ? "" : (tokens[k - 1]?.text ?? "");
  };
  const nextText = (t: Token) => {
    const k = tokenIndex.get(t.start);
    return k === undefined ? "" : (tokens[k + 1]?.text ?? "");
  };
  const resolve = (t: Token): LocalName | null => {
    let best: LocalName | null = null;
    for (const l of scopes.locals)
      if (l.name === t.text && ((l.from <= t.start && t.start <= l.to) || l.at.start === t.start))
        if (!best || l.from >= best.from) best = l;
    return best;
  };
  const params: string[] = [];
  const inside = new Set<LocalName>();
  for (const t of idents) {
    if (WREN_KEYWORDS.has(t.text) || prevText(t) === ".") continue;
    if (scopes.typeWords.has(t.start)) continue;
    const l = resolve(t);
    if (!l) continue;
    if (l.at.start >= from && l.at.start < to) {
      inside.add(l);
      continue;
    }
    // Outside it: a method gets it as a parameter; a function sees it.
    if (!cls || l.kind === "module") continue;
    if (nextText(t) === "=") return refuse(`It assigns ${t.text}, which is declared outside it.`);
    if (!params.includes(t.text)) params.push(t.text);
  }
  const usedAfter = [...inside].filter((l) =>
    later.some((t) => t.start < l.to + 1 && prevText(t) !== "." && resolve(t) === l),
  );
  if (usedAfter.length > 1)
    return refuse(`${usedAfter.map((l) => l.name).join(" and ")} are used after it.`);
  const result = itemAt(usedAfter, 0) ?? null;
  if (result && !statements) return refuse(`${result.name} is used after it.`);
  if (result && !(itemAt(tokens, (tokenIndex.get(result.at.start) ?? NaN) - 1)?.text === "var"))
    return refuse(`${result.name} is used after it.`);

  // ── The new member (or function) and its call ─────────────────────────
  // Not a member's name, nor a variable's a bare call would find first.
  const taken = new Set([
    ...(cls ? cls.members.map((m) => m.name.replace(/=$/, "")) : []),
    ...scopes.locals
      .filter((l) => (cls && member ? l.at.start >= member.start && l.at.start < member.end : true))
      .map((l) => l.name),
  ]);
  let name = "extracted";
  for (let n = 2; taken.has(name); n++) name = `extracted${String(n)}`;
  const firstIndent = indentAt(source, from);
  // The selection's text, trailing comments on its last line included.
  const eol = source.indexOf("\n", to);
  const restOfLine = source.slice(to, eol < 0 ? source.length : eol);
  const end = statements && /^\s*\/\//.test(restOfLine) ? to + restOfLine.length : to;
  const text = source.slice(from, end);
  const reindent = (body: string, indent: string) =>
    body
      .split("\n")
      .map((l, i) =>
        i === 0
          ? indent + l
          : l.trim()
            ? indent + (l.startsWith(firstIndent) ? l.slice(firstIndent.length) : l.trimStart())
            : "",
      )
      .join("\n");

  if (cls && member) {
    const memberIndent = indentAt(source, member.start);
    const bodyIndent = `${memberIndent}  `;
    const head = `${member.isStatic ? "static " : ""}${name}(${params.join(", ")})`;
    const body = statements
      ? reindent(text, bodyIndent) + (result ? `\n${bodyIndent}return ${result.name}` : "")
      : `${bodyIndent}return ${text}`;
    const call = `${result ? `var ${result.name} = ` : ""}${name}(${params.join(", ")})`;
    const memberEol = source.indexOf("\n", member.end - 1);
    const insertAt = memberEol < 0 ? source.length : memberEol;
    const block = `\n\n${memberIndent}${head} {\n${body}\n${memberIndent}}`;
    const edit = unitEdit(unit, [
      { start: from, end, text: call },
      { start: insertAt, end: insertAt, text: block },
    ]);
    // The new name in the edited text (the call comes first, before it).
    const nameAt =
      insertAt + (call.length - (end - from)) + block.indexOf(head) + (member.isStatic ? 7 : 0);
    return {
      title,
      kind: "refactor",
      edit: { label: `Extract Method ${name}`, units: [edit] },
      rename: { unit: unit.id, at: positionIn(lineStarts(edit.after), nameAt) },
    };
  }
  // Top-level code: a function, right where the code was, sees every
  // variable the code saw.
  const statementStart = statements
    ? from
    : checkedInvariant(
        tokens[firstOfStatement(source, tokens, i0)],
        "required tokens[firstOfStatement(source, tokens, i0)]",
      ).start;
  const indent = indentAt(source, statementStart);
  const fnBody = statements
    ? reindent(text, `${indent}  `) + (result ? `\n${indent}  return ${result.name}` : "")
    : null;
  const declaration = fnBody
    ? `var ${name} = Fn.new {\n${fnBody}\n${indent}}\n${indent}`
    : `var ${name} = Fn.new { ${text} }\n${indent}`;
  const call = `${result ? `var ${result.name} = ` : ""}${name}.call()`;
  const spans: Span[] = statements
    ? [{ start: from, end, text: declaration + call }]
    : [
        { start: statementStart, end: statementStart, text: declaration },
        { start: from, end, text: call },
      ];
  const edit = unitEdit(unit, spans);
  return {
    title: "Extract Function",
    kind: "refactor",
    edit: { label: `Extract Function ${name}`, units: [edit] },
    rename: { unit: unit.id, at: positionIn(lineStarts(edit.after), statementStart + 4) },
  };
}

/** The first token of the statement token `k` is in (top-level code). */
function firstOfStatement(source: string, tokens: readonly Token[], k: number): number {
  let j = k;
  while (j > 0) {
    const prev = checkedInvariant(tokens[j - 1], "required tokens[j - 1]");
    if (
      brokeBetween(source, prev, tokens[j]) &&
      !(prev.kind === "punct" && CONTINUES.has(prev.text))
    )
      break;
    j--;
  }
  return j;
}

// ── The request ───────────────────────────────────────────────────────────

/** Every code action for a range of a unit: fixes for the diagnostics on
 *  its lines (the preferred first), then the refactorings that apply. */
export function codeActionsAt(host: ActionsHost, unitId: string, range: Range): CodeAction[] {
  const unit = host.unitNamed(unitId);
  if (!unit) return [];
  const scopes = host.analyze(unit.source);
  const fixes: CodeAction[] = [];
  for (const d of host.diagnostics(unitId)) {
    if (d.line < range.from.line || d.line > range.to.line) continue;
    fixes.push(...quickFixes(host, unit, d), ...(host.provider.codeActions?.(unitId, d) ?? []));
  }
  fixes.sort((a, b) => Number(b.preferred ?? false) - Number(a.preferred ?? false));
  const at = offsetOf(scopes, range.from.line, range.from.col);
  const refactors: CodeAction[] = [
    ...addImport(host, unit, scopes, at),
    ...addAnnotation(host, unit, scopes, at),
    ...convertMapToRecord(host, unit, scopes, at),
    ...generateHandlers(host, unit, scopes, at),
  ];
  const extract = extractMethod(unit, scopes, range);
  if (extract) refactors.push(extract);
  // One action per title: the same import is the fix of every use on the
  // range's lines, and the refactoring at the caret besides.
  const seen = new Set<string>();
  return [...fixes, ...refactors].filter((a) => !seen.has(a.title) && !!seen.add(a.title));
}

/** The lines of a unit that have a quick fix (the lightbulbs). */
export function fixableLines(
  host: ActionsHost,
  unitId: string,
  diagnostics: readonly LangDiagnostic[],
): number[] {
  const unit = host.unitNamed(unitId);
  if (!unit) return [];
  const lines = new Set<number>();
  for (const d of diagnostics)
    if (quickFixes(host, unit, d).length || (host.provider.codeActions?.(unitId, d) ?? []).length)
      lines.add(d.line);
  return [...lines].sort((a, b) => a - b);
}
