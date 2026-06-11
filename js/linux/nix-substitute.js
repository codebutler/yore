// nix-substitute.js — the minimal Nix *substituter* (#74, docs/linux.md §3,
// Phase E/N2). A substituter realizes a store path by fetching a pre-built copy
// from a binary cache instead of building it — the mechanism `nix copy` /
// `nix-store --realise` use against cache.nixos.org. This is the seam that lets
// the /nix store (nix-store.js, N1) be *populated from a cache* rather than
// hand-seeded.
//
// The flow for one store path, given its hash:
//   1. fetch `<hash>.narinfo` — text metadata (StorePath, URL, NarHash, …)
//   2. fetch the NAR it points at
//   3. verify the NAR's SHA-256 against the narinfo's `NarHash:` (integrity —
//      the cache is untrusted; this is what makes "download instead of build"
//      safe)
//   4. decode the NAR (nar.js) into a file tree
//   5. recurse over `References:` to realize the whole closure
//
// The cache is abstracted so this stays headless + transport-agnostic
// (`bun test` uses an in-memory cache; a real run would HTTP-fetch):
//   cache = { async narInfo(hash) -> string|null, async fetchNar(url) -> Uint8Array }
//
// Scope (minimal spike — boundaries are explicit, not silent):
//   - Compression: only `none`. Real caches serve `nar.xz`; an xz/zstd decoder
//     is a vendoring follow-up (the NAR-hash check here is over the *decoded*
//     NAR, so it slots in unchanged once decompression is added).
//   - Signature (`Sig:`) verification is not done — trust is "whoever serves the
//     cache". Ed25519 narinfo-sig checking is the next integrity layer.
//   - The realized files feed nix-store.js's `createNixStoreFromPaths`, which
//     places them at the narinfo's StorePath verbatim (the cache is
//     authoritative for the path — we don't recompute it).

import { decodeNar, nodeToFiles } from "./nar.js";
import { nixBase32Encode } from "./nix-base32.js";

/** SHA-256 of bytes as a Nix `sha256:<nixbase32>` hash string. */
export async function narHash(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "sha256:" + nixBase32Encode(digest);
}

const STORE_PREFIX = "/nix/store/";
/** The 32-char hash part of a store path or basename. */
export function storeHash(pathOrName) {
  const base = pathOrName.startsWith(STORE_PREFIX)
    ? pathOrName.slice(STORE_PREFIX.length)
    : pathOrName;
  return base.slice(0, 32);
}

/**
 * Parse a `.narinfo` (RFC-822-ish `Key: value` lines) into an object.
 * @param {string} text
 * @returns {{ storePath:string, url:string, compression:string, narHash:string,
 *   narSize:number, references:string[], deriver:string, fileHash:string,
 *   fileSize:number, sig:string }}
 */
export function parseNarInfo(text) {
  const info = {
    storePath: "",
    url: "",
    compression: "none",
    narHash: "",
    narSize: 0,
    references: [],
    deriver: "",
    fileHash: "",
    fileSize: 0,
    sig: "",
  };
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    const val = line.slice(i + 1).trim();
    switch (key) {
      case "StorePath":
        info.storePath = val;
        break;
      case "URL":
        info.url = val;
        break;
      case "Compression":
        info.compression = val;
        break;
      case "NarHash":
        info.narHash = val;
        break;
      case "NarSize":
        info.narSize = Number(val) || 0;
        break;
      case "References":
        info.references = val ? val.split(/\s+/).filter(Boolean) : [];
        break;
      case "Deriver":
        info.deriver = val;
        break;
      case "FileHash":
        info.fileHash = val;
        break;
      case "FileSize":
        info.fileSize = Number(val) || 0;
        break;
      case "Sig":
        info.sig = val;
        break;
      default:
        break; // ignore unknown keys (CA, etc.)
    }
  }
  if (!info.storePath) throw new Error("parseNarInfo: missing StorePath");
  return info;
}

/**
 * Realize a single store path from the cache: fetch + integrity-check + decode.
 * @param {string} hash the 32-char store-path hash
 * @param {{ narInfo(h:string):Promise<string|null>, fetchNar(url:string):Promise<Uint8Array> }} cache
 * @returns {Promise<{ storePath:string, dir:string, files:Record<string,Uint8Array>, references:string[], narHash:string }>}
 */
export async function substitutePath(hash, cache) {
  const text = await cache.narInfo(hash);
  if (!text) throw new Error("substitute: " + hash + " is not in the cache");
  const info = parseNarInfo(text);
  const comp = (info.compression || "none").toLowerCase();
  if (comp !== "none") {
    throw new Error(
      "substitute: unsupported NAR compression " +
        JSON.stringify(comp) +
        " (this spike handles 'none'; xz/zstd decompression is a vendoring follow-up)",
    );
  }
  const narBytes = await cache.fetchNar(info.url);
  const got = await narHash(narBytes);
  if (info.narHash && got !== info.narHash) {
    throw new Error(
      "substitute: NAR hash mismatch for " +
        info.storePath +
        " (want " +
        info.narHash +
        ", got " +
        got +
        ")",
    );
  }
  const files = nodeToFiles(decodeNar(narBytes));
  return {
    storePath: info.storePath,
    dir: info.storePath.replace(STORE_PREFIX, ""),
    files,
    references: info.references,
    narHash: got,
  };
}

/**
 * Realize a whole closure: substitute `rootHash` and everything in its
 * transitive `References`, deduped. The result feeds
 * `createNixStoreFromPaths` directly.
 * @param {string} rootRef a store path, basename, or bare hash to start from
 * @param {{ narInfo(h:string):Promise<string|null>, fetchNar(url:string):Promise<Uint8Array> }} cache
 * @returns {Promise<Array<{ storePath:string, dir:string, files:Record<string,Uint8Array> }>>}
 */
export async function substituteClosure(rootRef, cache) {
  const seen = new Map(); // hash -> realized entry
  const queue = [storeHash(rootRef)];
  while (queue.length) {
    const h = queue.pop();
    if (seen.has(h)) continue;
    const entry = await substitutePath(h, cache);
    seen.set(h, entry);
    for (const ref of entry.references) {
      const rh = storeHash(ref);
      if (rh !== h && !seen.has(rh)) queue.push(rh);
    }
  }
  return [...seen.values()];
}
