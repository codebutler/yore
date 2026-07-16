// Burst's collaboration surface. Host/peer over y-session (Yjs + Trystero).
// Burst documents are structured JSON scene graphs, so rather than a CRDT of
// individual ops this syncs the whole serialized document through a single
// Y.Map key. The model is host-authoritative: the host edits its file and
// publishes the document on every change; peers get a live, read-only view
// (a "screen-share" of the design). Lazy-loaded only when the user clicks
// Collab, so Burst stays offline until then.

import { Y, awarenessProtocol } from "../../../vendor/yjs/yjs.mjs";
import { joinSession } from "../../collab/y-session.ts";
import { randomSecret, roomIdForSecret, buildJoinUrl } from "../../collab/invite.ts";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "../../identity.js";

const APP_ID = "cb-burst";

interface BurstShareHooks {
  onDoc?: (docStr: string) => void;
  onStart?: () => void;
  onStatus?: (status: unknown) => void;
  onStop?: () => void;
}

interface BurstShareEntry {
  share?: { hooks: BurstShareHooks } | null;
  win?: { getAttribute: (name: string) => string | null } | null;
  serializeDoc?: () => string;
}

// At most one Burst window shares at a time (the y-session room is a
// singleton here, like Paint).
let sharedEntry: BurstShareEntry | null = null;
/**
 * @type {{
 *   role: string, state: string, ydoc: any, yMap: any, awareness: any,
 *   session: { leave: () => Promise<void> } | null, observer: any,
 *   memberCount: number, leaving: boolean,
 * } | null}
 */
let board: {
  role: string;
  state: string;
  ydoc: any;
  yMap: any;
  awareness: any;
  session: { leave: () => Promise<void> } | null;
  observer: any;
  memberCount: number;
  leaving: boolean;
} | null = null;

export function isSharing(entry: BurstShareEntry) {
  return sharedEntry === entry && board !== null;
}

function setLocalAwarenessUser(awareness: awarenessProtocol.Awareness) {
  const id = currentIdentity();
  awareness.setLocalState({
    user: { pubkey: id?.signingPubkey || "anon", name: id?.screenName || "Anonymous" },
  });
}

// conn = { roomId, password, role, expectHostPubkey? }
async function beginSession(
  entry: BurstShareEntry,
  conn: {
    roomId: string;
    password: string;
    role: "host" | "peer";
    expectHostPubkey?: string;
  },
  hooks: BurstShareHooks,
) {
  if (sharedEntry && sharedEntry !== entry) await stopSharing(sharedEntry);
  if (board) await leaveBoard();

  const ydoc = new Y.Doc();
  const yMap = ydoc.getMap("burst");
  const awareness = new awarenessProtocol.Awareness(ydoc);
  setLocalAwarenessUser(awareness);

  sharedEntry = entry;
  entry.share = { hooks: hooks || {} };

  // Remote document updates → hand the serialized doc to the app, which
  // parses + re-renders (read-only for peers).
  const observer = (
    event: { keysChanged: { has: (arg0: string) => any } },
    transaction: { origin: string },
  ) => {
    if (transaction.origin === "local") return;
    if (event.keysChanged?.has("doc")) {
      const docStr = yMap.get("doc");
      if (typeof docStr === "string") entry.share?.hooks.onDoc?.(docStr);
    }
  };
  yMap.observe(observer);

  board = {
    role: conn.role,
    state: conn.role === "host" ? "connected" : "connecting",
    ydoc,
    yMap,
    awareness,
    session: null,
    observer,
    memberCount: 1,
    leaving: false,
  };

  const session = await joinSession({
    roomId: conn.roomId,
    appId: APP_ID,
    password: conn.password,
    role: conn.role,
    expectHostPubkey: conn.expectHostPubkey,
    docName: conn.role === "host" ? entry.win?.getAttribute("label") || "" : "",
    ydoc,
    awareness,
    hooks: {
      onStatusChange: (s: { memberCount: number; state: string }) => {
        if (!board) return;
        board.memberCount = s.memberCount;
        board.state = s.state;
        entry.share?.hooks.onStatus?.({ ...s, role: conn.role });
      },
      onTeardown: () => {
        if (!board || board.leaving) return;
        if (sharedEntry === entry) {
          const h = entry.share?.hooks;
          leaveBoard().then(() => {
            entry.share = null;
            sharedEntry = null;
            h?.onStop?.();
          });
        }
      },
    },
  });

  board.session = session;
  entry.share.hooks.onStart?.();
}

// Host: mint a secret, join, seed the current document, return the invite.
export async function startHost(entry: BurstShareEntry, hooks: BurstShareHooks) {
  await loadIdentity();
  const id = currentIdentity();
  if (!id?.signingPubkey) throw new Error("[burst/share] identity unavailable");
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  await beginSession(entry, { roomId, password: secret, role: "host" }, hooks);
  broadcastDoc(entry); // seed peers with the host's current artwork
  return buildJoinUrl({ scheme: "burst", secret, hostPubkey: id.signingPubkey });
}

// Peer: join via descriptor { roomId, secret, hostPubkey }.
export async function startPeer(
  entry: BurstShareEntry,
  descriptor: { roomId: string; secret: string; hostPubkey: string },
  hooks: BurstShareHooks,
) {
  await beginSession(
    entry,
    {
      roomId: descriptor.roomId,
      password: descriptor.secret,
      role: "peer",
      expectHostPubkey: descriptor.hostPubkey,
    },
    hooks,
  );
}

export async function stopSharing(entry: BurstShareEntry) {
  if (sharedEntry !== entry) return;
  const hooks = entry.share?.hooks;
  await leaveBoard();
  entry.share = null;
  sharedEntry = null;
  hooks?.onStop?.();
}

async function leaveBoard() {
  if (!board || board.leaving) return;
  board.leaving = true;
  try {
    board.yMap.unobserve(board.observer);
  } catch {}
  try {
    await board.session?.leave();
  } catch {}
  try {
    board.awareness.destroy();
  } catch {}
  try {
    board.ydoc.destroy();
  } catch {}
  board = null;
}

// Host publishes the whole serialized document. The 'local' transaction
// origin keeps the observer from echoing it back.
export function broadcastDoc(entry: BurstShareEntry) {
  if (!isSharing(entry) || !board || board.role !== "host") return;
  const docStr = entry.serializeDoc?.();
  if (typeof docStr !== "string") return;
  const b = board;
  b.ydoc.transact(() => {
    b.yMap.set("doc", docStr);
  }, "local");
}
