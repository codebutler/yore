// Re-export surface for js/identity.ts (Nostr secp256k1 / BIP-340 Schnorr).
// Bundled by vendor/build.sh into vendor/noble-secp/noble-secp.mjs.
export {
  schnorr,
  getPublicKey,
  getSharedSecret,
  utils,
  hashes,
  Point,
} from "@noble/secp256k1";
