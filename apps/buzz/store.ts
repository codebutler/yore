// store.ts — Buzz's reactive domain model. DOM-free (no-DOM gate): it owns the
// per-conversation message lists (IM + chat room) as Solid signals, the roster/
// buddy/self derived selectors, and the message send / receipt / typing / read
// operations that bridge the shared sdk/net/chat/internal/ services (net, presence, rooms)
// and apps/buzz storage. The toolkit views (im-window-view, chat-room-view,
// buddy-list-view) wrap these signals in each()/bindText; index.ts drives ingest
// from the net recv handlers. No module-level mutable state — createBuzzStore()
// builds a fresh instance per launch (the factory-closure rule).

import { computed, type ReadSignal, signal, type Signal } from "../../sdk/gui/reactive.ts";
import { current } from "../../sdk/system/identity.ts";
import { identiconSvg } from "../../sdk/std/identicon.ts";
import {
  getStatus,
  getRoster,
  getByPubkey,
  findPeerByPubkey,
  isProxyPeerId,
} from "../../sdk/system/presence.ts";
import { getLobbyActions, sign, newMsgId, type PeerTarget } from "../../sdk/net/chat.ts";
import { SELF } from "../../sdk/system/yorenet.ts";
import { deliverLocalImToGuest } from "../../sdk/system/chat-proxy/internal/chat-bridge.ts";
import { messageDing } from "../../sdk/net/chat/internal/sounds.ts";
import {
  addMessage,
  updateMessage,
  messagesFor,
  getMessage,
  setBuddy,
  removeBuddy as storageRemoveBuddy,
  allBuddies,
  warningsFor,
} from "./storage.ts";
import {
  roomMembers,
  roomTopic,
  onRoomEvent,
  joinRoom,
  leaveRoom,
  sendChatMessage,
  emitInput,
} from "./rooms.ts";
import { CURATED_ROOMS } from "./curated-rooms.ts";
import {
  containsMentionOf,
  imScope,
  roomScope,
  statusPhrase,
  warnDecayLevel,
} from "./buzz-model.ts";

export interface Body {
  text?: string;
  style?: { bold?: boolean; italic?: boolean; underline?: boolean; color?: string };
  action?: boolean;
}

export interface ImMsg {
  key: number; // storage ts — stable identity for each() retention
  msgId: string;
  direction: "in" | "out";
  screenName: string;
  body: Body;
  ts: number;
  state?: string; // outgoing only: sending | pending | delivered | read
  system?: string; // system row (status flip); no who/body
}

export interface RoomMsg {
  key: number;
  fromPubkey?: string;
  screenName?: string;
  body: Body;
  ts: number;
  fromSelf: boolean;
  system?: string;
}

export interface RosterRec {
  pubkey: string;
  screenName?: string;
  status?: string;
  peerId?: string;
  rooms?: string[];
  nowPlaying?: string;
  playingGame?: string;
  awayMsg?: string;
  profile?: string;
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

// What `../../identity.ts`'s `current()` actually returns once loaded —
// local, honest interface for that boundary. Only store.me()'s exposed
// surface; internal store.ts code calls current() directly.
export interface CurrentIdentity {
  signingPubkey: string;
  ecdhPubkey: string;
  signingPrivateKey: Uint8Array;
  ecdhPrivateKey: Uint8Array;
  screenName: string | null;
  profile: string;
  prefs: {
    soundsEnabled: boolean;
    sendReadReceipts: boolean;
    shareActivity: boolean;
    awayMessage: string;
  };
}

export interface ImConvo {
  pubkey: string;
  screenName: Signal<string>;
  messages: Signal<ImMsg[]>;
  typing: Signal<string | null>;
  lastStatus: string;
  pendingRead: Set<string>;
  loaded: boolean;
  typingHideTimer: ReturnType<typeof setTimeout> | null;
  lastTypingSentAt: number;
}

export interface RoomConvo {
  slug: string;
  messages: Signal<RoomMsg[]>;
  members: Signal<Array<{ pubkey: string; screenName?: string }>>;
  topic: Signal<string>;
  unsub: (() => void) | null;
}

const TYPING_THROTTLE_MS = 3000;
const TYPING_VISIBLE_MS = 5000;

export interface BuzzStore {
  rosterVersion: ReadSignal<number>;
  buddiesVersion: ReadSignal<number>;
  identityVersion: ReadSignal<number>;
  selfStatus: Signal<string>;

