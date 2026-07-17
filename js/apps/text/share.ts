// Text's sharing surface. Owns the Y.Doc + Awareness lifecycle and installs
// the official CodeMirror⇆Yjs binding (y-codemirror.next's yCollab) into the
// shared editor. Hands sync transport off to js/collab/y-session.js.
//
// At most one share per process — matches Paint's posture. Trying to share a
// second window while one is active leaves the first.
//
// yCollab subsumes everything the textarea-era binding hand-rolled here:
// the Y.Text⇆editor diff (was diffApply + onObserve), the local-caret →
// awareness push, and the remote-cursor rendering (was a textarea clone +
// per-character caret coords math). All gone — y-codemirror owns those.

import { Y, awarenessProtocol } from "../../../vendor/yjs/yjs.mjs";
import { keymap, Prec } from "../../../vendor/codemirror/codemirror.mjs";
import { yCollab, yUndoManagerKeymap } from "../../../vendor/y-codemirror/y-codemirror.mjs";
import { joinSession } from "../../collab/y-session.ts";
import { randomSecret, roomIdForSecret, buildJoinUrl } from "../../collab/invite.ts";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "../../identity.js";
import { networkState } from "../../network/index.js";
import { cursorColorForPubkey } from "../../cursor-colors.ts";

const APP_ID = "cb-text";

// Structural shape share.ts needs off an app's window entry — Text's
// TextEntry (js/apps/text/index.ts) satisfies this via its `.editor` alias.
interface ShareEntry {
  editor: {
    getValue(): string;
    setCollab(ext: unknown[] | null): void;
  };
  win?: { getAttribute(name: string): string | null };
}

interface ShareHooks {
  onStart?: (link: string) => void;
  onStatus?: (s: unknown) => void;
  onStop?: () => void;
}

// At most one Text window may be sharing globally.
let sharedEntry: ShareEntry | null = null;
/**
 * @type {{
 *   ydoc: any,
 *   yText: any,
 *   awareness: any,
 *   undoManager: any,
 *   transport: { leave: () => Promise<void> } | null,
 *   memberCount: number,
 *   state: string,
 *   role: string,
 *   leaving: boolean,
 *   hooks: object,
 * } | null}
 */
let session: {
  ydoc: any;
  yText: any;
  awareness: any;
  undoManager: any;
  transport: { leave: () => Promise<void> } | null;
  memberCount: number;
  state: string;
  role: string;
  leaving: boolean;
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
export async function startSharing(entry: ShareEntry, hooks: ShareHooks = {}) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();
  await loadIdentity();
  const id = currentIdentity();
  if (!id?.signingPubkey)
    throw new Error("[text/share] identity unavailable — cannot start sharing");
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("content");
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
  );
  const link = buildJoinUrl({ scheme: "text", secret, hostPubkey: id?.signingPubkey });
  if (typeof hooks.onStart === "function") {
    try {
      hooks.onStart(link);
    } catch (e) {
      console.error("[text/share] onStart threw:", e);
    }
  }
  return link;
}

// Start a peer session — joins WITHOUT seeding the Y.Text; sync step 2 will
// populate it from the owner, and yCollab's ySync will drop the host's
// content into the editor as it lands. `descriptor` is { roomId, secret,
// hostPubkey }.
export async function startPeerSession(
  entry: ShareEntry,
  descriptor: { roomId: any; secret: any; hostPubkey: any },
  hooks: ShareHooks = {},
) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (session) await leaveSession();

  await loadIdentity();
  const ydoc = new Y.Doc();
  const yText = ydoc.getText("content");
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
  );
}

export async function stopSharing(entry: ShareEntry) {
  if (sharedEntry !== entry) return;
  const hooks = session?.hooks;
  await leaveSession();
  if (typeof hooks?.onStop === "function") {
    try {
      hooks.onStop();
    } catch (e) {
      console.error("[text/share] onStop threw:", e);
    }
  }
}

// Public escape hatch for app onQuit() — stops the active session
// regardless of which entry owns it. Idempotent.
export async function stopActiveSession() {
  if (!sharedEntry) return;
  await stopSharing(sharedEntry);
}

// ── Internals ──────────────────────────────────────────────────────────

function setLocalAwarenessUser(awareness: awarenessProtocol.Awareness) {
  const id = currentIdentity();
  const pubkey = id?.signingPubkey || "anon";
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
) {
  sharedEntry = entry;

  // yCollab default-creates a Y.UndoManager(ytext) per binding; we pass one in
  // so leaveSession can destroy it explicitly (a leaked UndoManager would keep
  // the Y.Doc alive across share/stop/share cycles).
  const undoManager = new Y.UndoManager(yText);

  // The collab extension array. Prec.high pins yUndoManagerKeymap above the
  // editor's base historyKeymap so Mod-Z routes to Y.UndoManager (tracks only
  // local-origin changes) instead of CM's history() (which would treat remote
  // ySync transactions as undoable — undoing a peer's edit is wrong).
  const collabExt = [
    yCollab(yText, awareness, { undoManager }),
    Prec.high(keymap.of(yUndoManagerKeymap)),
  ];
  entry.editor.setCollab(collabExt);

  session = {
    ydoc,
    yText,
    awareness,
    undoManager,
    role: conn.role,
    transport: null,
    memberCount: 1,
    state: conn.role === "host" ? "connected" : "connecting",
    leaving: false,
    hooks,
  };

  session.transport = await joinSession({
    roomId: conn.roomId,
    appId: APP_ID,
    password: conn.password,
    role: conn.role,
    expectHostPubkey: conn.expectHostPubkey,
    docName: conn.role === "host" ? entry.win?.getAttribute("label") || "" : "",
    ydoc,
    awareness,
    hooks: {
      onStatusChange: (s: { state: string; memberCount: number }) => {
        if (!session) return;
        session.state = s.state;
        session.memberCount = s.memberCount;
        // Forward the whole status (participants, hostDocName, …); only
        // the role is ours to pin.
        hooks.onStatus?.({ ...s, role: conn.role });
      },
      onTeardown: () => {
        // Guard: if stopSharing already kicked off leaveSession, skip to
        // prevent double-firing onStop.
        if (!session || session.leaving) return;
        if (sharedEntry) {
          leaveSession().then(() => {
            if (typeof hooks.onStop === "function") {
              try {
                hooks.onStop();
              } catch {}
            }
          });
        }
      },
    },
  });
}

async function leaveSession() {
  if (!session || session.leaving) return;
  session.leaving = true;
  const { ydoc, awareness, undoManager } = session;
  // Clear the collab extension BEFORE destroying the Y.Doc so yCollab's
  // ViewPlugin destroy() runs against still-live objects (its destroy
  // unobserves ytext and unsubscribes awareness).
  try {
    sharedEntry?.editor?.setCollab(null);
  } catch {}
  try {
    await session.transport?.leave();
  } catch {}
  try {
    undoManager?.destroy();
  } catch {}
  try {
    awareness.destroy();
  } catch {}
  try {
    ydoc.destroy();
  } catch {}
  session = null;
  sharedEntry = null;
}

// Re-arm awareness if network state changes during a session. The y-session
// shim tears the room down on network drop and fires onTeardown — which lands
// at leaveSession() via beginSession's hook — so this listener mostly handles
// the symmetric case (network was already offline and just came back; the
// user has to re-share). No auto-rejoin in v1.
networkState.on((next: string, prev: string) => {
  if (prev === undefined) return;
  if (prev === "online" && next !== "online" && sharedEntry) {
    leaveSession();
  }
});
