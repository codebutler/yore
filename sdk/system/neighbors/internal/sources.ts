// Neighbor sources: everything /Neighbors lists. A source finds hosts (YoreNet
// finds peers through its lobby; a later source will find classic Macs over
// AppleTalk) and serves each host's files. The /Neighbors backend is a
// composite over the registered sources (createNeighborsFs): its root lists
// every source's hosts in registration order, and a path under a host goes to
// the source that listed it.
//
// Addressing. A host is a folder at /Neighbors/<segment>, and its segment is
// the host's display name. Names are the source's to make unique among its
// own hosts (YoreNet does it with peer-names.ts's pubkey suffix). Across
// sources, an earlier source always keeps the bare name; a later source's
// host whose name is taken gets "<name>·<source id>" (then
// "<name>·<source id>·2", …). Once suffixed, a host keeps that segment for as
// long as its source lists it, even after the bare name frees up. The one
// exception is an earlier source gaining a host with the same name: an earlier
// source never yields its names to a later one, so YoreNet's segments never
// depend on anything another source lists.
//
// Ids. Every id a source mints starts with its own `idPrefix` (YoreNet's is
// "netfs:"); id-keyed calls go to the source whose prefix matches. The
// /Neighbors folder itself is NEIGHBORS_ROOT_ID ("netfs:", as it always was).
//
// Listing hosts must never open a connection or a session: Filer's places
// tree, folder views and the desktop alias stat and list /Neighbors as part of
// drawing, and a source that dialled from hosts() would dial whenever a Filer
// window opened. A source that wants a browse of the root to bring its network
// up says so with `browse()`, which only a listing of the root calls.
//
// Host state. A host has a state (NeighborHostState): a source that is always
// usable (YoreNet) reports none, which means "connected"; a source with
// sessions implements `connect` and reports "available", "needs-sign-in",
// "connected" or "error". The composite adds "connecting" while a connect it
// started runs. A host that needs a session lists an empty folder until it is
// connected, and only NeighborsFs.connect — an explicit user action — ever
// starts one: no listing, stat, read, id lookup or tree probe does. Callers
// read the state with hostAt(); it is never stamped on a record, so YoreNet's
// records stay exactly what they were.
//
// Pure: no browser, network or storage API, so the composite is tested
// headless with in-memory sources (sources.test.ts).

import { YoreError } from "../../../std/errors.ts";
import type { BackendFs } from "../../files/internal/mount-table.ts";
import type { WriteCtx } from "../../files/internal/file-records.ts";

/** Where a host stands. "connected" means its folder lists what it offers;
 *  every other state lists an empty folder and says why through the host's
 *  status (NeighborsFs.hostAt), never by throwing from `list`. */
export type NeighborHostState =
  | "available"
  | "connecting"
  | "needs-sign-in"
  | "connected"
  | "error";

/** One host a source lists: a folder at /Neighbors/<segment>. */
export interface NeighborHost {
  /** Stable within its source while the host is listed (YoreNet: the pubkey). */
  readonly id: string;
  /** Display name, used as the path segment. Unique within the source, no "/". */
  readonly name: string;
  /** The host folder's glyph (`px-…`); "px-computer" when absent. */
  readonly icon?: string;
  /** Absent: "connected" — a host that is always usable (a YoreNet peer). */
  readonly state?: NeighborHostState;
  /** Why the host is in its state ("It did not answer in time."). */
  readonly message?: string;
  /** How the host lets you in, for a source with sessions: as a guest, with
   *  a name and password, or both. Absent or empty: no sign-in. */
  readonly signIn?: readonly NeighborSignIn[];
}

/** A way into a host. */
export type NeighborSignIn = "guest" | "password";

/** What a connect is given. Kept in memory for the session only, by the
 *  composite, and never logged. */
export interface NeighborCredentials {
  readonly method: NeighborSignIn;
  readonly user?: string;
  readonly password?: string;
}

/** One volume a connected host offers: a folder at /Neighbors/<host>/<name>
 *  whose files are reachable only while it is mounted. */
export interface NeighborVolume {
  /** Stable within the host. */
  readonly id: string;
  /** Display name and path segment; unique within the host, no "/". */
  readonly name: string;
  readonly readOnly?: boolean;
  /** Mounting asks for the volume's own password. */
  readonly needsPassword?: boolean;
  readonly icon?: string;
  readonly mounted: boolean;
}

/** A sign-in the composite asks its caller for: the host, the ways it
 *  offers, the source's notice ("passwords are sent unencrypted"), and why
 *  the last try was refused. A volume password asks with `volume` set and
 *  only "password" offered. Answer null to cancel. */
export interface NeighborSignInRequest {
  readonly host: NeighborHostStatus;
  readonly volume: string | null;
  readonly methods: readonly NeighborSignIn[];
  readonly notice: string | null;
  readonly refused: string | null;
  /** The name last tried, to keep in the field. */
  readonly user: string | null;
}

/** Per-call options of a connect or mount: credentials to try, and how to
 *  ask for more. Without `ask` a needed sign-in comes back as a result. */
export interface NeighborConnectOptions {
  readonly credentials?: NeighborCredentials;
  readonly ask?: (request: NeighborSignInRequest) => Promise<NeighborCredentials | null>;
  /** Sign in afresh (Sign In As…): skip guest and the session's saved
   *  credentials, and end a session already open. */
  readonly signInAs?: boolean;
}

/** A host's status as the composite reports it: the host, where it is, and
 *  its state (with "connecting" while a connect the composite started runs). */
export interface NeighborHostStatus {
  /** Its folder name under /Neighbors. */
  readonly segment: string;
  /** "/Neighbors/<segment>". */
  readonly path: string;
  readonly sourceId: string;
  readonly hostId: string;
  readonly name: string;
  readonly icon: string;
  readonly state: NeighborHostState;
  readonly message: string | null;
  readonly signIn: readonly NeighborSignIn[];
  /** Its volumes are mounted per session (Eject applies), as opposed to an
   *  always-usable host whose folders are simply there. */
  readonly sessions: boolean;
}

/** What a connect came to. */
export type NeighborConnectOutcome =
  | { readonly ok: true }
  | { readonly needs: "sign-in"; readonly methods: readonly NeighborSignIn[] }
  | { readonly cancelled: true }
  | { readonly error: string };

/** What a source's connect answers: a sign-in it wants (with the source's
 *  notice, and why the credentials it was given were refused), or a result. */
