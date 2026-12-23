// store.ts — Buzz's reactive domain model. DOM-free (no-DOM gate): it owns the
// per-conversation message lists (IM + chat room) as Solid signals, the roster/
// buddy/self derived selectors, and the message send / receipt / typing / read
// operations that bridge the shared sdk/net/chat/internal/ services (net, presence, rooms)
// and apps/buzz storage. The toolkit views (im-window-view, chat-room-view,
// buddy-list-view) wrap these signals in each()/bindText; index.ts drives ingest
// from the net recv handlers. No module-level mutable state — createBuzzStore()
// builds a fresh instance per launch (the factory-closure rule).

import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { computed, type ReadSignal, signal, type Signal } from "../../sdk/std/signal.ts";
import { currentIdentity as current, type PublicIdentity } from "../../sdk/system/identity.ts";
import { buzzFlag } from "./prefs.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import {
  getStatus,
  getRoster,
  getByPubkey,
  findPeerByPubkey,
  whenProven,
  isProxyPeerId,
} from "../../sdk/system/presence.ts";
import {
  getLobbyActions,
  lobbyLinkOf,
  newMsgId,
  selfPeerId,
  type PeerTarget,
} from "../../sdk/net/chat/lobby.ts";
import { deliverLocalImToGuest } from "../../sdk/system/chat-proxy/bridge.ts";
import { encryptForPeerAsMe, signAsMe, type Body } from "../../sdk/net/chat/protocol.ts";
import { createImProof, refreshedImProof } from "../../sdk/system/chat-proof.ts";
import type { SignedProof } from "../../sdk/system/proof.ts";
import { outgoingMessageStyle, type MessageStyle } from "../../sdk/net/chat/message.ts";
import { messageDing } from "../../sdk/net/chat/protocol.ts";
import {
  addMessage,
  updateMessage,
  messagesFor,
  getMessage,
  setBuddy,
  removeBuddy as storageRemoveBuddy,
  allBuddies,
  warningsFor,
} from "../../sdk/net/chat/store.ts";
import { consent } from "../../sdk/net/peer-keys.ts";
import { join as joinChatRoom, curatedRooms, type ChatRoom } from "../../sdk/net/chat.ts";
import { emit as emitBus } from "../../sdk/system/bus.ts";
import { containsMentionOf, imScope, statusPhrase, warnDecayLevel } from "./buzz-model.ts";

export interface ImMsg {
  key: number; // storage ts — stable identity for each() retention
  msgId: string;
  direction: "in" | "out";
  screenName: string;
  body: Body;
  ts: number;
  signedTs?: number;
  state?: string; // outgoing only: sending | pending | delivered | read
  system?: string; // system row (status flip); no who/body
  proof?: SignedProof;
}

export interface RoomMsg {
  key: number;
  msgId?: string;
  fromPubkey?: string;
  screenName?: string;
  body: Body;
  ts: number;
  fromSelf: boolean;
  system?: string;
  proof?: SignedProof;
}

export interface RosterRec {
  pubkey: string;
  screenName?: string;
  status?: string;
  peerId?: string;
  rooms?: string[];
  nowPlaying?: string;
  playingGame?: string;
  meetingUntil?: number;
  meetingLabel?: string;
  awayMsg?: string;
  profile?: string;
  /** What to say of somebody whose computer has not proven to be theirs. */
  unproven?: string;
}

export interface BuddyRec {
  pubkey: string;
  screenName?: string;
  blocked?: boolean;
}

export interface RoomListItem {
  slug: string;
  label: string;
  isPrivate: boolean;
  count: number;
}

export interface ImConvo {
  pubkey: string;
  screenName: Signal<string>;
  messages: Signal<ImMsg[]>;
  typing: Signal<string | null>;
  lastUnproven: string;
  lastStatus: string;
  pendingRead: Set<string>;
  loaded: boolean;
  typingHideTimer: ReturnType<typeof setTimeout> | null;
  lastTypingSentAt: number;
}

/** The actual room capabilities consumed by Buzz's store and its views. */
export type BuzzRoom = Pick<
  ChatRoom,
  | "history"
  | "leave"
  | "onMessage"
  | "onJoin"
  | "onLeave"
  | "onMembersChange"
  | "onTopic"
  | "onHistory"
  | "onKicked"
  | "members"
  | "topic"
  | "send"
  | "isOp"
  | "kick"
  | "setTopic"
>;
export type BuzzRoomFactory = (...args: Parameters<typeof joinChatRoom>) => Promise<BuzzRoom>;

