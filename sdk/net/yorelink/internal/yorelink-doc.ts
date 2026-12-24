// Reusable single-session collab controller for document apps that join
// over Yjs + Trystero. Factors out the session lifecycle shared by the
// collaborative editors (identity → secret → room → host verification →
// connect/disconnect → teardown) so each app only supplies its doc shape.
//
// This mirrors the proven lifecycle in apps/text/share.js and
// apps/brush/share.js (which predate this helper and keep their own
// copies, including cursor overlays). New document apps (Page, Sheet,
// Slide) build on this instead.
//
// One session per process, matching Text/Brush: starting a second window
// sharing leaves the first.
//
// Usage:
//   const collab = createYoreLink({
//     appId: 'yore-sheet', scheme: 'sheet',
//     createBinding: ({ ydoc, awareness, entry }) => ({
//       seed(),            // host only: copy entry's model into the Y types
//       push(),            // local → shared: diff entry's model into the doc
//       observe(),         // shared → local: wire Y observers + re-render
//       shown(),           // only where that takes a while: once it is done
//       unobserve(),       // detach observers
//     }),
//   });
//   collab.startHost(entry, hooks) -> invite link, or null when it was stopped meanwhile
//   collab.startPeer(entry, { roomId, secret, hostPubkey }, hooks)
//   collab.pushLocal(entry)   // call from the app's scheduleSave
//   collab.stopSharing(entry); collab.stopActive();
//   collab.isSharing(entry)

import { Y, awarenessProtocol } from "../../../../vendor/yjs/yjs.mjs";
import { joinSession } from "../doc.ts";
import type { LinkParticipant } from "./session-link.ts";
import { randomSecret, roomIdForSecret, buildJoinUrl } from "../invite.ts";
import {
  current as currentLocalIdentity,
  loadOrCreate as loadLocalIdentity,
} from "../../../system/identity/internal/keys.ts";
import { identityWorkerTransport } from "../../../system/identity/internal/transport.ts";
import { networkState } from "../../../system/yorenet.ts";
import { cursorColorForPubkey } from "../../../system/appearance/internal/cursor-colors.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { readPersistentValue } from "../../../platform/renderer/persistent-storage.ts";
import { YoreError } from "../../../std/errors.ts";
import { withinTime } from "../../../std/internal/time-limit.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { folderPolicyForPath } from "../../../system/files/policy.ts";

function currentIdentity(): { signingPubkey: string; screenName: string | null } | null {
  const remote = identityWorkerTransport();
  if (remote) {
    const pub = remote.currentIdentity();
    return pub ? { signingPubkey: pub.pubkey, screenName: pub.screenName } : null;
  }
  return currentLocalIdentity();
}

async function loadIdentity(): Promise<void> {
  const remote = identityWorkerTransport();
  if (remote) {
    await remote.publicIdentity();
    return;
  }
  await loadLocalIdentity();
}

/** How long the last changes may take to get into a document that leaves its
 *  session: the app that quits, and the next session, wait for them. */
const LAST_CHANGES_MS = 5000;

/** Set in a side's presence as its session ends by a fault. Older Yore reads
 *  only the names it knows there. */
const FAULT = "fault";

interface DocBinding {
  seed?: () => void | Promise<void>;
  push?: () => void | Promise<void>;
  observe?: () => void;
  /** Resolves once what the others sent until now is in the window. For a
   *  binding that shows it later than it comes. */
  shown?: () => void | Promise<void>;
  unobserve?: () => void | Promise<void>;
}

// The status payload y-session's onStatusChange fires (see y-session.ts's
// joinSession JSDoc) — forwarded to the app's onStatus hook verbatim except
// for `role`, which this module pins from the connection descriptor.
interface YoreLinkStatus {
  state: string;
  memberCount: number;
  role: string;
  hostName: string;
  hostDocName: string;
  hostProblem: string;
  participants: LinkParticipant[];
}

/** Why a session ended: it was left, a change from the others could not be
 *  shown here, the document has become too large to share, or the network is
 *  gone. */
export type YoreLinkEnd = "left" | YoreLinkFault | "offline";
export type YoreLinkFault = "fault" | "too-large";

interface YoreLinkHooks {
  onStart?: (link: string) => void;
  /** The session is over. A guest whose network is gone hears of it as a
   *  status, `disconnected`, instead: its window keeps the document. */
  onStop?: (why: YoreLinkEnd) => void;
  onStatus?: (s: YoreLinkStatus) => void;
  /** Another window's session ended by a fault; this one goes on. */
  onFaultElsewhere?: () => void;
}

