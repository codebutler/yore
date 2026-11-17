import { itemAt } from "../../std/array.ts";
// Semantic tokens for one Wren unit — pure, headless, bun-tested
// (semantic.test.ts). What each identifier IS, as the symbol index resolved
// it: a class (the program's, the core's, an imported binding), a method or
// property (on which side), a field, a parameter, a local, a control. A
// syntax highlighter sees `Contact` and `contact` as two words; this sees a
// class and a local that shadows it.
//
// Nothing here tokenizes or resolves: the classification is the index's key
// (./symbols.ts) plus the class it names — so the colours can never disagree
// with hover, Go to Definition or Find All References. A send the index
// could not resolve (`list[0].refresh_()` with an unknown receiver) gets no
// token: the syntax colouring stands rather than a guess.
//
// `localStorage["yore.wren.langDebug"]="1"` traces each unit's count and time
// (`[wren-lang] semanticTokens`, service.ts).

import { REFINEMENTS } from "../typing/model.ts";
import type { UnitScopes } from "./scopes.ts";
import { positionOf, tokenIndexFrom } from "./scopes.ts";
import { parseImports } from "./imports.ts";
import type { IndexOccurrence } from "./symbols.ts";
import type {
  LangClass,
  LangMember,
  SemanticToken,
  SemanticTokenModifier,
  SemanticTokenType,
  SourceUnit,
  SymbolInfo,
} from "./types.ts";

/** What the classifier needs from the language service. */
export interface SemanticHost {
  unitNamed(id: string): SourceUnit | null;
  analyze(source: string): UnitScopes;
  /** The unit's index, up to date. */
  occurrences(unit: string): readonly IndexOccurrence[];
  /** The symbol an occurrence's key names. */
  symbolIn(unit: string, key: string): SymbolInfo | null;
  classNamed(name: string): LangClass | null;
  ownMembers(cls: LangClass): readonly LangMember[];
}

interface Kind {
  readonly type: SemanticTokenType;
  readonly modifiers: readonly SemanticTokenModifier[];
}

/** A member's name without a setter's `=`. */
function baseName(name: string): string {
  return name.endsWith("=") && name.length > 1 && /^[A-Za-z_]/.test(name)
    ? name.slice(0, -1)
    : name;
}

/** Modifiers every use of a class carries. */
function classModifiers(cls: LangClass | null): SemanticTokenModifier[] {
  if (!cls) return [];
  const out: SemanticTokenModifier[] = [];
  if (cls.origin !== "user") out.push("library");
  if (cls.binding) out.push("binding");
  if (cls.module) out.push("imported");
  if (cls.deprecated !== undefined) out.push("deprecated");
  return out;
}

export function semanticTokens(host: SemanticHost, unitId: string): SemanticToken[] {
  const unit = host.unitNamed(unitId);
  if (!unit) return [];
  const occurrences = host.occurrences(unitId);
  const scopes = host.analyze(unit.source);
  const kinds = new Map<string, Kind | null>();

  function memberKind(info: SymbolInfo, key: string): Kind {
    // member:<Root>:<i|s>:<name> — or ext:member:… for the library's.
    const parts = key.split(":");
    const at = parts[0] === "ext" ? 2 : 1;
    const root = parts[at] ?? "";
    const statics = parts[at + 1] === "s";
    const owner = host.classNamed(root);
    const member = owner
      ? host
          .ownMembers(owner)
          .find(
            (m) =>
              baseName(m.name) === info.name &&
              (m.isStatic || m.kind === "constructor") === statics,
          )
      : undefined;
    const modifiers: SemanticTokenModifier[] = [];
    if (statics) modifiers.push("static");
    if (owner && owner.origin !== "user") modifiers.push("library");
    if (owner?.binding || member?.foreign) modifiers.push("binding");
    if (member?.deprecated !== undefined) modifiers.push("deprecated");
    const type: SemanticTokenType = info.kind === "property" ? "property" : "method";
    return { type, modifiers };
  }

  function kindOf(key: string): Kind | null {
    if (kinds.has(key)) return kinds.get(key) ?? null;
    const info = host.symbolIn(unitId, key);
    let kind: Kind | null = null;
    if (info) {
      if (key.startsWith("class:") || key.startsWith("ext:class:"))
        kind = { type: "class", modifiers: classModifiers(host.classNamed(info.name)) };
      else if (key.startsWith("member:") || key.startsWith("ext:member:"))
        kind = memberKind(info, key);
      else if (key.startsWith("field:"))
        kind = { type: "field", modifiers: info.name.startsWith("__") ? ["static"] : [] };
      else if (key.startsWith("local:"))
        kind = { type: info.kind === "parameter" ? "parameter" : "variable", modifiers: [] };
      else if (key.startsWith("provider:")) kind = { type: "object", modifiers: [] };
      else if (key.startsWith("record:") || key.startsWith("typeparam:"))
        kind = { type: "type", modifiers: [] };
      else if (key.startsWith("ext:global:"))
        kind =
          info.kind === "class"
            ? { type: "class", modifiers: classModifiers(host.classNamed(info.name)) }
            : { type: "object", modifiers: ["library"] };
    }
    kinds.set(key, kind);
    return kind;
  }

  const out: SemanticToken[] = [];
  const push = (start: number, end: number, kind: Kind, declaration: boolean) => {
    const pos = positionOf(scopes, start);
    out.push({
      start,
      end,
      line: pos.line,
      col: pos.col,
      endCol: pos.col + (end - start),
      type: kind.type,
      modifiers: declaration ? ["declaration", ...kind.modifiers] : kind.modifiers,
    });
  };
  for (const o of occurrences) {
    if (o.possible) continue;
    const kind = kindOf(o.key);
    if (kind) push(o.start, o.end, kind, o.declaration);
  }
  // The notation's own type names have no symbol behind them.
  const tokens = scopes.tokens;
  for (const [start, role] of scopes.typeNames) {
    if (role !== "use") continue;
    const t = itemAt(tokens, tokenIndexFrom(tokens, start));
    if (
      t?.start === start &&
      (t.text === "Any" || t.text in REFINEMENTS) &&
      !host.classNamed(t.text)
    )
      push(t.start, t.end, { type: "type", modifiers: [] }, false);
  }
  // An import's module path is a name, not text: it reads as structure.
  for (const imp of parseImports(tokens)) {
    const k = tokenIndexFrom(tokens, imp.first.start);
    const path = itemAt(tokens, k + 1);
    if (path?.kind === "string")
      push(path.start, path.end, { type: "module", modifiers: ["imported"] }, false);
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}
