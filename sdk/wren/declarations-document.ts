// docs/wren/declarations/<module>.wren (docs/superpowers/plans/2026-09-29-
// wren-type-hints.md § 6.3, slice T9b): each generated module as body-less
// annotated Wren — its records, then its classes with their typed heads and
// descriptions. A function of the registered descriptors, like
// SIGNATURES.md; written and checked by scripts/build-wren-bindings.mjs.
// The language service never parses these (it loads the descriptors): they
// are for reading, and declarations.test.ts holds them to the descriptors.

import { GENERATED_MODULES } from "./generated/index.ts";
import { descriptorClassDoc } from "./reference.ts";
import { classSource, recordSource } from "./language/declaration-source.ts";
import { bindingLangClass, classRecords } from "./language/library.ts";
import type { LangClass, Type } from "./language/types.ts";

export const DECLARATIONS_DIR = "docs/wren/declarations";

/** The repo path of a module's declaration file. */
export function declarationPath(module: string): string {
  return `${DECLARATIONS_DIR}/${module}.wren`;
}

/** Every generated module's declaration file, by repo path. A record is
 *  declared in the first module (by path) whose classes name it. */
export function declarationFiles(): Map<string, string> {
  const files = new Map<string, string>();
  const declared = new Set<string>();
  // A record twinned with a value class is declared by the class.
  const classNames = new Set(
    GENERATED_MODULES.flatMap((m) =>
      m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [d.name])),
    ),
  );
  const modules = [...GENERATED_MODULES].sort((a, b) => a.path.localeCompare(b.path));
  for (const m of modules) {
    const classes: LangClass[] = [];
    for (const desc of m.descriptors) {
      if (desc.kind === "topic") continue;
      classes.push(bindingLangClass(desc, descriptorClassDoc(desc)));
    }
    if (!classes.length) continue;
    const records = new Map<string, Type>();
    for (const cls of classes) classRecords(cls, records);
    const out = [
      `// import "${m.path}" for …`,
      "//",
      "// Generated from the TypeScript source by bun run build:wren-bindings:",
      "// body-less annotated Wren, for reading. The VM never compiles it.",
    ];
    for (const [name, rec] of [...records].sort(([a], [b]) => a.localeCompare(b))) {
      if (declared.has(name) || classNames.has(name) || rec.kind !== "record") continue;
      declared.add(name);
      out.push("", ...recordSource(rec));
    }
    for (const cls of classes) out.push("", ...classSource(cls).lines);
    files.set(declarationPath(m.path), `${out.join("\n")}\n`);
  }
  return files;
}
