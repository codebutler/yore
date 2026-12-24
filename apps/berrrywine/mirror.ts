// Wine guest-FS path mapping — the pure, DOM-free helpers the worker runner's
// live write-through (live-fs.ts) shares with the rest of the app. Bun-testable:
// no DOM, no runtime imports — just the `c:\…` ⇄ rel-path translation and the
// win98-plumbing exclusion filter.
//
// Path model: the guest C:\ IS the exe's Yore folder, so a guest path
// `c:\sub\f.txt` maps to the rel path `sub/f.txt` under the Yore folder. The fake
// Win98 system tree and the exe alias never persist (MIRROR_EXCLUDE) — the folder
// collects only real files the program saves, not Windows plumbing.
//
// (The two-way `createVfsMirror` ADAPTER — makeMirrorBridge/wrapVfsForMirror —
// lived here for the legacy main-thread runner, which was retired once the worker
// path stabilized; a main-thread FS couldn't ride the sync-VFS servicer.)

// The structural slice of the vendored VirtualFS this adapter drives.
export interface GuestFs {
  files: Map<
    string,
    {
      data: Uint8Array;
      attrs: number;
      _capacityData?: Uint8Array | undefined;
      /** The size, where `data` does not have the bytes. */
      _size?: number;
    }
  >;
  dirs: Set<string>;
  handles: Map<number, { path: string; closed?: boolean }>;
  writeFile(
    handle: number,
    data: Uint8Array,
    n: number,
  ): { ok: boolean; bytesWritten: number; error?: number };
  createFile(path: string, access: number, creation: number): number;
  /** The open every path takes: the guest's CreateFile import and createFile. */
  createFileResult(
    path: string,
    access: number,
    creation: number,
  ): { handle: number; error: number };
  deleteFile(path: string): unknown;
  moveFile(src: string, dst: string): unknown;
  createDirectory(path: string): unknown;
  removeDirectory(path: string): unknown;
  _normPath(p: string): string;
}

// Not persisted: the exe alias + the fake Win98 system tree (empty pre-created
// dirs + scratch).
export const MIRROR_EXCLUDE = /^c:\\(app\.exe$|windows($|\\)|temp($|\\)|program files($|\\))/i;

/** `c:\sub\f.txt` → `sub/f.txt`; null for excluded / non-C: paths. */
export function guestPathToRel(p: string): string | null {
  if (typeof p !== "string" || MIRROR_EXCLUDE.test(p)) return null;
  const m = /^c:\\(.+)$/i.exec(p);
  return m?.[1]?.replace(/\\/g, "/") ?? null;
}
