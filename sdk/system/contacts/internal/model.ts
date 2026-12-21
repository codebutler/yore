// The address book's card and its file format, pure and headless.

import {
  cleanContactCard,
  isEmptyContactCard,
  sameContactCard,
  EMPTY_CONTACT_CARD,
  type ContactCard,
} from "../../identity/internal/contact-card.ts";

/** One card in the address book: a person, as this user files them. */
export interface AddressBookCard {
  /** The card's id, stable for its life. */
  id: string;
  /** The name it is filed under. */
  title: string;
  /** Private notes about the person (never published). */
  body: string;
  /** The person's YoreNet key (64 hex digits), when the card is linked. */
  pubkey?: string;
  /** What the person last published about themselves (their My Card, its
   *  name their screen name when they gave none), kept current while they
   *  are online. Absent until they are first seen. */
  published?: ContactCard;
  /** When `published` last changed, in milliseconds since 1970. */
  publishedAt?: number;
  /** When the card was made, in milliseconds since 1970. */
  createdAt?: number;
  /** When the card was last changed, in milliseconds since 1970. */
  updatedAt?: number;
}

const KEY = /^[0-9a-f]{64}$/;

function str(value: unknown): value is string {
  return typeof value === "string";
}
function num(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** One stored card as this version keeps it, or null when it is not a card.
 *  A card from before YoreNet identities held a Buzz key and a Mail key; it
 *  becomes one key (the Buzz key first), and a different Mail key is kept
 *  in its notes rather than dropped. */
function readCard(value: unknown): AddressBookCard | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!str(v.id) || !str(v.title) || !str(v.body)) return null;
  for (const field of ["pubkey", "buddiesPubkey", "mailPubkey"])
    if (v[field] !== undefined && !str(v[field])) return null;
  for (const field of ["publishedAt", "createdAt", "updatedAt"])
    if (v[field] !== undefined && !num(v[field])) return null;
  // Fields this version does not know are kept as they are (a newer
  // desktop's), less the two keys the one key replaces.
  const { buddiesPubkey: _buzz, mailPubkey: _mail, pubkey: _key, published: _pub, ...rest } = v;
  const card = { ...rest, id: v.id, title: v.title, body: v.body } as AddressBookCard;
  const keys = [v.pubkey, v.buddiesPubkey, v.mailPubkey]
    .filter(str)
    .map((k) => k.trim().toLowerCase())
    .filter((k) => KEY.test(k));
  const key = keys[0];
  if (key) card.pubkey = key;
  const other = keys.find((k) => k !== key);
  if (other && !card.body.includes(other)) {
    card.body = card.body ? `${card.body}\n\nMail key: ${other}` : `Mail key: ${other}`;
  }
  if (v.published !== undefined) {
    const published = cleanContactCard(v.published);
    if (!published) return null;
    card.published = published;
  }
  if (num(v.publishedAt)) card.publishedAt = v.publishedAt;
  if (num(v.createdAt)) card.createdAt = v.createdAt;
  if (num(v.updatedAt)) card.updatedAt = v.updatedAt;
  return card;
}

/** Read the file's cards. Refuse a corrupt card before indexing or saving,
 *  rather than presenting a partial deck that could overwrite it. */
export function parseAddressBook(body: string | undefined): AddressBookCard[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body || '{"cards":[]}');
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || !("cards" in parsed) || !Array.isArray(parsed.cards))
    return [];
  const cards: unknown[] = parsed.cards;
  return cards.map((value) => {
    const card = readCard(value);
    if (!card) throw new Error("Invalid address book card");
    return card;
  });
}

/** What a linked card becomes once its person publishes `published` (their
 *  My Card, or null) under `screenName`, or null when nothing changes. The
 *  card's name is their card's name, else their screen name. The title
 *  follows while it is still their name (empty, their old name, or their
 *  screen name): one the user typed is theirs to keep. */
export function publishedUpdate(
  card: AddressBookCard,
  published: ContactCard | null,
  screenName: string,
  now: number,
): AddressBookCard | null {
  const base = published && !isEmptyContactCard(published) ? published : EMPTY_CONTACT_CARD;
  const name = base.name || screenName.trim();
  if (!name && base === EMPTY_CONTACT_CARD) return null;
  const next: ContactCard = { ...base, name };
  if (card.published && sameContactCard(card.published, next)) return null;
  const titleFollows =
    card.title.trim() === "" ||
    card.title === card.published?.name ||
    card.title === screenName ||
    card.title === "(unnamed)";
  return {
    ...card,
    title: titleFollows ? name : card.title,
    published: next,
    publishedAt: now,
    updatedAt: now,
  };
}

/** What a program may change on a card: the fields it owns. A card's
 *  published copy and times are the address book's own. */
export interface ContactUpdate {
  /** The card to change; absent: a new card. */
  readonly id?: string;
  /** The name it is filed under. */
  readonly title?: string;
  /** Private notes about the person. */
  readonly body?: string;
  /** The person's YoreNet key (64 hex digits), or "" to unlink it. */
  readonly pubkey?: string;
}

/** A new card id. */
export function newCardId(): string {
  return "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/** A YoreNet key as stored: trimmed, lowercased, no spaces. */
export function normalizeKey(raw: string): string {
  return (raw || "").trim().toLowerCase().replace(/\s+/g, "");
}

/** Whether `hex` is a YoreNet key: 64 hex digits. */
export function isKey(hex: string): boolean {
  return KEY.test(hex);
}

/** `prev` (or a new card, when null) changed by `update` at `now`. Throws
 *  when the key is not a YoreNet key. Linking another person drops what the
 *  old one published. */
export function applyUpdate(
  prev: AddressBookCard | null,
  update: ContactUpdate,
  now: number,
): AddressBookCard {
  const next: AddressBookCard = prev
    ? { ...prev }
    : { id: update.id || newCardId(), title: "", body: "", createdAt: now };
  if (update.title !== undefined) next.title = update.title;
  if (update.body !== undefined) next.body = update.body;
  if (update.pubkey !== undefined) {
    const key = normalizeKey(update.pubkey);
    if (key && !isKey(key)) throw new Error("A YoreNet key is 64 hex digits.");
    if (key !== (prev?.pubkey ?? "")) {
      delete next.published;
      delete next.publishedAt;
    }
    if (key) next.pubkey = key;
    else delete next.pubkey;
  }
  next.updatedAt = now;
  return next;
}
