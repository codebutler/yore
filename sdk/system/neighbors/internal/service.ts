// The Neighbors service without its sources: the /Neighbors backend (the
// composite over whatever sources are registered) and the host-state calls
// the desktop's file chrome uses. sdk/system/neighbors.ts re-exports all of
// it and registers YoreNet; this module imports no source, so chrome that
// only asks "what state is this host in" (the places tree, the folder view)
// does not pull the YoreNet network stack into a slice that has none.

import {
  createNeighborsFs,
  neighborSources,
  type NeighborConnectOutcome,
  type NeighborHostStatus,
} from "./sources.ts";
import { invalidate as vfsInvalidate } from "../../files/internal/changes.ts";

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
