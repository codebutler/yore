import { defined as checkedInvariant } from "../invariants.ts";
// The Wren symbol index — pure, headless, bun-tested (symbols.test.ts). What
// a program declares, and every place each declaration is used, across all
// of a provider's source units: the ground Find All References and Rename
// Symbol stand on (and, next, signature help, document highlight and
// semantic colouring).
//
// Every identifier is resolved by the language service's own rules
// (./service.ts hands them in as an IndexHost), so references can never
// disagree with hover or Go to Definition. A resolution becomes a SYMBOL KEY:
//
//   class:Book                 a class the program declares
//   member:Book:i:refresh_     a method, getter/setter pair or constructor,
//                              keyed by the TOPMOST program class declaring
//                              it — an override is the same symbol as what it
//                              overrides, and every arity of a name is one
//   field:<unit>:<line>:<col>  a field, at its first assignment
//   local:<unit>:<line>:<col>  a variable or parameter, at its declaration
//   provider:<ref>             something the provider defines (Wrench: a
//                              control or menu item, `control:<form>:<id>`)
//   ext:…                      the library's (core, desktop, app, object
//                              model): found, never renamed
//   send:<name>                a send whose receiver's class is not known
//                              (`list[0].refresh_()`). It counts as a
//                              reference of the one program member with that
//                              name when no other class answers it.
//
// Incremental: a unit is re-indexed only when its own text changes, or when
// the program's DECLARATIONS change anywhere (the "world": every unit's
// classes and member heads, the provider's classes, controls, globals and
// handlers). Typing inside a method body re-indexes that one unit. Nothing
// runs per keystroke: the index is brought up to date by the next query.
//
// `localStorage["yore.wren.langDebug"]="1"` traces references and renames as
// `[wren-lang]` lines (service.ts).

import { className, label } from "../typing/ops.ts";
import { tokenize, type Token } from "../outline.ts";
import type { WrenLibrary } from "./library.ts";
import { offsetOf, positionOf, tokenIndexFrom, type LocalName, type UnitScopes } from "./scopes.ts";
import type {
  Definition,
  DocumentHighlight,
  LangClass,
  LangGlobal,
  LangHandler,
  LangMember,
  LanguageProvider,
  Position,
  ReferencesResult,
  RenamePlan,
  Resolution,
  SourceUnit,
  SymbolInfo,
  SymbolKind,
  SymbolReference,
  TextEdit,
  UnitEdit,
} from "./types.ts";

/** What the index needs from the language service: its resolver. */
export interface IndexHost {
  readonly provider: LanguageProvider;
  trace?(phase: string, details: Readonly<Record<string, unknown>>): void;
  readonly library: () => WrenLibrary | null;
  units(): readonly SourceUnit[];
  unitNamed(id: string): SourceUnit | null;
  analyze(source: string): UnitScopes;
  inQuery<T>(fn: () => T): T;
  classNamed(name: string): LangClass | null;
  lineage(className: string): LangClass[];
  ownMembers(cls: LangClass): readonly LangMember[];
  handlers(unit: string): readonly LangHandler[];
  globals(unit: string): readonly LangGlobal[];
  userClasses(): LangClass[];
  providerClasses(): LangClass[];
  /** Resolve a dotted chain as written at an offset of a unit. */
  resolveAt(unit: SourceUnit, offset: number, parts: readonly string[]): Resolution | null;
  enclosingClass(unit: SourceUnit, offset: number): string | null;
  receiver(unit: string): string | null;
}

export interface SymbolIndex {
  symbolAt(unit: string, at: Position): SymbolInfo | null;
  references(unit: string, at: Position): ReferencesResult | null;
  prepareRename(unit: string, at: Position): { symbol: SymbolInfo } | { error: string };
  rename(unit: string, at: Position, name: string): RenamePlan;
  /** The same, for a symbol named by its key rather than a place — what a
   *  designer renames (a control no code mentions yet still has a plan). */
  referencesOf(symbol: SymbolInfo): ReferencesResult;
  renameSymbol(symbol: SymbolInfo, name: string): RenamePlan;
  /** Every occurrence, in the same unit only, of the symbol at a position —
   *  document highlight. Only that unit's index is brought up to date, so a
   *  caret move after an edit costs one unit's re-index at most. */
  highlights(unit: string, at: Position): DocumentHighlight[];
  /** The symbol a resolved class or member is (a generated declaration's
   *  member line names one), or null. */
  symbolFor(resolution: Resolution): SymbolInfo | null;
  /** Every identifier occurrence in one unit, by start offset — only that
   *  unit's index is brought up to date (diagnostics read it per keystroke). */
  occurrencesIn(unit: string): readonly IndexOccurrence[];
  /** The symbol an occurrence of `unit` names (its `key`), as that unit's
   *  index recorded it; null for a send nothing resolved. */
  symbolIn(unit: string, key: string): SymbolInfo | null;
  /** Units re-indexed since the index was made (the perf test's counter). */
  readonly stats: { reindexed: number };
}

/** Wren's reserved words: never a symbol. */
export const WREN_KEYWORDS: ReadonlySet<string> = new Set([
  "as",
  "break",
  "class",
  "construct",
  "continue",
  "else",
  "false",
  "for",
  "foreign",
  "if",
  "import",
  "in",
  "is",
  "null",
  "return",
  "static",
  "super",
  "this",
  "true",
  "var",
  "while",
]);

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A member's name without a setter's `=`: `text=` → `text`. */
function baseName(name: string): string {
  return name.endsWith("=") && name.length > 1 && /^[A-Za-z_]/.test(name)
    ? name.slice(0, -1)
    : name;
}

