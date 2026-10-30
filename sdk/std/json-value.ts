// A value JSON can carry: what a script's Map/List/String/Num/Bool/null is
// on the TypeScript side. APIs that store or send arbitrary script data
// (Storage, the script bus, Apps.tell's arguments) take and return this, so
// their signatures say what crosses instead of `unknown`; the Wren binding
// generator maps it to any Wren value (sdk/wren/gen/program.ts).

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** JSON data before object properties with undefined have been omitted. */
export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue | undefined };
