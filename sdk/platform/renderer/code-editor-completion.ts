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
 *  name's `type`'s members. Null when the chain leaves the scope. */
export function completionMembersAt(
  scope: CodeEditorCompletionScope,
  chain: readonly string[],
  line: number,
): readonly CodeEditorCompletionMember[] | null {
  const [first, ...rest] = chain;
  if (!first) return null;
  const types = new Map((scope.types ?? []).map((t) => [t.name, t.members]));
  const symbol = completionSymbolsAt(scope, line).find((s) => s.name === first);
  if (!symbol) return null;
  let members: readonly CodeEditorCompletionMember[] | undefined = symbol.type
    ? types.get(symbol.type)
    : symbol.members;
  for (const name of rest) {
    const member = members?.find((m) => m.name === name);
    members = member?.type ? types.get(member.type) : undefined;
  }
  return members ?? null;
}
