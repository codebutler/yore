// How a completion scope answers a caret — pure, renderer-neutral, bun-tested.
// The CodeMirror realization calls these; an application's language service
// tests its scopes through the same functions, so what the editor offers is
// exactly what the service computed.

import type {
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
} from "./code-editor-contract.ts";

function visibleOn(symbol: CodeEditorCompletionSymbol, line: number): boolean {
  return !symbol.lines || (line >= symbol.lines.from && line <= symbol.lines.to);
}

/** The symbols a bare word may complete to on a 1-based line: one per name,
 *  the innermost scoped one when several are visible. */
export function completionSymbolsAt(
  scope: CodeEditorCompletionScope,
  line: number,
): CodeEditorCompletionSymbol[] {
  const byName = new Map<string, CodeEditorCompletionSymbol>();
  for (const symbol of scope.symbols) {
    if (!visibleOn(symbol, line)) continue;
    const prior = byName.get(symbol.name);
    if (!prior || (symbol.lines && (!prior.lines || symbol.lines.from >= prior.lines.from)))
      byName.set(symbol.name, symbol);
  }
  return [...byName.values()];
}

/** What `a.b.` offers on a line: the first name's members, then each next
 *  name's `type`'s members. A `[]` step (a subscript, `list[0].`) goes to
 *  the current type's `element`. Null when the chain leaves the scope. */
export function completionMembersAt(
  scope: CodeEditorCompletionScope,
  chain: readonly string[],
  line: number,
): readonly CodeEditorCompletionMember[] | null {
  const [first, ...rest] = chain;
  if (!first) return null;
  const types = new Map((scope.types ?? []).map((t) => [t.name, t]));
  const symbol = completionSymbolsAt(scope, line).find((s) => s.name === first);
  if (!symbol) return null;
  let type: string | undefined = symbol.type;
  let members: readonly CodeEditorCompletionMember[] | undefined = type
    ? types.get(type)?.members
    : symbol.members;
  for (const name of rest) {
    if (name === "[]") type = type ? types.get(type)?.element : undefined;
    else type = members?.find((m) => m.name === name)?.type;
    members = type ? types.get(type)?.members : undefined;
  }
  return members ?? null;
}

/** A chain as the text before a completion's dot spells it, subscripts as
 *  `[]` steps: `Contacts.all[0]` → Contacts, all, []. */
export function completionChain(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/\.(?![^[]*\])/)) {
    const name = /^[A-Za-z_]\w*/.exec(part)?.[0];
    if (!name) return [];
    out.push(name);
    const subscripts = part.slice(name.length).match(/\[[^\]]*\]/g) ?? [];
    for (let i = 0; i < subscripts.length; i++) out.push("[]");
  }
  return out;
}