export type NeighborSourceConnect =
  | { readonly ok: true }
  | {
      readonly needs: "sign-in";
      readonly methods: readonly NeighborSignIn[];
      readonly message?: string;
      readonly refused?: string;
    }
  | { readonly error: string };

/** What mounting a volume came to. */
export type NeighborMountOutcome =
  | { readonly ok: true; readonly path: string }
  | { readonly needs: "sign-in" | "password" }
  | { readonly cancelled: true }
  | { readonly error: string };

/** What a source's mountVolume answers. */
export type NeighborSourceMount =
  | { readonly ok: true }
  | { readonly needs: "password"; readonly refused?: string; readonly message?: string }
  | { readonly error: string };

/** A mounted session volume, as the sidebar shows it. */
export interface NeighborMountedVolume {
  /** Its one canonical path: /Neighbors/<host>/<volume>. */
  readonly path: string;
  readonly name: string;
  readonly hostPath: string;
  readonly hostName: string;
  readonly icon: string;
  readonly readOnly: boolean;
}

/** A record a source returns: its `path` is relative to the host ("/" for the
 *  host itself, "/Shared/a.txt" inside it), its `id` the source's own. The
 *  composite rewrites `path` to the mount-relative one. */
export type NeighborRecord = { readonly path: string } & Record<string, unknown>;

/** A source's files, addressed by host id and host-relative path. `remote` is
 *  never "/" for stat (the composite answers a host's own folder). */
export interface NeighborHostFs {
  list(host: string, remote: string): Promise<readonly NeighborRecord[]>;
  stat(host: string, remote: string): Promise<NeighborRecord | null>;
  write?(host: string, remote: string, record: object, ctx?: WriteCtx): Promise<NeighborRecord>;
  mkdir?(host: string, remote: string, opts?: object): Promise<NeighborRecord | null>;
  patch?(
    host: string,
    remote: string,
    partial: object,
    ctx?: WriteCtx,
  ): Promise<NeighborRecord | null>;
  remove?(host: string, remote: string): Promise<void>;
  /** A file's bytes, for a source that streams them instead of carrying a
   *  body in its records (a classic Mac's data fork). With it the VFS reads
   *  through the source; without it, through the record, as for YoreNet. */
  readBlob?(host: string, remote: string): Promise<Blob>;
  /** Ranged reads of a large file (Quick Look, uploads); readBlob is the
   *  fallback when absent. */
  openReadSource?(host: string, remote: string): Promise<NeighborReadSource>;
  /** Within one host only; a move between hosts is refused before this. */
  move?(host: string, srcRemote: string, dstRemote: string): Promise<NeighborRecord | null>;
  /** Synchronous, from what the source already holds (the VFS asks per
   *  record while reshaping a listing). Absent: nothing of the source's is
   *  writable. `host` is null for a segment no source lists, asked only of a
   *  source that sets `answersUnlisted`. */
  isWritablePath?(remote: string, host: string | null): boolean;
}

/** A ranged reader over one file. */
export interface NeighborReadSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** A provider of /Neighbors hosts. */
export interface NeighborSource {
  /** Unique among sources; also the collision suffix ("Mac·appletalk"). */
  readonly id: string;
  /** Every id the source mints starts with this, and no other source's does. */
  readonly idPrefix: string;
  /** The id of a host's folder (remote "/") or of something inside it. */
  idFor(host: string, remote: string): string;
  /** The host and host-relative path an id of this source names, or null. */
  parseId(id: string): { host: string; remote: string } | null;
  /** The hosts to list now. Cheap and never dials. May be a promise: the
   *  root listing waits for it a bounded time, path lookups use the last
   *  answer. */
  hosts(): readonly NeighborHost[] | Promise<readonly NeighborHost[]>;
  /** A listing of the /Neighbors root (an actual browse) is happening. */
  browse?(): void;
  /** Hosts, a host's state or a host's contents changed; `host` narrows it
   *  to one host. */
  onChange?(listener: (host?: string) => void): () => void;
  /** Writability of a segment no source lists is this source's to answer
   *  (YoreNet: a peer that went offline keeps its write affordances, and the
   *  write fails EOFFLINE). Without one such source, an unlisted segment is
   *  not writable. */
  readonly answersUnlisted?: boolean;
  /** Brings a host to "connected". Called only by an explicit connect
   *  (NeighborsFs.connect), never by a listing, stat, read or id lookup.
   *  Absent: the host is always usable, and a connect re-lists its folder
   *  (which clears an error state the listing set). */
  connect?(host: string, credentials?: NeighborCredentials): Promise<NeighborSourceConnect>;
  /** Ends a host's session; its volumes unmount with it. */
  disconnect?(host: string): Promise<void>;
  /** A connected host's volumes. With this, /Neighbors/<host> lists volumes
   *  (records marked `volume: true`), and a volume's files are reachable only
   *  while it is mounted. Without it the host's folder is the source's own
   *  root listing (YoreNet's shared folders, always there). */
  volumes?(host: string): Promise<readonly NeighborVolume[]>;
  /** Mounts a volume for the session (a volume password if it has one). */
  mountVolume?(host: string, volume: string, password?: string): Promise<NeighborSourceMount>;
  unmountVolume?(host: string, volume: string): Promise<void>;
  readonly fs: NeighborHostFs;
}

export interface NeighborSourceRegistry {
  /** Adds a source after every earlier one; the returned function removes it. */
  register(source: NeighborSource): () => void;
  sources(): readonly NeighborSource[];
  /** Hears every add and remove. */
  subscribe(
    listener: (change: { kind: "add" | "remove"; source: NeighborSource }) => void,
  ): () => void;
}

/** The /Neighbors folder's own id. */
export const NEIGHBORS_ROOT_ID = "netfs:";
const RESERVED_PREFIXES = ["listing:"];