/** Called on the class (a static or a constructor), not on an instance. */
function onClass(m: { isStatic: boolean; kind: string }): boolean {
  return m.isStatic || m.kind === "constructor";
}

function memberKind(m: LangMember): SymbolKind {
  if (m.kind === "constructor") return "constructor";
  if (m.kind === "getter" || m.kind === "setter" || m.kind === "constant") return "property";
  return "method";
}

/** One identifier in a unit, as the index resolved it. */
export interface IndexOccurrence {
  readonly start: number;
  readonly end: number;
  readonly key: string;
  readonly declaration: boolean;
  readonly possible: boolean;
  /** Written alone — not after a dot (Wren's implicit this for a member). */
  readonly bare: boolean;
}
type Occurrence = IndexOccurrence;

interface UnitIndex {
  readonly source: string;
  readonly world: string;
  /** By start offset. */
  readonly occurrences: readonly Occurrence[];
  readonly infos: ReadonlyMap<string, SymbolInfo>;
}

// ── Tokens, interpolation included ──────────────────────────────────────────

/** The token lists of each `%( … )` inside a string token, with the
 *  unit's offsets (nested interpolations included). */
export function interpolations(tok: Token): Token[][] {
  const text = tok.text;
  if (tok.kind !== "string" || text.startsWith('"""')) return [];
  const out: Token[][] = [];
  let k = 1;
  while (k < text.length) {
    const ch = text[k];
    if (ch === "\\") {
      k += 2;
      continue;
    }
    if (ch === '"') break;
    if (ch === "%" && text[k + 1] === "(") {
      const bodyStart = k + 2;
      const rest = tokenize(text.slice(bodyStart));
      let depth = 0;
      let close = rest.length;
      for (let i = 0; i < rest.length; i++) {
        const t = checkedInvariant(rest[i], "required rest[i]");
        if (t.kind !== "punct") continue;
        if (t.text === "(") depth++;
        else if (t.text === ")") {
          if (depth === 0) {
            close = i;
            break;
          }
          depth--;
        }
      }
      const shift = tok.start + bodyStart;
      const inner = rest
        .slice(0, close)
        .map((t) => ({ ...t, start: t.start + shift, end: t.end + shift }));
      out.push(inner);
      for (const t of inner) if (t.kind === "string") out.push(...interpolations(t));
      k =
        bodyStart +
        (close < rest.length
          ? checkedInvariant(rest[close], "required rest[close]").start + 1
          : text.length);
      continue;
    }
    k++;
  }
  return out;
}

/** The `[` matching the `]` at `close`, or -1. */
function openerBack(tokens: readonly Token[], close: number): number {
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    const x = checkedInvariant(tokens[k], "required tokens[k]");
    if (x.kind !== "punct") continue;
    if (x.text === "]") depth++;
    else if (x.text === "[" && --depth === 0) return k;
  }
  return -1;
}

// ── The index ───────────────────────────────────────────────────────────────

