import type {
  CodeEditorCompletionScope,
  CodeEditorContextCompletion,
  CodeEditorCompletionSymbol,
  CodeEditorCompletionMember,
} from "../../platform/renderer/code-editor-contract.ts";
import {
  completionChain,
  completionMembersAt,
  completionSymbolsAt,
} from "../../platform/renderer/code-editor-completion.ts";
import { inLiteralOrComment } from "../../platform/renderer/code-editor-expression.ts";
import { completionMatch } from "./editor-completion-match.ts";

type ContextOption = CodeEditorCompletionMember & { readonly apply: string | undefined };
export type CompletionOption =
  | CodeEditorCompletionSymbol
  | CodeEditorCompletionMember
  | ContextOption;
export interface EditorCompletion {
  readonly from: number;
  readonly to: number;
  readonly options: readonly CompletionOption[];
  readonly selected: number;
}

/** Uses the same application vocabulary and chain resolution as the original
 * browser editor. The model owns filtering and acceptance in both renderers. */
export function editorCompletion(
  document: string,
  at: number,
  scope: CodeEditorCompletionScope | null | undefined,
  explicit: boolean,
  context?: CodeEditorContextCompletion | null,
): EditorCompletion | null {
  const start = at === 0 ? 0 : document.lastIndexOf("\n", at - 1) + 1;
  const prefix = document.slice(start, at);
  const line = document.slice(0, start).split("\n").length;
  const contextFrom =
    context && context.line === line && context.col >= 1 ? start + context.col - 1 : -1;
  const own =
    context &&
    contextFrom >= start &&
    contextFrom <= at &&
    (context.inString ? /^\w*$/ : /^"?\w*$/).test(document.slice(contextFrom, at))
      ? context.options.map(
          (option): CompletionOption => ({
            name: option.label,
            apply: option.apply,
            detail: option.detail,
            kind: "property",
          }),
        )
      : [];
  const ownResult = (): EditorCompletion | null => {
    const query = document.slice(contextFrom, at);
    const options = own.filter((option) => completionMatch(option.name, query) !== null);
    return options.length ? { from: contextFrom, to: at, options, selected: 0 } : null;
  };
  if (
    (own.length > 0 && context?.exclusive) ||
    !scope?.symbols.length ||
    inLiteralOrComment(prefix)
  )
    return ownResult();
  const chain =
    /[A-Za-z_]\w*(?:\[[^[\]]*\])*(?:\.[A-Za-z_]\w*(?:\([^()]*\))?(?:\[[^[\]]*\])*)*\.\w*$/.exec(
      prefix,
    )?.[0];
  const word = /[A-Za-z_]\w*$/.exec(prefix)?.[0];
  let candidates: readonly CompletionOption[];
  let query: string;
  if (chain) {
    const dot = chain.lastIndexOf(".");
    candidates = completionMembersAt(scope, completionChain(chain.slice(0, dot)), line) ?? [];
    query = chain.slice(dot + 1);
  } else {
    if (!word && !explicit) return ownResult();
    candidates = completionSymbolsAt(scope, line);
    query = word ?? "";
  }
  const options = candidates
    .map((option) => ({ option, score: completionMatch(option.name, query) }))
    .filter((item): item is { option: CompletionOption; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score || a.option.name.localeCompare(b.option.name))
    .map((item) => item.option);
  const contextual = ownResult();
  if (contextual)
    return contextual.from === at - query.length
      ? { ...contextual, options: [...contextual.options, ...options] }
      : contextual;
  return options.length ? { from: at - query.length, to: at, options, selected: 0 } : null;
}
