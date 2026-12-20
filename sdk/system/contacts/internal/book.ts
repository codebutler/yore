// The address book itself: one VFS file ("Address Book" in the Cards app's
// data folder), its in-memory copy and indices, and the one place that
// writes it. sdk/system/contacts.ts is its public face (TypeScript and
// Wren); follow.ts keeps linked cards current from YoreNet presence. Inside
// an app worker every operation forwards to main (transport.ts), so main
// holds the one copy Cards, Buzz and Mail share.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  appFolderIcon,
  appDataFolder,
} from "../../files.ts";
import { property as busProperty } from "../../bus.ts";
import { now } from "../../../std/time.ts";
import {
  applyUpdate,
  isKey,
  newCardId,
  normalizeKey,
  parseAddressBook,
  publishedUpdate,
  type AddressBookCard,
  type ContactUpdate,
} from "./model.ts";

export { isKey, normalizeKey, type ContactUpdate };
import { contactsWorkerTransport } from "./transport.ts";
import type { ContactCard } from "../../identity/internal/contact-card.ts";

/** The bus topic the address book's cards are published on. */
export const TOPIC_CONTACTS = "yore.contacts.cards";

/** Every card in the address book, kept current: a bus property, so a
 *  Wren program hears `onCardsChange` and a worker realm sees main's. */
export const cards = busProperty<AddressBookCard[]>(TOPIC_CONTACTS, []);

// The Cards app's data folder, asked at call time (the filesystem binds
// after this module loads).
function folderPath(): string {
  return appDataFolder("cards");
}
function filePath(): string {
  return `${folderPath()}/Address Book`;
}

let loadPromise: Promise<AddressBookCard[]> | null = null;
let inodeId: string | null = null;
let snapshot: AddressBookCard[] = [];
const byKey = new Map<string, AddressBookCard>();
const byId = new Map<string, AddressBookCard>();

function rebuild(publish = true): void {
  byKey.clear();
  byId.clear();
  for (const c of snapshot) {
    byId.set(c.id, c);
    if (c.pubkey) byKey.set(c.pubkey, c);
  }
  if (publish) cards.set(snapshot.map((c) => ({ ...c })));
}

function welcomeCard(): AddressBookCard {
  return {
    id: newCardId(),
    title: "Welcome to your Address Book",
    body: `This is your Address Book.

Each card is a person. Link a card to someone's YoreNet
key and it keeps itself current: when they change their
My Card, your card changes too, the next time they are
online.

· Right-click a buddy → Add to Address Book
· Mail compose → To: prefers Address Book entries
· My Card… tells everyone you meet how to reach you

Edit, delete, or keep this card around as a reference.`,
    createdAt: now(),
    updatedAt: now(),
  };
}

function seedDeck(): AddressBookCard[] {
  const at = now();
  const seeds = [
    {
      title: "Ada Lovelace",
      body: "+44 20 7946 0958\nAnalytical Engine consultancy\n10 St James's Square, London",
    },
    {
      title: "Grace Hopper",
      body: "(202) 555-0144\nCOBOL · Compilers\nDC office — back wall, by the nanosecond",
    },
    {
      title: "Hedy Lamarr",
      body: "(310) 555-0173\nFrequency-hopping spread spectrum\nLeave message w/ studio",
    },
    {
      title: "Margaret Hamilton",
      body: "(617) 555-0102\nMIT Instrumentation Lab\nAsk re: priority displays + the LM",
    },
    {
      title: "Radia Perlman",
      body: "(781) 555-0119\nSpanning Tree / network protocols\nBest reached by email",
    },
    {
      title: "Shafi Goldwasser",
      body: "(617) 555-0167\nCryptography · zero-knowledge\nMIT CSAIL — Stata Center",
    },
  ];
  return seeds.map((s) => ({ id: newCardId(), createdAt: at, updatedAt: at, ...s }));
}