export function createSymbolIndex(host: IndexHost): SymbolIndex {
  const { provider } = host;
  const stats = { reindexed: 0 };
  const indexes = new Map<string, UnitIndex>();

  // ── The world: every declaration a resolution can depend on ────────────
  const unitSignatures = new Map<string, string>();
  function unitSignature(source: string): string {
    let sig = unitSignatures.get(source);
    if (sig !== undefined) return sig;
    const scopes = host.analyze(source);
    const parts: string[] = [];
    for (const cls of scopes.outline.classes) {
      // Declared types are declarations too: another unit types a call, a
      // field or an override by them.
      const typeParams = cls.typeParams.map((p) => `${p.name}:${p.bound?.text ?? ""}`).join(",");
      parts.push(
        `class ${cls.name}(${typeParams}) is ${cls.superclassType?.text ?? cls.superclass ?? ""}`,
      );
      for (const f of cls.fields) if (f.type) parts.push(`field ${f.name} as ${f.type.text}`);
      for (const m of cls.members) {
        const expressionBody = m.expressionBody;
        const types = `(${m.parameters.map((p) => p.type?.text ?? "").join(",")})${
          m.returns
            ? ` as ${m.returns.text}`
            : m.returnsNothing
              ? " as Null"
              : expressionBody
                ? ` = ${scopes.tokens
                    .filter((t) => t.start >= expressionBody[0] && t.end <= expressionBody[1])
                    .map((t) => t.text)
                    .join(" ")}`
                : ""
        }`;
        parts.push(
          `${m.isStatic ? "static " : ""}${m.kind} ${m.name}/${String(m.params.length)}${types}`,
        );
      }
    }
    // A module variable's annotation types it in every unit that imports it.
    for (const l of scopes.locals)
      if (l.kind === "module" && l.annotation) parts.push(`var ${l.name} as ${l.annotation.text}`);
    sig = parts.join("\n");
    unitSignatures.set(source, sig);
    if (unitSignatures.size > 128) {
      const first = unitSignatures.keys().next();
      if (!first.done) unitSignatures.delete(first.value);
    }
    return sig;
  }
  const classSignatures = new WeakMap<LangClass, string>();
  function classSignature(cls: LangClass): string {
    let sig = classSignatures.get(cls);
    if (sig === undefined) {
      sig = `${cls.name}<${String(cls.superclass)}:${cls.members
        .map((m) => `${m.isStatic ? "s" : ""}${m.name}>${m.returns ? label(m.returns) : ""}`)
        .join(",")}`;
      classSignatures.set(cls, sig);
    }
    return sig;
  }
  const defSignature = (d: Definition | undefined) =>
    !d
      ? ""
      : d.kind === "provider"
        ? d.ref
        : d.kind === "source"
          ? `${d.unit}:${String(d.line)}`
          : "";
  const libraries = new WeakMap<WrenLibrary, number>();
  let libraryCount = 0;
  function world(): string {
    const parts: string[] = [];
    for (const unit of host.units()) {
      if (unit.scratch) continue;
      parts.push(`@${unit.id}`, unitSignature(unit.source));
      for (const g of host.globals(unit.id))
        parts.push(`g ${g.name}:${g.type ? label(g.type) : ""}:${defSignature(g.definition)}`);
      for (const h of host.handlers(unit.id))
        parts.push(`h ${h.object}.${h.event}>${h.method ?? ""}`);
      const receiver = host.receiver(unit.id);
      if (receiver) parts.push(`r ${receiver}`);
    }
    for (const cls of host.providerClasses()) parts.push(classSignature(cls));
    for (const cls of host.userClasses())
      for (const m of provider.classMembers?.(cls.name) ?? [])
        parts.push(
          `${cls.name}.${m.name}>${m.returns ? label(m.returns) : ""}@${defSignature(m.definition)}`,
        );
    const library = host.library();
    if (library) {
      if (!libraries.has(library)) libraries.set(library, ++libraryCount);
      parts.push(`lib ${String(libraries.get(library))}`);
    }
    return parts.join("\n");
  }

  // ── Symbols ─────────────────────────────────────────────────────────────
  function fixedByOrigin(name: string, cls: LangClass | null): string {
    const from = cls?.library ?? (cls ? "the library" : "outside the program");
    return cls && cls.name !== name
      ? `${name} belongs to ${cls.name} (${from}), so it can't be renamed.`
      : `${name} comes from ${from}, so it can't be renamed.`;
  }

  function classSymbol(cls: LangClass): SymbolInfo {
    if (cls.origin === "user")
      return {
        key: `class:${cls.name}`,
        name: cls.name,
        kind: "class",
        ...(cls.definition ? { definition: cls.definition } : {}),
        fixed: null,
      };
    return {
      key: `ext:class:${cls.name}`,
      name: cls.name,
      kind: "class",
      definition: cls.definition ?? { kind: "declaration", className: cls.name },
      fixed: fixedByOrigin(cls.name, cls),
    };
  }

  /** The symbol of a member named `base` on `className`'s side `statics`:
   *  keyed by the topmost class in its lineage that declares it. */
  function memberSymbol(className: string, base: string, statics: boolean): SymbolInfo | null {
    let root: LangClass | null = null;
    let rootMember: LangMember | null = null;
    for (const cls of host.lineage(className)) {
      const m = host
        .ownMembers(cls)
        .find(
          (x) =>
            baseName(x.name) === base &&
            onClass(x) === statics &&
            x.definition?.kind !== "provider",
        );
      if (m) {
        root = cls;
        rootMember = m;
      }
    }
    if (!root || !rootMember) return null;
    const side = statics ? "s" : "i";
    if (root.origin === "user")
      return {
        key: `member:${root.name}:${side}:${base}`,
        name: base,
        kind: memberKind(rootMember),
        owner: root.name,
        ...(rootMember.definition ? { definition: rootMember.definition } : {}),
        fixed: null,
      };
    return {
      key: `ext:member:${root.name}:${side}:${base}`,
      name: base,
      kind: memberKind(rootMember),
      owner: root.name,
      definition: rootMember.definition ?? {
        kind: "declaration",
        className: root.name,
        member: rootMember.name,
      },
      fixed: fixedByOrigin(base, root),
    };
  }

  function providerSymbol(ref: string, name: string, owner?: string): SymbolInfo {
    return {
      key: `provider:${ref}`,
      name,
      kind: "object",
      ...(owner ? { owner } : {}),
      definition: { kind: "provider", ref },
      fixed: provider.checkRename
        ? null
        : `${name} is defined by the program's runtime, so it can't be renamed here.`,
    };
  }

  function localSymbol(unit: string, line: number, col: number, name: string, param: boolean) {
    return {
      key: `local:${unit}:${String(line)}:${String(col)}`,
      name,
      kind: param ? "parameter" : "variable",
      definition: { kind: "source", unit, line, col },
      fixed: null,
    } satisfies SymbolInfo;
  }

  /** The symbol declared at a place in a unit's source: a class's name, a
   *  member's name, a variable. */
  function declaredAt(def: Definition): SymbolInfo | null {
    if (def.kind !== "source") return null;
    const unit = host.unitNamed(def.unit);
    if (!unit) return null;
    const scopes = host.analyze(unit.source);
    const offset = offsetOf(scopes, def.line, def.col);
    for (const cls of scopes.outline.classes) {
      if (cls.nameStart === offset) {
        const c = host.classNamed(cls.name);
        return c ? classSymbol(c) : null;
      }
      for (const m of cls.members)
        if (memberNameToken(scopes, m)?.start === offset)
          return memberSymbol(cls.name, baseName(m.name), onClass(m));
    }
    const local = scopes.locals.find((l) => l.at.start === offset);
    return local
      ? localSymbol(unit.id, def.line, def.col, local.name, local.kind === "param")
      : null;
  }

  /** The symbol a resolution is. `unit`/`offset` place a field (its class);
   *  null when there is no place (a declaration's member). */
  function symbolOf(r: Resolution, unit: SourceUnit | null, offset: number): SymbolInfo | null {
    switch (r.kind) {
      case "this":
        return null;
      case "local":
      case "param": {
        const d = r.definition;
        if (d?.kind !== "source") return null;
        return localSymbol(d.unit, d.line, d.col, r.name, r.kind === "param");
      }
      case "field": {
        const d = r.definition;
        if (d?.kind !== "source") return null;
        const owner = unit ? host.enclosingClass(unit, offset) : null;
        return {
          key: `field:${d.unit}:${String(d.line)}:${String(d.col)}`,
          name: r.name,
          kind: "field",
          ...(owner ? { owner } : {}),
          definition: d,
          fixed: null,
        };
      }
      case "class":
        return r.cls ? classSymbol(r.cls) : null;
      case "type": {
        // A record is one name program-wide; a type parameter is local to
        // its declaration. A built-in type name is no symbol.
        const d = r.definition;
        if (!r.typeName || r.typeName.kind === "builtin" || d?.kind !== "source") return null;
        return {
          key:
            r.typeName.kind === "record"
              ? `record:${r.name}`
              : `typeparam:${d.unit}:${String(d.line)}:${String(d.col)}`,
          name: r.name,
          kind: "type",
          ...(r.typeName.owner ? { owner: r.typeName.owner } : {}),
          definition: d,
          fixed: null,
        };
      }
      case "member": {
        const { owner, member } = r;
        if (!owner || !member) return null;
        if (member.definition?.kind === "provider")
          return providerSymbol(member.definition.ref, member.name, owner.name);
        if (owner.origin !== "user" && member.definition?.kind === "source") {
          // An object-model member that stands for a program declaration
          // (Wrench's `Windows.Book` is the class Book).
          const declared = declaredAt(member.definition);
          if (declared) return declared;
        }
        return (
          memberSymbol(owner.name, baseName(member.name), onClass(member)) ?? {
            key: `ext:member:${owner.name}:${onClass(member) ? "s" : "i"}:${member.name}`,
            name: baseName(member.name),
            kind: memberKind(member),
            owner: owner.name,
            fixed: fixedByOrigin(member.name, owner),
          }
        );
      }
      case "global": {
        const g = r.global;
        if (!g) return null;
        if (g.definition?.kind === "provider") return providerSymbol(g.definition.ref, g.name);
        const declared = g.definition ? declaredAt(g.definition) : null;
        if (declared) return declared;
        const name = g.type ? className(g.type) : undefined;
        const cls = name ? host.classNamed(name) : null;
        return {
          key: `ext:global:${g.name}`,
          name: g.name,
          kind: g.kind === "class" ? "class" : "object",
          ...(g.definition ? { definition: g.definition } : {}),
          fixed:
            cls && g.kind === "class"
              ? fixedByOrigin(g.name, cls)
              : `${g.name} is provided by the program's runtime, so it can't be renamed.`,
        };
      }
    }
  }

  // ── Indexing one unit ───────────────────────────────────────────────────
  function memberNameToken(scopes: UnitScopes, m: { start: number; name: string }): Token | null {
    const base = baseName(m.name);
    for (let k = tokenIndexFrom(scopes.tokens, m.start); k < scopes.tokens.length; k++) {
      const t = checkedInvariant(scopes.tokens[k], "required scopes.tokens[k]");
      if (t.kind !== "ident") return null;
      if (t.text === "foreign" || t.text === "static" || t.text === "construct") continue;
      return t.text === base ? t : null;
    }
    return null;
  }

  function localOf(unit: string, l: LocalName, scopes: UnitScopes): SymbolInfo {
    const pos = positionOf(scopes, l.at.start);
    return localSymbol(unit, pos.line, pos.col, l.name, l.kind === "param");
  }

  function indexUnit(unit: SourceUnit, worldSig: string): UnitIndex {
    stats.reindexed++;
    const started = performance.now();
    const scopes = host.analyze(unit.source);
    const infos = new Map<string, SymbolInfo>();
    const occurrences: Occurrence[] = [];
    const note = (info: SymbolInfo) => {
      const had = infos.get(info.key);
      if (!had || (!had.definition && info.definition)) infos.set(info.key, info);
    };

    // Declarations: class names, member names, variables and parameters.
    const declared = new Map<number, SymbolInfo>();
    for (const cls of scopes.outline.classes) {
      const c = host.classNamed(cls.name);
      if (c) declared.set(cls.nameStart, classSymbol(c));
      for (const m of cls.members) {
        if (!/^[A-Za-z_]/.test(m.name)) continue;
        const tok = memberNameToken(scopes, m);
        const sym = tok ? memberSymbol(cls.name, baseName(m.name), onClass(m)) : null;
        if (tok && sym) declared.set(tok.start, sym);
      }
    }
    for (const l of scopes.locals) declared.set(l.at.start, localOf(unit.id, l, scopes));

    const declaredAt = performance.now();
    const inClass = (offset: number) =>
      scopes.outline.classes.some((c) => offset >= c.open && offset <= (c.close ?? c.end));
    const hasReceiver = host.receiver(unit.id) !== null;

    const lists: Token[][] = [scopes.tokens as Token[]];
    for (const t of scopes.tokens) if (t.kind === "string") lists.push(...interpolations(t));

    for (const tokens of lists)
      for (let k = 0; k < tokens.length; k++) {
        const t = checkedInvariant(tokens[k], "required tokens[k]");
        if (t.kind !== "ident" || WREN_KEYWORDS.has(t.text)) continue;
        const prev = tokens[k - 1]?.text;
        // An attribute (`#doc`, `#!test(skip = true)`) is not code, and
        // neither are the type notation's words (`of`, `or`, `record`).
        if (scopes.attributes.has(t.start) || scopes.typeWords.has(t.start)) continue;
        const decl = declared.get(t.start);
        if (decl) {
          note(decl);
          occurrences.push({
            start: t.start,
            end: t.end,
            key: decl.key,
            declaration: true,
            possible: false,
            bare: true,
          });
          continue;
        }
        const dotted = prev === ".";
        const parts = [t.text];
        let j = k - 1;
        // Back along the chain, subscripts included: `Contacts.all[0].name`.
        while (dotted && tokens[j]?.text === ".") {
          let q = j - 1;
          let subscripts = 0;
          while (tokens[q]?.text === "]") {
            const open = openerBack(tokens, q);
            if (open < 0) break;
            subscripts++;
            q = open - 1;
          }
          if (tokens[q]?.kind !== "ident") break;
          for (let s = 0; s < subscripts; s++) parts.unshift("[]");
          parts.unshift(checkedInvariant(tokens[q], "required tokens[q]").text);
          j = q - 1;
        }
        // `foo().bar`, `list[0].bar`, `"x".bar`: a receiver of unknown class.
        const unknownReceiver = dotted && tokens[j]?.text === ".";
        const setter = tokens[k + 1]?.text === "=";
        let r = unknownReceiver ? null : host.resolveAt(unit, t.start, parts);
        if (!r && setter && !unknownReceiver)
          r = host.resolveAt(unit, t.start, [...parts.slice(0, -1), `${t.text}=`]);
        const sym = r ? symbolOf(r, unit, t.start) : null;
        if (sym) {
          note(sym);
          const declaration =
            (sym.kind === "field" || sym.kind === "type") &&
            sym.definition?.kind === "source" &&
            offsetOf(scopes, sym.definition.line, sym.definition.col) === t.start;
          occurrences.push({
            start: t.start,
            end: t.end,
            key: sym.key,
            declaration,
            possible: false,
            bare: !dotted,
          });
          continue;
        }
        if (r) continue; // `this`
        // A send nothing resolves: after a dot, or a bare lowercase name in
        // code that has a receiver (M2's `names` typo is a send to this).
        const send =
          dotted ||
          (/^[a-z]/.test(t.text) && !t.text.startsWith("_") && (inClass(t.start) || hasReceiver));
        if (send)
          occurrences.push({
            start: t.start,
            end: t.end,
            key: `send:${t.text}`,
            declaration: false,
            possible: true,
            bare: !dotted,
          });
      }
    const resolvedAt = performance.now();
    occurrences.sort((a, b) => a.start - b.start);

    host.trace?.("indexUnit", {
      unit: unit.id,
      tokens: scopes.tokens.length,
      declarations: declared.size,
      occurrences: occurrences.length,
      declarationsMs: declaredAt - started,
      resolveMs: resolvedAt - declaredAt,
      finishMs: performance.now() - resolvedAt,
    });
    return { source: unit.source, world: worldSig, occurrences, infos };
  }

  /** Every program unit's index, brought up to date — or `only`'s, which
   *  may be a scratch unit (the program-wide set leaves those out). */
  function upToDate(only?: string): Map<string, UnitIndex> {
    const worldStarted = performance.now();
    const worldSig = world();
    host.trace?.("world", { unit: only, ms: performance.now() - worldStarted });
    const out = new Map<string, UnitIndex>();
    const live = new Set<string>();
    for (const unit of host.units()) {
      live.add(unit.id);
      if (only !== undefined ? unit.id !== only : (unit.scratch && !unit.formula) || unit.imported)
        continue;
      let idx = indexes.get(unit.id);
      if (!idx || idx.source !== unit.source || idx.world !== worldSig) {
        idx = indexUnit(unit, worldSig);
        indexes.set(unit.id, idx);
      }
      out.set(unit.id, idx);
    }
    if (only === undefined) for (const id of indexes.keys()) if (!live.has(id)) indexes.delete(id);
    return out;
  }

  // ── Queries ─────────────────────────────────────────────────────────────
  function occurrenceAt(idx: UnitIndex, offset: number): Occurrence | null {
    let best: Occurrence | null = null;
    for (const o of idx.occurrences) {
      if (o.start > offset) break;
      if (offset < o.end) return o;
      // The caret just after a name counts (it rests there after typing).
      if (offset === o.end) best = o;
    }
    return best;
  }

  interface Target {
    readonly unit: SourceUnit;
    readonly occurrence: Occurrence;
    readonly symbol: SymbolInfo;
    readonly all: Map<string, UnitIndex>;
  }

  /** The member families (program or library) answering `name`. */
  function answering(name: string): Set<string> {
    const families = new Set<string>();
    const consider = (cls: LangClass, m: LangMember) => {
      if (baseName(m.name) !== name) return;
      if (m.definition?.kind === "provider") {
        families.add(`provider:${m.definition.ref}`);
        return;
      }
      if (cls.origin === "user") {
        const sym = memberSymbol(cls.name, name, onClass(m));
        if (sym) families.add(sym.key);
      } else families.add(`ext:${cls.name}`);
    };
    const seen = new Set<string>();
    const classes = [
      ...host.userClasses(),
      ...host.providerClasses(),
      ...(host.library()?.classes.values() ?? []),
    ];
    for (const cls of classes) {
      if (seen.has(cls.name)) continue;
      seen.add(cls.name);
      for (const m of host.ownMembers(cls)) consider(cls, m);
    }
    return families;
  }

  function targetAt(unitId: string, at: Position): Target | null {
    const unit = host.unitNamed(unitId);
    if (!unit) return null;
    const all = upToDate();
    const idx = all.get(unitId);
    if (!idx) return null;
    const scopes = host.analyze(unit.source);
    const occurrence = occurrenceAt(idx, offsetOf(scopes, at.line, at.col));
    if (!occurrence) return null;
    let symbol = infoOf(occurrence.key, all);
    if (!symbol && occurrence.possible) {
      // A send of unknown receiver names the program member it must be when
      // exactly one class answers that name.
      const name = occurrence.key.slice("send:".length);
      const families = [...answering(name)];
      if (
        families.length === 1 &&
        checkedInvariant(families[0], "required families[0]").startsWith("member:")
      )
        symbol = infoOf(checkedInvariant(families[0], "required families[0]"), all);
    }
    return symbol ? { unit, occurrence, symbol, all } : null;
  }

  function infoOf(key: string, all: Map<string, UnitIndex>): SymbolInfo | null {
    let found: SymbolInfo | null = null;
    for (const idx of all.values()) {
      const info = idx.infos.get(key);
      if (info && (!found || (!found.definition && info.definition))) found = info;
    }
    if (found) return found;
    // A member no code mentions yet (declared only by the provider).
    const m = /^member:([^:]+):([si]):(.+)$/.exec(key);
    return m
      ? memberSymbol(
          checkedInvariant(m[1], "required m[1]"),
          checkedInvariant(m[3], "required m[3]"),
          m[2] === "s",
        )
      : null;
  }

  /** Why a symbol cannot be renamed, or null. */
  function fixedReason(t: Pick<Target, "symbol" | "all">): string | null {
    const { symbol } = t;
    if (symbol.fixed) return symbol.fixed;
    if (symbol.key.startsWith("provider:")) return provider.checkRename?.(symbol, null) ?? null;
    return null;
  }

  interface Found {
    readonly unit: string;
    readonly occurrence: Occurrence;
  }

  /** Every occurrence of a symbol, program order. */
  function occurrencesOf(symbol: SymbolInfo, all: Map<string, UnitIndex>): Found[] {
    const out: Found[] = [];
    const sends = symbol.key.startsWith("member:") ? `send:${symbol.name}` : null;
    for (const [unit, idx] of all)
      for (const o of idx.occurrences)
        if (o.key === symbol.key || (sends !== null && o.key === sends))
          out.push({ unit, occurrence: o });
    return out;
  }

  function reference(found: Found): SymbolReference {
    const unit = host.unitNamed(found.unit);
    if (!unit) throw new Error(`Missing source unit ${found.unit}`);
    const scopes = host.analyze(unit.source);
    const { occurrence: o } = found;
    const end = o.end;
    const pos = positionOf(scopes, o.start);
    const lineStart = scopes.lineStarts[pos.line - 1] ?? 0;
    const lineEnd = unit.source.indexOf("\n", lineStart);
    return {
      unit: found.unit,
      start: o.start,
      end,
      line: pos.line,
      col: pos.col,
      endCol: pos.col + (end - o.start),
      declaration: o.declaration,
      possible: o.possible,
      lineText: unit.source.slice(lineStart, lineEnd < 0 ? undefined : lineEnd),
    };
  }

  /** Sends of unknown receivers count only when this member is the one
   *  program member answering the name; otherwise they are dropped. */
  function visibleReferences(symbol: SymbolInfo, all: Map<string, UnitIndex>): SymbolReference[] {
    const sendsCount =
      symbol.key.startsWith("member:") &&
      [...answering(symbol.name)].every((k) => k === symbol.key);
    return occurrencesOf(symbol, all)
      .filter((f) => !f.occurrence.possible || sendsCount)
      .map(reference);
  }

  // ── Rename rules ────────────────────────────────────────────────────────
  function shapeError(symbol: SymbolInfo, name: string): string | null {
    if (!NAME_RE.test(name))
      return `${name || "An empty name"} isn't a name Wren allows: use letters, digits and underscores, not starting with a digit.`;
    if (WREN_KEYWORDS.has(name)) return `${name} is a Wren keyword.`;
    switch (symbol.kind) {
      case "class":
        return /^[A-Z]/.test(name) ? null : "A class name starts with a capital letter.";
      case "type":
        return /^[A-Z]/.test(name)
          ? null
          : "A record's or type parameter's name starts with a capital letter.";
      case "field": {
        const statics = symbol.name.startsWith("__");
        if (statics && !/^__[A-Za-z0-9]/.test(name)) return "A static field's name starts with __.";
        if (!statics && !/^_[A-Za-z0-9]/.test(name))
          return "A field's name starts with _ (a static field's with __).";
        return null;
      }
      case "method":
      case "property":
      case "constructor":
      case "object":
        return /^[a-z]/.test(name)
          ? null
          : "A method, property or object name starts with a lowercase letter (inside a class, a capitalized name means a class).";
      case "variable":
      case "parameter":
        return name.startsWith("_") ? "Only fields start with _." : null;
    }
  }

  function where(unitId: string, offset: number): string {
    const unit = host.unitNamed(unitId);
    if (!unit) return unitId;
    const line = positionOf(host.analyze(unit.source), offset).line;
    return `${unit.label ?? unit.id}, line ${String(line)}`;
  }

  function conflictError(
    t: Pick<Target, "symbol" | "all">,
    name: string,
    found: readonly Found[],
  ): string | null {
    const { symbol, all } = t;
    switch (symbol.kind) {
      case "type": {
        // A record's or type parameter's new name must not be a class's or a
        // record's already: a type would then name two things.
        if (host.classNamed(name)) return `${name} is already a class.`;
        for (const unit of host.units()) {
          if (unit.scratch) continue;
          if (host.analyze(unit.source).outline.records.some((r) => r.name === name))
            return `There is already a record named ${name}.`;
        }
        return null;
      }
      case "class": {
        const existing = host.classNamed(name);
        if (existing)
          return existing.origin === "user"
            ? `There is already a class named ${name}.`
            : `${name} is already a class (${existing.library ?? "the library"}).`;
        for (const unit of host.units()) {
          if (unit.scratch || unit.imported) continue;
          if (host.globals(unit.id).some((g) => g.name === name))
            return `${name} is already a name the program's runtime provides.`;
          const scopes = host.analyze(unit.source);
          const v = scopes.locals.find((l) => l.kind === "module" && l.name === name);
          if (v)
            return `There is already a variable named ${name} (${where(unit.id, v.at.start)}).`;
        }
        return captured(found, name);
      }
      case "method":
      case "property":
      case "constructor": {
        const owner = symbol.owner;
        if (!owner) return null;
        const statics = /^member:[^:]+:s:/.test(symbol.key);
        const family = new Set<string>(host.lineage(owner).map((c) => c.name));
        for (const cls of host.userClasses())
          if (host.lineage(cls.name).some((c) => c.name === owner)) family.add(cls.name);
        for (const className of family) {
          const cls = host.classNamed(className);
          if (!cls) continue;
          const clash = host
            .ownMembers(cls)
            .find((m) => baseName(m.name) === name && onClass(m) === statics);
          if (clash)
            return clash.definition?.kind === "provider"
              ? `${className} already has an object named ${name}.`
              : `${className} already has a member named ${name}.`;
        }
        return captured(found, name);
      }
      case "field": {
        const def = symbol.definition;
        if (def?.kind !== "source" || !symbol.owner) return null;
        const unit = host.unitNamed(def.unit);
        if (!unit) return null;
        const fields = host.analyze(unit.source).fields.get(symbol.owner) ?? [];
        return fields.some((f) => f.name === name)
          ? `${symbol.owner} already has a field named ${name}.`
          : null;
      }
      case "variable":
      case "parameter": {
        const def = symbol.definition;
        if (def?.kind !== "source") return null;
        const unit = host.unitNamed(def.unit);
        if (!unit) return null;
        const scopes = host.analyze(unit.source);
        const at = offsetOf(scopes, def.line, def.col);
        const self = scopes.locals.find((l) => l.at.start === at);
        if (!self) return null;
        const other = scopes.locals.find(
          (l) => l.name === name && l !== self && l.from <= self.to && self.from <= l.to,
        );
        if (other)
          return `A variable named ${name} is already in scope (${where(unit.id, other.at.start)}).`;
        // A name already used inside the variable's scope would come to mean
        // the variable.
        const idx = all.get(unit.id);
        const src = unit.source;
        for (const o of idx?.occurrences ?? [])
          if (
            o.bare &&
            o.start >= self.from &&
            o.start <= self.to &&
            src.slice(o.start, o.end) === name
          )
            return `${name} already means something else in this scope (${where(unit.id, o.start)}).`;
        return null;
      }
      case "object":
        return null;
    }
  }

  /** A bare use of the symbol where a variable named `name` is visible would
   *  come to mean that variable. */
  function captured(found: readonly Found[], name: string): string | null {
    for (const f of found) {
      if (!f.occurrence.bare || f.occurrence.declaration) continue;
      const unit = host.unitNamed(f.unit);
      if (!unit) continue;
      const r = host.resolveAt(unit, f.occurrence.start, [name]);
      if (r && (r.kind === "local" || r.kind === "param"))
        return `A variable named ${name} would hide it (${where(f.unit, f.occurrence.start)}).`;
    }
    return null;
  }

  function planRename(t: Pick<Target, "symbol" | "all">, rawName: string): RenamePlan {
    const { symbol } = t;
    const name = rawName.trim();
    if (name === symbol.name) return { ok: false, error: "That is already its name.", symbol };
    // The program's own rules speak first: they know its vocabulary (M2's
    // "Control and command names start with…").
    const rule = provider.checkRename?.(symbol, name) ?? null;
    if (rule) return { ok: false, error: rule, symbol };
    const shape = shapeError(symbol, name);
    if (shape) return { ok: false, error: shape, symbol };
    const found = occurrencesOf(symbol, t.all);
    const conflict = conflictError(t, name, found);
    if (conflict) return { ok: false, error: conflict, symbol };

    const unique =
      symbol.key.startsWith("member:") &&
      [...answering(symbol.name)].every((k) => k === symbol.key);
    const leftAlone: SymbolReference[] = [];
    const byUnit = new Map<string, TextEdit[]>();
    for (const f of found) {
      if (f.occurrence.possible && !unique) {
        leftAlone.push(reference(f));
        continue;
      }
      const ref = reference(f);
      let edits = byUnit.get(f.unit);
      if (!edits) byUnit.set(f.unit, (edits = []));
      edits.push({
        start: ref.start,
        end: ref.end,
        line: ref.line,
        col: ref.col,
        endCol: ref.endCol,
        text: name,
      });
    }
    const units: UnitEdit[] = [];
    for (const unit of host.units()) {
      const edits = byUnit.get(unit.id);
      if (!edits?.length) continue;
      edits.sort((a, b) => a.start - b.start);
      let after = unit.source;
      for (let i = edits.length - 1; i >= 0; i--) {
        const e = checkedInvariant(edits[i], "required edits[i]");
        after = after.slice(0, e.start) + e.text + after.slice(e.end);
      }
      units.push({
        unit: unit.id,
        label: unit.label ?? unit.id,
        edits,
        before: unit.source,
        after,
      });
    }
    return {
      ok: true,
      symbol,
      oldName: symbol.name,
      newName: name,
      label: `Rename ${symbol.name} → ${name}`,
      units,
      leftAlone,
    };
  }

  function prepare(unitId: string, at: Position): Target | { error: string } {
    const t = targetAt(unitId, at);
    if (!t) return { error: "Put the caret on a name to rename it." };
    const fixed = fixedReason(t);
    return fixed ? { error: fixed } : t;
  }

  /** Document highlight: the occurrences of the symbol at the caret in its
   *  own unit — the same keys Find All References uses, without touching any
   *  other unit's index. */
  function highlightsIn(unitId: string, at: Position): DocumentHighlight[] {
    const unit = host.unitNamed(unitId);
    if (!unit) return [];
    const idx = upToDate(unitId).get(unitId);
    if (!idx) return [];
    const scopes = host.analyze(unit.source);
    const occurrence = occurrenceAt(idx, offsetOf(scopes, at.line, at.col));
    if (!occurrence) return [];
    let key = occurrence.key;
    if (occurrence.possible) {
      // A send of unknown receiver is the program member it must be when
      // exactly one class answers the name; otherwise its namesakes.
      const families = [...answering(key.slice("send:".length))];
      if (
        families.length === 1 &&
        checkedInvariant(families[0], "required families[0]").startsWith("member:")
      )
        key = checkedInvariant(families[0], "required families[0]");
    }
    const name = key.startsWith("member:") ? key.split(":").slice(3).join(":") : null;
    const sends =
      key.startsWith("member:") && name !== null && [...answering(name)].every((k) => k === key)
        ? `send:${name}`
        : null;
    const tokens = scopes.tokens;
    const tokenAt = (start: number): number => {
      let lo = 0;
      let hi = tokens.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const s = checkedInvariant(tokens[mid], "required tokens[mid]").start;
        if (s === start) return mid;
        if (s < start) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    };
    const out: DocumentHighlight[] = [];
    for (const o of idx.occurrences) {
      if (o.key !== key && o.key !== sends) continue;
      const end = o.end;
      const pos = positionOf(scopes, o.start);
      const k = tokenAt(o.start);
      const write = k >= 0 && tokens[k + 1]?.text === "=";
      out.push({
        start: o.start,
        end,
        line: pos.line,
        col: pos.col,
        endCol: pos.col + (end - o.start),
        kind: o.declaration ? "declaration" : write ? "write" : "read",
      });
    }
    return out;
  }

  return {
    stats,
    occurrencesIn: (unit) => host.inQuery(() => upToDate(unit).get(unit)?.occurrences ?? []),
    symbolIn: (unit, key) => indexes.get(unit)?.infos.get(key) ?? null,
    highlights: (unit, at) => host.inQuery(() => highlightsIn(unit, at)),
    symbolFor: (r) => host.inQuery(() => symbolOf(r, null, 0)),
    symbolAt: (unit, at) => host.inQuery(() => targetAt(unit, at)?.symbol ?? null),
    references: (unitId, at) =>
      host.inQuery(() => {
        const t = targetAt(unitId, at);
        return t ? { symbol: t.symbol, references: visibleReferences(t.symbol, t.all) } : null;
      }),
    prepareRename: (unitId, at) =>
      host.inQuery(() => {
        const t = prepare(unitId, at);
        return "error" in t ? t : { symbol: t.symbol };
      }),
    rename: (unitId, at, rawName) =>
      host.inQuery((): RenamePlan => {
        const t = prepare(unitId, at);
        return "error" in t ? { ok: false, error: t.error } : planRename(t, rawName);
      }),
    referencesOf: (symbol) =>
      host.inQuery(() => ({ symbol, references: visibleReferences(symbol, upToDate()) })),
    renameSymbol: (symbol, rawName) =>
      host.inQuery((): RenamePlan => {
        const all = upToDate();
        const fixed = fixedReason({ symbol, all });
        return fixed ? { ok: false, error: fixed, symbol } : planRename({ symbol, all }, rawName);
      }),
  };
}
