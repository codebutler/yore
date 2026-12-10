// Address Book — canonical "people directory" data layer. Cards UI consumes
// this, but Buzz and Mail also lazy-import it for read-only lookups to
// route an incoming pubkey to a human-friendly card. Storage is a single
// VFS file, "Address Book" in the Cards app's data folder.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  appFolderIcon,
  appDataFolder,
} from "./files.ts";
import { emit as busEmit } from "./bus.ts";

// bus.emit's payload is optional at runtime; sdk/system/bus.ts is mid-conversion —
// retype locally for this module's payload-less change signal.
const emitSignal = busEmit as (topic: string, payload?: unknown) => void;

export const TOPIC_ADDRESS_BOOK_CHANGED = "yore.address-book.changed";

// Canonical card shape — Cards' own `Card` (apps/cards/store.ts) mirrors
// this structurally rather than importing it (apps must not depend on a
// sibling app's internals, but address-book.ts is the shared service both
// consume, so this is the source of truth for the shape).
export type { AddressBookCard } from "./contacts/internal/model.ts";
import { parseAddressBook, type AddressBookCard } from "./contacts/internal/model.ts";
import { contactsWorkerTransport } from "./contacts/internal/transport.ts";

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
const byBuddies = new Map<string, AddressBookCard>();
const byMail = new Map<string, AddressBookCard>();
const byId = new Map<string, AddressBookCard>();

function rebuildIndices() {
  byBuddies.clear();
  byMail.clear();
  byId.clear();
  for (const c of snapshot) {
    byId.set(c.id, c);
    if (c.buddiesPubkey) byBuddies.set(c.buddiesPubkey.toLowerCase(), c);
    if (c.mailPubkey) byMail.set(c.mailPubkey.toLowerCase(), c);
  }
}

function newCardId() {
  return "c_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function welcomeCard(): AddressBookCard {
  return {
    id: newCardId(),
    title: "Welcome to your Address Book",
    body: `This is your Address Book.

Each card represents a person. Link a card to a Buzz
pubkey for live chat, a Mail pubkey for async messaging,
or both — Cards becomes the one place where they line up
to a single name.

· Right-click a buddy → Add to Address Book
· Mail compose → To: prefers Address Book entries
· Per-card actions: Send Mail, Open Chat, Copy pubkey

Edit, delete, or keep this card around as a reference.`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function seedDeck(): AddressBookCard[] {
  const now = Date.now();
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
  return seeds.map((s) => ({ id: newCardId(), createdAt: now, updatedAt: now, ...s }));
}

async function ensureFolder() {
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
    rebuildIndices();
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
  rebuildIndices();
  return snapshot;
}

export function load(): Promise<AddressBookCard[]> {
  const transport = contactsWorkerTransport();
  if (transport) {
    return transport.load().then((cards) => {
      snapshot = cards.map((c) => ({ ...c }));
      rebuildIndices();
      return snapshot;
    });
  }
  if (!loadPromise) loadPromise = loadOnce();
  return loadPromise;
}

async function persist() {
  if (!inodeId) await load();
  if (inodeId === null) throw new Error("Address book has no writable inode");
  await writeById(inodeId, {
    type: "card",
    creator: "cards",
    mime: "application/json",
    body: JSON.stringify({ cards: snapshot }),
  });
}

export async function save(cards: AddressBookCard[]) {
  const transport = contactsWorkerTransport();
  if (transport) {
    snapshot = cards.map((c) => ({ ...c }));
    rebuildIndices();
    await transport.save(snapshot);
    return;
  }
  await load();
  snapshot = cards.map((c) => ({ ...c }));
  rebuildIndices();
  await persist();
  emitSignal(TOPIC_ADDRESS_BOOK_CHANGED);
}

export async function upsert(card: Partial<AddressBookCard>): Promise<AddressBookCard> {
  const transport = contactsWorkerTransport();
  if (transport) {
    const next = await transport.upsert(card);
    await load();
    return next;
  }
  await load();
  const now = Date.now();
  let next: AddressBookCard;
  if (card.id && byId.has(card.id)) {
    const idx = snapshot.findIndex((c) => c.id === card.id);
    const prev = snapshot[idx];
    if (!prev) throw new Error(`Address book index ${String(idx)} has no card`);
    // Explicit id/title/body pin the merge to AddressBookCard's required
    // (non-optional) fields — a plain `{ ...prev, ...card }` would widen
    // their inferred type to `string | undefined` because `card` (a
    // Partial) spreads its optional versions last.
    next = {
      ...prev,
      ...card,
      id: prev.id,
      title: card.title ?? prev.title,
      body: card.body ?? prev.body,
      updatedAt: now,
    };
    snapshot[idx] = next;
  } else {
    next = {
      ...card,
      id: card.id || newCardId(),
      title: card.title ?? "",
      body: card.body ?? "",
      createdAt: card.createdAt || now,
      updatedAt: now,
    };
    snapshot.push(next);
  }
  rebuildIndices();
  await persist();
  emitSignal(TOPIC_ADDRESS_BOOK_CHANGED);
  return next;
}

export async function remove(cardId: string) {
  const transport = contactsWorkerTransport();
  if (transport) {
    await transport.remove(cardId);
    await load();
    return;
  }
  await load();
  const idx = snapshot.findIndex((c) => c.id === cardId);
  if (idx < 0) return;
  snapshot.splice(idx, 1);
  rebuildIndices();
  await persist();
  emitSignal(TOPIC_ADDRESS_BOOK_CHANGED);
}

export function getAll(): AddressBookCard[] {
  return snapshot.slice();
}

export function findById(id: string): AddressBookCard | null {
  return byId.get(id) || null;
}

export function findByBuddiesPubkey(pk: string) {
  if (!pk) return null;
  return byBuddies.get(pk.toLowerCase()) || null;
}

export function findByMailPubkey(pk: string) {
  if (!pk) return null;
  return byMail.get(pk.toLowerCase()) || null;
}
