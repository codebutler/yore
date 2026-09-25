// Type sibling for yaml.mjs — tsc auto-discovers `.d.mts` next to `.mjs`
// imports. Declares only the surface entry.mjs re-exports, and only the
// parse options pc passes (the package is not a root devDependency).

export interface ParseOptions {
  /** The YAML version a document without a `%YAML` directive is read as. */
  readonly version?: "1.1" | "1.2";
  /** "core" = YAML 1.2's JSON-compatible tags (no yes/no booleans). */
  readonly schema?: "core" | "json" | "failsafe";
  /** Throw on a mapping that repeats a key. */
  readonly uniqueKeys?: boolean;
  /** Aliases a document may expand before parsing gives up. */
  readonly maxAliasCount?: number;
  readonly prettyErrors?: boolean;
}

export function parse(src: string, options?: ParseOptions): unknown;
