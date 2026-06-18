// ctl-device.js — a synthetic "device" VFS backend (docs/linux.md §10).
//
// Files that are *behavior*, not storage — the Unix/Plan 9 /dev–/proc–/sys
// model: **read generates, write acts.** Mounted (by the linux service) at
// /Ctl, it's how the sandboxed Linux guest drives the desktop: `echo calc >
// /mnt/pc/Ctl/open` launches an app, `cat /mnt/pc/Ctl/clipboard` reads the
// clipboard, `echo hi > /mnt/pc/Ctl/notify` posts a notification.
//
// It implements the standard VFS backend contract (the sub-path-based shape in
// js/vfs/static-fs.js: name/init/stat/list/read/readBlob/write/isWritablePath),
// so the 9P server (vendor/linux-wasm/runtime/ninep/server.js) stays a *pure* bridge — it just
// does vfs.write('/Ctl/open', …); the side effect lives here, in the node's
// handler. `readBlob` is delegated by the dispatcher (js/vfs/index.js) so reads
// compute fresh each time (no record/caching layer).
//
// Pure + dependency-injected (no openApp/clipboard import) so it loads headless
// under `bun test`; the real desktop seams are wired by installDefaults(seams)
// at boot.
//
// Write semantics note: the VFS has no partial write, so the 9P server does
// whole-file read-modify-write. Combined with the guest's `>` redirection
// (O_TRUNC, which the server honors on open), each command write arrives as the
// exact bytes written this session. Command nodes (open/notify) treat an empty
// write as a no-op (the truncate artifact); data nodes (clipboard) take it
// literally (clears).

const enc = new TextEncoder();
const dec = new TextDecoder();

function ctlError(code, path) {
  const e = new Error(code + ": " + path);
  // @ts-ignore — augment Error with a code like the rest of the VFS
  e.code = code;
  return e;
}

function normSub(sub) {
  if (!sub || sub === "/") return "/";
  return sub.startsWith("/") ? sub : "/" + sub;
}
function baseName(sub) {
  return sub === "/" ? "" : sub.slice(sub.lastIndexOf("/") + 1);
}

// Coerce a value a read-handler returned (string | Uint8Array | null) to bytes.
function toBytes(v) {
  if (v == null) return new Uint8Array(0);
  if (v instanceof Uint8Array) return v;
  return enc.encode(String(v));
}

// Pull the bytes out of whatever record shape a writer handed us (the 9P
// server writes a `file` record with a Blob; direct callers/tests may pass
// `body`/`bytes`).
async function recordBytes(record) {
  if (!record) return new Uint8Array(0);
  if (record.bytes instanceof Uint8Array) return record.bytes;
  if (record.blob instanceof Blob) return new Uint8Array(await record.blob.arrayBuffer());
  if (typeof record.body === "string") return enc.encode(record.body);
  return new Uint8Array(0);
}

/**
 * Create a /Ctl device backend instance.
 * @param {{ now?: () => number }} [opts]
 */
export function createCtlDevice(opts = {}) {
  const now = opts.now || Date.now;
  /** @type {Map<string, { read?: () => any, write?: (text: string, bytes: Uint8Array) => any }>} */
  const nodes = new Map();

  /** Register a node handler. `sub` is mount-relative ('/open'). */
  function registerDevice(sub, handler) {
    nodes.set(normSub(sub), handler);
  }
  function clearDevices() {
    nodes.clear();
  }

  function deviceRecord(sub) {
    return { type: "device", name: baseName(sub), path: sub, size: 0, modifiedAt: now() };
  }
  function rootRecord() {
    return { type: "folder", name: "", path: "/", modifiedAt: now() };
  }

  const backend = {
    name: "ctlFS",
    async init() {},

    // Writable iff the addressed node has a write handler. The dispatcher
    // gates mutations on this before calling write(); '/' and read-only nodes
    // are not writable.
    isWritablePath(sub) {
      const n = nodes.get(normSub(sub));
      return !!(n && n.write);
    },

    async stat(sub) {
      const s = normSub(sub);
      if (s === "/") return rootRecord();
      return nodes.has(s) ? deviceRecord(s) : null;
    },

    async read(sub) {
      const r = await this.stat(sub);
      if (!r) throw ctlError("ENOENT", sub);
      return r;
    },

    async list(sub) {
      const s = normSub(sub);
      if (s !== "/") return []; // flat namespace for now (a future /Proc could nest)
      return [...nodes.keys()].map((k) => deviceRecord(k));
    },

    // Read generates fresh — the dispatcher delegates here (no record cache).
    async readBlob(sub) {
      const n = nodes.get(normSub(sub));
      if (!n || !n.read) return new Blob([]); // write-only / unknown → empty
      return new Blob([/** @type {any} */ (toBytes(await n.read()))]);
    },

    // Write acts. A handler may throw a coded Error (→ the guest sees the
    // errno); a successful fire-and-forget returns normally.
    async write(sub, record) {
      const s = normSub(sub);
      const n = nodes.get(s);
      if (!n) throw ctlError("ENOENT", s);
      if (!n.write) throw ctlError("EROFS", s);
      const bytes = await recordBytes(record);
      await n.write(dec.decode(bytes), bytes);
      return deviceRecord(s);
    },

    // Device nodes are synthetic — no persistent ids.
    ownsId() {
      return false;
    },
    async statById() {
      return null;
    },
    async pathFor() {
      return null;
    },
  };

  /**
   * Register the standard desktop devices with injected seams.
   * @param {{
   *   openApp: (id: string) => any, openPath: (p: string) => any,
   *   isAppId: (s: string) => boolean,
   *   getClipboard: () => any, setClipboard: (s: string) => any,
   *   notify: (s: string) => any,
   * }} seams
   */
  function installDefaults(seams) {
    registerDevice("/open", {
      write: async (text) => {
        const a = text.trim();
        if (!a) return; // truncate artifact / empty command → no-op
        return seams.isAppId(a) ? seams.openApp(a) : seams.openPath(a);
      },
    });
    registerDevice("/clipboard", {
      read: () => seams.getClipboard(), // computed fresh on every read
      write: async (text) => seams.setClipboard(text), // empty clears (data node)
    });
    registerDevice("/notify", {
      write: async (text) => {
        const t = text.trim();
        if (t) return seams.notify(t);
      },
    });
  }

  return { backend, registerDevice, clearDevices, installDefaults, nodes };
}
