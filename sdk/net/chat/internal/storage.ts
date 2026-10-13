import { createBrowserDatabaseCache } from "../../../system/database.ts";

// The chat store: one IndexedDB ("yore-chat") of buddies, messages (IMs
// under `dm:<pubkey>`, room lines under `room:<slug>`), room meta, and
// witnessed warnings. The room coordinator (sdk/net/chat/internal/rooms.ts)
// and Buzz write what goes in; Buzz reads it through sdk/net/chat/store.ts. The legacy `identity` object store
// is preserved here for backwards compatibility (existing installs
// keep their keypair record there until sdk/system/identity/internal/identity-storage.js
// migrates it on first read into the new yore-identity DB). No external
// dependency — small inlined helpers around the native API.

import type { MessageBody } from "../message.ts";
import type { SignedProof } from "../../../system/proof.ts";

const DB_NAME = "yore-chat";
const DB_VERSION = 1;

// A message's body, as persisted: the wire shape IMs and room lines share.
type StoredBody = MessageBody;

export interface StoredMessage {
  scope: string;
  ts: number;
  msgId: string;
  direction: string;
  fromPubkey: string;
  body: StoredBody;
  screenName?: string;
  local?: boolean;
  state?: string;
  proof?: SignedProof;
  signedTs?: number;
}

export interface BuddyRecord {
  pubkey: string;
  screenName: string;
  addedTs: number;
  notes: string;
  blocked: boolean;
}

export interface WarningRecord {
  target: string;
  signer: string;
  ts: number;
}

const openDb = createBrowserDatabaseCache(
  () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("identity")) {
          db.createObjectStore("identity");
        }
        if (!db.objectStoreNames.contains("buddies")) {
          db.createObjectStore("buddies"); // key = pubkey hex
        }
        if (!db.objectStoreNames.contains("messages")) {
          // key = [scope, ts] where scope is 'dm:<pubkey>' or 'room:<slug>'
          const s = db.createObjectStore("messages", { keyPath: ["scope", "ts"] });
          s.createIndex("by-scope", "scope");
        }
        if (!db.objectStoreNames.contains("roomMeta")) {
          db.createObjectStore("roomMeta"); // key = slug
        }
        if (!db.objectStoreNames.contains("warnings")) {
          // key = [targetPubkey, signerPubkey, ts]
          const s = db.createObjectStore("warnings", { keyPath: ["target", "signer", "ts"] });
          s.createIndex("by-target", "target");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }),
);

function tx(store: string, mode: IDBTransactionMode = "readonly"): Promise<IDBObjectStore> {
  return openDb().then((db) => db.transaction(store, mode).objectStore(store));
}

function reqP<T = unknown>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getBuddy(pubkey: string) {
  return reqP((await tx("buddies")).get(pubkey));
}

export async function setBuddy(
  pubkey: string,
  rec: { screenName: string; addedTs: number; notes: string; blocked: boolean },
) {
  return reqP((await tx("buddies", "readwrite")).put(rec, pubkey));
}

export async function removeBuddy(pubkey: string) {
  return reqP((await tx("buddies", "readwrite")).delete(pubkey));
}

export async function allBuddies(): Promise<BuddyRecord[]> {
  const store = await tx("buddies");
  return new Promise((resolve, reject) => {
    const out: BuddyRecord[] = [];
    const req = store.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve(out);
      out.push({ pubkey: cur.key as string, ...cur.value });
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function addMessage(
  scope: string,
  ts: number,
  rec: {
    msgId: string;
    direction: string;
    fromPubkey: string;
    body: StoredBody;
    screenName?: string;
    local?: boolean;
    state?: string;
    proof?: SignedProof;
    signedTs?: number;
  },
) {
  return reqP((await tx("messages", "readwrite")).put({ scope, ts, ...rec }));
}

export async function updateMessage(scope: string, ts: number, patch: { state: string }) {
  const store = await tx("messages", "readwrite");
  const existing = await reqP(store.get([scope, ts]));
  if (!existing) return;
  return reqP(store.put({ ...existing, ...patch }));
}

export async function getMessage(scope: string, ts: number) {
  return reqP((await tx("messages")).get([scope, ts]));
}

export async function messagesFor(
  scope: string,
  { sinceTs = 0, limit = 1000 }: { sinceTs?: number; limit?: number } = {},
): Promise<StoredMessage[]> {
  const store = await tx("messages");
  return new Promise((resolve, reject) => {
    const out: StoredMessage[] = [];
    const range = IDBKeyRange.bound([scope, sinceTs], [scope, Number.MAX_SAFE_INTEGER]);
    const req = store.openCursor(range, "prev");
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || out.length >= limit) return resolve(out.reverse());
      out.push(cur.value);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function pruneMessages(scope: string, keep = 1000) {
  const store = await tx("messages", "readwrite");
  const all = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const out: IDBValidKey[] = [];
    const range = IDBKeyRange.bound([scope, 0], [scope, Number.MAX_SAFE_INTEGER]);
    const req = store.openCursor(range);
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve(out);
      out.push(cur.primaryKey);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
  if (all.length <= keep) return;
  const toDelete = all.slice(0, all.length - keep);
  for (const k of toDelete) await reqP(store.delete(k));
}

export async function getRoomMeta(slug: string) {
  return reqP((await tx("roomMeta")).get(slug));
}

export async function setRoomMeta(
  slug: string,
  rec: {
    latestTopic?: string | null;
    mutedPubkeys?: string[];
    founderPubkey?: string | null;
    ops?: string[];
    createdTs?: number | null;
    isCurated?: boolean;
  },
) {
  return reqP((await tx("roomMeta", "readwrite")).put(rec, slug));
}

export async function recordWarning(target: string, signer: string, ts: number) {
  return reqP((await tx("warnings", "readwrite")).put({ target, signer, ts }));
}

export async function warningsFor(target: string): Promise<WarningRecord[]> {
  const store = await tx("warnings");
  const idx = store.index("by-target");
  return new Promise((resolve, reject) => {
    const out: WarningRecord[] = [];
    const req = idx.openCursor(IDBKeyRange.only(target));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return resolve(out);
      out.push(cur.value);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}
