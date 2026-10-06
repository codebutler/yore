// The imports a written type needs. A class named in an annotation is a use
// of the class (docs/superpowers/plans/2026-09-29-wren-type-hints.md § 5.1):
// `e as PressSample(of Button)` needs `import "gui/toolkit" for PressSample,
// Button` like any other use, or `not-imported` reports it. Whatever writes a
// typed head for the user (Wrench's handler stubs) writes its imports with
// it, through here.

import { tokenize } from "../outline.ts";
import { IMPORTABLE_MODULES } from "../reference.ts";
import { importedNames, importInsertion } from "./imports.ts";

let modules: Map<string, string> | null = null;

/** The module a library class is imported from, or null (a core class, or
 *  one the program declares). */
export function classModule(name: string): string | null {
  if (!modules) {
    modules = new Map();
    for (const [module, classes] of Object.entries(IMPORTABLE_MODULES))
      for (const c of classes) if (!modules.has(c)) modules.set(c, module);
  }
  return modules.get(name) ?? null;
}

/** The class names a written type mentions (`PressSample(of Button) or
 *  Null` → PressSample, Button, Null). */
export function typeClassNames(type: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(type))
    if (t.kind === "ident" && /^[A-Z]/.test(t.text) && !out.includes(t.text)) out.push(t.text);
  return out;
}

/** `source` with an import for each of `classes` that a module defines and
 *  no import brings in yet — added to the module's import line when it has
 *  one, else as a new line after the last import. */
export function ensureImports(source: string, classes: readonly string[]): string {
  let out = source;
  for (const name of classes) {
    const module = classModule(name);
    if (!module) continue;
    const tokens = tokenize(out);
    if (importedNames(tokens).has(name)) continue;
    const span = importInsertion(out, tokens, module, name);
    out = out.slice(0, span.start) + span.text + out.slice(span.end);
  }
  return out;
}
