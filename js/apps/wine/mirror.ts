// The Wine⇄pc-VFS filesystem-mirror ADAPTER — the pure, DOM-free half of the
// two-way mount (setupMirror in wine-window.ts wires this to the shared
// createVfsMirror from js/wasm-fs/, hoisted from DOSBox). Kept separate so it's
// bun-testable: no DOM, no runtime imports — just Map/Set surgery over the
// vendored VirtualFS, translating its (in-place) mutations into the rel-path
// FsChange events + MirrorBridge the shared mirror consumes.
//
// Path model: the guest C:\ IS the exe's pc folder, so a guest path
// `c:\sub\f.txt` maps to the rel path `sub/f.txt` (which createVfsMirror joins
// onto the pc folder). The fake Win98 system tree and the exe alias never
// mirror (MIRROR_EXCLUDE) — the folder collects only real files the program
// saves, not Windows plumbing.

// The structural slice of the vendored VirtualFS this adapter drives.
export interface GuestFs {
  files: Map<string, { data: Uint8Array; attrs: number }>;
  dirs: Set<string>;
  handles: Map<number, { path: string }>;
  writeFile(handle: number, data: Uint8Array, n: number): { ok: boolean; bytesWritten: number };
  createFile(path: string, access: number, creation: number): number;
  deleteFile(path: string): unknown;
  moveFile(src: string, dst: string): unknown;
  createDirectory(path: string): unknown;
  removeDirectory(path: string): unknown;
  _normPath(p: string): string;
}

/** A subset of js/wasm-fs FsChange — the two kinds this adapter emits. */
export type MirrorChange = { kind: "write" | "delete"; path: string };

/** The read/write surface createVfsMirror drives against the guest FS. */
export interface MirrorBridge {
  readFile(rel: string): Uint8Array | null;
  writeFile(rel: string, bytes: Uint8Array): void;
  mkdir(rel: string): void;
  removePath(rel: string): void;
  dirExists(rel: string): boolean;
}

// Not mirrored: the exe alias + the fake Win98 system tree (empty pre-created
// dirs + scratch).
export const MIRROR_EXCLUDE = /^c:\\(app\.exe$|windows($|\\)|temp($|\\)|program files($|\\))/i;

/** `c:\sub\f.txt` → `sub/f.txt`; null for excluded / non-C: paths. */
export function guestPathToRel(p: string): string | null {
  if (typeof p !== "string" || MIRROR_EXCLUDE.test(p)) return null;
  const m = /^c:\\(.+)$/i.exec(p);
  return m ? m[1].replace(/\\/g, "/") : null;
}

/** `sub/f.txt` → `c:\sub\f.txt` (lowercased, as the VirtualFS keys files). */
export function relToGuestPath(rel: string): string {
  return "c:\\" + rel.replace(/\//g, "\\").toLowerCase();
}

export function makeMirrorBridge(vfs: GuestFs): MirrorBridge {
  return {
    readFile: (rel) => vfs.files.get(relToGuestPath(rel))?.data ?? null,
    writeFile: (rel, bytes) =>
      void vfs.files.set(relToGuestPath(rel), { data: bytes, attrs: 0x20 }),
    mkdir: (rel) => void vfs.dirs.add(relToGuestPath(rel)),
    removePath: (rel) => {
      vfs.files.delete(relToGuestPath(rel));
      vfs.dirs.delete(relToGuestPath(rel));
    },
    dirExists: (rel) => vfs.dirs.has(relToGuestPath(rel)),
  };
}

// Wrap the VirtualFS mutating methods so each guest write/delete emits a
// rel-path MirrorChange. Method-wrapping (not a Map proxy) is required because
// writeFile mutates the existing entry's `data` IN PLACE — a Map.set hook would
// miss every write after the initial create. Emits are filtered by
// MIRROR_EXCLUDE via guestPathToRel (null → not emitted).
export function wrapVfsForMirror(vfs: GuestFs, onChange: (c: MirrorChange) => void): void {
  const norm = (p: string): string => {
    try {
      return vfs._normPath(p);
    } catch {
      return p.toLowerCase();
    }
  };
  const emit = (kind: "write" | "delete", guestPath: string): void => {
    const rel = guestPathToRel(guestPath);
    if (rel) onChange({ kind, path: rel });
  };

  const oWrite = vfs.writeFile.bind(vfs);
  vfs.writeFile = (h, d, n) => {
    const r = oWrite(h, d, n);
    const fh = vfs.handles.get(h >>> 0);
    if (fh) emit("write", fh.path);
    return r;
  };
  const oCreate = vfs.createFile.bind(vfs);
  vfs.createFile = (path, a, c) => {
    const r = oCreate(path, a, c);
    emit("write", norm(path));
    return r;
  };
  const oDelete = vfs.deleteFile.bind(vfs);
  vfs.deleteFile = (path) => {
    const r = oDelete(path);
    emit("delete", norm(path));
    return r;
  };
  const oMove = vfs.moveFile.bind(vfs);
  vfs.moveFile = (src, dst) => {
    const r = oMove(src, dst);
    emit("delete", norm(src));
    emit("write", norm(dst));
    return r;
  };
  const oMkdir = vfs.createDirectory.bind(vfs);
  vfs.createDirectory = (path) => {
    const r = oMkdir(path);
    emit("write", norm(path)); // a new dir surfaces as its own parent creation
    return r;
  };
  const oRmdir = vfs.removeDirectory.bind(vfs);
  vfs.removeDirectory = (path) => {
    const r = oRmdir(path);
    emit("delete", norm(path));
    return r;
  };
}
