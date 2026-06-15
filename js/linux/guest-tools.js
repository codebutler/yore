// guest-tools.js — a lazy, read-only 9P export that serves large guest tool
// binaries (e.g. nix.wasm) to the Linux guest WITHOUT loading them at boot.
//
// Registered as its own `aname` in boot.js's multi-export server (Phase E/N1
// infra); pc-init mounts it read-only (e.g. at /opt/bin). The bytes are fetched
// on the FIRST readBlob — i.e. when the guest exec()s the tool — so an idle
// Linux session, or one that never runs the tool, never pays for a 25 MB
// download. The 9P server's sizeOf() also resolves size via readBlob (server.js),
// so a tool's size is discovered lazily from the cached Blob too.
//
// Surface: the same async VFS the 9P server consumes — stat/list/readBlob, with
// every mutation rejected EROFS (these are immutable, content-fixed binaries).
//
// tools: { [name]: { url } }  — a flat directory of files at the export root;
// `url` is fetched (and cached) on first access. `name` is the in-guest filename.

function vfsError(code, path) {
  const e = new Error(code + ": " + path);
  // @ts-ignore — augmenting Error with a code, like js/vfs/index.js does
  e.code = code;
  return e;
}

const norm = (path) => (path || "/").replace(/^\/+/, "").replace(/\/+$/, "");

/**
 * @param {Record<string, { url: string }>} tools
 * @param {{ onProgress?: (ev: { tool: string, loaded: number, total: number, done?: boolean, error?: boolean }) => void }} [opts]
 *   onProgress reports the lazy first-fetch of each (large) tool binary so the UI
 *   can show a loading indicator (#141 — the first `nix`/`clang` exec downloads
 *   tens of MB). Fired per body chunk; `done` on completion, `error` on failure.
 */
export function createGuestTools(tools = {}, opts = {}) {
  const names = Object.keys(tools);
  const onProgress = opts.onProgress;
  /** @type {Map<string, Promise<Blob>>} name → in-flight/cached fetch */
  const cache = new Map();

  // Fetch a tool binary, streaming the body so download progress can be
  // reported (the bytes are the bulk of a first-exec's wall time). Falls back to
  // a plain blob() when there's no reader (or no listener).
  const fetchWithProgress = async (name, url) => {
    const r = await fetch(url);
    if (!r.ok) throw vfsError("EIO", url + " (HTTP " + r.status + ")");
    if (!onProgress || !r.body) return r.blob();
    const total = Number(r.headers.get("content-length")) || 0;
    const reader = r.body.getReader();
    const chunks = [];
    let loaded = 0;
    onProgress({ tool: name, loaded, total });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      onProgress({ tool: name, loaded, total });
    }
    onProgress({ tool: name, loaded, total: total || loaded, done: true });
    return new Blob(chunks);
  };

  // A fixed mtime: these binaries are immutable per session, so a constant keeps
  // the derived 9P qid version stable (server.js derives it from modifiedAt).
  const MTIME = 1_700_000_000_000;

  const fileRec = (name) => ({
    id: "guest-tool:" + name,
    type: "file",
    name,
    path: "/" + name,
    mime: "application/wasm",
    modifiedAt: MTIME,
  });
  const rootRec = () => ({
    id: "guest-tool:/",
    type: "folder",
    name: "",
    path: "/",
    modifiedAt: MTIME,
  });
  const rofs = (op) => async (path) => {
    throw vfsError("EROFS", "cannot " + op + " " + path + " (read-only guest tools)");
  };

  return {
    async stat(path) {
      const p = norm(path);
      if (p === "") return rootRec();
      return tools[p] ? fileRec(p) : null;
    },
    async list(path) {
      const p = norm(path);
      if (p !== "") throw vfsError("ENOTDIR", path);
      return names.map(fileRec);
    },
    async readBlob(path) {
      const p = norm(path);
      const t = tools[p];
      if (!t) throw vfsError("ENOENT", path);
      if (!cache.has(p)) {
        cache.set(
          p,
          fetchWithProgress(p, t.url).catch((e) => {
            cache.delete(p); // allow a retry on the next exec
            onProgress?.({ tool: p, loaded: 0, total: 0, error: true });
            throw e;
          }),
        );
      }
      return cache.get(p);
    },
    write: rofs("write"),
    mkdir: rofs("mkdir"),
    move: rofs("move"),
    remove: rofs("remove"),
  };
}