  me(): CurrentIdentity | null;
  refreshRoster(): void;
  refreshIdentity(): void;
  refreshBuddies(): Promise<void>;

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
  sendIm(pubkey: string, text: string, style: Body["style"]): Promise<void>;
  receiveIm(msg: {
    pubkey: string;
    screenName?: string;
    msgId: string;
    body: Body;
    ts: number;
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
  roomSend(slug: string, text: string): Promise<void>;
  closeRoom(slug: string): Promise<void>;
  hasRoom(slug: string): boolean;

  revokeAll(): void;
}

export function createBuzzStore(): BuzzStore {
  const rosterVersion = signal(0);
  const buddiesVersion = signal(0);
  const identityVersion = signal(0);
  const selfStatus = signal(getStatus());

  let buddiesCache: BuddyRec[] = [];
  const imConvos = new Map<string, ImConvo>();
  const roomConvos = new Map<string, RoomConvo>();
  const identiconCache = new Map<string, Promise<string>>();

  const bump = (s: Signal<number>) => s.set(s.get() + 1);
  // identity.ts's Identity types prefs as a generic Record; CurrentIdentity
  // narrows it to the pref keys Buzz owns (see the interface note above).
  const me = () => current() as CurrentIdentity | null;

  function roster(): RosterRec[] {
    rosterVersion.get();
    return getRoster() as RosterRec[];
  }

  function visibleRoster(): RosterRec[] {
    const myPub = me()?.signingPubkey;
    return roster().filter(
      (r) => r.pubkey !== myPub && r.status !== "invisible" && r.status !== "offline",
    );
  }

  function roomsList(): RoomListItem[] {
    const all = roster();
    const out: RoomListItem[] = [];
    const seen = new Set<string>();
    for (const [slug, info] of Object.entries(CURATED_ROOMS)) {
      const count = all.filter((r) => (r.rooms || []).includes(slug)).length;
      // CURATED_ROOMS entries have no isPrivate field (curated-rooms.ts) — the
      // curated room list has always been all-public.
      out.push({ slug, label: info.label || slug, isPrivate: false, count });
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

  // ── delivery helpers ────────────────────────────────────────────────────
  async function deliverNow(opts: {
    msgId: string;
    body: Body;
    ts: number;
    peerId: PeerTarget;
    toPubkey: string;
    signingPrivateKey: Uint8Array;
  }): Promise<void> {
    const payload = {
      msgId: opts.msgId,
      body: opts.body,
      ts: opts.ts,
      toPubkey: opts.toPubkey,
    };
    // Local IRC/OSCAR guest — deliver in-process (no Trystero peer).
    if (typeof opts.peerId === "string" && isProxyPeerId(opts.peerId)) {
      const id = current();
      const text = opts.body?.text || "";
      const action = !!opts.body?.action;
      deliverLocalImToGuest(
        opts.toPubkey,
        id?.signingPubkey || "",
        id?.screenName || "me",
        text,
        action,
      );
      return;
    }
    const sig = await sign(payload, opts.signingPrivateKey);
    const actions = getLobbyActions();
    if (!actions) return;
    try {
      await actions.sendIm?.({ ...payload, sig }, opts.peerId);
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
      const key = `${pubkey}|${size}`;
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
        state: m.state,
      }));
      convo.messages.set(out);
      for (const m of out) if (m.direction === "in") convo.pendingRead.add(m.msgId);
      convo.loaded = true;
    },

    async sendIm(pubkey, text, style) {
      const id = current();
      if (!id) return;
      const convo = store.imConvo(pubkey);
      const isSelf = pubkey === id.signingPubkey;
      const peerId = isSelf ? SELF : findPeerByPubkey(pubkey);
      const msgId = newMsgId();
      const ts = Date.now();
      const body: Body = { text, style: style && Object.keys(style).length ? style : undefined };
      const sc = imScope(pubkey);
      const initialState = peerId ? "sending" : "pending";
      await addMessage(sc, ts, {
        msgId,
        direction: "out",
        fromPubkey: id.signingPubkey,
        body,
        state: initialState,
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
        },
      ]);
      if (!peerId) return; // offline: stays pending, flushed on reconnect
      await deliverNow({
        msgId,
        body,
        ts,
        peerId,
        toPubkey: pubkey,
        signingPrivateKey: id.signingPrivateKey,
      });
    },

    async receiveIm({ pubkey, screenName, msgId, body, ts }) {
      const sc = imScope(pubkey);
      let storeTs = ts;
      while (await getMessage(sc, storeTs)) storeTs += 1;
      await addMessage(sc, storeTs, { msgId, direction: "in", fromPubkey: pubkey, body });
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
      if (!peerId) return;
      const id = current();
      if (!id) return;
      const sc = imScope(pubkey);
      const msgs = await messagesFor(sc, { limit: 200 });
      const stuck = msgs.filter(
        (m) => m.direction === "out" && (m.state === "pending" || m.state === "sending"),
      );
      if (stuck.length === 0) return;
      for (const m of stuck) {
        await deliverNow({
          msgId: m.msgId,
          body: m.body,
          ts: m.ts,
          peerId,
          toPubkey: pubkey,
          signingPrivateKey: id.signingPrivateKey,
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
      if (!peerId) return;
      convo.lastTypingSentAt = nowTs;
      const id = current();
      if (!id) return;
      const payload = { ts: nowTs };
      const sig = await sign(payload, id.signingPrivateKey);
      const actions = getLobbyActions();
      if (!actions) return;
      try {
        await actions.sendTyping?.({ ...payload, sig }, peerId);
      } catch (e) {
        console.warn("[Buzz] typing send failed", e);
      }
    },

    typingPulse(pubkey, screenName) {
      const convo = imConvos.get(pubkey);
      if (!convo) return;
      convo.typing.set((screenName || convo.screenName.get() || "Someone") + " is typing…");
      if (convo.typingHideTimer) clearTimeout(convo.typingHideTimer);
      convo.typingHideTimer = setTimeout(() => convo.typing.set(null), TYPING_VISIBLE_MS);
    },

    async emitReadReceipts(pubkey) {
      const id = current();
      if (!id || !id.prefs?.sendReadReceipts) return;
      const convo = imConvos.get(pubkey);
      if (!convo || convo.pendingRead.size === 0) return;
      const isSelf = pubkey === id.signingPubkey;
      const peerId = isSelf ? SELF : findPeerByPubkey(pubkey);
      if (!peerId) return;
      const msgIds = [...convo.pendingRead];
      convo.pendingRead.clear();
      const payload = { msgIds, ts: Date.now() };
      const sig = await sign(payload, id.signingPrivateKey);
      const actions = getLobbyActions();
      if (!actions) return;
      try {
        await actions.sendRead?.({ ...payload, sig }, peerId);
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
        if (prev !== undefined && prev !== next) {
          const text = `${convo.screenName.get()} ${statusPhrase(next)}.`;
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
          members: signal<Array<{ pubkey: string; screenName?: string }>>([]),
          topic: signal(""),
          unsub: null,
        };
        roomConvos.set(slug, c);
      }
      return c;
    },
    hasRoom: (slug) => roomConvos.has(slug),

    async openRoom(slug, password) {
      const convo = store.roomConvo(slug);
      const loadHistory = async () => {
        const msgs = await messagesFor(roomScope(slug), { limit: 200 });
        const myPub = current()?.signingPubkey;
        convo.messages.set(
          msgs.map((m) => ({
            key: m.ts,
            fromPubkey: m.fromPubkey,
            screenName: m.screenName,
            body: m.body,
            ts: m.ts,
            fromSelf: m.fromPubkey === myPub,
          })),
        );
      };
      await joinRoom(slug, password);
      convo.unsub = onRoomEvent(slug, (event, data) => {
        if (event === "message") {
          const myPub = current()?.signingPubkey;
          const ts = data.ts ?? Date.now();
          convo.messages.set([
            ...convo.messages.get(),
            {
              key: ts + Math.random() * 0.001,
              fromPubkey: data.fromPubkey,
              screenName: data.screenName,
              body: data.body ?? {},
              ts,
              fromSelf: data.fromSelf || data.fromPubkey === myPub,
            },
          ]);
        } else if (event === "system") {
          const text =
            data.kind === "joined"
              ? `${data.screenName || "Someone"} has entered the room.`
              : data.kind === "left"
                ? `${data.screenName || "Someone"} has left the room.`
                : "";
          if (text) {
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
          }
          store.refreshRoom(slug);
        } else if (event === "members" || event === "meta" || event === "kick") {
          store.refreshRoom(slug);
        } else if (event === "topic") {
          convo.topic.set(roomTopic(slug) || "");
        } else if (event === "history-loaded") {
          void loadHistory();
        } else if (event === "kicked-self") {
          void store.closeRoom(slug);
        }
      });
      await loadHistory();
      store.refreshRoom(slug);
      return convo;
    },

    refreshRoom(slug) {
      const convo = roomConvos.get(slug);
      if (!convo) return;
      const byPubkey = new Map<string, { pubkey: string; screenName?: string }>();
      const mine = current();
      if (mine)
        byPubkey.set(mine.signingPubkey, {
          pubkey: mine.signingPubkey,
          screenName: mine.screenName ?? undefined,
        });
      for (const m of roomMembers(slug)) byPubkey.set(m.pubkey, m);
      convo.members.set([...byPubkey.values()]);
      convo.topic.set(roomTopic(slug) || "");
    },

    async roomSend(slug, text) {
      // Notify scripts of the typed line (mIRC ON INPUT) first.
      emitInput(slug, text);
      const scripts = await import("./scripts/index.ts");
      const action = /^\/me\s+([\s\S]+)$/.exec(text);
      if (action) {
        const t = await scripts.applyTransforms(slug, action[1]);
        if (t == null) return;
        await sendChatMessage(slug, t, { action: true });
        return;
      }
      if (await scripts.maybeRunAlias(slug, text)) return;
      const finalText = await scripts.applyTransforms(slug, text);
      if (finalText == null) return;
      await sendChatMessage(slug, finalText, {});
    },

    async closeRoom(slug) {
      const convo = roomConvos.get(slug);
      if (!convo) return;
      if (convo.unsub) convo.unsub();
      roomConvos.delete(slug);
      await leaveRoom(slug);
    },

    revokeAll() {
      for (const c of imConvos.values()) if (c.typingHideTimer) clearTimeout(c.typingHideTimer);
      imConvos.clear();
      for (const c of roomConvos.values()) if (c.unsub) c.unsub();
      roomConvos.clear();
    },
  };

  return store;
}

// Re-export computed so views build derived signals without a second import.
export { computed, containsMentionOf };
