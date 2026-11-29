// Live roster of Wire peers in the yore-wire room. Indexed two ways:
// peerId (Trystero's transient connection id) and pubkey (identity).
// Both keys are needed: incoming actions arrive tagged with peerId,
// but the user-facing UI references long-lived pubkeys (hot list,
// resume state, etc.).

export interface PeerEntry {
  peerId: string;
  pubkey: string;
  screenName: string;
  libCount: number;
  lastPing?: number;
  seenAt: number;
}

const byPeer = new Map<string, PeerEntry>(); // peerId → entry
const byPubkey = new Map<string, PeerEntry>(); // pubkey → entry (latest peerId for that pubkey)
const subs = new Set<() => void>();

// entry shape:
// { peerId, pubkey, screenName, libCount, lastPing, seenAt }

export function upsert(
  peerId: string,
  payload: { pubkey: string; screenName?: string; libCount?: number } | null | undefined,
) {
  if (!peerId || !payload?.pubkey) return;
  const existing = byPeer.get(peerId) || ({} as Partial<PeerEntry>);
  const entry: PeerEntry = {
    ...existing,
    peerId,
    pubkey: payload.pubkey,
    screenName: payload.screenName || existing.screenName || "anon",
    libCount: typeof payload.libCount === "number" ? payload.libCount : (existing.libCount ?? 0),
    seenAt: Date.now(),
  };
  byPeer.set(peerId, entry);
  byPubkey.set(payload.pubkey, entry);
  notify();
}

export function setPing(peerId: string, rttMs: number) {
  const e = byPeer.get(peerId);
  if (!e) return;
  e.lastPing = rttMs;
  notify();
}

export function drop(peerId: string) {
  const e = byPeer.get(peerId);
  if (!e) return;
  byPeer.delete(peerId);
  // Only delete pubkey entry if it still points at this peerId — a peer
  // can reconnect with a new peerId before the leave event fires.
  if (byPubkey.get(e.pubkey)?.peerId === peerId) byPubkey.delete(e.pubkey);
  notify();
}

export function all() {
  return [...byPeer.values()];
}
export function get(peerId: string) {
  return byPeer.get(peerId) || null;
}
export function peerIdFor(pubkey: string) {
  return byPubkey.get(pubkey)?.peerId || null;
}
export function entryForPubkey(pubkey: string) {
  return byPubkey.get(pubkey) || null;
}
export function nameFor(pubkey: string) {
  return byPubkey.get(pubkey)?.screenName || "anon";
}
export function pubkeyFor(peerId: string) {
  return byPeer.get(peerId)?.pubkey || null;
}

export function subscribe(fn: () => void) {
  subs.add(fn);
  return () => subs.delete(fn);
}

function notify() {
  for (const fn of subs) {
    try {
      fn();
    } catch (e) {
      console.warn("[wire/peer-state] sub failed", e);
    }
  }
}

export function reset() {
  byPeer.clear();
  byPubkey.clear();
  notify();
}
