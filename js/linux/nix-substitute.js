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
// Compression is pluggable: `substitutePath`/`substituteClosure` take
// `opts.decompressors` ({ [Compression value]: async bytes=>bytes }). `none` is
// built in; `xz` is provided by js/linux/nix-decompress.js (wrapping the
// vendored liblzma-wasm), injected at the call site so this module stays a pure
// leaf (headless under `bun test`, no wasm). Trust is verified on THREE legs:
// `Sig:` (a pinned trusted key vouched for the narinfo — opt-in via
// `opts.trustedKeys`, js/linux/nix-signature.js), `FileHash`/`FileSize` (the
// download is intact), and `NarHash`/`NarSize` (the unpacked NAR matches) —
// what makes pulling from an untrusted cache safe.
//
// Scope (boundaries still explicit):
//   - Only `none` + `xz` decompressors ship; zstd/bzip2 slot in by adding an
//     entry to the injected decompressor map.
//   - The realized files feed nix-store.js's `createNixStoreFromPaths`, which
//     places them at the narinfo's StorePath verbatim (the cache is
//     authoritative for the path — we don't recompute it).

import { decodeNar, nodeToFiles } from "./nar.js";
import { nixBase32Encode } from "./nix-base32.js";
import { verifyNarInfoSig } from "./nix-signature.js";

/**
 * SHA-256 of bytes as a Nix `sha256:<nixbase32>` hash string. Used for both
 * `NarHash:` (over the decompressed NAR) and `FileHash:` (over the download).
 */
export async function narHash(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "sha256:" + nixBase32Encode(digest);
}

/** Built-in decompressors: `none` is identity (the file already IS the NAR). */
const DEFAULT_DECOMPRESSORS = { none: async (b) => b };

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
 *   fileSize:number, sigs:string[] }}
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
    /** @type {string[]} */ sigs: [], // a narinfo may carry several Sig: lines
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
        info.sigs.push(val);
        break;
      default:
        break; // ignore unknown keys (CA, etc.)
    }
  }
  if (!info.storePath) throw new Error("parseNarInfo: missing StorePath");
  return info;
}

/**
 * @typedef {{
 *   narInfo(h:string):Promise<string|null>,
 *   fetchNar(url:string):Promise<Uint8Array>,
 * }} BinaryCache
 * @typedef {{
 *   decompressors?: Record<string, (b:Uint8Array)=>Promise<Uint8Array>>,
 *   trustedKeys?: string[],
 * }} SubstituteOpts
 */

/**
 * Realize a single store path from the cache: fetch → verify the download
 * (`FileHash`/`FileSize`) → decompress (`Compression`) → verify the NAR
 * (`NarHash`/`NarSize`) → decode.
 * @param {string} hash the 32-char store-path hash
 * @param {BinaryCache} cache
 * @param {SubstituteOpts} [opts] `decompressors` maps a `Compression` value to a
 *   decoder (`none` built in, inject `xz`); `trustedKeys` (`<name>:<base64
 *   pubkey>`), when non-empty, require a valid narinfo `Sig:` from one of them.
 * @returns {Promise<{ storePath:string, dir:string, files:Record<string,Uint8Array>, references:string[], narHash:string }>}
 */
export async function substitutePath(hash, cache, opts = {}) {
  const decompressors = opts.decompressors || DEFAULT_DECOMPRESSORS;
  const text = await cache.narInfo(hash);
  if (!text) throw new Error("substitute: " + hash + " is not in the cache");
  const info = parseNarInfo(text);

  // 0. If trusted keys are pinned, require a valid signature over the narinfo
  //    BEFORE downloading anything — a cache we don't trust gets no further.
  if (opts.trustedKeys && opts.trustedKeys.length) {
    if (!(await verifyNarInfoSig(info, opts.trustedKeys))) {
      throw new Error(
        "substitute: no trusted signature for " +
          info.storePath +
          " (signatures: " +
          (info.sigs.join(", ") || "none") +
          ")",
      );
    }
  }

  // 1. Verify the downloaded (possibly compressed) file before trusting it.
  const fileBytes = await cache.fetchNar(info.url);
  if (info.fileSize && fileBytes.length !== info.fileSize) {
    throw new Error(
      "substitute: FileSize mismatch for " +
        info.storePath +
        " (want " +
        info.fileSize +
        ", got " +
        fileBytes.length +
        ")",
    );
  }
  if (info.fileHash) {
    const fh = await narHash(fileBytes);
    if (fh !== info.fileHash) {
      throw new Error(
        "substitute: FileHash mismatch for " +
          info.storePath +
          " (want " +
          info.fileHash +
          ", got " +
          fh +
          ")",
      );
    }
  }

  // 2. Decompress to the raw NAR via the injected decompressor for this format.
  const comp = (info.compression || "none").toLowerCase();
  const decompress = decompressors[comp];
  if (!decompress) {
    throw new Error(
      "substitute: unsupported NAR compression " +
        JSON.stringify(comp) +
        " (no decompressor provided — inject one via opts.decompressors, e.g. js/linux/nix-decompress.js for xz)",
    );
  }
  const narBytes = await decompress(fileBytes);

  // 3. Verify the decompressed NAR against NarHash/NarSize (the store invariant).
  if (info.narSize && narBytes.length !== info.narSize) {
    throw new Error(
      "substitute: NarSize mismatch for " +
        info.storePath +
        " (want " +
        info.narSize +
        ", got " +
        narBytes.length +
        ")",
    );
  }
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
 * Realize a whole closure: substitute `rootRef` and everything in its
 * transitive `References`, deduped. The result feeds `createNixStoreFromPaths`
 * directly.
 * @param {string} rootRef a store path, basename, or bare hash to start from
 * @param {BinaryCache} cache
 * @param {SubstituteOpts} [opts] threaded to every `substitutePath` (so the
 *   whole closure shares one decompressor map)
 * @returns {Promise<Array<{ storePath:string, dir:string, files:Record<string,Uint8Array> }>>}
 */
export async function substituteClosure(rootRef, cache, opts = {}) {
  const seen = new Map(); // hash -> realized entry
  const queue = [storeHash(rootRef)];
  while (queue.length) {
    const h = queue.pop();
    if (seen.has(h)) continue;
    const entry = await substitutePath(h, cache, opts);
    seen.set(h, entry);
    for (const ref of entry.references) {
      const rh = storeHash(ref);
      if (rh !== h && !seen.has(rh)) queue.push(rh);
    }
  }
  return [...seen.values()];
}
