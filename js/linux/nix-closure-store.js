// nix-closure-store.js — a read-only /nix 9P backend that serves a REAL Nix
// closure at its REAL store paths (unlike nix-store.js, which re-hashes with a
// synthetic scheme). Built from the store.json manifest:
//   { "<relpath-under-/nix>": {t:"d"} | {t:"f",x,d:<base64>} | {t:"l",to:<target>} }
// Mounted by the guest as aname=nix and used as an overlay lowerdir; the symlink
// forest resolves because symlinks are stored as MemVfs alias records and the 9P
// server answers Treadlink (server.js). Parent dirs are created as needed — the
// manifest does not emit every intermediate directory.
import { MemVfs } from "./ninep/mem-vfs.js";

function erofs(op) {
  const e = new Error("EROFS: " + op + " on a read-only store");
  // @ts-ignore — server.js maps .code -> Linux errno
  e.code = "EROFS";
  return e;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Ensure all ancestor directories of `path` exist in `fs` (mkdir -p semantics).
 * `path` must be an absolute path like "/a/b/c"; creates "/a" and "/a/b" if absent.
 * Uses `_mkdirSync` which is idempotent for existing folders.
 * @param {MemVfs} fs
 * @param {string} path absolute path whose parent dirs to ensure
 */
function mkdirP(fs, path) {
  // Collect all ancestor paths (excluding root "/")
  const segs = path.replace(/^\//, "").split("/");
  // We want to mkdir every prefix except the last segment (the entry itself).
  for (let i = 1; i < segs.length; i++) {
    const ancestor = "/" + segs.slice(0, i).join("/");
    // _mkdirSync throws EEXIST if the path is a non-folder, but returns
    // the record if it's already a folder — safe to call unconditionally.
    try {
      fs._mkdirSync(ancestor);
    } catch (e) {
      // @ts-ignore
      if (e.code !== "EEXIST") throw e;
      // EEXIST on a folder is fine (already exists); on a non-folder it's a
      // real conflict that should propagate.
    }
  }
}

/**
 * @param {string} manifestUrl URL of store.json.
 * @returns {Promise<any>} a read-only VFS (stat/list/readBlob; EROFS mutations)
 *   rooted at /nix (export root). `storePaths` lists the /nix/store/<...> dirs.
 */
export async function createNixClosureStore(manifestUrl) {
  const r = await fetch(manifestUrl);
  if (!r.ok)
    throw new Error("nix-closure-store: HTTP " + r.status + " for " + manifestUrl);
  const manifest = await r.json();

  const fs = new MemVfs();
  const storePaths = [];

  // Insert shallow-first so parents precede children — reduces the number of
  // mkdirP calls needed (parents are often explicit in the manifest for top-level
  // store paths, but not always for intermediate directories).
  const keys = Object.keys(manifest).sort(
    (a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1),
  );

  for (const rel of keys) {
    const e = manifest[rel];
    const path = "/" + rel;

    // Ensure all ancestor directories exist (manifest omits many intermediate dirs).
    mkdirP(fs, path);

    if (e.t === "d") {
      // Explicit directory entry — create it (idempotent if mkdirP already made it).
      fs._mkdirSync(path);
      if (/^\/store\/[^/]+$/.test(path)) {
        storePaths.push("/nix" + path);
      }
    } else if (e.t === "l") {
      // Symlink → MemVfs alias record with `target` field.
      fs._writeSync(path, { type: "alias", target: e.to });
    } else if (e.t === "f") {
      // File → MemVfs file record with `bytes`. The executable bit (e.x) is noted
      // in the manifest but the 9P server (server.js modeOf) always reports 0755
      // for regular files, so no per-file mode storage is needed.
      fs._writeSync(path, {
        type: "file",
        bytes: b64ToBytes(e.d),
        mime: "application/octet-stream",
      });
    }
  }

  return {
    stat: (p) => fs.stat(p),
    list: (p) => fs.list(p),
    // MemVfs.readBlob returns a Blob; unwrap to Uint8Array so callers (including
    // the test's TextDecoder.decode and the 9P server's readBytes helper) get raw
    // bytes without needing an extra await .arrayBuffer() everywhere.
    async readBlob(p) {
      const blob = await fs.readBlob(p);
      return new Uint8Array(await blob.arrayBuffer());
    },
    async write() {
      throw erofs("write");
    },
    async mkdir() {
      throw erofs("mkdir");
    },
    async remove() {
      throw erofs("remove");
    },
    async rename() {
      throw erofs("rename");
    },
    async symlink() {
      throw erofs("symlink");
    },
    isWritablePath: () => false,
    storePaths,
  };
}
