// Text owns Yjs document/awareness and transport retirement. The shared
// editing session owns the binding and cursor projection in both renderers.

import { ShareStarts } from "./share-starts.ts";
import { shareRetirement } from "./share-retirement.ts";
import { Y, awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  createCodeEditorCollaboration,
  type CodeEditorCollaboration,
} from "../../sdk/gui/code-editor-collaboration.ts";
import type { CodeEditorCollaborationId } from "../../sdk/gui/canvas.ts";
import { joinSession } from "../../sdk/net/yorelink/doc.ts";
import { randomSecret, roomIdForSecret, buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import { currentIdentity, publicIdentity as loadIdentity } from "../../sdk/system/identity.ts";
import { networkState } from "../../sdk/system/yorenet.ts";
import { cursorColorForPubkey } from "../../sdk/system/appearance.ts";
import { folderPolicyForPath } from "../../sdk/system/files/policy.ts";
import { YoreError } from "../../sdk/std/errors.ts";

const APP_ID = "yore-text";
const CONTENT = "content";
const starts = new ShareStarts<ShareEntry>();

// Structural shape share.ts needs off an app's window entry — Text's
// TextEntry (apps/text/index.ts) satisfies this via its `.editor` alias.
interface ShareEntry {
  editor: {
    getValue(): string;
    setValue(document: string): void;
    collaboration(id: CodeEditorCollaborationId | null): void;
  };
  win?: Window;
  path?: string | null;
}

interface ShareHooks {
  onStart?: (link: string) => void;
  onStatus?: (s: unknown) => void;
  /** Sharing has stopped; `refused` when it was over a text that `accepts`
   *  turned down. */
  onStop?: (refused: boolean) => void;
  /** Whether Text can hold `text` with somebody else's change in it. */
  accepts?: (text: Y.Text) => boolean;
}

// At most one Text window may be sharing globally.
let sharedEntry: ShareEntry | null = null;
let session: {
  ydoc: Y.Doc;
  yText: Y.Text;
  awareness: awarenessProtocol.Awareness;
  undoManager: Y.UndoManager;
  collaboration: CodeEditorCollaboration;
  joining: Promise<{ leave: () => Promise<void> } | null>;
  retirement: Promise<void> | null;
  memberCount: number;
  state: string;
  role: string;
  leaving: boolean;
  refused: boolean;
  hooks: ShareHooks;
} | null = null;

export function isSharing(entry: ShareEntry) {
  return sharedEntry === entry && session !== null;
}

// Read the current owner-side text from the Y.Text. Used by the debounced
// VFS save in index.js so saves reflect collaborative edits, not just the
// editor's local view (the editor's value already mirrors yText through
// yCollab, but reading from yText is authoritative and lets index.js skip a
// dispatch round-trip).
export function currentText(entry: ShareEntry) {
  if (sharedEntry !== entry || !session) return null;
  return session.yText.toString();
}

// ── Public API ─────────────────────────────────────────────────────────

// Start sharing `entry`'s editor. Mints a fresh secret, derives the
// room id, seeds the Y.Doc from the current editor content, and joins
// as host. Returns the invite link.
export function startSharing(entry: ShareEntry, hooks: ShareHooks = {}) {
  if (typeof entry.path === "string" && !folderPolicyForPath(entry.path).sharing) {
    return Promise.reject(
      new YoreError(`Folder policy disables YoreLink sharing for ${entry.path}`, "EACCES"),
    );
  }
  return starts.run(entry, async (signal) => {
    await leaveSession();
    signal.throwIfAborted();
    await loadIdentity();
    signal.throwIfAborted();
    const id = currentIdentity();
    if (!id?.pubkey) throw new Error("[text/share] identity unavailable — cannot start sharing");
    const secret = randomSecret();
    const roomId = await roomIdForSecret(secret);
    signal.throwIfAborted();
    const ydoc = new Y.Doc();
    const yText = ydoc.getText(CONTENT);
    const initial = entry.editor.getValue();
    if (initial)
      ydoc.transact(() => {
        yText.insert(0, initial);
      }, "local-init");
    const awareness = new awarenessProtocol.Awareness(ydoc);
    setLocalAwarenessUser(awareness);
    await beginSession(
      entry,
      { roomId, password: secret, role: "host" },
      ydoc,
      yText,
      awareness,
      hooks,
      signal,
    );
    const link = buildJoinUrl({ scheme: "text", secret, hostPubkey: id.pubkey });
    if (typeof hooks.onStart === "function") {
      try {
        hooks.onStart(link);
      } catch (e) {
        console.error("[text/share] onStart threw:", e);
      }
    }
    return link;
  });
}

// Start a peer session — joins WITHOUT seeding the Y.Text; sync step 2 will
// populate it from the owner, and yCollab's ySync will drop the host's
// content into the editor as it lands. `descriptor` is { roomId, secret,
// hostPubkey }.
export function startPeerSession(
  entry: ShareEntry,
  descriptor: { roomId: string; secret: string; hostPubkey: string },
  hooks: ShareHooks = {},
) {
  return starts.run(entry, async (signal) => {
    await leaveSession();
    signal.throwIfAborted();

    await loadIdentity();
    signal.throwIfAborted();
    const ydoc = new Y.Doc();
    const yText = ydoc.getText(CONTENT);
    const awareness = new awarenessProtocol.Awareness(ydoc);
    setLocalAwarenessUser(awareness);

    await beginSession(
      entry,
      {
        roomId: descriptor.roomId,
        password: descriptor.secret,
        role: "peer",
        expectHostPubkey: descriptor.hostPubkey,
      },
      ydoc,
      yText,
      awareness,
      hooks,
      signal,
    );
  });
}

export function stopSharing(entry: ShareEntry): Promise<void> {
  return shareRetirement([
    () => starts.cancel(entry),
    async () => {
      if (sharedEntry === entry) await leaveSession();
    },
  ])();
}

// Public escape hatch for app onQuit() — stops the active session
// regardless of which entry owns it. Idempotent.
export function stopActiveSession(): Promise<void> {
  return shareRetirement([() => starts.cancel(), () => leaveSession()])();
}

// ── Internals ──────────────────────────────────────────────────────────

function setLocalAwarenessUser(awareness: awarenessProtocol.Awareness) {
  const id = currentIdentity();
  const pubkey = id?.pubkey || "anon";
  // yRemoteSelections reads state.user.color / state.user.name to render
  // remote carets + selection highlights, so seed both off the existing
  // per-peer color identity. colorLight defaults to color+'33' (≈20% alpha)
  // inside y-codemirror — fine for a translucent selection background.
  awareness.setLocalState({
    user: {
      pubkey,
      name: id?.screenName || "Anonymous",
      color: cursorColorForPubkey(pubkey),
    },
  });
}

/**
 * @param {{ roomId: string, password: string, role: 'host' | 'peer', expectHostPubkey?: string }} conn
 */
async function beginSession(
  entry: ShareEntry,
  conn: { roomId: string; password: string; role: "host" | "peer"; expectHostPubkey?: string },
  ydoc: Y.Doc,
  yText: Y.Text,
  awareness: awarenessProtocol.Awareness,
  hooks: ShareHooks,
  signal: AbortSignal,
) {
  // The application owns Yjs resources; the shared editor owns its binding.
  const undoManager = new Y.UndoManager(yText);
  let collaboration: CodeEditorCollaboration | undefined;
  try {
    collaboration = await createCodeEditorCollaboration({ text: yText, awareness, undoManager });
    signal.throwIfAborted();
    if (entry.win?.isClosed()) throw new Error("Text sharing window closed during startup");
    entry.editor.collaboration(collaboration.id);
  } catch (error) {
    const retire = shareRetirement([
      () => {
        collaboration?.dispose();
      },
      () => {
        undoManager.destroy();
      },
      () => {
        awareness.destroy();
      },
      () => {
        ydoc.destroy();
      },
    ]);
    try {
      await retire();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Text sharing setup and cleanup failed");
    }
    throw error;
  }

  const owned: NonNullable<typeof session> = {
    ydoc,
    yText,
    awareness,
    undoManager,
    collaboration,
    role: conn.role,
    joining: Promise.resolve(null),
    retirement: null,
    memberCount: 1,
    state: conn.role === "host" ? "connected" : "connecting",
    leaving: false,
    refused: false,
    hooks,
  };

  const { accepts } = hooks;
  sharedEntry = entry;
  session = owned;
  owned.joining = Promise.resolve().then(() =>
    joinSession({
      roomId: conn.roomId,
      appId: APP_ID,
      password: conn.password,
      role: conn.role,
      expectHostPubkey: conn.expectHostPubkey,
      docName: conn.role === "host" ? entry.win?.label() || "" : "",
      ydoc,
      awareness,
      ...(accepts ? { accepts: (document: Y.Doc) => accepts(document.getText(CONTENT)) } : {}),
      hooks: {
        onStatusChange: (s: { state: string; memberCount: number }) => {
          if (session !== owned || owned.leaving) return;
          owned.state = s.state;
          owned.memberCount = s.memberCount;
          // Forward the whole status (participants, hostDocName, …); only
          // the role is ours to pin.
          hooks.onStatus?.({ ...s, role: conn.role });
        },
        onTeardown: (reason?: "refused") => {
          if (session !== owned || owned.leaving) return;
          owned.refused = reason === "refused";
          void leaveSession(owned, entry).catch(reportRetirementFailure);
        },
      },
    }),
  );
  try {
    await owned.joining;
    signal.throwIfAborted();
  } catch (error) {
    try {
      await leaveSession(owned, entry);
    } catch (cleanupError) {
      if (cleanupError !== error)
        throw new AggregateError([error, cleanupError], "Text sharing startup and cleanup failed");
    }
    throw error;
  }
  if (owned.leaving) {
    await owned.retirement;
    throw new Error("Text sharing stopped during startup");
  }
}

function reportRetirementFailure(error: unknown): void {
  console.error("[text/share] retirement failed:", error);
}

function leaveSession(owned = session, entry = sharedEntry): Promise<void> {
  if (!owned) return Promise.resolve();
  if (owned.retirement) return owned.retirement;
  owned.leaving = true;
  const retire = shareRetirement([
    () => {
      const text = owned.yText.toString();
      entry?.editor.collaboration(null);
      // In a worker the editor hears of the others' last edits later than the
      // shared text does, and no more once it lets go: the host keeps them.
      if (entry && owned.role === "host" && entry.editor.getValue() !== text)
        entry.editor.setValue(text);
    },
    () => {
      owned.collaboration.dispose();
    },
    async () => {
      const transport = await owned.joining;
      await transport?.leave();
    },
    () => {
      owned.undoManager.destroy();
    },
    () => {
      owned.awareness.destroy();
    },
    () => {
      owned.ydoc.destroy();
    },
    () => {
      if (session === owned) {
        session = null;
        sharedEntry = null;
      }
    },
    () => owned.hooks.onStop?.(owned.refused),
  ]);
  owned.retirement = retire();
  return owned.retirement;
}

// Re-arm awareness if network state changes during a session. The y-session
// shim tears the room down on network drop and fires onTeardown — which lands
// at leaveSession() via beginSession's hook — so this listener mostly handles
// the symmetric case (network was already offline and just came back; the
// user has to re-share). No auto-rejoin in v1.
networkState.on((next: string, prev: string | undefined) => {
  if (prev === undefined) return;
  if (prev === "online" && next !== "online" && sharedEntry) {
    void leaveSession().catch(reportRetirementFailure);
  }
});
