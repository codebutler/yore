// import "std/canonical" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Deterministic JSON for signed records and content addresses. Object keys
// are sorted recursively using JavaScript's UTF-16 order; numbers use JSON's
// spelling. Undefined object properties are omitted. Values JSON would lose
// are rejected so a signer and verifier cannot disagree about their meaning.
class Canonical {
  // Encode an object or array as deterministic JSON text.
  static json(value as Any) as String
}
