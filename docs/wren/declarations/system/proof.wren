// import "system/proof" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A flattened JWS carrying one signed payload.
class SignedProof {
  // Encoded integrity-protected algorithm and key identifier.
  protected as String

  // Encoded original payload bytes.
  payload as String

  // Encoded BIP-340 signature.
  signature as String
}
