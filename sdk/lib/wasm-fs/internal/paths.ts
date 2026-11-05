// Pure path/coalescing helpers for the VFS ↔ Emscripten FS bridge
// (sdk/lib/wasm-fs.js). Leaf module — no DOM, no storage — so the
// logic every wasm app's sync path depends on is bun-testable.

/**
 * Strip an emscripten trackingDelegate path ("/A.TXT", "./SUB/B.TXT")
 * to a root-relative path ("A.TXT", "SUB/B.TXT"). Returns "" for root.
 * @param {string} p
 */
export function toRel(p: string) {
  let s = String(p || "");
  if (s.startsWith("./")) s = s.slice(2);
  else if (s.startsWith("/")) s = s.slice(1);
  return s;
}

/**
 * A path is user content (vs an engine-owned virtual dir) when its
 * first segment isn't one of `sysDirs`.
 * @param {string} rel
 * @param {Set<string>} sysDirs
 */
export function isUserPath(rel: string, sysDirs: Set<string>) {
  if (!rel) return false;
  const first = rel.split("/")[0];
  return first === undefined || !sysDirs.has(first);
}

/**
 * @param {Uint8Array | null | undefined} a
 * @param {Uint8Array | null | undefined} b
 */
export function bytesEqual(a: Uint8Array | null | undefined, b: Uint8Array | null | undefined) {
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A change reported by the emscripten FS trackingDelegate, already
 * normalized to root-relative user paths (null = non-user side of a
 * move).
 */
export type FsChange =
  | { kind: "write" | "delete"; path: string }
  | { kind: "move"; from: string | null; to: string | null };

/**
 * Coalescing accumulator for outbound (wasm → VFS) changes. Repeated
 * writes to one path collapse; a write followed by a delete drops the
 * write (and vice versa); a move is a delete of `from` + write of `to`.
 * drain() empties the sets and returns what to persist.
 */
export function createPendingOps() {
  const writes = new Set();
  const deletes = new Set();
  return {
    /** @param {FsChange} c */
    apply(c: FsChange) {
      if (c.kind === "write") {
        deletes.delete(c.path);
        writes.add(c.path);
      } else if (c.kind === "delete") {
        writes.delete(c.path);
        deletes.add(c.path);
      } else if (c.kind === "move") {
        if (c.from) {
          writes.delete(c.from);
          deletes.add(c.from);
        }
        if (c.to) {
          deletes.delete(c.to);
          writes.add(c.to);
        }
      }
    },
    get size() {
      return writes.size + deletes.size;
    },
    drain() {
      const out = { writes: [...writes], deletes: [...deletes] };
      writes.clear();
      deletes.clear();
      return out;
    },
  };
}

/**
 * Every parent directory of a root-relative file path, shallowest
 * first: "A/B/C.TXT" → ["A", "A/B"].
 * @param {string} rel
 */
export function parentDirs(rel: string) {
  const parts = String(rel || "").split("/");
  parts.pop();
  const out = [];
  let cur = "";
  for (const seg of parts) {
    if (!seg) continue;
    cur = cur ? cur + "/" + seg : seg;
    out.push(cur);
  }
  return out;
}
