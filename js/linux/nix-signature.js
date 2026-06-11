// nix-signature.js — narinfo `Sig:` verification (#74, docs/linux.md §3, Phase
// E/N2). The third leg of the substituter's trust model: `FileHash` proves the
// download is intact, `NarHash` proves the unpacked NAR matches, and `Sig:`
// proves a *trusted key* vouched for the (storePath, narHash, narSize, refs)
// tuple — i.e. that this content really is what `cache.nixos.org` (or whoever
// you pinned) published. This is Nix's `trusted-public-keys` model.
//
// Byte-exact to Nix (`libstore` `ValidPathInfo::fingerprint` / `verify`):
//   - The signed message ("fingerprint") is
//       "1;" <storePath> ";" <narHash> ";" <narSize> ";" <ref1>,<ref2>,...
//     where narHash is the `sha256:<nixbase32>` string and the references are
//     the FULL store paths (the narinfo lists basenames; we expand them).
//   - A `Sig:` is `<key-name>:<base64 ed25519 signature>`; a trusted key is
//     `<key-name>:<base64 ed25519 public key>` (32 raw bytes). A narinfo is
//     trusted iff at least one of its signatures verifies under a trusted key
//     of the same name.
//
// Ed25519 via WebCrypto (the same primitive js/identity.js uses) — pure,
// dependency-light (no wasm, no DOM), so it loads headless under `bun test`.

/** The real cache.nixos.org public key, for callers pinning the upstream cache. */
export const CACHE_NIXOS_ORG_KEY = "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=";

const STORE_PREFIX = "/nix/store/";

/**
 * The Nix "fingerprint" — the exact string a `Sig:` signs. References are the
 * narinfo's basenames expanded to full store paths.
 * @param {{ storePath:string, narHash:string, narSize:number, references:string[] }} info
 * @returns {string}
 */
export function fingerprint(info) {
  const refs = (info.references || []).map((r) =>
    r.startsWith(STORE_PREFIX) ? r : STORE_PREFIX + r,
  );
  return `1;${info.storePath};${info.narHash};${info.narSize};${refs.join(",")}`;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// WebCrypto wants BufferSource; our Uint8Arrays are ArrayBuffer-backed, but the
// JSDoc `Uint8Array` type widens to ArrayBufferLike (SharedArrayBuffer) under
// the page's cross-origin isolation — cast at the crypto boundary.
const bs = (u8) => /** @type {BufferSource} */ (u8);

/**
 * Split a `name:base64payload` token (a trusted key or a `Sig:`) into its parts.
 * @param {string} token
 * @returns {{ name: string, bytes: Uint8Array } | null}
 */
export function parseKeyToken(token) {
  const i = token.indexOf(":");
  if (i < 0) return null;
  const name = token.slice(0, i).trim();
  const b64 = token.slice(i + 1).trim();
  if (!name || !b64) return null;
  try {
    return { name, bytes: b64ToBytes(b64) };
  } catch {
    return null;
  }
}

/**
 * Verify a narinfo's signatures against a set of trusted public keys.
 * @param {{ storePath:string, narHash:string, narSize:number, references:string[], sigs:string[] }} info
 * @param {string[]} trustedKeys each `<name>:<base64 ed25519 pubkey>`
 * @returns {Promise<boolean>} true iff ≥1 signature verifies under a trusted key
 */
export async function verifyNarInfoSig(info, trustedKeys) {
  if (!trustedKeys || !trustedKeys.length) return false;
  // Index trusted keys by name (a cache may publish several key generations).
  /** @type {Map<string, Uint8Array[]>} */
  const byName = new Map();
  for (const tk of trustedKeys) {
    const p = parseKeyToken(tk);
    if (!p) continue;
    const list = byName.get(p.name) || [];
    list.push(p.bytes);
    byName.set(p.name, list);
  }
  const msg = new TextEncoder().encode(fingerprint(info));
  for (const sigToken of info.sigs || []) {
    const sig = parseKeyToken(sigToken);
    if (!sig) continue;
    const keys = byName.get(sig.name);
    if (!keys) continue; // signed by a key we don't trust — ignore this sig
    for (const keyBytes of keys) {
      try {
        const key = await crypto.subtle.importKey("raw", bs(keyBytes), { name: "Ed25519" }, false, [
          "verify",
        ]);
        if (await crypto.subtle.verify({ name: "Ed25519" }, key, bs(sig.bytes), bs(msg)))
          return true;
      } catch {
        // malformed key/sig bytes — treat as non-verifying, try the next
      }
    }
  }
  return false;
}
