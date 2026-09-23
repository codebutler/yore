// The completion vocabulary every Wren script editor offers (Scribe, Slide's
// button scripts): the Wren stdlib's classes plus every scriptable app's.
// Building it fetches the stdlib sources, so it is built once and shared —
// a cross-app service cache, not app state. A failed fetch resolves to an
// empty scope (completion is a convenience) and is retried on the next call.

import type { CodeEditorCompletionScope } from "../../sdk/gui/toolkit.ts";
import { APPS } from "../app-registry.ts";
import { loadStdlibSource } from "../wren/stdlib.ts";
import { buildCompletionScope } from "./dictionary-model.ts";

let scope: Promise<CodeEditorCompletionScope> | null = null;

export function loadScriptCompletionScope(): Promise<CodeEditorCompletionScope> {
  return (scope ||= loadStdlibSource()
    .then((source) => buildCompletionScope(APPS, source))
    .catch((e: unknown) => {
      console.error("[scripting] completion scope unavailable:", e);
      scope = null;
      return { symbols: [] };
    }));
}