export interface RoomConvo {
  slug: string;
  messages: Signal<RoomMsg[]>;
  members: Signal<Array<{ pubkey: string; screenName?: string; unproven?: string }>>;
  topic: Signal<string>;
  /** The room, once joined (the service's; Buzz's handle on it). */
  room: BuzzRoom | null;
}

// Local guest rendering also reads cached messages. Their raw database rows
// are not admitted by a body validator, so this display-only capability keeps
// the old absent-body behavior without changing what is signed or persisted.
function localGuestBody(source: { body?: Body | null }): { text: string; action: boolean } {
  return { text: source.body?.text || "", action: !!source.body?.action };
}

const TYPING_THROTTLE_MS = 3000;
const TYPING_VISIBLE_MS = 5000;

export interface BuzzStore {
  rosterVersion: ReadSignal<number>;
  buddiesVersion: ReadSignal<number>;
  identityVersion: ReadSignal<number>;
  selfStatus: Signal<string>;

  me(): PublicIdentity | null;
  /** Whether the user shares what they are playing and listening to. */
  shareActivity(): boolean;
  shareMeetings(): boolean;
  refreshRoster(): void;
  refreshIdentity(): void;
  refreshBuddies(): Promise<void>;

  /** Invites somebody to a room. It goes to their computer as a message does:
   *  "declined" when that has not proven to be theirs and the user said no. */
  inviteToRoom(
    pubkey: string,
    room: { slug: string; password: string | null },
  ): Promise<"sent" | "unreachable" | "declined" | "no-key">;

  visibleRoster(): RosterRec[];
  onlineList(): RosterRec[];
  roomsList(): RoomListItem[];
  savedOnline(): RosterRec[];
  savedOffline(): RosterRec[];
  isBuddy(pubkey: string): boolean;

  addBuddy(pubkey: string, screenName: string): Promise<void>;
  removeBuddy(pubkey: string): Promise<void>;
  blockBuddy(pubkey: string, screenName: string): Promise<void>;
  warnLevelFor(pubkey: string): Promise<number>;

  identiconUri(pubkey: string, size: number): Promise<string>;

  // IM conversations
  imConvo(pubkey: string): ImConvo;
  loadImHistory(pubkey: string): Promise<void>;
  sendIm(pubkey: string, text: string, style: MessageStyle | undefined): Promise<void>;
  receiveIm(msg: {
    pubkey: string;
    screenName?: string;
    msgId: string;
    body: Body;
    ts: number;
    proof?: SignedProof;
  }): Promise<{ isNew: boolean }>;
  ackIm(pubkey: string, msgId: string): Promise<void>;
  readIm(pubkey: string, msgIds: string[]): Promise<void>;
  flushPendingFor(pubkey: string): Promise<void>;
  sendTyping(pubkey: string): Promise<void>;
  typingPulse(pubkey: string, screenName?: string): void;
  emitReadReceipts(pubkey: string): Promise<void>;
  applyPresenceToIm(): void;
  hasImConvo(pubkey: string): boolean;
  dropImConvo(pubkey: string): void;

  // Chat rooms
  roomConvo(slug: string): RoomConvo;
  openRoom(slug: string, password: string | null): Promise<RoomConvo>;
  refreshRoom(slug: string): void;
  /** Send a typed room line. `style` is the composer's text style, carried
   *  like an IM's; a `/me` action goes out unstyled. */
  roomSend(slug: string, text: string, style?: MessageStyle): Promise<void>;
  /** With an expected conversation, retire only that exact resource. An
   * explicitly absent expected value admits no close; omitted means current. */
  closeRoom(slug: string, ...expected: [] | [RoomConvo | null | undefined]): Promise<void>;
  hasRoom(slug: string): boolean;

  revokeAll(): Promise<void>;
}

