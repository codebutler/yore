// The Neighbors service without its sources: the /Neighbors backend (the
// composite over whatever sources are registered), host state, sessions,
// volumes and the sign-in prompt binding. sdk/system/neighbors.ts re-exports
// all of it and registers YoreNet; this module imports no source, so chrome
// that only asks "what state is this host in" (the places tree, the folder
// view) does not pull the YoreNet network stack into a slice that has none.

import {
  createNeighborsFs,
  neighborSources,
  type NeighborConnectOptions,
  type NeighborConnectOutcome,
  type NeighborCredentials,
  type NeighborHostStatus,
  type NeighborMountedVolume,
  type NeighborMountOutcome,
  type NeighborSignInRequest,
  type NeighborVolume,
} from "./sources.ts";
import { invalidate as vfsInvalidate } from "../../files/internal/changes.ts";
import { signal, type ReadSignal } from "../../../std/signal.ts";
import type { DialogParent } from "../../dialog.ts";

const mounted = signal<readonly NeighborMountedVolume[]>([]);

// The host-bound user interface: the shell binds the sign-in sheet and the
// desktop's notices at boot (shell/neighbors-ui.ts). Unbound (a headless
// test, a host without one), a needed sign-in comes back as a result and a
// notice is only logged.
interface NeighborPrompts {
  signIn(
    request: NeighborSignInRequest,
    parent: DialogParent | null,
  ): Promise<NeighborCredentials | null>;
  notice(text: string): void;
}
let prompts: NeighborPrompts | null = null;

/** Binds the sign-in sheet and the notice the desktop shows. The shell
 *  calls it once at boot; the returned function unbinds. */
export function bindNeighborPrompts(next: NeighborPrompts): () => void {
  prompts = next;
  return () => {
    if (prompts === next) prompts = null;
  };
}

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
  notice(text) {
    if (prompts) prompts.notice(text);
    else console.info("[neighbors]", text);
  },
  onMountedChange(volumes) {
    mounted.set(volumes);
  },
});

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
} from "./sources.ts";

/** The session volumes mounted now, live: where Filer's sidebar lists
 *  them. Each is reached at its one path, /Neighbors/<host>/<volume>. */
export const mountedVolumes: ReadSignal<readonly NeighborMountedVolume[]> = mounted;

/** The host folder segment a /Neighbors path names, or null. */
function segmentOf(path: string): string | null {
  if (!path.startsWith("/Neighbors/")) return null;
  return path.slice("/Neighbors/".length).split("/")[0] || null;
}

/** The volume segment a /Neighbors path names (its second), or null. */
function volumeNameOf(path: string): string | null {
  if (!path.startsWith("/Neighbors/")) return null;
  return path.slice("/Neighbors/".length).split("/")[1] || null;
}

/** The status of the host a /Neighbors path is in (the host's own folder or
 *  anything below it), or null when the path names no listed host. Never
 *  waits and never connects. */
export function hostAt(path: string): NeighborHostStatus | null {
  const segment = segmentOf(path);
  return segment === null ? null : netFS.hostAt(segment);
}

/** The session volume a /Neighbors path is in, as last seen (null for an
 *  always-usable host's folders, or when unknown). Never waits. */
export function volumeAt(path: string): NeighborVolume | null {
  const segment = segmentOf(path);
  const name = volumeNameOf(path);
  return segment === null || name === null ? null : netFS.volumeAt(segment, name);
}

/** Every host /Neighbors lists now, with its state. */
export function hosts(): NeighborHostStatus[] {
  return netFS.hostStatuses();
}

/** How a connect or mount may ask the user. */
export interface NeighborActionOptions {
  /** The window the sign-in sheet hangs from (Filer's, the file picker's). */
  readonly parent?: DialogParent | null;
  /** Credentials to try first. */
  readonly credentials?: NeighborCredentials;
  /** false: never show the sign-in sheet; a needed sign-in comes back as
   *  `{ needs: "sign-in" }` (the shell's `mount` command). Default true. */
  readonly prompt?: boolean;
  /** Sign in afresh (Sign In As…), ending a session already open. */
  readonly signInAs?: boolean;
}

function connectOptions(opts: NeighborActionOptions): NeighborConnectOptions {
  const bound = prompts;
  const parent = opts.parent ?? null;
  return {
    ...(opts.credentials ? { credentials: opts.credentials } : {}),
    ...(opts.signInAs ? { signInAs: true } : {}),
    ...(bound && opts.prompt !== false
      ? { ask: (request: NeighborSignInRequest) => bound.signIn(request, parent) }
      : {}),
  };
}

/** Connects to the host a /Neighbors path is in, asking the user to sign in
 *  when the host needs it. The one call that opens a connection: listing,
 *  stat and reads of /Neighbors never do. Call it on an explicit user action
 *  (opening a host, Try Again, Connect). */
export function connect(
  path: string,
  opts: NeighborActionOptions = {},
): Promise<NeighborConnectOutcome> {
  const segment = segmentOf(path);
  if (segment === null) return Promise.resolve({ error: "Not a neighbor." });
  return netFS.connect(segment, connectOptions(opts));
}

/** Ends the session with the host a /Neighbors path is in: its volumes
 *  unmount and the credentials it was given are forgotten. */
export function disconnect(path: string): Promise<void> {
  const segment = segmentOf(path);
  return segment === null ? Promise.resolve() : netFS.disconnect(segment);
}

/** A connected host's volumes (an always-usable host's folders, all
 *  mounted); empty for a host that is not connected. Never connects. */
export function volumes(path: string): Promise<readonly NeighborVolume[]> {
  const segment = segmentOf(path);
  return segment === null ? Promise.resolve([]) : netFS.volumes(segment);
}

/** Mounts the volume at /Neighbors/<host>/<volume> for this session,
 *  connecting (and signing in) first when needed. */
export function mountVolume(
  path: string,
  opts: NeighborActionOptions = {},
): Promise<NeighborMountOutcome> {
  const segment = segmentOf(path);
  const name = volumeNameOf(path);
  if (segment === null || name === null) return Promise.resolve({ error: "Not a volume." });
  return netFS.mountVolume(segment, name, connectOptions(opts));
}

/** Unmounts the volume at /Neighbors/<host>/<volume>. Unmounting a host's
 *  last mounted volume also disconnects the host. */
export function unmountVolume(path: string): Promise<void> {
  const segment = segmentOf(path);
  const name = volumeNameOf(path);
  return segment === null || name === null ? Promise.resolve() : netFS.unmountVolume(segment, name);
}
