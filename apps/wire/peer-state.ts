// Live roster of Wire peers in the yore-wire room. Indexed two ways:
// peerId (Trystero's transient connection id) and pubkey (identity).
// Both keys are needed: incoming actions arrive tagged with peerId,
// but the user-facing UI references long-lived pubkeys (hot list,
// resume state, etc.).
//
// A hello says which key a peer goes by, and anybody can say that. The one who
// has proven it (sdk/net/peer-keys.ts) is the person, before anybody else who
// goes by the same key.

import type { Consent, PeerKeys } from "../../sdk/net/peer-keys.ts";

export interface PeerEntry {
  peerId: string;
  pubkey: string;
  screenName: string;
  libCount: number;
  lastPing?: number;
  seenAt: number;
}

const byPeer = new Map<string, PeerEntry>(); // peerId → entry
let keys: PeerKeys | null = null;
let consent: Consent | null = null;
const subs = new Set<() => void>();

/** Whose computers the peers of the room prove to be. */
export function prove(proofs: PeerKeys) {
  keys = proofs;
  for (const { peerId, pubkey } of byPeer.values()) proofs.ask(peerId, pubkey);
  proofs.onChange(() => {
    if (keys === proofs) notify();
  });
}
/** Who asks the user about a computer that has proven nothing. */
export function askWith(asker: Consent) {
  consent = asker;
}

/** Which connection a peer stands for now, or null (PeerKeys.linkOf). */
export function linkOf(peerId: string): number | null {
  return keys?.linkOf(peerId) ?? null;
}
export function isProven(peerId: string, pubkey: string): boolean {
  return keys?.keyOf(peerId) === pubkey;
}
/** What to say of a peer who goes by `pubkey` and has not proven it, or "". */
export function unproven(peerId: string, pubkey: string): string {
  return keys?.unproven(peerId, pubkey) ?? "";
}
/** Whether what is asked of `pubkey` may be asked of `peerId` without a question. */
export function mayAsk(peerId: string, pubkey: string): boolean {
  return isProven(peerId, pubkey) || !!consent?.given(peerId, pubkey);
}
/** The computer to ask for something of `pubkey`: the one that has proven to be
 *  theirs, or one the user agrees to, who is asked unless `mayPrompt` is false.
 *  Null while there is none. */
export async function whereTo(pubkey: string, mayPrompt = true): Promise<string | null> {
  const first = peerIdFor(pubkey);
  if (!first) return null;
  if (!mayAsk(first, pubkey)) await keys?.proves(first, pubkey);
  const asked = peerIdFor(pubkey);
  if (mayPrompt && asked && !mayAsk(asked, pubkey)) await consent?.ask(asked, pubkey);
  const peerId = peerIdFor(pubkey);
  return peerId && mayAsk(peerId, pubkey) ? peerId : null;
}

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
  keys?.ask(peerId, payload.pubkey);
  notify();
}

export function setPing(peerId: string, rttMs: number) {
  const e = byPeer.get(peerId);
  if (!e) return;
  e.lastPing = rttMs;
  notify();
}

export function drop(peerId: string) {
  if (byPeer.delete(peerId)) notify();
}

export function all() {
  return [...byPeer.values()];
}
export function get(peerId: string) {
  return byPeer.get(peerId) || null;
}
export function peerIdFor(pubkey: string) {
  return entryForPubkey(pubkey)?.peerId ?? null;
}
/** Who goes by `pubkey`: the one who has proven it, or who said so last. */
export function entryForPubkey(pubkey: string): PeerEntry | null {
  let best: PeerEntry | null = null;
  for (const entry of byPeer.values()) {
    if (entry.pubkey !== pubkey) continue;
    const proven = isProven(entry.peerId, pubkey);
    const other = !!best && isProven(best.peerId, pubkey);
    if (!best || (proven === other ? entry.seenAt >= best.seenAt : proven)) best = entry;
  }
  return best;
}
export function nameFor(pubkey: string) {
  return entryForPubkey(pubkey)?.screenName || "anon";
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
  keys = null;
  consent = null;
  notify();
}
