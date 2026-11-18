// channel.js — resolve a disc package's CURRENT version + digest from a remote
// `latest.json` pointer instead of a baked-in registry row (issue #297).
//
// Standard disc packages historically pinned {version,bytes,sha256,url} in
// sdk/system/packages/internal/registry.js, and the "Rebuild Omnia disc" workflow committed new
// digests back to the repo. That commit-back is racy (it push-contends with
// every other merge to main during the ~25-min build — issue #297's failure)
// and couples a republish to a gh-pages redeploy.
//
// A "channel" package instead keeps only STATIC metadata in the registry
// (pkgId / title / isoName / volumeName + a seed url/digest) and resolves the
// live version + digest at runtime from `packages/<id>/latest.json` on R2,
// served no-cache by the preview Worker. Republishing becomes pure R2 writes
// (upload the versioned .iso, overwrite latest.json) — no commit, no deploy,
// no race. This is the generic form of the `linux` channel
// (sdk/system/packages/internal/linux-channel.js) for registry-listed discs.
//
// latest.json shape (the `linux` channel shares it — that unification is now done;
// linux's extra minEngine/nixCacheBaseUrl fields are read at boot by linux-channel.js):
//   { "version": <number|string>, "image": { "url": <string>, "bytes": <number>, "sha256": <hex> } }
//
// Pure leaf module: deps (getPackage / fetch / stat) are injected, so it loads
// clean and unit-tests headless under `bun test`.

import type { PackageEntry } from "./registry.ts";

const CHANNEL_BASE = "https://pc-previews.eric-c6b.workers.dev/packages";
const DISCS_DIR = "/Home/Library/Discs";

// The offline fallback only needs the fields recorded on an installed disc's
// VFS record — a stat() dependency only has to satisfy this shape.
interface OfflineDiscStat {
  pkgVersion?: number | string;
  size?: number;
  sha256?: string;
}

// The shape of packages/<id>/latest.json (see sdk/system/packages/internal/registry.ts's
// header comment). Fetched as opaque JSON, so it's validated by
// isLatestPointer before use rather than trusted blindly.
interface LatestPointer {
  version: number | string;
  image: { url: string; bytes: number; sha256: string };
  minEngine?: number;
}

function isLatestPointer(v: unknown): v is LatestPointer {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (!o.image) return false;
  const versionType = typeof o.version;
  return versionType === "number" || versionType === "string";
}

export type ResolvedPackageEntry = PackageEntry & {
  minEngine?: number;
  /** Nothing can be installed: no latest.json could be read, no disc is
   *  installed, and the registry seed is empty (bytes 0 — the registry's
   *  "not yet published" row). A browser cannot tell a missing pointer from
   *  an unreachable host (the host's 404 carries no CORS header), so this is
   *  also what an offline desktop reports for such a row; either way the
   *  seed has nothing to download. */
  unpublished?: true;
};

/**
 * Resolve a package id to the installer entry installCore consumes.
 *
 * Non-channel packages return their static registry row unchanged. Channel
 * packages overlay the live {version,url,bytes,sha256} from latest.json, with a
 * graceful fallback chain:
 *   - online + latest.json present → the channel values;
 *   - offline but the disc is installed → the installed disc's recorded
 *     version/sha, so it still mounts;
 *   - latest.json missing/unreachable and nothing installed → the static row,
 *     so a freshly-listed channel still installs its seed version before the
 *     first latest.json is published.
 *
 * @param {string} pkgId
 * @param {Object} [deps]
 * @param {(id:string)=>PackageEntry} [deps.getPackage] defaults to registry.getPackage
 * @param {typeof fetch} [deps.fetchImpl]      defaults to global fetch
 * @param {(p:string)=>Promise<OfflineDiscStat|null>} [deps.stat] VFS stat for the offline path
 * @returns {Promise<ResolvedPackageEntry>}
 */
export async function resolvePackageEntry(
  pkgId: string,
  deps: {
    getPackage?: (id: string) => PackageEntry;
    fetchImpl?: typeof fetch;
    stat?: (p: string) => Promise<OfflineDiscStat | null>;
  } = {},
): Promise<ResolvedPackageEntry> {
  const getPackage = deps.getPackage || (await import("./registry.ts")).getPackage;
  const row = getPackage(pkgId);
  if (!row.channel) return row;

  const fetchImpl = deps.fetchImpl || fetch;
  try {
    const resp = await fetchImpl(`${CHANNEL_BASE}/${pkgId}/latest.json`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${String(resp.status)}`);
    const m: unknown = await resp.json();
    // version is a number for the in-repo disc channels (omnia/atlas) and a
    // content-hash string for the cross-repo `linux` channel — accept both.
    if (!isLatestPointer(m)) {
      throw new Error("malformed latest.json");
    }
    return {
      ...row,
      version: m.version,
      url: m.image.url,
      bytes: m.image.bytes,
      sha256: m.image.sha256,
      // The linux channel publishes minEngine in its latest.json; carry it
      // through so the row's `preflight` hook can run the install-time
      // engine-ABI guard (#401). Other channels don't set it → untouched.
      ...(m.minEngine != null ? { minEngine: m.minEngine } : {}),
    };
  } catch {
    // Offline (or no pointer yet): reuse the installed disc if present so it
    // still mounts without a network round-trip.
    const installed = deps.stat ? await deps.stat(`${DISCS_DIR}/${String(row.isoName)}`) : null;
    if (installed && installed.pkgVersion) {
      return {
        ...row,
        version: installed.pkgVersion,
        bytes: installed.size || row.bytes,
        sha256: installed.sha256 || row.sha256,
      };
    }
    // Nothing published, nothing installed → seed from the static row; an
    // empty seed (bytes 0) has nothing to install.
    return row.bytes ? row : { ...row, unpublished: true };
  }
}