// The minimal shape yorelink-doc.ts itself needs off an app's window entry —
// its window's label (`win.label()`). Not used as a generic
// constraint on TEntry — cast to this shape at the one place this module
// reads off an app's entry.
interface YoreLinkEntryBase {
  win?: { label(): string } | null;
}

interface YoreLinkSession {
  hooks: YoreLinkHooks;
  /** Somebody ends it already, and tells the app. */
  isEnding?: boolean;
  binding: DocBinding;
  transport: { leave: () => Promise<void> } | null;
  status: YoreLinkStatus | null;
  leaving: boolean;
  retirement?: Promise<void>;
  awareness: awarenessProtocol.Awareness;
  ydoc: Y.Doc;
  role?: "host" | "peer";
}

export function createYoreLink<TEntry extends object>({
  appId,
  scheme,
  createBinding,
}: {
  appId: string;
  scheme: string;
  createBinding: (args: {
    ydoc: Y.Doc;
    awareness: awarenessProtocol.Awareness;
    entry: TEntry;
    /** `localStorage["yore.yorelink.debug"]="1"` traces the binding's local
     *  and remote changes as `[<scheme>-collab]` lines. */
    trace: (...values: unknown[]) => void;
    /** The binding can send or show no more changes: the session ends, and the
     *  others hear that it did. */
    fault: (why?: YoreLinkFault) => void;
  }) => DocBinding;
}) {
  // At most one window may collaborate at a time within this app module.
  let sharedEntry: TEntry | null = null;
  let session: YoreLinkSession | null = null;
  // Guests whose network went, or who could not join: the session is over, the
  // window is still there, and leaving it is still to be told.
  const adrift = new WeakMap<TEntry, YoreLinkHooks>();
  let seeding: {
    entry: TEntry;
    cancelled: boolean;
    done: Promise<void>;
  } | null = null;

  const trace = (...values: unknown[]) => {
    if (readPersistentValue("yore.yorelink.debug") !== "1") return;
    flagLog(
      "yore.yorelink.debug",
      `${scheme}-collab`,
      ...values.map((value): unknown =>
        typeof value === "function" ? Reflect.apply(value, undefined, []) : value,
      ),
    );
  };

  function isSharing(entry: TEntry) {
    return sharedEntry === entry && session !== null;
  }

  function setLocalAwarenessUser(awareness: awarenessProtocol.Awareness) {
    const id = currentIdentity();
    const pubkey = id?.signingPubkey || "anon";
    awareness.setLocalState({
      user: {
        pubkey,
        name: id?.screenName || "Anonymous",
        // y-codemirror paints remote carets in the user's colour (as Text).
        color: cursorColorForPubkey(pubkey),
      },
    });
  }

  async function startHost(entry: TEntry, hooks: YoreLinkHooks = {}) {
    const entryPath =
      (entry as { path?: unknown; filePath?: unknown }).path ??
      (entry as { filePath?: unknown }).filePath;
    if (typeof entryPath === "string" && !folderPolicyForPath(entryPath).sharing) {
      throw new YoreError(`Folder policy disables YoreLink sharing for ${entryPath}`, "EACCES");
    }
    if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
    if (session) await leaveSession();
    await loadIdentity();
    const id = currentIdentity();
    if (!id?.signingPubkey)
      throw new Error(`[${scheme}/collab] identity unavailable — cannot start collab`);
    const secret = randomSecret();
    const roomId = await roomIdForSecret(secret);
    const ydoc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(ydoc);
    setLocalAwarenessUser(awareness);
    const binding = createBinding({ ydoc, awareness, entry, trace, fault: endByFault(ydoc) });
    // Seeding can await editor work. A close during that wait must retire it
    // before any transport is created.
    if (seeding) await stopSharing(seeding.entry);
    let finishSeed!: () => void;
    const pendingSeed = {
      entry,
      cancelled: false,
      done: new Promise<void>((resolve) => {
        finishSeed = resolve;
      }),
    };
    seeding = pendingSeed;
    try {
      await binding.seed?.();
      if (pendingSeed.cancelled)
        throw new DOMException("Collaboration start cancelled", "AbortError");
    } catch (error) {
      // No transport or observer exists yet. Release both local owners while
      // retaining the original checkpoint failure for the caller.
      try {
        awareness.destroy();
      } catch {}
      try {
        ydoc.destroy();
      } catch {}
      throw error;
    } finally {
      if (seeding === pendingSeed) seeding = null;
      finishSeed();
    }
    const isJoined = await beginSession(
      entry,
      { roomId, password: secret, role: "host" },
      ydoc,
      awareness,
      binding,
      hooks,
    );
    if (!isJoined) return null;
    const link = buildJoinUrl({ scheme, secret, hostPubkey: id.signingPubkey });
    if (typeof hooks.onStart === "function") {
      try {
        hooks.onStart(link);
      } catch (e) {
        console.error(`[${scheme}/collab] onStart threw:`, e);
      }
    }
    return link;
  }

  async function startPeer(
    entry: TEntry,
    descriptor: { roomId: string; secret: string; hostPubkey: string },
    hooks: YoreLinkHooks = {},
  ) {
    if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
    if (session) await leaveSession();
    await loadIdentity();
    const ydoc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(ydoc);
    setLocalAwarenessUser(awareness);
    const binding = createBinding({ ydoc, awareness, entry, trace, fault: endByFault(ydoc) });
    if (seeding) await stopSharing(seeding.entry);
    await beginSession(
      entry,
      {
        roomId: descriptor.roomId,
        password: descriptor.secret,
        role: "peer",
        expectHostPubkey: descriptor.hostPubkey,
      },
      ydoc,
      awareness,
      binding,
      hooks,
    );
  }

  /** Ends the session of `ydoc` once its binding says that it cannot go on. */
  function endByFault(ydoc: Y.Doc): (why?: YoreLinkFault) => void {
    return (why = "fault") => {
      if (session?.ydoc !== ydoc || session.leaving || !sharedEntry) return;
      session.awareness.setLocalStateField(FAULT, true);
      endSharing(sharedEntry, why).catch(reportTeardown);
    };
  }

  function reportTeardown(error: unknown): void {
    console.error(`[${scheme}/collab] teardown failed:`, error);
  }

  function stopSharing(entry: TEntry): Promise<void> {
    return endSharing(entry, "left");
  }

  async function endSharing(entry: TEntry, why: YoreLinkEnd) {
    if (seeding?.entry === entry) {
      const pending = seeding;
      pending.cancelled = true;
      await pending.done;
    }
    if (sharedEntry !== entry) {
      const hooks = adrift.get(entry);
      adrift.delete(entry);
      if (hooks) tellStop(hooks, why);
      return;
    }
    const ending = session;
    const isTold = ending?.isEnding ?? true;
    if (ending) ending.isEnding = true;
    await leaveSession();
    if (isTold) return;
    if (ending) tellStop(ending.hooks, why);
  }

  function tellStop(hooks: YoreLinkHooks, why: YoreLinkEnd): void {
    try {
      hooks.onStop?.(why);
    } catch (e) {
      console.error(`[${scheme}/collab] onStop threw:`, e);
    }
  }

  // Escape hatch for app onQuit() — stop the active session regardless of
  // which entry owns it. Idempotent.
  async function stopActive() {
    if (seeding) await stopSharing(seeding.entry);
    if (!sharedEntry) return;
    await stopSharing(sharedEntry);
  }

  // Forward a local mutation into the shared doc. Called from the app's
  // scheduleSave. No-op unless this entry is the active session.
  function pushLocal(entry: TEntry): Promise<void> {
    if (sharedEntry !== entry || !session || session.leaving) return Promise.resolve();
    let work: Promise<void>;
    try {
      work = Promise.resolve(session.binding.push?.());
    } catch (error) {
      // Propagate the original acquired failure; wrapping would change error identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      work = Promise.reject(error);
    }
    // Observe fire-and-forget callers while retaining the original rejection
    // for callers that await publication.
    void work.catch((error: unknown) => {
      console.error(`[${scheme}/collab] push failed:`, error);
    });
    return work;
  }

  async function beginSession(
    entry: TEntry,
    conn: { roomId: string; password: string; role: "host" | "peer"; expectHostPubkey?: string },
    ydoc: Y.Doc,
    awareness: awarenessProtocol.Awareness,
    binding: DocBinding,
    hooks: YoreLinkHooks,
  ) {
    sharedEntry = entry;
    adrift.delete(entry);
    binding.observe?.();
    const current: YoreLinkSession = {
      ydoc,
      awareness,
      binding,
      role: conn.role,
      transport: null,
      status: null,
      leaving: false,
      hooks,
    };
    session = current;
    // A guest edits once the document is in the window, not only here.
    let isShown = conn.role === "host" || !binding.shown;
    let showing: Promise<void> | null = null;
    const tellStatus = (status: YoreLinkStatus) => {
      if (status.state === "connected" && !isShown) {
        showing ??= promiseFrom(() => binding.shown?.()).then(
          () => {
            isShown = true;
            if (!current.leaving && current.status) tellStatus(current.status);
          },
          (error: unknown) => {
            // The next status asks again.
            showing = null;
            trace("not shown yet", String(error));
          },
        );
        hooks.onStatus?.({ ...status, state: "connecting" });
      } else hooks.onStatus?.(status);
    };
    let isTold = false;
    awareness.on("change", () => {
      if (isTold) return;
      for (const [id, state] of awareness.getStates())
        if (id !== awareness.clientID && state[FAULT] === true) isTold = true;
      if (isTold) hooks.onFaultElsewhere?.();
    });
    const joining = joinSession({
      roomId: conn.roomId,
      appId,
      password: conn.password,
      role: conn.role,
      expectHostPubkey: conn.expectHostPubkey,
      docName: conn.role === "host" ? (entry as YoreLinkEntryBase).win?.label() || "" : "",
      ydoc,
      awareness,
      hooks: {
        onStatusChange: (s: YoreLinkStatus) => {
          if (current.leaving) return;
          // Forward the whole status (participants, hostDocName, …); only
          // the role is ours to pin.
          current.status = { ...s, role: conn.role };
          tellStatus(current.status);
        },
        onTeardown: () => {
          if (current.leaving) return;
          // Returning this chain would make transport teardown await itself.
          endSharing(entry, "left").catch(reportTeardown);
        },
      },
    });
    let transport: Awaited<typeof joining>;
    try {
      transport = await joining;
    } catch (error) {
      if (current.leaving) return false;
      await leaveSession();
      if (conn.role === "peer") adrift.set(entry, hooks);
      throw error;
    }
    // Sharing was stopped while the room was being joined: nobody else has it.
    if (current.leaving) {
      try {
        await transport.leave();
      } catch {}
      return false;
    }
    current.transport = transport;
    return true;
  }

  function leaveSession(): Promise<void> {
    const current = session;
    if (!current) return Promise.resolve();
    if (current.retirement) return current.retirement;
    current.leaving = true;
    current.retirement = (async () => {
      try {
        await withinTime(
          async () => {
            await current.binding.unobserve?.();
          },
          {
            ms: LAST_CHANGES_MS,
            late: () => new YoreError("They took too long", "ETIMEDOUT"),
            discard: () => {},
          },
        );
      } catch (error) {
        console.error(`[${scheme}/collab] the last changes did not get in:`, error);
      }
      try {
        await current.transport?.leave();
      } catch {}
      try {
        current.awareness.destroy();
      } catch {}
      try {
        current.ydoc.destroy();
      } catch {}
      if (session === current) {
        session = null;
        sharedEntry = null;
      }
    })();
    return current.retirement;
  }

  // A network drop tears the room down; y-session fires onTeardown which
  // lands at leaveSession. This handles the symmetric "was already offline"
  // case — no auto-rejoin in v1. The host's window goes back to an unshared
  // document; a guest's keeps the text it has, to read and copy.
  networkState.on((next: string, prev: string | undefined) => {
    if (prev === undefined) return;
    if (prev === "online" && next !== "online" && sharedEntry) {
      if (session?.role === "peer") {
        const gone = session;
        const { hooks, status } = gone;
        const entry = sharedEntry;
        leaveSession()
          .then(() => {
            // Left by hand meanwhile: that is told already.
            if (gone.isEnding) return;
            adrift.set(entry, hooks);
            if (status)
              hooks.onStatus?.({
                ...status,
                state: "disconnected",
                memberCount: 1,
                hostProblem: "You are offline. This document is read only.",
                // Oneself is the first.
                participants: status.participants.slice(0, 1),
              });
          })
          .catch(reportTeardown);
      } else endSharing(sharedEntry, "offline").catch(reportTeardown);
    }
  });

  return { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal };
}
