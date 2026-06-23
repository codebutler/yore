// Disc package installer. ensureDisc(pkgId) is the only seam apps call:
// it resolves the registry entry, and if the .iso isn't already in
// /Home/Library/Discs/ it runs the Setup wizard (fetch → verify → write →
// mount), otherwise it re-mounts instantly. The pure orchestration lives
// in installCore() with injected deps so it unit-tests headless; ensureDisc
// wires the real VFS / iso-mount / installer-app deps via dynamic import.

export class CancelError extends Error {
  /** @param {string} pkgId */
  constructor(pkgId) {
    super(`Install cancelled: ${pkgId}`);
    this.name = "CancelError";
    this.pkgId = pkgId;
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {{ signal?: AbortSignal, onProgress?: (loaded:number, total:number)=>void }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function downloadStream(fetchImpl, url, { signal, onProgress } = {}) {
  const resp = await fetchImpl(url, { signal });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const DISCS_DIR = "/Home/Library/Discs";

/**
 * @param {import('./registry.js').PackageEntry} entry
 * @param {{
 *   stat: (p:string)=>Promise<any>,
 *   mkdirp: (p:string)=>Promise<void>,
 *   write: (p:string, rec:any)=>Promise<any>,
 *   mountIso: (rec:any, opts:{base:string})=>Promise<string>,
 *   verify: (bytes:Uint8Array, sha:string)=>Promise<boolean>,
 *   ui: any,
 *   fetchImpl?: typeof fetch,
 *   unmountExisting?: (id:string)=>boolean,
 * }} deps
 * @returns {Promise<string>}
 */
export async function installCore(entry, deps) {
  const { stat, mkdirp, write, mountIso, verify, ui, fetchImpl = fetch, unmountExisting } = deps;
  const isoPath = `${DISCS_DIR}/${entry.isoName}`;

  const existing = await stat(isoPath);
  if (existing) {
    if (existing.pkgVersion === entry.version) {
      return mountIso(existing, { base: "/Discs" });
    }
    const choice = await ui.confirmUpdate({ title: entry.title, totalBytes: entry.bytes });
    if (choice === "keep") return mountIso(existing, { base: "/Discs" });
    // User chose update: drop any stale session mount before re-downloading,
    // since mountIso dedups by source id and would otherwise return the old blob.
    await unmountExisting?.(existing.id);
    // else: fall through and (re)download, overwriting the stale file.
  }

  for (;;) {
    const { signal } = await ui.begin({ title: entry.title, totalBytes: entry.bytes });
    try {
      const bytes = await downloadStream(fetchImpl, entry.url, {
        signal,
        onProgress: (loaded) => ui.progress(loaded),
      });
      if (!(await verify(bytes, entry.sha256))) throw new Error("Checksum mismatch");
      await mkdirp(DISCS_DIR);
      const rec = await write(isoPath, {
        type: "file",
        blob: new Blob([/** @type {any} */ (bytes)], { type: "application/x-iso9660-image" }),
        mime: "application/x-iso9660-image",
        size: bytes.length,
        kind: "disc",
        origName: entry.isoName,
        icon: "px-cd",
        pkgVersion: entry.version,
        versioning: false,
      });
      // Mount before finish() so the Finish screen truthfully reflects a
      // mounted disc (finish() may block on the user clicking Finish).
      const mountPath = await mountIso(rec, { base: "/Discs" });
      await ui.finish();
      return mountPath;
    } catch (err) {
      if (err && err.name === "AbortError") throw new CancelError(entry.pkgId);
      const action = await ui.fail(String((err && err.message) || err));
      if (action === "cancel") throw new CancelError(entry.pkgId);
      // action === "retry": loop again.
    }
  }
}

/** @type {Map<string, Promise<string>>} */
const inflight = new Map();

/** Recursive mkdir over the VFS, ignoring already-existing segments. */
function makeMkdirp(vfs) {
  return async (dir) => {
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += "/" + p;
      if (!(await vfs.stat(cur))) {
        await vfs.mkdir(cur, cur === dir ? { icon: "px-folder" } : undefined);
      }
    }
  };
}

/**
 * Ensure the disc for `pkgId` is installed and mounted; returns its
 * /Discs/<volume> path. Runs the Setup wizard only when a fetch is needed.
 * Concurrent calls for the same pkgId share one in-flight promise.
 * @param {string} pkgId
 * @returns {Promise<string>}
 */
export function ensureDisc(pkgId) {
  if (inflight.has(pkgId)) return /** @type {Promise<string>} */ (inflight.get(pkgId));
  const work = (async () => {
    const { getPackage } = await import("./registry.js");
    const { verifyBytes } = await import("./verify.js");
    const vfs = await import("../vfs/index.js");
    const { mountIso, ejectBySourceId } = await import("../vfs/iso-mount.js");
    const { loadAppModule } = await import("../app-registry.js");

    const entry = getPackage(pkgId);
    const installer = await loadAppModule("installer");
    const ui = installer.installerUI();

    return installCore(entry, {
      stat: vfs.stat,
      mkdirp: await makeMkdirp(vfs),
      write: vfs.write,
      mountIso,
      verify: verifyBytes,
      ui,
      unmountExisting: ejectBySourceId,
    });
  })();
  inflight.set(pkgId, work);
  return work.finally(() => inflight.delete(pkgId));
}
