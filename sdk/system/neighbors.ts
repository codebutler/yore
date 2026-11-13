// netFS — the VFS backend mounted at /Neighbors. It is a composite over the
// neighbor sources (sdk/system/neighbors/internal/sources.ts): the root lists
// every source's hosts, one folder per host, and a path under a host goes to
// the source that listed it. Addressing, collisions and the source contract
// are documented in sources.ts.
//
// YoreNet is the first source and registers here, when this module loads
// (sdk/system/files/internal/browser-file-operations.ts imports it to build
// the filesystem), so its peers keep their names, paths and ids
// ('netfs:<pubkey>:<path>') whatever registers after it. Its logic lives in
// neighbors/internal/yorenet-source.ts.
//
// Sub-path convention (relative to the /Neighbors mount):
//   '/'                              → every source's hosts (YoreNet's first)
//   '/<host>'                        → that host's top level
//   '/<host>/Shared/foo.md'          → host-relative '/Shared/foo.md'

import {
  createNeighborsFs,
  neighborSources,
  registerNeighborSource,
  type NeighborConnectOutcome,
  type NeighborHostStatus,
} from "./neighbors/internal/sources.ts";
import { yoreNetSource } from "./neighbors/internal/yorenet-source.ts";
import { invalidate as vfsInvalidate } from "./files/internal/changes.ts";

export { folderNameForPubkey } from "./neighbors/internal/yorenet-source.ts";

registerNeighborSource(yoreNetSource);

export const netFS = createNeighborsFs({
  registry: neighborSources,
  invalidate(path) {
    try {
      vfsInvalidate(path);
    } catch {
      // No filesystem bound yet (boot, or a headless test): nothing is
      // watching /Neighbors to hear it.
    }
  },
});

export type {
  NeighborConnectOutcome,
  NeighborHostState,
  NeighborHostStatus,
} from "./neighbors/internal/sources.ts";

/** The host folder segment a /Neighbors path names, or null. */
function segmentOf(path: string): string | null {
  if (!path.startsWith("/Neighbors/")) return null;
  return path.slice("/Neighbors/".length).split("/")[0] || null;
}

/** The status of the host a /Neighbors path is in (the host's own folder or
 *  anything below it), or null when the path names no listed host. Never
 *  waits and never connects. */
export function hostAt(path: string): NeighborHostStatus | null {
  const segment = segmentOf(path);
  return segment === null ? null : netFS.hostAt(segment);
}

/** Every host /Neighbors lists now, with its state. */
export function hosts(): NeighborHostStatus[] {
  return netFS.hostStatuses();
}

/** Connects to the host a /Neighbors path is in. The one call that opens a
 *  connection: listing, stat and reads of /Neighbors never do. Call it on an
 *  explicit user action (opening a host, Try Again, Connect). */
export function connect(path: string): Promise<NeighborConnectOutcome> {
  const segment = segmentOf(path);
  if (segment === null) return Promise.resolve({ error: "Not a neighbor." });
  return netFS.connect(segment);
}

/** The /Neighbors path a `yfp://<host>/<rest>` link names. yfp:// is YoreNet's
 *  (the Yore File Protocol): when another source's host holds that folder
 *  name right now, because no YoreNet peer of that name is listed, the link
 *  opens /Neighbors rather than that host. */
export function yfpPath(host: string, rest = ""): string {
  if (!host) return "/Neighbors";
  const owner = netFS.sourceOf(host);
  if (owner !== null && owner !== yoreNetSource.id) return "/Neighbors";
  return `/Neighbors/${host}${rest}`;
}
