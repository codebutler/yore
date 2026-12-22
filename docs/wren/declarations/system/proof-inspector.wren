// import "system/proof-inspector" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The system's own view of a signed proof: it verifies the signature again
// and shows the signer's key and the signed payload.
class ProofInspector {
  // Opens the system's view of a signed proof (verified again here) and waits
  // until it is closed.
  static inspectProof(proof as String or SignedProof)
}
