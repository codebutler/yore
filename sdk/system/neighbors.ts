// netFS — the VFS backend mounted at /Neighbors. It is a composite over the
// neighbor sources (sdk/system/neighbors/internal/sources.ts): the root lists
// every source's hosts, one folder per host, and a path under a host goes to
// the source that listed it. Addressing, collisions and the source contract
// are documented in sources.ts.
//
// The backend, host state, sessions and volumes live in
// neighbors/internal/service.ts, which imports no source (the file chrome
// imports it directly, so a slice without YoreNet does not load the network
// stack); this module re-exports them.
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

import { registerNeighborSource } from "./neighbors/internal/sources.ts";
import { yoreNetSource } from "./neighbors/internal/yorenet-source.ts";
import { netFS } from "./neighbors/internal/service.ts";

export { folderNameForPubkey } from "./neighbors/internal/yorenet-source.ts";
export { USER_HOLDER } from "./neighbors/internal/sources.ts";
export {
  bindNeighborPrompts,
  connect,
  disconnect,
  ensureMounted,
  hostAt,
  hosts,
  mountedVolumes,
  mountVolume,
  netFS,
  unmountVolume,
  volumeAt,
  volumes,
  type NeighborActionOptions,
  type NeighborEnsureOutcome,
} from "./neighbors/internal/service.ts";
export type {
  NeighborConnectOutcome,
  NeighborCredentials,
  NeighborHostState,
  NeighborHostStatus,
  NeighborMountedVolume,
  NeighborMountOutcome,
  NeighborSignIn,
  NeighborSignInRequest,
  NeighborVolume,
} from "./neighbors/internal/sources.ts";

registerNeighborSource(yoreNetSource);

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

/** The /Neighbors path an `afp://<host>/<volume>/<path>` link names: the
 *  classic Mac whose name is `host` (as Neighbors lists it, without case),
 *  and the path inside it. Each URL segment is one name; a "/" inside a
 *  Mac name (%2F) is the ":" Neighbors shows for it. No such Mac listed
 *  now: /Neighbors itself. Opening the path is the explicit action that
 *  connects and mounts (ensureMounted). */
export function afpPath(host: string, segments: readonly string[] = []): string {
  const wanted = host.trim().toLowerCase();
  const mac = netFS
    .hostStatuses()
    .find((h) => h.sourceId === "appletalk" && h.name.toLowerCase() === wanted);
  if (!mac) return "/Neighbors";
  const rest = segments
    .filter(Boolean)
    .map((s) => "/" + s.split("/").join(":"))
    .join("");
  return mac.path + rest;
}

/**
 * The /Neighbors path an `smb://<host>/<share>/<path>` link names: the SMB
 * host whose name or address matches `host` (case-insensitive), plus the path
 * inside it. Returns `/Neighbors` if no such SMB host is listed right now.
 */
export function smbPath(host: string, segments: readonly string[] = []): string {
  const wanted = host.trim().toLowerCase();
  const srv = netFS
    .hostStatuses()
    .find(
      (h) =>
        h.sourceId === "smb" &&
        (h.name.toLowerCase() === wanted || h.hostId.toLowerCase() === wanted),
    );
  if (!srv) return "/Neighbors";
  const rest = segments
    .filter(Boolean)
    .map((s) => "/" + s)
    .join("");
  return srv.path + rest;
}
