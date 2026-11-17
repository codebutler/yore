import { defined as checkedInvariant } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// A unit's `import "m" for A, B as C` statements, and where adding one goes.
// Every generated class is reached only through its module's import
// (sdk/wren/stdlib.ts), so the diagnostics (not-imported), the Add Import
// action and import-adding completion all read and write imports through
// this one place. Pure: tokens in, spans out.

import type { Token } from "../outline.ts";

export interface ImportStatement {
  readonly module: string;
  /** The names it binds in the importer: an alias (`as C`) when there is
   *  one, with the variable it imports. */
  readonly names: readonly {
    readonly name: string;
    readonly source: string;
    readonly token: Token;
  }[];
  /** The `import` keyword. */
  readonly first: Token;
  /** The statement's last token (a name list grows after it). */
  readonly last: Token;
}

/** A unit's import statements, in order. */
export function parseImports(tokens: readonly Token[]): ImportStatement[] {
  const out: ImportStatement[] = [];
  for (let j = 0; j < tokens.length; j++) {
    if (
      checkedInvariant(tokens[j], "required tokens[j]").text !== "import" ||
      checkedInvariant(tokens[j], "required tokens[j]").kind !== "ident"
    )
      continue;
    const path = itemAt(tokens, j + 1);
    if (path?.kind !== "string") continue;
    const module = path.text.replace(/^"|"$/g, "");
    const names: { name: string; source: string; token: Token }[] = [];
    let m = j + 2;
    if (tokens[m]?.text === "for") {
      m++;
      while (tokens[m]?.kind === "ident") {
        const source = checkedInvariant(tokens[m], "required tokens[m]");
        m++;
        let bound = source;
        if (tokens[m]?.text === "as" && tokens[m + 1]?.kind === "ident") {
          bound = checkedInvariant(tokens[m + 1], "required tokens[m + 1]");
          m += 2;
        }
        names.push({ name: bound.text, source: source.text, token: bound });
        if (tokens[m]?.text !== ",") break;
        m++;
      }
    }
    out.push({
      module,
      names,
      first: checkedInvariant(tokens[j], "required tokens[j]"),
      last: checkedInvariant(tokens[m - 1], "required tokens[m - 1]"),
    });
  }
  return out;
}

/** The names a unit's imports bring into scope. */
export function importedNames(tokens: readonly Token[]): Set<string> {
  const out = new Set<string>();
  for (const i of parseImports(tokens)) for (const n of i.names) out.add(n.name);
  return out;
}

/** Offsets that are part of an import statement (its module string and
 *  names): a use there is the import itself. */
export function importSpans(tokens: readonly Token[]): Array<[number, number]> {
  return parseImports(tokens).map((i) => [i.first.start, i.last.end]);
}

/** The edit that imports `name` from `module`: appended to an existing
 *  `import "module" for …`, else a new line after the last import (or at
 *  the top). */
export function importInsertion(
  source: string,
  tokens: readonly Token[],
  module: string,
  name: string,
): { start: number; end: number; text: string } {
  const imports = parseImports(tokens);
  const existing = imports.find((i) => i.module === module && i.names.length > 0);
  if (existing) return { start: existing.last.end, end: existing.last.end, text: `, ${name}` };
  const lastImport = itemAt(imports, imports.length - 1);
  const at = lastImport ? source.indexOf("\n", lastImport.last.end) + 1 || source.length : 0;
  const line = `import "${module}" for ${name}\n`;
  return { start: at, end: at, text: at === source.length && at > 0 ? `\n${line}` : line };
}
