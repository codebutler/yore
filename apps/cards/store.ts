// Cards store — wraps sdk/system/contacts.js (the canonical people-directory
// data layer, shared with Buzz/Mail for read-only lookups) with in-memory
// state + change notification the view can drive off signals with. Mirrors
// a plain module state + onChange(fn) subscriber shape, headless-importable
// (bun-test rule) since it doesn't touch the DOM.

import {
  load as loadAddressBook,
  save as saveAddressBook,
  TOPIC_ADDRESS_BOOK_CHANGED,
} from "../../sdk/system/contacts.ts";
import { on as busOn } from "../../sdk/system/bus.ts";

export interface Card {
  id: string;
  title: string;
  body: string;
  buddiesPubkey?: string;
  mailPubkey?: string;
  createdAt?: number;
  updatedAt?: number;
}

// Buzz's presence module is the source of "this pubkey is online right
// now." Imported lazily (topic name only) and subscribed to via the bus, so
// Cards works even if Buzz hasn't loaded yet — the set stays empty.
const TOPIC_PRESENCE_CHANGED = "yore.buzz.presence.changed";
const SAVE_DEBOUNCE_MS = 250;

let deck: Card[] = [];
let onlinePubkeys = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let suppressNextRefresh = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

/** Subscribe to any deck/roster change (own edits, external address-book
 *  changes, presence updates). Returns an unsubscribe function. */
export function onChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function makeId(): string {
  return "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function makeBlankCard(): Card {
  return { id: makeId(), title: "New Card", body: "" };
}

export function getAllSync(): Card[] {
  return deck;
}

export function sortedDeck(list: Card[] = deck): Card[] {
  return [...list].sort((a, b) => {
    const at = (a.title || "").trim().toLowerCase();
    const bt = (b.title || "").trim().toLowerCase();
    if (at < bt) return -1;
    if (at > bt) return 1;
    return 0;
  });
}

export function getCard(id: string | null): Card | null {
  if (!id) return null;
  return deck.find((c) => c.id === id) || null;
}

export async function loadAll(): Promise<Card[]> {
  const loaded = await loadAddressBook();
  deck = loaded.length ? loaded : [makeBlankCard()];
  notify();
  return deck;
}

export function normalizePubkey(raw: string | undefined | null): string {
  return (raw || "").trim().toLowerCase().replace(/\s+/g, "");
}

export function isValidPubkey(hex: string): boolean {
  return /^[0-9a-f]{64}$/.test(hex);
}

export function isOnline(pubkey: string | undefined | null): boolean {
  return !!pubkey && onlinePubkeys.has(pubkey.toLowerCase());
}

export async function refreshOnlineRoster(): Promise<void> {
  try {
    const presence = await import("../../sdk/system/presence.ts");
    const next = new Set<string>();
    for (const p of presence.getRoster()) {
      if (!p.pubkey) continue;
      if (p.status && p.status !== "available" && p.status !== "away" && p.status !== "idle")
        continue;
      next.add(p.pubkey.toLowerCase());
    }
    onlinePubkeys = next;
  } catch {
    onlinePubkeys = new Set();
  }
  notify();
}

busOn(TOPIC_PRESENCE_CHANGED, () => {
  refreshOnlineRoster().catch((error: unknown) => {
    console.error("[cards] roster refresh failed:", error);
  });
});

busOn(TOPIC_ADDRESS_BOOK_CHANGED, () => {
  (async () => {
    if (suppressNextRefresh) {
      suppressNextRefresh = false;
      return;
    }
    const next = await loadAddressBook();
    deck = next.length ? next : [makeBlankCard()];
    notify();
  })().catch((error: unknown) => {
    console.error("[cards] address book refresh failed:", error);
  });
});

export function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flushSave();
  }, SAVE_DEBOUNCE_MS);
}

export function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  suppressNextRefresh = true;
  saveAddressBook(deck).catch((err: unknown) => {
    suppressNextRefresh = false;
    console.error("[cards] save failed:", err);
  });
}

export function addCard(afterId: string | null): Card {
  flushSave();
  const card = makeBlankCard();
  const idx = deck.findIndex((c) => c.id === afterId);
  if (idx >= 0) deck.splice(idx + 1, 0, card);
  else deck.push(card);
  scheduleSave();
  notify();
  return card;
}

/** Delete the given card. Returns the id of a sensible neighbor to select
 *  next (a fresh blank card's id if this was the last card). */
export function deleteCard(id: string): string | null {
  const idx = deck.findIndex((c) => c.id === id);
  if (idx < 0) return null;
  let nextId: string | null;
  if (deck.length === 1) {
    const fresh = makeBlankCard();
    deck = [fresh];
    nextId = fresh.id;
  } else {
    deck.splice(idx, 1);
    const sorted = sortedDeck(deck);
    const pick = sorted.at(Math.min(idx, sorted.length - 1)) || sorted.at(0);
    nextId = pick ? pick.id : null;
  }
  scheduleSave();
  notify();
  return nextId;
}

export function updateCardField(id: string, field: "title" | "body", value: string): void {
  const card = getCard(id);
  if (!card) return;
  card[field] = value;
  scheduleSave();
  notify();
}

/** Set (or clear, on empty/invalid) a pubkey field. Returns whether the
 *  raw input was a syntactically valid pubkey (for the input's invalid
 *  styling) — an empty value is always "valid" (it just clears the field). */
export function updatePubkeyField(
  id: string,
  field: "buddiesPubkey" | "mailPubkey",
  raw: string,
): boolean {
  const card = getCard(id);
  if (!card) return true;
  const norm = normalizePubkey(raw);
  if (!norm) {
    if (field === "buddiesPubkey") delete card.buddiesPubkey;
    else delete card.mailPubkey;
    scheduleSave();
    notify();
    return true;
  }
  if (isValidPubkey(norm)) {
    card[field] = norm;
    scheduleSave();
    notify();
    return true;
  }
  notify();
  return false;
}

export function jumpToLetter(ch: string): string | null {
  const target = ch.toLowerCase();
  const sorted = sortedDeck(deck);
  const hit = sorted.find((c) => (c.title || "").trim().toLowerCase().startsWith(target));
  return hit ? hit.id : null;
}

export function navigateId(activeId: string | null, dir: 1 | -1): string | null {
  const sorted = sortedDeck(deck);
  if (sorted.length === 0) return null;
  const idx = Math.max(
    0,
    sorted.findIndex((c) => c.id === activeId),
  );
  const next = (idx + dir + sorted.length) % sorted.length;
  return sorted[next]?.id ?? null;
}
