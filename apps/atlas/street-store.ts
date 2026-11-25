// apps/atlas/street-store.ts
// Where the route worker keeps the street index files (tiger/street-index.ts)
// it builds: the browser's origin-private file system, one directory per disc
// (`streetDir`: the edition and a hash of the installed disc's identity, so
// a disc update reads none of the old files) and one file per state.
//
//   atlas-streets/
//     manifest.json             {"dirs": [{"name", "edition"}]}: what is here
//     atlas-1992~1a2b3c4d/
//       09.ats, 36.ats, …
//
// A file is written under a temporary name and renamed into place
// (`FileSystemHandle.move`, where the browser has it); its header is the
// last thing written either way, and a file whose header does not match its
// length is never opened (street-index.ts), so a write cut short is not
// read. `keepOnly` removes an edition's other directories (an older disc),
// or all of them when the edition's disc is gone. The directory listing is
// the manifest's (the worker types have no directory iteration).
//
// Where the file system is missing (no `navigator.storage.getDirectory`)
// `opfsStreetStore` answers null; a write that fails (the quota) rejects.
// The worker then keeps indexes in memory (route-worker.ts).

import type { ByteSource } from "./tiger/street-index.ts";

const ROOT = "atlas-streets";
const MANIFEST = "manifest.json";

export interface StreetStore {
  /** A state's file in `dir`, or null when it is not there. */
  open(dir: string, state: string): Promise<(ByteSource & { bytes: number }) | null>;
  /** Writes a state's file in `dir` (temporary name, then renamed into place). */
  write(dir: string, edition: string, state: string, bytes: Uint8Array): Promise<void>;
  /** Removes `edition`'s directories other than `keep` (every one when `keep` is null). */
  keepOnly(edition: string, keep: string | null): Promise<void>;
}

/** A disc's directory name: the edition, then a hash of its identity. */
export function streetDir(edition: string, identity: string): string {
  // FNV-1a, 32 bits: a name, not a checksum (the identity holds the disc's
  // version, size and digest; street-index.ts checks the file itself).
  let h = 0x811c9dc5;
  for (let i = 0; i < identity.length; i++) {
    h ^= identity.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${edition}~${h.toString(16).padStart(8, "0")}`;
}

interface Manifest {
  dirs: { name: string; edition: string }[];
}

function isManifest(v: unknown): v is Manifest {
  if (typeof v !== "object" || v === null || !("dirs" in v)) return false;
  const dirs: unknown = v.dirs;
  return (
    Array.isArray(dirs) &&
    dirs.every(
      (d: unknown) =>
        typeof d === "object" &&
        d !== null &&
        "name" in d &&
        "edition" in d &&
        typeof d.name === "string" &&
        typeof d.edition === "string",
    )
  );
}

/** A handle with `move` (Chromium's OPFS has it; the worker types do not). */
function movable(h: FileSystemFileHandle): ((name: string) => Promise<void>) | null {
  const move: unknown = Reflect.get(h, "move");
  if (typeof move !== "function") return null;
  return (name) => Promise.resolve(Reflect.apply(move, h, [name]));
}

/** The store over the origin-private file system, or null where there is none. */
export function opfsStreetStore(): StreetStore | null {
  const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
  if (!storage || typeof storage.getDirectory !== "function") return null;
  const root = (): Promise<FileSystemDirectoryHandle> =>
    storage.getDirectory().then((d) => d.getDirectoryHandle(ROOT, { create: true }));

  const readManifest = async (r: FileSystemDirectoryHandle): Promise<Manifest> => {
    try {
      const text = await (await (await r.getFileHandle(MANIFEST)).getFile()).text();
      const v: unknown = JSON.parse(text);
      return isManifest(v) ? v : { dirs: [] };
    } catch {
      return { dirs: [] }; // none yet, or damaged: start again
    }
  };
  const writeManifest = async (r: FileSystemDirectoryHandle, m: Manifest): Promise<void> => {
    const w = await (await r.getFileHandle(MANIFEST, { create: true })).createWritable();
    await w.write(JSON.stringify(m));
    await w.close();
  };

  return {
    async open(dir, state) {
      let file: File;
      try {
        const d = await (await root()).getDirectoryHandle(dir);
        file = await (await d.getFileHandle(`${state}.ats`)).getFile();
      } catch {
        return null;
      }
      return {
        size: file.size,
        bytes: file.size,
        read: async (offset, length) =>
          new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
      };
    },
    async write(dir, edition, state, bytes) {
      const r = await root();
      const d = await r.getDirectoryHandle(dir, { create: true });
      const m = await readManifest(r);
      if (!m.dirs.some((x) => x.name === dir)) {
        m.dirs.push({ name: dir, edition });
        await writeManifest(r, m);
      }
      const name = `${state}.ats`;
      const tmp = `${name}.tmp-${Math.random().toString(36).slice(2)}`;
      const h = await d.getFileHandle(tmp, { create: true });
      const move = movable(h);
      const target = move ? h : await d.getFileHandle(name, { create: true });
      try {
        const w = await target.createWritable();
        // The header (the first 40 bytes) goes last: a file cut short never
        // reads as a street index.
        await w.write({ type: "write", position: 40, data: bytes.slice(40) });
        await w.write({ type: "write", position: 0, data: bytes.slice(0, 40) });
        await w.close();
        if (move) {
          await d.removeEntry(name).catch(() => undefined);
          await move(name);
        }
      } finally {
        if (!move) await d.removeEntry(tmp).catch(() => undefined);
      }
    },
    async keepOnly(edition, keep) {
      const r = await root();
      const m = await readManifest(r);
      const gone = m.dirs.filter((x) => x.edition === edition && x.name !== keep);
      if (!gone.length) return;
      for (const x of gone) await r.removeEntry(x.name, { recursive: true }).catch(() => undefined);
      await writeManifest(r, { dirs: m.dirs.filter((x) => !gone.includes(x)) });
    },
  };
}
