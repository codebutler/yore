// routeByTopSegment — compose two async SyncVfs backings, routing each path by
// its first path segment. Servicer-side glue (docs/vfs-sync-api-plan.md): a
// guest whose FS mixes user content with engine config in one directory (e.g.
// TIC-80's persist dir: carts alongside `.local`/`.tic80config`) mounts a single
// VFSFS, but the servicer sends the config names to a hidden `local` backing
// (say /Home/Library/<app>) and everything else to the user-facing `main`
// backing (/Home/<app>). Both are AsyncSyncVfs; the guest sees one flat dir.
//
// Pure over its two injected backings — bun-testable with spies.

import { normPath, VfsError } from "../../sdk/system/kernel/internal/wasi/sync-vfs.ts";
import type { AsyncSyncVfs } from "./vfs-backing.ts";

/** First path segment ("" for the root). `/.tic80config` → ".tic80config". */
function topSegment(path: string): string {
  return normPath(path).split("/")[1] ?? "";
}

/**
 * Route every op to `local` when the path's top segment is in `localNames`,
 * otherwise to `main`. Both backings receive the SAME mount-relative path (each
 * applies its own root). A `move` whose endpoints straddle the two domains is
 * rejected (EINVAL) — the two areas are distinct volumes from the VFS's side.
 */
export function routeByTopSegment(opts: {
  main: AsyncSyncVfs;
  local: AsyncSyncVfs;
  localNames: Set<string>;
}): AsyncSyncVfs {
  const { main, local, localNames } = opts;
  const pick = (path: string) => (localNames.has(topSegment(path)) ? local : main);

  return {
    stat: (p) => pick(p).stat(p),
    list: (p) => pick(p).list(p),
    read: (p, o, l) => pick(p).read(p, o, l),
    write: (p, o, b) => pick(p).write(p, o, b),
    truncate: (p, s) => pick(p).truncate(p, s),
    mkdir: (p) => pick(p).mkdir(p),
    remove: (p) => pick(p).remove(p),
    move: async (src, dst) => {
      const b = pick(src);
      if (b !== pick(dst)) throw new VfsError("EINVAL", src); // cross-domain rename
      return b.move(src, dst);
    },
  };
}
