// Per-instance web-server config: which folder is your site (the docroot),
// its display name, and whether you're serving. The machine identity
// peers see (hostname + pubkey) is shared with file-sharing — we reuse
// js/net-fs/identity.js — so a peer's file shares and their web site show
// the same computer name. Only the web-specific bits live here, in the
// net-web IndexedDB DB (`cb-netweb`, store `config`, key `me`).

import { property as busProperty } from "../bus.js";
import { getIdentity } from "../net-fs/identity.js";
import { openDB } from "./db.js";

const STORE = "config";
const KEY = "me";

// No site until one is seeded (system-defaults) or the user creates one,
// so a fresh install doesn't advertise an empty server. servingEnabled
// defaults on, but isServing() also requires a siteRoot.
export const DEFAULT_SITE_ROOT = null;
export const DEFAULT_SITE_NAME = "";

export const TOPIC_SITE_ROOT = "cb.netweb.site-root";
export const TOPIC_SITE_NAME = "cb.netweb.site-name";
export const TOPIC_SERVING_ENABLED = "cb.netweb.enabled";
export const siteRootProp = busProperty(TOPIC_SITE_ROOT, DEFAULT_SITE_ROOT);
export const siteNameProp = busProperty(TOPIC_SITE_NAME, DEFAULT_SITE_NAME);
export const servingEnabledProp = busProperty(TOPIC_SERVING_ENABLED, true);

let cached = null;

async function readRecord() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}

async function writeRecord(rec) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(rec, KEY);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export async function getConfig() {
  if (cached) return cached;
  let rec = await readRecord();
  if (!rec) {
    rec = {
      siteRoot: DEFAULT_SITE_ROOT,
      siteName: DEFAULT_SITE_NAME,
      servingEnabled: true,
      createdTs: Date.now(),
    };
    await writeRecord(rec);
  } else {
    let dirty = false;
    if (typeof rec.servingEnabled !== "boolean") {
      rec.servingEnabled = true;
      dirty = true;
    }
    if (typeof rec.siteName !== "string") {
      rec.siteName = DEFAULT_SITE_NAME;
      dirty = true;
    }
    if (typeof rec.siteRoot !== "string" && rec.siteRoot !== null) {
      rec.siteRoot = DEFAULT_SITE_ROOT;
      dirty = true;
    }
    if (dirty) await writeRecord(rec);
  }
  cached = rec;
  siteRootProp.set(rec.siteRoot ?? null);
  siteNameProp.set(rec.siteName ?? "");
  servingEnabledProp.set(rec.servingEnabled !== false);
  return cached;
}

export async function getSiteRoot() {
  await getConfig();
  return siteRootProp.get();
}
export function getSiteRootSync() {
  return siteRootProp.get();
}
export async function setSiteRoot(path) {
  if (!cached) await getConfig();
  cached.siteRoot = path || null;
  await writeRecord(cached);
  siteRootProp.set(cached.siteRoot);
  return cached.siteRoot;
}

export async function getSiteName() {
  await getConfig();
  return siteNameProp.get();
}
export async function setSiteName(name) {
  if (!cached) await getConfig();
  cached.siteName = typeof name === "string" ? name : "";
  await writeRecord(cached);
  siteNameProp.set(cached.siteName);
  return cached.siteName;
}

export async function getServingEnabled() {
  await getConfig();
  return servingEnabledProp.get();
}
export function getServingEnabledSync() {
  return servingEnabledProp.get();
}
export async function setServingEnabled(enabled) {
  if (!cached) await getConfig();
  cached.servingEnabled = !!enabled;
  await writeRecord(cached);
  servingEnabledProp.set(cached.servingEnabled);
  return cached.servingEnabled;
}

// Combined identity for presence + UI: machine hostname/pubkey + site bits.
export async function getWebIdentity() {
  const id = await getIdentity();
  const cfg = await getConfig();
  return {
    hostname: id.hostname,
    pubkey: id.pubkey,
    siteName: cfg.siteName || "",
    siteRoot: cfg.siteRoot || null,
    servingEnabled: cfg.servingEnabled !== false,
  };
}

// Actually serving = master switch on AND a site folder configured.
export function isServingSync() {
  return servingEnabledProp.get() && !!siteRootProp.get();
}