export function createBuzzStore(
  options: {
    readonly joinRoom?: BuzzRoomFactory;
    /** Whether a message goes to `buddy` although their computer has not proven
     *  to be theirs. Without an answer it waits until it has. */
    readonly sendUnproven?: (buddy: RosterRec) => Promise<boolean>;
  } = {},
): BuzzStore {
  const joinRoom = options.joinRoom ?? joinChatRoom;
  interface RoomLifetime {
    revoked: boolean;
    finished: boolean;
    readonly pending: Set<Promise<unknown>>;
    readonly background: AsyncRetirement;
    receipt?: Promise<void>;
  }
  const newLifetime = (): RoomLifetime => ({
    revoked: false,
    finished: false,
    pending: new Set(),
    background: new AsyncRetirement(),
  });
  let roomLifetime = newLifetime();
  const conversationLifetimes = new WeakMap<RoomConvo, RoomLifetime>();
  const leaveReceipts = new WeakMap<BuzzRoom, Promise<void>>();
  function startLifetime(): RoomLifetime {
    if (roomLifetime.revoked && roomLifetime.finished) roomLifetime = newLifetime();
    return roomLifetime;
  }
  function lifetimeFor(convo: RoomConvo): RoomLifetime {
    const lifetime = conversationLifetimes.get(convo);
    if (!lifetime) throw new TypeError("Buzz room has no admission lifetime");
    return lifetime;
  }
  // A returned startup/close receipt already has an error-owning caller. Keep
  // its settlement reachable during revoke without reporting its error again.
  function retain<T>(lifetime: RoomLifetime, completion: Promise<T>): Promise<T> {
    lifetime.pending.add(completion);
    void completion.then(
      () => {
        lifetime.pending.delete(completion);
      },
      () => {
        lifetime.pending.delete(completion);
      },
    );
    return completion;
  }
  function background(lifetime: RoomLifetime, completion: Promise<unknown>): void {
    lifetime.background.own(retain(lifetime, completion));
  }
  function leave(room: BuzzRoom): Promise<void> {
    const pending = leaveReceipts.get(room);
    if (pending) return pending;
    const completion = promiseFrom(() => room.leave());
    leaveReceipts.set(room, completion);
    return completion;
  }
  function activeRoom(lifetime: RoomLifetime, convo: RoomConvo, room?: BuzzRoom): boolean {
    return (
      !lifetime.revoked &&
      roomConvos.get(convo.slug) === convo &&
      (room === undefined || convo.room === room)
    );
  }
  function closeConversation(convo: RoomConvo): Promise<void> {
    if (roomConvos.get(convo.slug) === convo) roomConvos.delete(convo.slug);
    return retain(lifetimeFor(convo), convo.room ? leave(convo.room) : Promise.resolve());
  }
  const rosterVersion = signal(0);
  const buddiesVersion = signal(0);
  const identityVersion = signal(0);
  const selfStatus = signal(getStatus());

  let buddiesCache: BuddyRec[] = [];
  const imConvos = new Map<string, ImConvo>();
  const roomConvos = new Map<string, RoomConvo>();
  const identiconCache = new Map<string, Promise<string>>();

  const bump = (s: Signal<number>) => {
    s.set(s.get() + 1);
  };
  const me = current;

  function roster(): RosterRec[] {
    rosterVersion.get();
    return getRoster() as RosterRec[];
  }

  function visibleRoster(): RosterRec[] {
    const myPub = me()?.pubkey;
    return roster().filter(
      (r) => r.pubkey !== myPub && r.status !== "invisible" && r.status !== "offline",
    );
  }

  function roomsList(): RoomListItem[] {
    const all = roster();
    const out: RoomListItem[] = [];
    const seen = new Set<string>();
    for (const { name: slug, label } of curatedRooms()) {
      const count = all.filter((r) => (r.rooms || []).includes(slug)).length;
      // Curated rooms have always been all-public.
      out.push({ slug, label: label || slug, isPrivate: false, count });
      seen.add(slug);
    }
    const active = new Map<string, number>();
    for (const r of all) {
      for (const slug of r.rooms || []) {
        if (seen.has(slug)) continue;
        active.set(slug, (active.get(slug) || 0) + 1);
      }
    }
    for (const [slug, count] of active) {
      out.push({ slug, label: slug, isPrivate: false, count });
    }
    return out;
  }

  function savedOnline(): RosterRec[] {
    buddiesVersion.get();
    const vis = visibleRoster();
    const out: RosterRec[] = [];
    for (const b of buddiesCache) {
      if (b.blocked) continue;
      const peer = vis.find((p) => p.pubkey === b.pubkey);
      if (peer) out.push(peer);
    }
    return out;
  }

  function savedOffline(): RosterRec[] {
    buddiesVersion.get();
    const vis = visibleRoster();
    const out: RosterRec[] = [];
    for (const b of buddiesCache) {
      if (b.blocked) continue;
      if (!vis.find((p) => p.pubkey === b.pubkey)) {
        out.push({ pubkey: b.pubkey, screenName: b.screenName, status: "offline" });
      }
    }
    return out;
  }

  // ── who a message goes to ───────────────────────────────────────────────
  const { sendUnproven } = options;
  /** The computers a message is sent to without a proof, as the user has said. */
  const agreed = consent(lobbyLinkOf, (_, pubkey) => {
    const buddy = getByPubkey(pubkey);
    return buddy && sendUnproven ? sendUnproven(buddy) : Promise.resolve(false);
  });
  /** The messages whose sender still waits for that: they go out only once. */
  const held = new Set<string>();
  /** Whether what is meant for `pubkey` may go to `peerId` without a question. */
  function mayReach(pubkey: string, peerId: string): boolean {
    return getByPubkey(pubkey)?.proven === true || agreed.given(peerId, pubkey);
  }
  /** The computer a message to `pubkey` goes to, once it has proven to be
   *  theirs or the user has said to send it all the same; null while neither. */
  async function whereTo(pubkey: string): Promise<string | null> {
    return (await reach(pubkey)).peerId;
  }
  /** That computer, or whether there is none because the user said no. */
  async function reach(pubkey: string): Promise<{ peerId: string | null; refused: boolean }> {
    let refused = false;
    const first = findPeerByPubkey(pubkey);
    if (!first || !agreed.given(first, pubkey)) await whenProven(pubkey);
    const asked = findPeerByPubkey(pubkey);
    if (asked && !mayReach(pubkey, asked)) refused = !(await agreed.ask(asked, pubkey));
    const peerId = findPeerByPubkey(pubkey);
    if (peerId && mayReach(pubkey, peerId)) return { peerId, refused: false };
    return { peerId: null, refused };
  }

  const inviteToRoom: BuzzStore["inviteToRoom"] = async (pubkey, { slug, password }) => {
    const { peerId, refused } = await reach(pubkey);
    if (!peerId) return refused && findPeerByPubkey(pubkey) ? "declined" : "unreachable";
    const link = lobbyLinkOf(peerId);
    const their = getRoster().find((rec) => rec.peerId === peerId && rec.pubkey === pubkey);
    if (!their?.ecdhPubkey) return "no-key";
    const id = current();
    if (!id) throw new TypeError("Cannot send a chat invitation without a current identity");
    const inner = { roomSlug: slug, fromName: id.screenName, password, ts: Date.now() };
    const envelope = await encryptForPeerAsMe(inner, their.ecdhPubkey);
    const sig = await signAsMe(envelope);
    const actions = getLobbyActions();
    // What was agreed or proven was so of that connection.
    if (!actions || lobbyLinkOf(peerId) !== link) return "unreachable";
    await actions.sendInvite({ ...envelope, sig }, peerId);
    return "sent";
  };

  // ── delivery helpers ────────────────────────────────────────────────────
  async function deliverNow(opts: {
    msgId: string;
    body: Body;
    ts: number;
    peerId: PeerTarget;
    toPubkey: string;
    proof?: SignedProof;
  }): Promise<void> {
    const payload = {
      msgId: opts.msgId,
      body: opts.body,
      ts: opts.ts,
      toPubkey: opts.toPubkey,
      proofVersion: 1 as const,
      sigv: 2 as const,
    };
    // Local IRC/OSCAR guest — deliver in-process (no Trystero peer).
    if (typeof opts.peerId === "string" && isProxyPeerId(opts.peerId)) {
      const id = current();
      const { text, action } = localGuestBody(opts);
      const delivered = deliverLocalImToGuest(
        opts.toPubkey,
        id?.pubkey || "",
        id?.screenName || "me",
        text,
        action,
      );
      if (delivered) {
        await updateMessage(imScope(opts.toPubkey), opts.ts, { state: "delivered" });
        const convo = imConvos.get(opts.toPubkey);
        if (convo) updateReceiptSignal(convo, opts.msgId, "delivered");
      }
      return;
    }
    const sig = await signAsMe(payload);
    const signingIdentity = current();
    if (!signingIdentity)
      throw new TypeError("Buzz identity disappeared before refreshing the IM proof");
    const proof = await refreshedImProof(opts.proof, payload, signingIdentity.pubkey);
    if (proof !== opts.proof) {
      await updateMessage(imScope(opts.toPubkey), opts.ts, { proof });
      const convo = imConvos.get(opts.toPubkey);
      if (convo)
        convo.messages.set(
          convo.messages.get().map((m) => (m.msgId === opts.msgId ? { ...m, proof } : m)),
        );
    }
    const actions = getLobbyActions();
    if (!actions) return;
    try {
      await actions.sendIm({ ...payload, sig, proof }, opts.peerId, {
        evenUnproven: agreed.given(opts.peerId, opts.toPubkey),
      });
    } catch (e) {
      console.warn("[Buzz] im send failed", e);
    }
  }

  function updateReceiptSignal(convo: ImConvo, msgId: string, newState: string): void {
    convo.messages.set(
      convo.messages.get().map((m) => {
        if (m.msgId !== msgId || m.direction !== "out") return m;
        if (m.state === "read" && newState !== "read") return m;
        return { ...m, state: newState };
      }),
    );
  }

  const store: BuzzStore = {
    rosterVersion,
    buddiesVersion,
    identityVersion,
    selfStatus,
    me,
    shareActivity: () => buzzFlag("shareActivity"),
    shareMeetings: () => buzzFlag("shareMeetings"),

    refreshRoster() {
      selfStatus.set(getStatus());
      bump(rosterVersion);
    },
    refreshIdentity() {
      selfStatus.set(getStatus());
      bump(identityVersion);
    },
    async refreshBuddies() {
      buddiesCache = (await allBuddies()) as BuddyRec[];
      bump(buddiesVersion);
    },

    inviteToRoom,

    visibleRoster,
    onlineList: visibleRoster,
    roomsList,
    savedOnline,
    savedOffline,
    isBuddy(pubkey) {
      buddiesVersion.get();
      const b = buddiesCache.find((x) => x.pubkey === pubkey);
      return !!(b && !b.blocked);
    },

    async addBuddy(pubkey, screenName) {
      await setBuddy(pubkey, { screenName, addedTs: Date.now(), notes: "", blocked: false });
      await store.refreshBuddies();
    },
    async removeBuddy(pubkey) {
      await storageRemoveBuddy(pubkey);
      await store.refreshBuddies();
    },
    async blockBuddy(pubkey, screenName) {
      await setBuddy(pubkey, { screenName, addedTs: Date.now(), notes: "", blocked: true });
      await store.refreshBuddies();
    },
    async warnLevelFor(pubkey) {
      const records = (await warningsFor(pubkey)) as Array<{ ts: number }>;
      return warnDecayLevel(records, Date.now());
    },

    identiconUri(pubkey, size) {
      const key = `${pubkey}|${String(size)}`;
      let p = identiconCache.get(key);
      if (!p) {
        p = identiconSvg(pubkey, size).then(
          (svg: string) => "data:image/svg+xml;utf8," + encodeURIComponent(svg),
        );
        identiconCache.set(key, p);
      }
      return p;
    },

    // ── IM ────────────────────────────────────────────────────────────────
    imConvo(pubkey) {
      let c = imConvos.get(pubkey);
      if (!c) {
        const rec = getByPubkey(pubkey);
        c = {
          pubkey,
          screenName: signal(rec?.screenName || "(unknown)"),
          messages: signal<ImMsg[]>([]),
          typing: signal<string | null>(null),
          lastStatus: rec?.status || "offline",
          lastUnproven: "",
          pendingRead: new Set(),
          loaded: false,
          typingHideTimer: null,
          lastTypingSentAt: 0,
        };
        imConvos.set(pubkey, c);
      }
      return c;
    },
    hasImConvo: (pubkey) => imConvos.has(pubkey),
    dropImConvo(pubkey) {
      const c = imConvos.get(pubkey);
      if (c?.typingHideTimer) clearTimeout(c.typingHideTimer);
      imConvos.delete(pubkey);
    },

    async loadImHistory(pubkey) {
      const convo = store.imConvo(pubkey);
      const msgs = await messagesFor(imScope(pubkey), { limit: 200 });
      const mine = me();
      const out: ImMsg[] = msgs.map((m) => ({
        key: m.ts,
        msgId: m.msgId,
        // Stored as the literal "in"/"out" our own writes use — trusted-shape
        // narrowing of storage's looser `string` field.
        direction: m.direction as "in" | "out",
        screenName:
          m.direction === "out" ? mine?.screenName || "" : convo.screenName.get() || "(unknown)",
        body: m.body,
        ts: m.ts,
        signedTs: m.signedTs ?? m.ts,
        state: m.state,
        proof: m.proof,
      }));
      convo.messages.set(out);
      for (const m of out) if (m.direction === "in") convo.pendingRead.add(m.msgId);
      convo.loaded = true;
    },

    async sendIm(pubkey, text, style) {
      const id = current();
      if (!id) return;
      const convo = store.imConvo(pubkey);
      const isSelf = pubkey === id.pubkey;
      const peerId = isSelf ? selfPeerId() : findPeerByPubkey(pubkey);
      const msgId = newMsgId();
      const ts = Date.now();
      const body: Body = { text, style: outgoingMessageStyle(style) };
      const proof = await createImProof(
        { msgId, body, ts, toPubkey: pubkey, proofVersion: 1, sigv: 2 },
        id.pubkey,
      );
      const sc = imScope(pubkey);
      const initialState = peerId ? "sending" : "pending";
      await addMessage(sc, ts, {
        msgId,
        direction: "out",
        fromPubkey: id.pubkey,
        body,
        state: initialState,
        proof,
      });
      convo.messages.set([
        ...convo.messages.get(),
        {
          key: ts,
          msgId,
          direction: "out",
          screenName: id.screenName || "",
          body,
          ts,
          state: initialState,
          proof,
        },
      ]);
      if (!peerId) return; // offline: stays pending, flushed on reconnect
      if (!isSelf) held.add(msgId);
      const target = isSelf
        ? peerId
        : await whereTo(pubkey).finally(() => {
            held.delete(msgId);
          });
      if (!target) {
        // Waits like one to somebody offline, until their computer proves itself.
        await updateMessage(sc, ts, { state: "pending" });
        updateReceiptSignal(convo, msgId, "pending");
        return;
      }
      await deliverNow({
        msgId,
        body,
        ts,
        peerId: target,
        toPubkey: pubkey,
        proof,
      });
    },

    async receiveIm({ pubkey, screenName, msgId, body, ts, proof }) {
      const sc = imScope(pubkey);
      let storeTs = ts;
      while (await getMessage(sc, storeTs)) storeTs += 1;
      await addMessage(sc, storeTs, {
        msgId,
        direction: "in",
        fromPubkey: pubkey,
        body,
        proof,
        signedTs: ts,
      });
      await messageDing();
      const existed = imConvos.has(pubkey);
      const convo = store.imConvo(pubkey);
      if (screenName && screenName !== convo.screenName.get()) convo.screenName.set(screenName);
      // Real message supersedes any active typing indicator.
      convo.typing.set(null);
      if (convo.typingHideTimer) {
        clearTimeout(convo.typingHideTimer);
        convo.typingHideTimer = null;
      }
      convo.pendingRead.add(msgId);
      // Only append to the live list if history was already loaded; otherwise
      // openFor → loadImHistory picks it up from storage.
      if (convo.loaded) {
        convo.messages.set([
          ...convo.messages.get(),
          {
            key: storeTs,
            msgId,
            direction: "in",
            screenName: screenName || convo.screenName.get(),
            body,
            ts: storeTs,
            signedTs: ts,
            proof,
          },
        ]);
      }
      return { isNew: !existed };
    },

    async ackIm(pubkey, msgId) {
      const msgs = await messagesFor(imScope(pubkey), { limit: 50 });
      const m = msgs.find((x) => x.msgId === msgId && x.direction === "out");
      if (!m) return;
      await updateMessage(imScope(pubkey), m.ts, { state: "delivered" });
      const convo = imConvos.get(pubkey);
      if (convo) updateReceiptSignal(convo, msgId, "delivered");
    },

    async readIm(pubkey, msgIds) {
      const sc = imScope(pubkey);
      const msgs = await messagesFor(sc, { limit: 200 });
      const convo = imConvos.get(pubkey);
      for (const mid of msgIds) {
        const m = msgs.find((x) => x.msgId === mid && x.direction === "out");
        if (!m) continue;
        await updateMessage(sc, m.ts, { state: "read" });
        if (convo) updateReceiptSignal(convo, mid, "read");
      }
    },

    async flushPendingFor(pubkey) {
      const peerId = findPeerByPubkey(pubkey);
      if (!peerId || !mayReach(pubkey, peerId)) return;
      const id = current();
      if (!id) return;
      const sc = imScope(pubkey);
      const msgs = await messagesFor(sc, { limit: 200 });
      const stuck = msgs.filter(
        (m) =>
          m.direction === "out" &&
          (m.state === "pending" || m.state === "sending") &&
          !held.has(m.msgId),
      );
      if (stuck.length === 0) return;
      for (const m of stuck) {
        await deliverNow({
          msgId: m.msgId,
          body: m.body,
          ts: m.ts,
          peerId,
          toPubkey: pubkey,
          proof: m.proof,
        });
        if (m.state === "pending") {
          await updateMessage(sc, m.ts, { state: "sending" });
          const convo = imConvos.get(pubkey);
          if (convo) updateReceiptSignal(convo, m.msgId, "sending");
        }
      }
    },

    async sendTyping(pubkey) {
      const convo = imConvos.get(pubkey);
      if (!convo) return;
      const nowTs = Date.now();
      if (convo.lastTypingSentAt && nowTs - convo.lastTypingSentAt < TYPING_THROTTLE_MS) return;
      const peerId = findPeerByPubkey(pubkey);
      if (!peerId || !mayReach(pubkey, peerId)) return;
      convo.lastTypingSentAt = nowTs;
      const id = current();
      if (!id) return;
      const payload = { ts: nowTs };
      const sig = await signAsMe(payload);
      const actions = getLobbyActions();
      if (!actions) return;
      try {
        await actions.sendTyping({ ...payload, sig }, peerId);
      } catch (e) {
        console.warn("[Buzz] typing send failed", e);
      }
    },

    typingPulse(pubkey, screenName) {
      const convo = imConvos.get(pubkey);
      if (!convo) return;
      convo.typing.set((screenName || convo.screenName.get() || "Someone") + " is typing…");
      if (convo.typingHideTimer) clearTimeout(convo.typingHideTimer);
      convo.typingHideTimer = setTimeout(() => {
        convo.typing.set(null);
      }, TYPING_VISIBLE_MS);
    },

    async emitReadReceipts(pubkey) {
      const id = current();
      if (!id || !buzzFlag("sendReadReceipts")) return;
      const convo = imConvos.get(pubkey);
      if (!convo || convo.pendingRead.size === 0) return;
      const isSelf = pubkey === id.pubkey;
      const peerId = isSelf ? selfPeerId() : findPeerByPubkey(pubkey);
      if (!peerId || (!isSelf && !mayReach(pubkey, peerId))) return;
      const msgIds = [...convo.pendingRead];
      convo.pendingRead.clear();
      const payload = { msgIds, ts: Date.now() };
      const sig = await signAsMe(payload);
      const actions = getLobbyActions();
      if (!actions) return;
      try {
        await actions.sendRead({ ...payload, sig }, peerId);
      } catch (e) {
        console.warn("[Buzz] read receipt failed", e);
      }
    },

    applyPresenceToIm() {
      for (const [pubkey, convo] of imConvos) {
        const rec = getByPubkey(pubkey);
        const next = rec ? rec.status : "offline";
        const prev = convo.lastStatus;
        if (rec && rec.screenName && rec.screenName !== convo.screenName.get()) {
          convo.screenName.set(rec.screenName);
        }
        const unproven = rec?.unproven ?? "";
        const news: string[] = [];
        if (prev !== next) news.push(`${convo.screenName.get()} ${statusPhrase(next)}.`);
        if (unproven && unproven !== convo.lastUnproven)
          news.push(`${convo.screenName.get()}: ${unproven}`);
        convo.lastUnproven = unproven;
        for (const text of news) {
          convo.messages.set([
            ...convo.messages.get(),
            {
              key: Date.now() + Math.random(),
              msgId: "",
              direction: "in",
              screenName: "",
              body: {},
              ts: Date.now(),
              system: text,
            },
          ]);
        }
        convo.lastStatus = next;
      }
    },

    // ── chat rooms ────────────────────────────────────────────────────────
    roomConvo(slug) {
      let c = roomConvos.get(slug);
      if (!c) {
        c = {
          slug,
          messages: signal<RoomMsg[]>([]),
          members: signal<Array<{ pubkey: string; screenName?: string; unproven?: string }>>([]),
          topic: signal(""),
          room: null,
        };
        roomConvos.set(slug, c);
        conversationLifetimes.set(c, startLifetime());
      }
      return c;
    },
    hasRoom: (slug) => roomConvos.has(slug),

    openRoom(slug, password) {
      const lifetime = startLifetime();
      const convo = store.roomConvo(slug);
      return retain(
        lifetime,
        (async () => {
          const joined = await joinRoom(slug, password ? { password } : {});
          if (!activeRoom(lifetime, convo) || convo.room) {
            await leave(joined);
            return convo;
          }
          const room = joined;
          const loadHistory = async () => {
            const msgs = await room.history(200);
            if (!activeRoom(lifetime, convo, room)) return;
            convo.messages.set(
              msgs.map((m) => ({
                key: m.ts,
                msgId: m.msgId,
                fromPubkey: m.from,
                screenName: m.screenName,
                body: {
                  text: m.text,
                  ...(m.action ? { action: true } : {}),
                  ...(m.style ? { style: m.style } : {}),
                },
                ts: m.ts,
                fromSelf: m.fromSelf,
                proof: m.proof,
              })),
            );
          };
          convo.room = room;
          const system = (text: string) => {
            convo.messages.set([
              ...convo.messages.get(),
              {
                key: Date.now() + Math.random(),
                body: {},
                ts: Date.now(),
                fromSelf: false,
                system: text,
              },
            ]);
          };
          room.onMessage((line) => {
            if (!activeRoom(lifetime, convo, room)) return;
            convo.messages.set([
              ...convo.messages.get(),
              {
                key: line.ts + Math.random() * 0.001,
                msgId: line.msgId,
                fromPubkey: line.from,
                screenName: line.screenName,
                body: {
                  text: line.text,
                  ...(line.action ? { action: true } : {}),
                  ...(line.style ? { style: line.style } : {}),
                },
                ts: line.ts,
                fromSelf: line.fromSelf,
                proof: line.proof,
              },
            ]);
          });
          room.onJoin((m) => {
            if (!activeRoom(lifetime, convo, room)) return;
            system(`${m.screenName || "Someone"} has entered the room.`);
            store.refreshRoom(slug);
          });
          room.onLeave((m) => {
            if (!activeRoom(lifetime, convo, room)) return;
            system(`${m.screenName || "Someone"} has left the room.`);
            store.refreshRoom(slug);
          });
          room.onMembersChange(() => {
            if (activeRoom(lifetime, convo, room)) store.refreshRoom(slug);
          });
          room.onTopic((t) => {
            if (activeRoom(lifetime, convo, room)) convo.topic.set(t.text);
          });
          room.onHistory(() => {
            if (activeRoom(lifetime, convo, room)) background(lifetime, loadHistory());
          });
          room.onKicked(() => {
            if (activeRoom(lifetime, convo, room)) background(lifetime, closeConversation(convo));
          });
          await loadHistory();
          if (activeRoom(lifetime, convo, room)) store.refreshRoom(slug);
          return convo;
        })(),
      );
    },

    refreshRoom(slug) {
      const convo = roomConvos.get(slug);
      if (!convo) return;
      const byPubkey = new Map<
        string,
        { pubkey: string; screenName?: string; unproven?: string }
      >();
      const mine = current();
      if (mine)
        byPubkey.set(mine.pubkey, {
          pubkey: mine.pubkey,
          screenName: mine.screenName ?? undefined,
        });
      for (const m of convo.room?.members() ?? [])
        if (!m.unproven || !byPubkey.has(m.pubkey)) byPubkey.set(m.pubkey, m);
      convo.members.set([...byPubkey.values()]);
      convo.topic.set(convo.room?.topic ?? "");
    },

    async roomSend(slug, text, style) {
      // Notify scripts of the typed line (mIRC ON INPUT) first.
      emitBus("buzz.input", { chan: slug, nick: current()?.screenName ?? "", text });
      const room = roomConvos.get(slug)?.room;
      if (!room) return;
      const scripts = await import("./scripts/index.ts");
      const action = /^\/me\s+([\s\S]+)$/.exec(text);
      if (action) {
        const text = action[1];
        if (text === undefined) return;
        const t = await scripts.applyTransforms(slug, text);
        if (t == null) return;
        await room.send(t, { action: true });
        return;
      }
      if (await scripts.maybeRunAlias(slug, text)) return;
      const finalText = await scripts.applyTransforms(slug, text);
      if (finalText == null) return;
      await room.send(finalText, style ? { style } : {});
    },

    closeRoom(slug, ...expected) {
      const currentConvo = roomConvos.get(slug);
      if (expected.length && expected[0] !== currentConvo) return Promise.resolve();
      return currentConvo ? closeConversation(currentConvo) : Promise.resolve();
    },

    revokeAll() {
      const lifetime = roomLifetime;
      if (lifetime.receipt) return lifetime.receipt;
      lifetime.revoked = true;
      // Publish before eager leave callbacks can reenter this endpoint. The
      // drain begins after that original synchronous leave/clear sequence.
      lifetime.receipt = Promise.resolve().then(async () => {
        let failure: { reason: unknown } | undefined;
        try {
          do {
            while (lifetime.pending.size) await Promise.allSettled(lifetime.pending);
            try {
              await lifetime.background.settled();
            } catch (reason) {
              failure = { reason };
            }
          } while (lifetime.pending.size);
          if (failure) throw failure.reason;
        } finally {
          lifetime.finished = true;
        }
      });
      try {
        for (const c of imConvos.values()) if (c.typingHideTimer) clearTimeout(c.typingHideTimer);
        imConvos.clear();
        for (const c of roomConvos.values()) if (c.room) background(lifetime, leave(c.room));
        roomConvos.clear();
      } catch (error) {
        background(
          lifetime,
          promiseFrom(() => {
            throw error;
          }),
        );
      }
      return lifetime.receipt;
    },
  };

  return store;
}

// Re-export computed so views build derived signals without a second import.
export { computed, containsMentionOf };
