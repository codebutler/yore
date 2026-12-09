// Re-export surface for sdk/system/smb/internal/crypto.ts (MD5 + HMAC-MD5 for NTLMv2).
// Bundled by vendor/build.sh into vendor/noble-hashes/noble-hashes.mjs.
export { md5 } from "@noble/hashes/legacy.js";
export { hmac } from "@noble/hashes/hmac.js";