export function createNeighborSourceRegistry(): NeighborSourceRegistry {
  const list: NeighborSource[] = [];
  const listeners = new Set<(change: { kind: "add" | "remove"; source: NeighborSource }) => void>();
  const emit = (kind: "add" | "remove", source: NeighborSource) => {
    for (const fn of listeners) fn({ kind, source });
  };
  return {
    register(source) {
      if (!source.id) throw new Error("A neighbor source needs an id");
      if (!source.idPrefix) throw new Error(`Neighbor source ${source.id} needs an id prefix`);
      for (const other of list) {
        if (other.id === source.id)
          throw new Error(`Neighbor source ${source.id} is already registered`);
        if (
          other.idPrefix.startsWith(source.idPrefix) ||
          source.idPrefix.startsWith(other.idPrefix)
        )
          throw new Error(
            `Neighbor source ${source.id}'s id prefix ${source.idPrefix} overlaps ${other.id}'s ${other.idPrefix}`,
          );
      }
      for (const reserved of RESERVED_PREFIXES) {
        if (reserved.startsWith(source.idPrefix) || source.idPrefix.startsWith(reserved))
          throw new Error(
            `Neighbor source ${source.id}'s id prefix ${source.idPrefix} is reserved`,
          );
      }
      list.push(source);
      emit("add", source);
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        const at = list.indexOf(source);
        if (at >= 0) list.splice(at, 1);
        emit("remove", source);
      };
    },
    sources: () => [...list],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The desktop's sources: what /Neighbors lists. YoreNet registers first,
 *  when sdk/system/neighbors.ts loads (before the filesystem is built). */
export const neighborSources = createNeighborSourceRegistry();

/** Adds a source to /Neighbors, after every source registered before it. */
export function registerNeighborSource(source: NeighborSource): () => void {
  return neighborSources.register(source);
}

// ── The composite ────────────────────────────────────────────────────

export interface NeighborsFsOptions {
  registry: NeighborSourceRegistry;
  /** Tells watchers a /Neighbors path changed (the VFS's invalidate). */
  invalidate(path: string): void;
  /** How long a root listing waits for a source whose hosts() is a promise. */
  hostsTimeoutMs?: number;
  /** Where a failing source is reported, once until it recovers. */
  warn?(message: string, error: unknown): void;
  /** Tells the user something they did not ask for (a host dropped its
   *  session and its volumes went). Non-blocking. */
  notice?(text: string): void;
  /** Hears every change to the mounted session volumes. */
  onMountedChange?(volumes: NeighborMountedVolume[]): void;
}

/** The /Neighbors backend over the registry's sources: a BackendFs with every
 *  member the YoreNet-only backend had. */
export type NeighborsFs = BackendFs & {
  name: string;
  list(sub: string): Promise<object[]>;
  stat(sub: string): Promise<object | null>;
  read(sub: string): Promise<object>;
  write(sub: string, record: object, ctx?: WriteCtx): Promise<object>;
  mkdir(sub: string, opts?: object): Promise<object | null>;
  patch(sub: string, partial?: object, ctx?: WriteCtx): Promise<object | null>;
  move(srcSub: string, dstSub?: string): Promise<object | null>;
  remove(sub: string): Promise<void>;
  isWritablePath(sub: string): boolean;
  ownsId(id: string): boolean;
  statById(id: string): Promise<object | null>;
  readById(id: string): Promise<object>;
  writeById(id: string, record?: object): Promise<object | null>;
  patchById(id: string, partial?: object): Promise<object | null>;
  removeById(id: string): Promise<void>;
  renameById(id: string, opts?: object): Promise<object | null>;
  pathFor(id: string): Promise<string | null>;
  /** The id of the source whose host has this segment now, or null. Never
   *  waits: an asynchronous source answers from its last hosts. */
  sourceOf(segment: string): string | null;
  /** Whether the VFS reads this path through readBlob/openReadSource: only
   *  a file of a source that streams (and, with volumes, a mounted one).
   *  Every other path keeps the record's own bytes, so YoreNet's reads are
   *  exactly what they were. Never waits. */
  readsBytes(sub: string): boolean;
  readBlob(sub: string): Promise<Blob>;
  openReadSource(sub: string): Promise<NeighborReadSource>;
  /** The status of the host whose folder is `segment`, or null. Never
   *  waits and never dials. */
  hostAt(segment: string): NeighborHostStatus | null;
  /** Every listed host's status, in /Neighbors order. Never waits. */
  hostStatuses(): NeighborHostStatus[];
  /** Brings the host at `segment` to "connected": the source's connect, or
   *  for an always-usable source a fresh listing of its folder. The one call
   *  that may open a connection. */
  connect(segment: string, opts?: NeighborConnectOptions): Promise<NeighborConnectOutcome>;
  /** Ends the host's session: its volumes unmount, its credentials go. */
  disconnect(segment: string): Promise<void>;
  /** A connected host's volumes (an always-usable host's folders, all
   *  mounted). Never connects: empty for a host that is not connected. */
  volumes(segment: string): Promise<readonly NeighborVolume[]>;
  /** The volume at /Neighbors/<segment>/<name> as last seen, or null. */
  volumeAt(segment: string, name: string): NeighborVolume | null;
  /** Mounts a volume, connecting its host first when needed. */
  mountVolume(
    segment: string,
    name: string,
    opts?: NeighborConnectOptions,
  ): Promise<NeighborMountOutcome>;
  /** Unmounts a volume; the host's last one disconnects it as well. */
  unmountVolume(segment: string, name: string): Promise<void>;
  /** Every mounted session volume, in /Neighbors order. */
  mountedVolumes(): NeighborMountedVolume[];
};

interface SourceState {
  source: NeighborSource;
  /** Set once hosts() has answered with a promise: lookups then use `cache`. */
  async: boolean;
  cache: readonly NeighborHost[];
  inflight: Promise<readonly NeighborHost[]> | null;
  /** A wait for `inflight` timed out: later waits give up at once (its answer
   *  still relists the root when it lands). */
  overdue: boolean;
  /** Bumped when a call is abandoned, so its late answer is ignored. */
  generation: number;
  warned: boolean;
  unsubscribe: (() => void) | null;
}

interface Placed {
  state: SourceState;
  host: NeighborHost;
  segment: string;
}

const isThenable = (v: unknown): v is Promise<readonly NeighborHost[]> =>
  !!v && typeof (v as { then?: unknown }).then === "function";

function rootEntry() {
  return {
    id: NEIGHBORS_ROOT_ID,
    name: "Neighbors",
    type: "folder",
    path: "/",
    icon: "px-building-community",
  };
}

function hostEntry(placed: Placed) {
  return {
    id: placed.state.source.idFor(placed.host.id, "/"),
    name: placed.segment,
    type: "folder",
    path: "/" + placed.segment,
    icon: placed.host.icon ?? "px-computer",
  };
}

function splitSub(sub: string): { segment: string | null; remote: string } {
  if (!sub || sub === "/") return { segment: null, remote: "/" };
  const segs = sub.replace(/^\/+/, "").split("/");
  return { segment: segs[0]!, remote: "/" + segs.slice(1).join("/") };
}

function localPath(segment: string, remote: string) {
  return "/" + segment + (remote === "/" ? "" : remote);
}

function throwErofs(sub: string): never {
  throw new YoreError(`Read-only path: ${sub}`, "EROFS");
}

function sameHosts(a: readonly NeighborHost[], b: readonly NeighborHost[]) {
  return (
    a.length === b.length &&
    a.every((h, i) => h.id === b[i]!.id && h.name === b[i]!.name && h.icon === b[i]!.icon)
  );
}

export function createNeighborsFs(options: NeighborsFsOptions): NeighborsFs {
  const { registry, invalidate } = options;
  const hostsTimeoutMs = options.hostsTimeoutMs ?? 1500;
  const warn = options.warn ?? ((message, error) => console.warn(message, error));
  const states: SourceState[] = [];
  // Suffixed segments, kept while their host stays listed: "<source>\0<host>".
  const sticky = new Map<string, string>();

  function invalidateRoot() {
    invalidate("/Neighbors");
  }

  function warnOnce(state: SourceState, error: unknown) {
    if (state.warned) return;
    state.warned = true;
    warn(`[neighbors] source ${state.source.id} could not list its hosts:`, error);
  }

  function adopt(source: NeighborSource) {
    const state: SourceState = {
      source,
      async: false,
      cache: [],
      inflight: null,
      overdue: false,
      generation: 0,
      warned: false,
      unsubscribe: null,
    };
    if (source.onChange) {
      state.unsubscribe = source.onChange((host) => {
        if (!states.includes(state)) return;
        const segment = host === undefined ? null : segmentOf(state, host);
        if (state.async) {
          // The source says its hosts changed: a call still pending (maybe
          // stuck) is stale. Abandon it and ask afresh.
          state.generation++;
          state.inflight = null;
          state.overdue = false;
          void refresh(state);
        }
        invalidateRoot();
        if (segment) invalidate("/Neighbors/" + segment);
        void reconcile(state, host);
      });
    }
    states.push(state);
  }

  function drop(source: NeighborSource): string[] {
    const state = states.find((s) => s.source === source);
    if (!state) return [];
    const upto = states.indexOf(state);
    const segments = place((s) => (states.indexOf(s) <= upto ? hostsNow(s) : null))
      .filter((p) => p.state === state)
      .map((p) => p.segment);
    state.unsubscribe?.();
    states.splice(states.indexOf(state), 1);
    for (const key of sticky.keys()) if (key.startsWith(source.id + "\0")) sticky.delete(key);
    return segments;
  }

  // Sources registered before the composite exists join silently: the
  // filesystem that would hear an invalidation is not built yet.
  for (const source of registry.sources()) adopt(source);
  registry.subscribe(({ kind, source }) => {
    if (kind === "add") {
      adopt(source);
      invalidateRoot();
      return;
    }
    const segments = drop(source);
    invalidateRoot();
    for (const segment of segments) invalidate("/Neighbors/" + segment);
  });

  // Settles to the source's hosts, or to [] when it fails; never rejects.
  // Joins a call already in flight; `answer` is one hostsNow() already got.
  function refresh(
    state: SourceState,
    answer?: Promise<readonly NeighborHost[]>,
  ): Promise<readonly NeighborHost[]> {
    if (state.inflight) return state.inflight;
    let got: readonly NeighborHost[] | Promise<readonly NeighborHost[]>;
    if (answer) got = answer;
    else {
      try {
        got = state.source.hosts();
      } catch (e) {
        warnOnce(state, e);
        return Promise.resolve([]);
      }
    }
    if (!isThenable(got)) {
      state.cache = got;
      state.warned = false;
      return Promise.resolve(got);
    }
    const generation = state.generation;
    const run = got.then(
      (hosts) => {
        if (generation !== state.generation) return state.cache;
        const changed = !sameHosts(state.cache, hosts);
        state.cache = hosts;
        state.warned = false;
        if ((changed || state.overdue) && states.includes(state)) {
          state.overdue = false;
          invalidateRoot();
        }
        return hosts;
      },
      (e) => {
        if (generation !== state.generation) return state.cache;
        warnOnce(state, e);
        state.overdue = false;
        return [] as readonly NeighborHost[];
      },
    );
    state.inflight = run;
    void run.finally(() => {
      if (state.inflight === run) state.inflight = null;
    });
    return run;
  }

  // A refresh that gives up after hostsTimeoutMs, answering "timeout"; its
  // answer still lands later, and relists the root then. While a call that
  // already timed out is still pending, every wait gives up at once, so a
  // hung source costs one timeout, not one per listing.
  function bounded(state: SourceState): Promise<readonly NeighborHost[] | "timeout"> {
    if (state.overdue && state.inflight) return Promise.resolve("timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((r) => {
      timer = setTimeout(() => r("timeout"), hostsTimeoutMs);
    });
    return Promise.race([refresh(state), timeout]).then((answer) => {
      clearTimeout(timer);
      if (answer === "timeout") {
        state.overdue = true;
        warnOnce(state, new Error(`no answer in ${hostsTimeoutMs} ms`));
      }
      return answer;
    });
  }

  // The hosts to place now, synchronously: a synchronous source is asked
  // every time (YoreNet's roster is always current); an asynchronous one
  // answers from its last result.
  function hostsNow(state: SourceState): readonly NeighborHost[] {
    if (state.async) return state.cache;
    let answer: readonly NeighborHost[] | Promise<readonly NeighborHost[]>;
    try {
      answer = state.source.hosts();
    } catch (e) {
      warnOnce(state, e);
      return [];
    }
    if (isThenable(answer)) {
      state.async = true;
      void refresh(state, answer);
      return state.cache;
    }
    state.warned = false;
    return answer;
  }

  // Places sources' hosts in registration order (a null list skips that
  // source), stopping once `until` says so: an earlier source's segments
  // never wait on, or depend on, a later source.
  function place(
    lists: (state: SourceState) => readonly NeighborHost[] | null,
    until?: (placed: Placed) => boolean,
  ): Placed[] {
    const taken = new Set<string>();
    const out: Placed[] = [];
    for (const state of states) {
      const hosts = lists(state);
      if (!hosts) continue;
      const prefix = state.source.id + "\0";
      const listed = new Set<string>();
      for (const host of hosts) {
        const key = prefix + host.id;
        listed.add(key);
        const held = sticky.get(key);
        let segment: string;
        if (held !== undefined && !taken.has(held)) segment = held;
        else if (!taken.has(host.name)) segment = host.name;
        else {
          const base = `${host.name}·${state.source.id}`;
          segment = base;
          for (let n = 2; taken.has(segment); n++) segment = `${base}·${n}`;
        }
        if (segment === host.name) sticky.delete(key);
        else sticky.set(key, segment);
        taken.add(segment);
        const placed = { state, host, segment };
        out.push(placed);
        if (until?.(placed)) return out;
      }
      for (const key of sticky.keys())
        if (key.startsWith(prefix) && !listed.has(key)) sticky.delete(key);
    }
    return out;
  }

  function resolve(segment: string): Placed | null {
    const placed = place(hostsNow, (p) => p.segment === segment);
    const last = placed[placed.length - 1];
    return last && last.segment === segment ? last : null;
  }

  function segmentOf(state: SourceState, hostId: string): string | null {
    const upto = states.indexOf(state);
    if (upto < 0) return null;
    const placed = place(
      (s) => (states.indexOf(s) <= upto ? hostsNow(s) : null),
      (p) => p.state === state && p.host.id === hostId,
    );
    const last = placed[placed.length - 1];
    return last && last.state === state && last.host.id === hostId ? last.segment : null;
  }

  // An asynchronous source's hosts may not have been asked for yet (nothing
  // listed the root this session): on a miss, ask them (bounded) and retry.
  // With only synchronous sources (YoreNet alone) a miss answers at once.
  async function settled<T>(lookup: () => T | null): Promise<T | null> {
    const hit = lookup();
    if (hit !== null) return hit;
    const pending = states.filter((s) => s.async).map(bounded);
    if (!pending.length) return null;
    await Promise.all(pending);
    return lookup();
  }

  function stateForId(id: string): SourceState | null {
    for (const state of states) if (id.startsWith(state.source.idPrefix)) return state;
    return null;
  }

  function stamp(segment: string, record: NeighborRecord) {
    return { ...record, path: localPath(segment, record.path) };
  }

  async function listRoot(): Promise<object[]> {
    for (const state of states) {
      try {
        state.source.browse?.();
      } catch (e) {
        warn(`[neighbors] source ${state.source.id} browse failed:`, e);
      }
    }
    const lists = new Map<SourceState, readonly NeighborHost[] | null>();
    const waits: Promise<void>[] = [];
    for (const state of states) {
      const now = hostsNow(state);
      if (!state.async) {
        lists.set(state, now);
        continue;
      }
      lists.set(state, null);
      waits.push(
        bounded(state).then((answer) => {
          // Out of time: the hosts it last answered with, none if it never has.
          lists.set(state, answer === "timeout" ? state.cache : answer);
        }),
      );
    }
    if (waits.length) await Promise.all(waits);
    return place((state) => lists.get(state) ?? null).map(hostEntry);
  }

  // ── Sessions, volumes and sign-in ────────────────────────────────────

  const keyOf = (placed: Placed) => placed.state.source.id + "\0" + placed.host.id;
  const isConnected = (placed: Placed) => (placed.host.state ?? "connected") === "connected";
  const hasVolumes = (placed: Placed) => !!placed.state.source.volumes;

  // A connected session host's volumes as last answered: "<source>\0<host>".
  const volumeCache = new Map<string, readonly NeighborVolume[]>();
  // The credentials a host accepted, for this session only: never persisted,
  // never logged, gone on disconnect or when the host leaves the listing.
  const credentials = new Map<string, NeighborCredentials>();
  // Host keys and volume paths going away because the user asked: their
  // volumes vanishing is not news.
  const quiet = new Set<string>();
  let lastMounted: (NeighborMountedVolume & { key: string })[] = [];

  function volumeEntry(placed: Placed, v: NeighborVolume) {
    const base = v.icon ?? "px-hdd";
    return {
      id: placed.state.source.idFor(placed.host.id, "/" + v.name),
      name: v.name,
      type: "folder",
      path: localPath(placed.segment, "/" + v.name),
      icon: base,
      volume: true,
      mounted: v.mounted,
      readOnly: !!v.readOnly,
    };
  }

  function mountedNow(): (NeighborMountedVolume & { key: string })[] {
    const out: (NeighborMountedVolume & { key: string })[] = [];
    for (const placed of place(hostsNow)) {
      if (!placed.state.source.mountVolume || !isConnected(placed)) continue;
      for (const v of volumeCache.get(keyOf(placed)) ?? []) {
        if (!v.mounted) continue;
        out.push({
          key: keyOf(placed),
          path: "/Neighbors/" + placed.segment + "/" + v.name,
          name: v.name,
          hostPath: "/Neighbors/" + placed.segment,
          hostName: placed.host.name,
          icon: v.icon ?? "px-hdd",
          readOnly: !!v.readOnly,
        });
      }
    }
    return out;
  }

  // Recomputes the mounted volumes; tells the user about any that went
  // without being asked to (a dropped session), one notice per host.
  function publishMounted() {
    const next = mountedNow();
    const still = new Set(next.map((v) => v.path));
    const lost = lastMounted.filter(
      (v) => !still.has(v.path) && !quiet.has(v.path) && !quiet.has(v.key),
    );
    const changed =
      next.length !== lastMounted.length || next.some((v, i) => v.path !== lastMounted[i]!.path);
    lastMounted = next;
    const byHost = new Map<string, string[]>();
    for (const v of lost) byHost.set(v.hostName, [...(byHost.get(v.hostName) ?? []), v.name]);
    for (const [host, names] of byHost) {
      const list =
        names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + " and " + names.at(-1);
      options.notice?.(
        `${host} closed the connection. ${list} ${names.length === 1 ? "is" : "are"} no longer available.`,
      );
    }
    if (changed) options.onMountedChange?.(next.map(({ key: _key, ...v }) => v));
  }

  // What a source's host change means for its volumes: a host that is no
  // longer connected (or no longer listed) has none, a connected one is
  // asked again. Credentials leave with a host that leaves the listing.
  async function reconcile(state: SourceState, hostId: string | undefined) {
    const listed = new Map(
      place(hostsNow)
        .filter((p) => p.state === state)
        .map((p) => [p.host.id, p]),
    );
    const prefix = state.source.id + "\0";
    for (const key of [...volumeCache.keys(), ...credentials.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (hostId !== undefined && id !== hostId) continue;
      const placed = listed.get(id);
      if (!placed) credentials.delete(key);
      if (!placed || !isConnected(placed)) volumeCache.delete(key);
    }
    if (hostId !== undefined && state.source.volumes) {
      const placed = listed.get(hostId);
      if (placed && isConnected(placed) && volumeCache.has(keyOf(placed))) {
        try {
          volumeCache.set(keyOf(placed), await state.source.volumes(hostId));
        } catch {
          volumeCache.delete(keyOf(placed));
        }
      }
    }
    publishMounted();
  }

  // A connected host's volumes, asked fresh. An always-usable host's are
  // its root folders, all mounted. Never connects.
  async function loadVolumes(placed: Placed): Promise<readonly NeighborVolume[]> {
    const source = placed.state.source;
    if (!source.volumes) {
      const records = await source.fs.list(placed.host.id, "/");
      return records
        .filter((r) => r.type === "folder")
        .map((r) => ({
          id: r.path,
          name: typeof r.name === "string" ? r.name : r.path.slice(1),
          mounted: true,
        }));
    }
    if (!isConnected(placed)) {
      volumeCache.delete(keyOf(placed));
      publishMounted();
      return [];
    }
    const vols = await source.volumes(placed.host.id);
    volumeCache.set(keyOf(placed), vols);
    publishMounted();
    return vols;
  }

  // The volume a host-relative path is in (its first segment), from the
  // cache, asking once when nothing is cached yet.
  async function volumeOf(placed: Placed, remote: string): Promise<NeighborVolume | null> {
    const name = remote.split("/")[1];
    if (!name || !isConnected(placed)) return null;
    let vols = volumeCache.get(keyOf(placed));
    if (!vols) vols = await loadVolumes(placed).catch(() => []);
    return vols.find((v) => v.name === name) ?? null;
  }

  async function stat(sub: string): Promise<object | null> {
    const { segment, remote } = splitSub(sub);
    if (segment === null) return rootEntry();
    const placed = await settled(() => resolve(segment));
    if (!placed) return null;
    if (remote === "/") return hostEntry(placed);
    if (hasVolumes(placed)) {
      const name = remote.split("/")[1]!;
      // A host that is not connected cannot say what it offers; a link,
      // alias or recent item naming one of its volumes still opens, as an
      // unmounted volume, and lands on the host's state (never a prompt).
      if (!isConnected(placed) && remote === "/" + name)
        return volumeEntry(placed, { id: name, name, mounted: false });
      const vol = await volumeOf(placed, remote);
      if (!vol) return null;
      if (remote === "/" + vol.name) return volumeEntry(placed, vol);
      if (!vol.mounted) return null;
    }
    const rec = await placed.state.source.fs.stat(placed.host.id, remote);
    return rec ? stamp(segment, rec) : null;
  }

  // Synchronous: the VFS asks it per record while reshaping a listing. A
  // segment nobody lists is not writable unless a source answers for
  // unlisted segments (YoreNet's offline peers); it no longer borrows
  // whichever source happens to be first.
  function isWritablePath(sub: string): boolean {
    const { segment, remote } = splitSub(sub);
    if (segment === null) return false;
    const placed = resolve(segment);
    if (placed) {
      if (hasVolumes(placed)) {
        const name = remote.split("/")[1];
        const vol = volumeCache.get(keyOf(placed))?.find((v) => v.name === name);
        if (!isConnected(placed) || !vol?.mounted || vol.readOnly) return false;
      }
      const fs = placed.state.source.fs;
      return fs.isWritablePath ? fs.isWritablePath(remote, placed.host.id) : false;
    }
    const answering = states.find((s) => s.source.answersUnlisted)?.source.fs;
    return answering?.isWritablePath ? answering.isWritablePath(remote, null) : false;
  }

  // Hosts with a connect the composite started and has not seen finish:
  // "<source>\0<host>". Reported as "connecting" whatever the source says.
  const connecting = new Set<string>();

  function statusOf(placed: Placed): NeighborHostStatus {
    return {
      segment: placed.segment,
      path: "/Neighbors/" + placed.segment,
      sourceId: placed.state.source.id,
      hostId: placed.host.id,
      name: placed.host.name,
      icon: placed.host.icon ?? "px-computer",
      state: connecting.has(keyOf(placed)) ? "connecting" : (placed.host.state ?? "connected"),
      message: placed.host.message ?? null,
      signIn: placed.host.signIn ?? [],
      sessions: !!placed.state.source.mountVolume,
    };
  }

  function announce(placed: Placed) {
    invalidateRoot();
    invalidate("/Neighbors/" + placed.segment);
  }

  // The host as listed now (its state moves while a connect runs).
  function current(placed: Placed): Placed {
    const now = resolve(placed.segment);
    return now && now.state === placed.state && now.host.id === placed.host.id ? now : placed;
  }

  // One connect per host at a time, the sign-in sheet included: a second
  // open of the same host (a sidebar click is a select and an expand) joins
  // the first instead of asking twice.
  const inflightConnects = new Map<string, Promise<NeighborConnectOutcome>>();

  async function connect(
    segment: string,
    opts: NeighborConnectOptions = {},
  ): Promise<NeighborConnectOutcome> {
    const placed = await settled(() => resolve(segment));
    if (!placed) return { error: "It is no longer on the network." };
    const key = keyOf(placed);
    const running = inflightConnects.get(key);
    if (running) return running;
    const run = connectHost(placed, opts);
    inflightConnects.set(key, run);
    try {
      return await run;
    } finally {
      inflightConnects.delete(key);
    }
  }

  async function connectHost(
    placed: Placed,
    opts: NeighborConnectOptions,
  ): Promise<NeighborConnectOutcome> {
    const key = keyOf(placed);
    const source = placed.state.source;
    const begin = () => {
      connecting.add(key);
      announce(placed);
    };
    const pause = () => {
      connecting.delete(key);
      announce(placed);
    };
    // Sign In As… ends the session it replaces only once new credentials
    // are in hand: cancelling it leaves the old session as it was.
    let replacing = !!opts.signInAs && isConnected(current(placed));
    const endReplaced = async () => {
      if (!replacing) return;
      replacing = false;
      quiet.add(key);
      try {
        await source.disconnect?.(placed.host.id);
        volumeCache.delete(key);
        publishMounted();
      } finally {
        quiet.delete(key);
      }
    };
    // A session that opened: its volumes are known at once, so the sidebar
    // and `mount` list them without waiting for a listing.
    const connected = async (
      creds: NeighborCredentials | null,
    ): Promise<NeighborConnectOutcome> => {
      if (creds) credentials.set(key, creds);
      await loadVolumes(current(placed)).catch(() => []);
      return { ok: true };
    };
    begin();
    try {
      if (!source.connect) {
        // An always-usable host: a fresh listing is the connect. The source
        // reports a failure through the host's state, so read it back.
        await source.fs.list(placed.host.id, "/");
        const host = current(placed).host;
        return host.state === "error"
          ? { error: host.message ?? "It could not be reached." }
          : { ok: true };
      }
      if (!opts.signInAs && isConnected(current(placed))) return { ok: true };
      const offered = placed.host.signIn ?? [];
      let creds: NeighborCredentials | null =
        opts.credentials ?? (opts.signInAs ? null : (credentials.get(key) ?? null));
      let answer: NeighborSourceConnect;
      if (opts.signInAs && !opts.credentials) {
        answer = { needs: "sign-in", methods: offered.length ? offered : ["password"] };
      } else if (!creds && offered.includes("guest")) {
        // Guest first, silently, when the host offers it and nothing was
        // given. A guest session that shows no volumes is kept only when
        // the host offers no other way in; otherwise it is closed and the
        // user is asked to sign in.
        answer = await source.connect(placed.host.id, { method: "guest" });
        if ("ok" in answer) {
          const vols = source.volumes ? await source.volumes(placed.host.id) : [];
          if (vols.length > 0 || !offered.includes("password"))
            return await connected({ method: "guest" });
          quiet.add(key);
          try {
            await source.disconnect?.(placed.host.id);
          } finally {
            quiet.delete(key);
          }
          answer = {
            needs: "sign-in",
            methods: offered,
            message: `A guest can see nothing on ${placed.host.name}.`,
          };
        }
      } else {
        await endReplaced();
        answer = await source.connect(placed.host.id, creds ?? undefined);
      }
      let user = creds?.user ?? null;
      while ("needs" in answer) {
        if (!opts.ask) return { needs: "sign-in", methods: answer.methods };
        pause();
        const given = await opts.ask({
          host: statusOf(current(placed)),
          volume: null,
          methods: answer.methods,
          notice: answer.message ?? null,
          refused: answer.refused ?? null,
          user,
        });
        if (!given) return { cancelled: true };
        begin();
        await endReplaced();
        creds = given;
        user = given.user ?? null;
        answer = await source.connect(placed.host.id, given);
      }
      if ("error" in answer) return answer;
      return await connected(creds);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    } finally {
      connecting.delete(key);
      announce(placed);
    }
  }

  async function disconnect(segment: string): Promise<void> {
    const placed = resolve(segment);
    if (!placed) return;
    const key = keyOf(placed);
    quiet.add(key);
    try {
      await placed.state.source.disconnect?.(placed.host.id);
      credentials.delete(key);
      volumeCache.delete(key);
      publishMounted();
    } finally {
      quiet.delete(key);
      announce(placed);
    }
  }

  async function mountVolume(
    segment: string,
    name: string,
    opts: NeighborConnectOptions = {},
  ): Promise<NeighborMountOutcome> {
    let placed = await settled(() => resolve(segment));
    if (!placed) return { error: "It is no longer on the network." };
    const path = "/Neighbors/" + placed.segment + "/" + name;
    const source = placed.state.source;
    if (!source.mountVolume) return { ok: true, path };
    if (!isConnected(placed)) {
      const c = await connect(segment, opts);
      if (!("ok" in c)) return "needs" in c ? { needs: "sign-in" } : c;
      placed = current(placed);
    }
    let vol: NeighborVolume | null = null;
    try {
      vol = (await loadVolumes(placed)).find((v) => v.name === name) ?? null;
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
    if (!vol) return { error: `${placed.host.name} has no volume named ${name}.` };
    if (vol.mounted) return { ok: true, path };
    let answer = await source.mountVolume(placed.host.id, vol.id);
    while ("needs" in answer) {
      if (!opts.ask) return { needs: "password" };
      const given = await opts.ask({
        host: statusOf(current(placed)),
        volume: name,
        methods: ["password"],
        notice: answer.message ?? null,
        refused: answer.refused ?? null,
        user: null,
      });
      if (!given) return { cancelled: true };
      answer = await source.mountVolume(placed.host.id, vol.id, given.password);
    }
    if ("error" in answer) return answer;
    await loadVolumes(placed).catch(() => []);
    announce(placed);
    invalidate(path);
    return { ok: true, path };
  }

  // Unmounting the host's last mounted volume disconnects the host too: a
  // session with nothing mounted is only a connection held open.
  async function unmountVolume(segment: string, name: string): Promise<void> {
    const placed = resolve(segment);
    if (!placed?.state.source.unmountVolume) return;
    const vol = volumeCache.get(keyOf(placed))?.find((v) => v.name === name);
    if (!vol?.mounted) return;
    const path = "/Neighbors/" + placed.segment + "/" + name;
    quiet.add(path);
    try {
      await placed.state.source.unmountVolume(placed.host.id, vol.id);
      const vols = await loadVolumes(current(placed)).catch(() => []);
      if (!vols.some((v) => v.mounted)) await disconnect(segment);
    } finally {
      quiet.delete(path);
      announce(placed);
      invalidate(path);
    }
  }

  // The host and source for a mutation below a host folder (inside a
  // mounted volume, for a source with volumes).
  async function target(sub: string): Promise<Placed & { remote: string }> {
    const { segment, remote } = splitSub(sub);
    if (segment === null || remote === "/") throwErofs(sub);
    const placed = await settled(() => resolve(segment));
    if (!placed) throwErofs(sub);
    if (hasVolumes(placed)) {
      const vol = await volumeOf(placed, remote);
      if (!vol?.mounted || remote === "/" + vol.name) throwErofs(sub);
    }
    return { ...placed, remote };
  }

  // The host and source for a streamed read: a file of a source that
  // streams, inside a mounted volume when the source has volumes. Never
  // connects or mounts: a read of anything else is ENOENT.
  async function readTarget(sub: string): Promise<Placed & { remote: string }> {
    const { segment, remote } = splitSub(sub);
    const placed = segment === null ? null : await settled(() => resolve(segment));
    const missing = () => new YoreError(`No such file: ${sub}`, "ENOENT");
    if (!placed || remote === "/" || !placed.state.source.fs.readBlob) throw missing();
    if (hasVolumes(placed)) {
      const vol = await volumeOf(placed, remote);
      if (!vol?.mounted || remote === "/" + vol.name) throw missing();
    }
    return { ...placed, remote };
  }

  async function idTarget(id: string): Promise<{ segment: string; remote: string } | null> {
    const state = stateForId(id);
    const parsed = state?.source.parseId(id);
    if (!state || !parsed) return null;
    const segment = await settled(() => segmentOf(state, parsed.host));
    return segment ? { segment, remote: parsed.remote } : null;
  }

  async function statById(id: string): Promise<object | null> {
    if (id === NEIGHBORS_ROOT_ID || id === "netfs") return rootEntry();
    const t = await idTarget(id);
    return t ? stat(localPath(t.segment, t.remote)) : null;
  }

  return {
    name: "netFS",

    ownsId(id: string) {
      return typeof id === "string" && (id === NEIGHBORS_ROOT_ID || !!stateForId(id));
    },

    isWritablePath,

    async list(sub: string) {
      const { segment, remote } = splitSub(sub);
      if (segment === null) return listRoot();
      const placed = await settled(() => resolve(segment));
      if (!placed) return [];
      // A host that needs a connection lists nothing until it has one:
      // listing never connects. (An always-usable host lists on; its listing
      // is what clears an error state.)
      if (placed.state.source.connect && !isConnected(placed)) return [];
      // A host with volumes lists them; a volume's files show only while
      // it is mounted (an unmounted volume is an empty folder, never a
      // prompt).
      if (hasVolumes(placed)) {
        if (remote === "/") return (await loadVolumes(placed)).map((v) => volumeEntry(placed, v));
        const vol = await volumeOf(placed, remote);
        if (!vol?.mounted) return [];
      }
      const records = await placed.state.source.fs.list(placed.host.id, remote);
      return records.map((r) => stamp(segment, r));
    },

    stat,

    async read(sub: string) {
      const r = await stat(sub);
      if (!r) throw new YoreError(`No such file: ${sub}`, "ENOENT");
      return r;
    },

    async write(sub: string, record: object, ctx?: WriteCtx) {
      const { segment, remote } = splitSub(sub);
      if (segment === null) throwErofs(sub);
      if (!isWritablePath(sub)) throwErofs(sub);
      const placed = await settled(() => resolve(segment));
      if (!placed) throw new YoreError("Peer is not online", "EOFFLINE");
      const fs = placed.state.source.fs;
      if (!fs.write) throwErofs(sub);
      return stamp(segment, await fs.write(placed.host.id, remote, record, ctx));
    },

    async mkdir(sub: string, opts?: object) {
      const t = await target(sub);
      const fs = t.state.source.fs;
      if (!fs.mkdir || !isWritablePath(sub)) throwErofs(sub);
      const rec = await fs.mkdir(t.host.id, t.remote, opts);
      return rec ? stamp(t.segment, rec) : null;
    },

    async patch(sub: string, partial?: object, ctx?: WriteCtx) {
      const t = await target(sub);
      const fs = t.state.source.fs;
      if (!fs.patch || !isWritablePath(sub)) throwErofs(sub);
      const rec = await fs.patch(t.host.id, t.remote, partial ?? {}, ctx);
      return rec ? stamp(t.segment, rec) : null;
    },

    async move(srcSub: string, dstSub?: string) {
      const src = await target(srcSub);
      const fs = src.state.source.fs;
      if (!fs.move || dstSub === undefined) throwErofs(srcSub);
      const dst = splitSub(dstSub);
      if (dst.segment !== src.segment || !isWritablePath(srcSub) || !isWritablePath(dstSub))
        throwErofs(srcSub);
      const rec = await fs.move(src.host.id, src.remote, dst.remote);
      return rec ? stamp(src.segment, rec) : null;
    },

    async remove(sub: string) {
      const t = await target(sub);
      const fs = t.state.source.fs;
      if (!fs.remove || !isWritablePath(sub)) throwErofs(sub);
      await fs.remove(t.host.id, t.remote);
    },

    // ── Id-keyed ──────────────────────────────────────────────────────
    // Reads route by the id's prefix; id-keyed mutations stay refused, as
    // they were for YoreNet (a source writes by path).

    statById,

    async readById(id: string) {
      const r = await statById(id);
      if (!r) throw new YoreError(`No file with id ${id}`, "ENOENT");
      return r;
    },

    async writeById(id: string) {
      throwErofs("id " + id);
    },
    async patchById(id: string) {
      throwErofs("id " + id);
    },
    async removeById(id: string) {
      throwErofs("id " + id);
    },
    async renameById(id: string) {
      throwErofs("id " + id);
    },

    async pathFor(id: string) {
      if (id === NEIGHBORS_ROOT_ID || id === "netfs") return "/";
      const t = await idTarget(id);
      return t ? localPath(t.segment, t.remote) : null;
    },

    readsBytes(sub: string) {
      const { segment, remote } = splitSub(sub);
      if (segment === null || remote === "/") return false;
      const placed = resolve(segment);
      if (!placed?.state.source.fs.readBlob) return false;
      if (!hasVolumes(placed)) return true;
      const name = remote.split("/")[1];
      const vol = volumeCache.get(keyOf(placed))?.find((v) => v.name === name);
      return isConnected(placed) && !!vol?.mounted && remote !== "/" + name;
    },

    async readBlob(sub: string) {
      const t = await readTarget(sub);
      return t.state.source.fs.readBlob!(t.host.id, t.remote);
    },

    async openReadSource(sub: string) {
      const t = await readTarget(sub);
      const fs = t.state.source.fs;
      if (fs.openReadSource) return fs.openReadSource(t.host.id, t.remote);
      // A source with readBlob only: the whole file, read from in ranges.
      const blob = await fs.readBlob!(t.host.id, t.remote);
      return {
        size: blob.size,
        async read(offset: number, length: number) {
          return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
        },
        async close() {},
      };
    },

    sourceOf(segment: string) {
      return resolve(segment)?.state.source.id ?? null;
    },

    hostAt(segment: string) {
      const placed = resolve(segment);
      return placed ? statusOf(placed) : null;
    },

    hostStatuses() {
      return place(hostsNow).map(statusOf);
    },

    connect,
    disconnect,

    async volumes(segment: string) {
      const placed = await settled(() => resolve(segment));
      if (!placed || !isConnected(placed)) return [];
      return loadVolumes(placed).catch(() => []);
    },

    volumeAt(segment: string, name: string) {
      const placed = resolve(segment);
      if (!placed) return null;
      if (!hasVolumes(placed)) return null;
      return volumeCache.get(keyOf(placed))?.find((v) => v.name === name) ?? null;
    },

    mountVolume,
    unmountVolume,

    mountedVolumes() {
      return lastMounted.map(({ key: _key, ...v }) => v);
    },
  };
}
