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

export function createGuestTools(tools = {}) {
  const names = Object.keys(tools);
  /** @type {Map<string, Promise<Blob>>} name → in-flight/cached fetch */
  const cache = new Map();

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
          fetch(t.url).then((r) => {
            if (!r.ok) {
              cache.delete(p); // allow a retry on the next exec
              throw vfsError("EIO", t.url + " (HTTP " + r.status + ")");
            }
            return r.blob();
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