async function ensureFolder(): Promise<void> {
  // mkdir is idempotent at the userFS layer. The icon xattr is set on
  // fresh creates and backfilled onto pre-existing icon-less folders.
  await vfsMkdir(folderPath(), { icon: appFolderIcon("px-contact") });
}

async function loadOnce(): Promise<AddressBookCard[]> {
  await ensureFolder();
  const existing = await vfsStat(filePath()).catch(() => null);
  if (existing) {
    if (existing.id === undefined) throw new Error("Address book has no writable inode");
    inodeId = existing.id;
    const rec = await readById(existing.id);
    snapshot = parseAddressBook(rec.body);
    rebuild();
    return snapshot;
  }
  const initial = [welcomeCard(), ...seedDeck()];
  const created = await vfsWrite(filePath(), {
    type: "card",
    creator: "cards",
    mime: "application/json",
    body: JSON.stringify({ cards: initial }),
  });
  inodeId = created.id ?? null;
  snapshot = initial;
  rebuild();
  return snapshot;
}

/** Every card, reading the file the first time. */
export function load(): Promise<AddressBookCard[]> {
  const transport = contactsWorkerTransport();
  if (transport) {
    return transport.load().then((loaded) => {
      snapshot = loaded.map((c) => ({ ...c }));
      rebuild(false);
      return snapshot;
    });
  }
  if (!loadPromise) loadPromise = loadOnce();
  // The cards as they are now, not as the first read found them: a window
  // opened after an edit must see it.
  return loadPromise.then(() => snapshot.slice());
}

async function persist(): Promise<void> {
  if (!inodeId) await load();
  if (inodeId === null) throw new Error("Address book has no writable inode");
  await writeById(inodeId, {
    type: "card",
    creator: "cards",
    mime: "application/json",
    body: JSON.stringify({ cards: snapshot }),
  });
}

/** Adds a card, or changes the one `update.id` names. */
export async function upsert(update: ContactUpdate): Promise<AddressBookCard> {
  const transport = contactsWorkerTransport();
  if (transport) {
    const next = await transport.upsert(update);
    await load();
    return next;
  }
  await load();
  const prev = update.id ? (byId.get(update.id) ?? null) : null;
  const next = applyUpdate(prev, update, now());
  if (prev) snapshot = snapshot.map((c) => (c.id === prev.id ? next : c));
  else snapshot = [...snapshot, next];
  rebuild();
  await persist();
  return next;
}

/** Removes the card with this id (a card it does not hold is left alone). */
export async function remove(cardId: string): Promise<void> {
  const transport = contactsWorkerTransport();
  if (transport) {
    await transport.remove(cardId);
    await load();
    return;
  }
  await load();
  if (!byId.has(cardId)) return;
  snapshot = snapshot.filter((c) => c.id !== cardId);
  rebuild();
  await persist();
}

/** Every card, as last loaded. */
export function getAll(): AddressBookCard[] {
  return snapshot.slice();
}

/** The card with this id, or null. */
export function findById(id: string): AddressBookCard | null {
  return byId.get(id) || null;
}

/** The card linked to this YoreNet key, or null. */
export function findByPubkey(pubkey: string): AddressBookCard | null {
  return byKey.get(normalizeKey(pubkey)) || null;
}

/** Records what the person behind `pubkey` publishes now (presence's
 *  `follow.ts`, on main only): the linked card's published copy follows,
 *  and its title too while it is still their name. True when it changed. */
export async function notePublished(
  pubkey: string,
  card: ContactCard | null,
  screenName: string,
): Promise<boolean> {
  if (contactsWorkerTransport()) return false;
  await load();
  const prev = byKey.get(normalizeKey(pubkey));
  if (!prev) return false;
  const next = publishedUpdate(prev, card, screenName, now());
  if (!next) return false;
  snapshot = snapshot.map((c) => (c.id === prev.id ? next : c));
  rebuild();
  await persist();
  return true;
}

/** Forget the loaded copy (tests). */
export function resetContactsForTests(): void {
  loadPromise = null;
  inodeId = null;
  snapshot = [];
  rebuild(false);
}
