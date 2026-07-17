import { autogenScreenName } from "../screen-names.ts";

const DB_NAME = "cb-mail";
const DB_VERSION = 1;
const STORE = "identity";
const KEY = "me";

interface MailIdentity {
  signingPubkey: string;
  signingPrivateKey: CryptoKey;
  screenName: string;
}

interface MailIdentityRecord {
  signingPubkey: string;
  signingPrivKey: ArrayBuffer | Uint8Array;
  screenName: string;
  createdTs: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let cached: MailIdentity | null = null;
let loadPromise: Promise<MailIdentity> | null = null; // in-flight loadOrCreate(), shared by concurrent callers

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(mode: IDBTransactionMode = "readonly") {
  const db = await openDb();
  return db.transaction(STORE, mode).objectStore(STORE);
}

function reqP<T = unknown>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function bytesToHex(bytes: Iterable<number> | ArrayLike<number>) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function exportRaw(key: CryptoKey) {
  const buf = await crypto.subtle.exportKey("raw", key);
  return new Uint8Array(buf);
}

async function exportPkcs8(key: CryptoKey) {
  const buf = await crypto.subtle.exportKey("pkcs8", key);
  return new Uint8Array(buf);
}

async function generateKeypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pub = await exportRaw(kp.publicKey);
  const priv = await exportPkcs8(kp.privateKey);
  return {
    signingPubkey: bytesToHex(pub),
    signingPrivKey: priv,
  };
}

export async function loadOrCreate(): Promise<MailIdentity> {
  if (cached) return cached;
  // Share one in-flight load across concurrent callers; otherwise a first-run
  // race generates two keypairs and the last put() wins (mail identity churn).
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const store = await tx();
    let rec = await reqP<MailIdentityRecord>(store.get(KEY));
    if (!rec) {
      const kp = await generateKeypair();
      rec = {
        ...kp,
        screenName: autogenScreenName(),
        createdTs: Date.now(),
      };
      const w = await tx("readwrite");
      await reqP(w.put(rec, KEY));
    }
    cached = await rehydrate(rec);
    return cached;
  })();
  return loadPromise;
}

async function rehydrate(rec: MailIdentityRecord): Promise<MailIdentity> {
  const signingPrivateKey = await crypto.subtle.importKey(
    "pkcs8",
    rec.signingPrivKey as BufferSource,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  return {
    signingPubkey: rec.signingPubkey,
    signingPrivateKey,
    screenName: rec.screenName,
  };
}

export function current() {
  if (!cached) throw new Error("mail identity not loaded — call loadOrCreate first");
  return cached;
}

export { bytesToHex, hexToBytes };
