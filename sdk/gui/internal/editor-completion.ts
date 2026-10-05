import type {
  CodeEditorCompletionScope,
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

export type CompletionOption = CodeEditorCompletionSymbol | CodeEditorCompletionMember;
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
): EditorCompletion | null {
  if (!scope?.symbols.length) return null;
  const start = at === 0 ? 0 : document.lastIndexOf("\n", at - 1) + 1;
  const prefix = document.slice(start, at);
  if (inLiteralOrComment(prefix)) return null;
  const line = document.slice(0, start).split("\n").length;
  const chain = /[A-Za-z_]\w*(?:\[[^[\]]*\])*(?:\.[A-Za-z_]\w*(?:\[[^[\]]*\])*)*\.\w*$/.exec(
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
    if (!word && !explicit) return null;
    candidates = completionSymbolsAt(scope, line);
    query = word ?? "";
  }
  const options = candidates
    .map((option) => ({ option, score: completionMatch(option.name, query) }))
    .filter((item): item is { option: CompletionOption; score: number } => item.score !== null)
    .sort((a, b) => b.score - a.score || a.option.name.localeCompare(b.option.name))
    .map((item) => item.option);
  return options.length ? { from: at - query.length, to: at, options, selected: 0 } : null;
}
