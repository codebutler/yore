// Address Book — canonical "people directory" data layer. Cards UI consumes
// this, but Buzz and Mail also lazy-import it for read-only lookups to
// route an incoming pubkey to a human-friendly card. Storage is a single
// VFS file at /Home/Library/Cards/Address Book.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  appFolderIcon,
} from "./vfs/index.js";
import { emit as busEmit } from "./bus.js";

export const TOPIC_ADDRESS_BOOK_CHANGED = "cb.address-book.changed";

const FOLDER_PATH = "/Home/Library/Cards";
const FILE_PATH = "/Home/Library/Cards/Address Book";

let loadPromise: Promise<any> | null = null;
let inodeId: any = null;
let snapshot: any[] = [];
const byBuddies = new Map();
const byMail = new Map();
const byId = new Map();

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

function welcomeCard() {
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

function seedDeck() {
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

function parseRecord(rec: { body: any }) {
  if (!rec) return null;
  try {
    const parsed = JSON.parse(rec.body || '{"cards":[]}');
    return Array.isArray(parsed?.cards) ? parsed.cards : [];
  } catch {
    return [];
  }
}

async function ensureFolder() {
  // mkdir is idempotent at the userFS layer. The icon xattr is set on
  // fresh creates and backfilled onto pre-existing icon-less folders.
  await vfsMkdir(FOLDER_PATH, { icon: appFolderIcon("px-contact") });
}

async function loadOnce() {
  await ensureFolder();
  const existing = await vfsStat(FILE_PATH).catch(() => null);
  if (existing) {
    inodeId = existing.id;
    const rec = await readById(inodeId);
    snapshot = parseRecord(rec) || [];
    rebuildIndices();
    return snapshot;
  }
  const initial = [welcomeCard(), ...seedDeck()];
  const created = await vfsWrite(FILE_PATH, {
    type: "card",
    creator: "cards",
    mime: "application/json",
    body: JSON.stringify({ cards: initial }),
  });
  inodeId = created.id;
  snapshot = initial;
  rebuildIndices();
  return snapshot;
}

export function load() {
  if (!loadPromise) loadPromise = loadOnce();
  return loadPromise;
}

async function persist() {
  if (!inodeId) await load();
  await writeById(inodeId, {
    type: "card",
    creator: "cards",
    mime: "application/json",
    body: JSON.stringify({ cards: snapshot }),
  });
}

export async function save(cards: any[]) {
  await load();
  snapshot = cards.map((c: any) => ({ ...c }));
  rebuildIndices();
  await persist();
  busEmit(TOPIC_ADDRESS_BOOK_CHANGED);
}

export async function upsert(card: {
  title?: string;
  mailPubkey?: string;
  id?: any;
  createdAt?: any;
}) {
  await load();
  const now = Date.now();
  let next;
  if (card.id && byId.has(card.id)) {
    const idx = snapshot.findIndex((c) => c.id === card.id);
    next = { ...snapshot[idx], ...card, updatedAt: now };
    snapshot[idx] = next;
  } else {
    next = {
      id: card.id || newCardId(),
      title: "",
      body: "",
      ...card,
      createdAt: card.createdAt || now,
      updatedAt: now,
    };
    snapshot.push(next);
  }
  rebuildIndices();
  await persist();
  busEmit(TOPIC_ADDRESS_BOOK_CHANGED);
  return next;
}

export async function remove(cardId: any) {
  await load();
  const idx = snapshot.findIndex((c) => c.id === cardId);
  if (idx < 0) return;
  snapshot.splice(idx, 1);
  rebuildIndices();
  await persist();
  busEmit(TOPIC_ADDRESS_BOOK_CHANGED);
}

export function getAll() {
  return snapshot.slice();
}

export function findById(id: any) {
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
