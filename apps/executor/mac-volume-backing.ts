// macVolumeBacking — the sidecar-aware SyncVfs backing behind Executor's /mac
// volume (docs/vfs-sync-api-plan.md § Executor). It is the per-guest half of
// the servicer's layer ③: the worker-hosted engine's VFSFS mounts (Strategy A
// — createVfsFs over a futex SyncVfsClient, apps/executor/
// executor-worker.ts) issue synchronous FS ops over the futex transport; this
// object services them against the real desktop VFS, synthesizing the
// BasiliskII sidecar helper files the classic-Mac local volume reads natively.
//
// It wraps `vfsSyncBacking(vfs, "/mac")` for ordinary files/dirs and overlays the
// two virtual helper dirs Executor's local volume probes per record
// (sdk/system/files/internal/plugins/classic-mac/basilisk-sidecars.ts):
//
//   <dir>/.finf/<Name>  — 16-byte big-endian FInfo (type/creator/flags)
//   <dir>/.rsrc/<Name>  — the record's resource fork, raw bytes
//
// Reads SYNTHESIZE these from the owning record's Mac xattrs + `forks.rsrc` on
// demand, so a Filer-side xattr edit is simply visible on the guest's next read
// — the old outbound seed (`collectSidecarFiles`) AND inbound push
// (`pushSidecars` + `vfs.subscribe`) machinery of the mirror driver both
// disappear. Guest WRITES to a sidecar accumulate (read-modify-write, since the
// transport is range-based and there is no close op) and fold back into the
// owning record's fields after a short debounce, exactly as the mirror's
// `scheduleSidecarFold` did — one-directional now, no echo suppression.
//
// Dependency-injected (the `vfs` API is passed, not imported) so it loads clean
// headless and is bun-testable over a fake VFS — the same leaf-module discipline
// as vfsSyncBacking. DOM-free: registered in tsconfig.nodom.json.

import { normPath } from "../../sdk/system/kernel/wasi.ts";
import { vfsSyncBacking, type VfsSyncBacking, type VfsBackingApi } from "../../sdk/lib/wasm-fs.ts";
import { encodeFInfo, decodeFInfo } from "../../sdk/system/files/mac.ts";

/** Debounce before a guest-written sidecar folds into the owning record — long
 * enough to coalesce a chunked fork write into one `vfs.patch` (one version),
 * matching the mirror driver's 300ms. */
const FOLD_DEBOUNCE_MS = 300;

/** A VFS record as this backing reads it: the loose entry `vfs.stat`/`vfs.list`
 * return, narrowed to the Mac fields the sidecars are built from. */
export interface MacRecord {
  name?: string;
  type?: string;
  size?: number;
  macType?: string;
  macCreator?: string;
  finderFlags?: number;
  forks?: Record<string, Blob | undefined> | null;
}

/** The slice of js/vfs this backing drives: the `VfsBackingApi` vfsSyncBacking
 * needs, widened so `stat`/`list` surface the Mac xattr fields, plus `patch`
 * (used to fold a sidecar write into the owning record's xattrs/forks). */
export interface MacVfsApi extends VfsBackingApi {
  stat(path: string): Promise<MacRecord | null>;
  list(path: string): Promise<MacRecord[]>;
  patch(path: string, fields: object): Promise<unknown>;
}

/** The sidecar reader also supports reading through EOF when length is omitted. */
export interface MacVolumeBacking extends VfsSyncBacking {
  /** Stores what the guest wrote to forks and types and is still held here. */
  settle(): Promise<void>;
  read(path: string, offset: number, length?: number): Promise<Uint8Array>;
}

type SidecarKind = "rsrc" | "finf";

// What a mount-relative guest path denotes.
type Parsed =
  | { kind: "plain" }
  | { kind: "dir"; scKind: SidecarKind; parentRel: string } // the .rsrc/.finf helper dir itself
  | { kind: "file"; scKind: SidecarKind; ownerRel: string }; // .rsrc/<N> or .finf/<N>

function parse(rel: string): Parsed {
  const parts = normPath(rel).split("/").filter(Boolean);
  const n = parts.length;
  if (n >= 1 && (parts[n - 1] === ".rsrc" || parts[n - 1] === ".finf")) {
    return {
      kind: "dir",
      scKind: parts[n - 1] === ".rsrc" ? "rsrc" : "finf",
      parentRel: parts.slice(0, n - 1).join("/"),
    };
  }
  if (n >= 2 && (parts[n - 2] === ".rsrc" || parts[n - 2] === ".finf")) {
    return {
      kind: "file",
      scKind: parts[n - 2] === ".rsrc" ? "rsrc" : "finf",
      ownerRel: [...parts.slice(0, n - 2), parts[n - 1]].join("/"),
    };
  }
  return { kind: "plain" };
}

/** Does this record carry the given sidecar kind? */
function bears(rec: MacRecord, kind: SidecarKind): boolean {
  if (rec.type === "folder") return false;
  if (kind === "rsrc") {
    const rsrc = rec.forks?.rsrc;
    return rsrc instanceof Blob && rsrc.size > 0;
  }
  return typeof rec.macType === "string" && typeof rec.macCreator === "string";
}

