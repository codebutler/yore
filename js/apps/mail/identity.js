import { autogenScreenName } from '../buddies/names.js';

const DB_NAME = 'cb-mail';
const DB_VERSION = 1;
const STORE = 'identity';
const KEY = 'me';

let dbPromise = null;
let cached = null;

function openDb() {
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

async function tx(mode = 'readonly') {
  const db = await openDb();
  return db.transaction(STORE, mode).objectStore(STORE);
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function exportRaw(key) {
  const buf = await crypto.subtle.exportKey('raw', key);
  return new Uint8Array(buf);
}

async function exportPkcs8(key) {
  const buf = await crypto.subtle.exportKey('pkcs8', key);
  return new Uint8Array(buf);
}

async function generateKeypair() {
  const kp = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(
    { name: 'Ed25519' },
    true,
    ['sign', 'verify']
  ));
  const pub = await exportRaw(kp.publicKey);
  const priv = await exportPkcs8(kp.privateKey);
  return {
    signingPubkey: bytesToHex(pub),
    signingPrivKey: priv,
  };
}

export async function loadOrCreate() {
  if (cached) return cached;
  const store = await tx();
  let rec = await reqP(store.get(KEY));
  if (!rec) {
    const kp = await generateKeypair();
    rec = {
      ...kp,
      screenName: autogenScreenName(),
      createdTs: Date.now(),
    };
    const w = await tx('readwrite');
    await reqP(w.put(rec, KEY));
  }
  cached = await rehydrate(rec);
  return cached;
}

async function rehydrate(rec) {
  const signingPrivateKey = await crypto.subtle.importKey(
    'pkcs8',
    rec.signingPrivKey,
    { name: 'Ed25519' },
    false,
    ['sign']
  );
  return {
    signingPubkey: rec.signingPubkey,
    signingPrivateKey,
    screenName: rec.screenName,
  };
}

export function current() {
  if (!cached) throw new Error('mail identity not loaded — call loadOrCreate first');
  return cached;
}

export async function setScreenName(name) {
  if (!cached) await loadOrCreate();
  cached.screenName = name;
  const store = await tx('readwrite');
  const rec = await reqP(store.get(KEY));
  rec.screenName = name;
  await reqP(store.put(rec, KEY));
}

export { bytesToHex, hexToBytes };
