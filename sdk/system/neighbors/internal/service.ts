// The Neighbors service without its sources: the /Neighbors backend (the
// composite over whatever sources are registered), host state, sessions,
// volumes and the sign-in prompt binding. sdk/system/neighbors.ts re-exports
// all of it and registers YoreNet; this module imports no source, so chrome
// that only asks "what state is this host in" (the places tree, the folder
// view) does not pull the YoreNet network stack into a slice that has none.

import {
  createNeighborsFs,
  neighborSources,
  type NeighborConnectOutcome,
  type NeighborCredentials,
  type NeighborHostStatus,
  type NeighborMountedVolume,
  type NeighborMountOptions,
  type NeighborMountOutcome,
  type NeighborSignInRequest,
  type NeighborVolume,
} from "./sources.ts";
import { invalidate as vfsInvalidate } from "../../files/internal/changes.ts";
import { signal, type ReadSignal } from "../../../std/signal.ts";
import type { DialogParent } from "../../dialog.ts";
import { neighborsWorkerTransport } from "./transport.ts";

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

/** The volumes mounted now, live: where Filer's sidebar lists them (a
 *  permanent host's, this desktop's own shares, are not among them). Each is
 *  reached at its one path, /Neighbors/<host>/<volume root>. */
export const mountedVolumes: ReadSignal<readonly NeighborMountedVolume[]> = mounted;

/** The host folder segment a /Neighbors path names, or null. */
function segmentOf(path: string): string | null {
  if (!path.startsWith("/Neighbors/")) return null;
  return path.slice("/Neighbors/".length).split("/")[0] || null;
}

/** The host-relative rest of a /Neighbors path ("/" for the host itself). */
function remoteOf(path: string): string {
  const rest = path.slice("/Neighbors/".length);
  const slash = rest.indexOf("/");
  return slash < 0 ? "/" : rest.slice(slash) || "/";
}

/** The status of the host a /Neighbors path is in (the host's own folder or
 *  anything below it), or null when the path names no listed host. Never
 *  waits and never connects. */
export function hostAt(path: string): NeighborHostStatus | null {
  const segment = segmentOf(path);
  return segment === null ? null : netFS.hostAt(segment);
}

/** The volume a /Neighbors path is at or inside, as last seen (null when the
 *  host is not connected or the volume unknown). Never waits. */
export function volumeAt(path: string): NeighborVolume | null {
  const segment = segmentOf(path);
  const remote = remoteOf(path);
  return segment === null || remote === "/" ? null : netFS.volumeAt(segment, remote);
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
  /** Who holds a mount: "user" (the default, a mount opened by hand) or a
   *  program's name, for a mount it keeps while it reads and releases with
   *  unmountVolume(path, { holder }). */
  readonly holder?: string;
}

function connectOptions(opts: NeighborActionOptions): NeighborMountOptions {
  const bound = prompts;
  const parent = opts.parent ?? null;
  return {
    ...(opts.credentials ? { credentials: opts.credentials } : {}),
    ...(opts.signInAs ? { signInAs: true } : {}),
    ...(opts.holder ? { holder: opts.holder } : {}),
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

/** A connected host's volumes; empty for a host that is not connected.
 *  Never connects. */
export function volumes(path: string): Promise<readonly NeighborVolume[]> {
  const segment = segmentOf(path);
  return segment === null ? Promise.resolve([]) : netFS.volumes(segment);
}

/** Mounts the volume a /Neighbors path is at or inside for this session,
 *  connecting (and signing in) first when needed. */
export function mountVolume(
  path: string,
  opts: NeighborActionOptions = {},
): Promise<NeighborMountOutcome> {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.mountVolume(path, opts);
  const segment = segmentOf(path);
  const remotePath = remoteOf(path);
  if (segment === null || remotePath === "/") return Promise.resolve({ error: "Not a volume." });
  return netFS.mountVolume(segment, remotePath, connectOptions(opts));
}

/** Lets go of the volume a /Neighbors path is at or inside: `holder`'s hold
 *  only, or with no holder (Eject, `umount`) every hold. It unmounts once
 *  nothing holds it, and a host's last mounted volume disconnects the host. */
export function unmountVolume(path: string, opts: { holder?: string } = {}): Promise<void> {
  const remote = neighborsWorkerTransport();
  if (remote) return remote.unmountVolume(path, opts);
  const segment = segmentOf(path);
  const remotePath = remoteOf(path);
  return segment === null || remotePath === "/"
    ? Promise.resolve()
    : netFS.unmountVolume(segment, remotePath, opts.holder);
}

/** What an explicit action needs before it can use a /Neighbors path. */
export type NeighborEnsureOutcome =
  | { readonly ok: true }
  | { readonly needs: "sign-in" | "password" }
  | { readonly cancelled: true }
  /** `hostPath`: where to show the host's state (its reason) instead. */
  | { readonly error: string; readonly hostPath: string | null };

/** Readies a /Neighbors path for something the user explicitly asked for —
 *  following a yfp:// link, opening an alias, recent item or desktop icon
 *  that points into Neighbors, dropping onto a share, saving into one: the
 *  host is connected (the sign-in sheet if it needs one) and the volume the
 *  path is in mounted for the user. A path outside /Neighbors, the Neighbors
 *  folder itself, or one already usable is ready at once and costs nothing.
 *  Never call it for a read nobody asked for: programmatic access to an
 *  unmounted path lists empty and reads nothing, and never contacts a host. */
export async function ensureMounted(
  path: string,
  opts: NeighborActionOptions = {},
): Promise<NeighborEnsureOutcome> {
  const segment = segmentOf(path);
  if (segment === null) return { ok: true };
  const host = netFS.hostAt(segment);
  if (!host) return { error: "It is not on the network right now.", hostPath: null };
  const fail = (error: string): NeighborEnsureOutcome => ({ error, hostPath: host.path });
  const remote = remoteOf(path);
  if (remote === "/") {
    if (host.state === "connected") return { ok: true };
    const c = await connect(path, opts);
    return "error" in c ? fail(c.error) : "needs" in c ? { needs: "sign-in" } : c;
  }
  // Already mounted: this adds the user's hold (no request), so a program
  // letting go later does not unmount it under them.
  const m = await mountVolume(path, opts);
  if ("ok" in m) return { ok: true };
  return "error" in m ? fail(m.error) : m;
}