function finfBytes(rec: MacRecord): Uint8Array | null {
  if (typeof rec.macType !== "string" || typeof rec.macCreator !== "string") return null;
  return encodeFInfo({
    macType: rec.macType,
    macCreator: rec.macCreator,
    finderFlags: rec.finderFlags ?? 0,
  });
}

async function rsrcBytes(rec: MacRecord): Promise<Uint8Array | null> {
  const rsrc = rec.forks?.rsrc;
  if (!(rsrc instanceof Blob) || rsrc.size === 0) return null;
  return new Uint8Array(await rsrc.arrayBuffer());
}

/**
 * Build the sidecar-aware /mac backing. `rootDir` is the absolute VFS path the
 * mount maps to (Executor: "/mac" ↔ /Home/Library/executor/Mac). Ordinary paths pass
 * through to a plain `vfsSyncBacking`; `.finf`/`.rsrc` paths are handled here.
 */
export function macVolumeBacking(vfs: MacVfsApi, rootDir = "/mac"): MacVolumeBacking {
  const inner = vfsSyncBacking(vfs, rootDir);
  const root = rootDir === "/" ? "" : rootDir.replace(/\/+$/, "");
  const abs = (rel: string): string => {
    const p = normPath(rel);
    return p === "/" ? root || "/" : root + p;
  };

  // Pending guest sidecar writes: `<kind>:<ownerRel>` → the accumulated bytes,
  // not yet folded into the record. Reads prefer this over the synthesized
  // value so a mid-write read is self-consistent.
  const pending = new Map<string, Uint8Array>();
  const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; fold: () => void }>();
  const folding = new Set<Promise<void>>();
  const foldKey = (ownerRel: string, kind: SidecarKind): string => kind + ":" + ownerRel;

  const record = (ownerRel: string): Promise<MacRecord | null> =>
    vfs.stat(abs(ownerRel)).catch(() => null);
  const children = (parentRel: string): Promise<MacRecord[]> =>
    vfs.list(abs(parentRel)).catch(() => [] as MacRecord[]);

  async function anyChildBears(parentRel: string, kind: SidecarKind): Promise<boolean> {
    for (const c of await children(parentRel)) if (bears(c, kind)) return true;
    return false;
  }

  // Current bytes of a sidecar: an in-flight write wins, else synthesize from
  // the owning record (null = the record carries no such fork/info → ENOENT).
  async function sidecarBytes(ownerRel: string, kind: SidecarKind): Promise<Uint8Array | null> {
    const p = pending.get(foldKey(ownerRel, kind));
    if (p) return p;
    const rec = await record(ownerRel);
    if (!rec || rec.type === "folder") return null;
    return kind === "rsrc" ? await rsrcBytes(rec) : finfBytes(rec);
  }

  function scheduleFold(ownerRel: string, kind: SidecarKind): void {
    const key = foldKey(ownerRel, kind);
    clearTimeout(timers.get(key)?.timer);
    const now = () => {
      timers.delete(key);
      const folded = fold(ownerRel, kind).finally(() => folding.delete(folded));
      folding.add(folded);
    };
    timers.set(key, { timer: setTimeout(now, FOLD_DEBOUNCE_MS), fold: now });
  }

  async function fold(ownerRel: string, kind: SidecarKind): Promise<void> {
    const key = foldKey(ownerRel, kind);
    const bytes = pending.get(key) ?? null; // identity-checked below (a newer write replaces it)
    const ownerPath = abs(ownerRel);
    try {
      const rec = await record(ownerRel);
      if (!rec || rec.type === "folder") return; // no owner (yet) — drop
      if (kind === "rsrc") {
        const forks: Record<string, Blob> = {};
        for (const [name, blob] of Object.entries(rec.forks ?? {}))
          if (blob instanceof Blob) forks[name] = blob;
        if (bytes && bytes.length) forks.rsrc = new Blob([bytes.slice() as BlobPart]);
        else delete forks.rsrc;
        await vfs.patch(ownerPath, { forks: Object.keys(forks).length ? forks : null });
      } else {
        const info = decodeFInfo(bytes);
        if (info) await vfs.patch(ownerPath, info); // deleted/garbled finf → keep prior fields
      }
    } catch (e) {
      console.warn("[executor] sidecar fold failed:", ownerRel, e);
    } finally {
      // Only clear if a newer write hasn't superseded this one (each write
      // stores a fresh array, so identity distinguishes them).
      if (pending.get(key) === bytes) pending.delete(key);
    }
  }

  // Read-modify-write of a sidecar accumulator, then (re)arm its fold.
  async function writeSidecar(
    ownerRel: string,
    kind: SidecarKind,
    offset: number,
    bytes: Uint8Array,
  ): Promise<number> {
    const key = foldKey(ownerRel, kind);
    const cur = pending.get(key) ?? (await sidecarBytes(ownerRel, kind)) ?? new Uint8Array(0);
    const start = Math.max(0, offset | 0);
    const out = new Uint8Array(Math.max(cur.length, start + bytes.length));
    out.set(cur);
    out.set(bytes, start);
    pending.set(key, out);
    scheduleFold(ownerRel, kind);
    return bytes.length;
  }

  return {
    async stat(path) {
      const s = parse(path);
      if (s.kind === "plain") return inner.stat(path);
      if (s.kind === "dir")
        return (await anyChildBears(s.parentRel, s.scKind)) ? { type: "dir", size: 0 } : null;
      const b = await sidecarBytes(s.ownerRel, s.scKind);
      return b ? { type: "file", size: b.length } : null;
    },

    async list(path) {
      const s = parse(path);
      if (s.kind === "file") return []; // a sidecar file is not a directory
      if (s.kind === "dir") {
        const out: Array<{ name: string; type: "file" | "dir" }> = [];
        for (const c of await children(s.parentRel))
          if (typeof c.name === "string" && c.name && bears(c, s.scKind))
            out.push({ name: c.name, type: "file" });
        return out;
      }
      // Plain dir: the real listing, plus the helper dirs when this folder has
      // any sidecar-bearing child (so the guest's readdir + isHidden matches
      // the layout the seed used to materialize).
      const rel = normPath(path).replace(/^\//, "");
      const out = await inner.list(path);
      if (await anyChildBears(rel, "rsrc")) out.push({ name: ".rsrc", type: "dir" });
      if (await anyChildBears(rel, "finf")) out.push({ name: ".finf", type: "dir" });
      return out;
    },

    async read(path, offset, length) {
      // The transport always passes a finite argLen; a caller (a test) may omit
      // it — treat that as read-to-end, matching SyncVfsClient.read's default.
      const len = length === undefined ? Infinity : length;
      const s = parse(path);
      if (s.kind === "plain") return inner.read(path, offset, len);
      if (s.kind !== "file") return new Uint8Array(0);
      const all = (await sidecarBytes(s.ownerRel, s.scKind)) ?? new Uint8Array(0);
      const start = Math.max(0, offset | 0);
      const end =
        len === Infinity ? all.length : Math.min(all.length, start + Math.max(0, len | 0));
      return all.slice(start, Math.max(start, end));
    },

    async write(path, offset, bytes) {
      const s = parse(path);
      if (s.kind === "plain") return inner.write(path, offset, bytes);
      if (s.kind !== "file") return bytes.length; // write to a helper dir: swallow
      return writeSidecar(s.ownerRel, s.scKind, offset, bytes);
    },

    async truncate(path, size) {
      const s = parse(path);
      if (s.kind === "plain") return inner.truncate(path, size);
      if (s.kind !== "file") return;
      const key = foldKey(s.ownerRel, s.scKind);
      const cur =
        pending.get(key) ?? (await sidecarBytes(s.ownerRel, s.scKind)) ?? new Uint8Array(0);
      const n = Math.max(0, size | 0);
      const out = new Uint8Array(n);
      out.set(cur.subarray(0, Math.min(cur.length, n)));
      pending.set(key, out);
      scheduleFold(s.ownerRel, s.scKind);
    },

    async mkdir(path) {
      const s = parse(path);
      if (s.kind === "plain") return inner.mkdir(path);
      // The guest creating a .rsrc/.finf helper dir (or a nonsensical file-as-
      // dir): success no-op — sidecars are virtual, materialized by records.
    },

    async remove(path) {
      const s = parse(path);
      if (s.kind === "plain") return inner.remove(path);
      if (s.kind === "file") {
        // Deleting a sidecar clears the corresponding field on the owner.
        pending.set(foldKey(s.ownerRel, s.scKind), new Uint8Array(0));
        scheduleFold(s.ownerRel, s.scKind);
      }
      // Removing the helper dir itself: no-op (it's virtual).
    },

    async move(src, dst) {
      const a = parse(src);
      const b = parse(dst);
      if (a.kind === "plain" && b.kind === "plain") return inner.move(src, dst);
      // A rename touching a sidecar: fold the source clear and, if the
      // destination is a sidecar, write its current bytes there. Degenerate in
      // practice (the guest renames records, not their forks) — best-effort.
      if (a.kind === "file") {
        pending.set(foldKey(a.ownerRel, a.scKind), new Uint8Array(0));
        scheduleFold(a.ownerRel, a.scKind);
      }
      if (b.kind === "file") {
        const bytes = a.kind === "file" ? await sidecarBytes(a.ownerRel, a.scKind) : null;
        pending.set(foldKey(b.ownerRel, b.scKind), bytes ?? new Uint8Array(0));
        scheduleFold(b.ownerRel, b.scKind);
      }
    },

    invalidatePath(absPath) {
      inner.invalidatePath(absPath);
    },

    async settle() {
      for (const { timer, fold: now } of timers.values()) {
        clearTimeout(timer);
        now();
      }
      await Promise.all(folding);
    },

    invalidateAll() {
      inner.invalidateAll();
      pending.clear();
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
