// local-ca.ts — Per-profile Local Root CA persistence and on-demand leaf
// certificate minting/caching for *.yore.internal TLS termination.
//
// Zero Node-only runtime deps; persists via sdk/platform/storage.ts (localStorage
// seam) and falls back cleanly to in-memory when storage is unavailable.

import { readLocalStorage, writeLocalStorage } from "../../../../platform/storage.ts";
import {
  DEFAULT_TLS_ZONES,
  generateLocalCa,
  isAllowedTlsHostname,
  loadLocalCaFromStored,
  mintLeafCertificate,
  normalizeTlsHostname,
  type LocalCa,
  type MintedLeafCert,
  type StoredLocalCa,
} from "./tls-x509.ts";

export const LOCAL_CA_STORAGE_KEY = "yore.vnet.localCa.v1";
export const LOCAL_CA_HTTP_PATH = "/.yore/ca.pem";
export const LOCAL_CA_FILENAME = "yore-local-ca.pem";

const DEFAULT_MAX_LEAF_CACHE = 256;
const CA_REFRESH_MARGIN_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const LEAF_REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000; // 1 day

export interface LocalCaStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export interface LocalCaStoreOptions {
  storage?: LocalCaStorage;
  storageKey?: string;
  allowedZones?: readonly string[];
  maxCacheEntries?: number;
  now?: () => Date;
}

export interface LocalCaStore {
  getCa(): Promise<LocalCa>;
  getCaPem(): Promise<string>;
  getLeafCert(
    hostname: string,
    opts?: { allowedZones?: readonly string[] },
  ): Promise<MintedLeafCert>;
  cacheSize(): number;
  reset(): void;
}

function isStoredLocalCa(value: unknown): value is StoredLocalCa {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec["version"] === 1 &&
    typeof rec["certPem"] === "string" &&
    rec["certPem"].includes("-----BEGIN CERTIFICATE-----") &&
    typeof rec["privateKeyJwk"] === "object" &&
    rec["privateKeyJwk"] !== null &&
    typeof rec["createdAt"] === "number" &&
    typeof rec["expiresAt"] === "number" &&
    typeof rec["commonName"] === "string" &&
    typeof rec["organization"] === "string"
  );
}

/** Create an isolated Local CA store (also backs the default per-profile singleton). */
export function createLocalCaStore(opts: LocalCaStoreOptions = {}): LocalCaStore {
  const storage: LocalCaStorage = opts.storage ?? {
    get: (k) => readLocalStorage(k),
    set: (k, v) => {
      writeLocalStorage(k, v);
    },
  };
  const storageKey = opts.storageKey ?? LOCAL_CA_STORAGE_KEY;
  const defaultZones = opts.allowedZones ?? DEFAULT_TLS_ZONES;
  const maxCache = opts.maxCacheEntries ?? DEFAULT_MAX_LEAF_CACHE;
  const nowFn = opts.now ?? (() => new Date());

  let caPromise: Promise<LocalCa> | null = null;
  const leafCache = new Map<string, MintedLeafCert>();
  const inflightLeaves = new Map<string, Promise<MintedLeafCert>>();

  async function loadOrCreateCa(): Promise<LocalCa> {
    const now = nowFn();
    const raw = storage.get(storageKey);
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isStoredLocalCa(parsed) && parsed.expiresAt - now.getTime() > CA_REFRESH_MARGIN_MS) {
          return await loadLocalCaFromStored(parsed);
        }
      } catch {
        // Corrupted or incompatible stored CA — regenerate below.
      }
    }
    const created = await generateLocalCa({ now });
    try {
      storage.set(storageKey, JSON.stringify(created.stored));
    } catch {
      // Best-effort persistence (private mode / read-only storage).
    }
    return created;
  }

  function getCa(): Promise<LocalCa> {
    if (!caPromise) {
      caPromise = loadOrCreateCa().catch((err: unknown) => {
        caPromise = null;
        throw err;
      });
    }
    return caPromise;
  }

  async function getCaPem(): Promise<string> {
    return (await getCa()).certPem;
  }

  function evictIfNeeded(): void {
    while (leafCache.size > maxCache) {
      const oldestKey = leafCache.keys().next().value;
      if (oldestKey === undefined) break;
      leafCache.delete(oldestKey);
    }
  }

  async function getLeafCert(
    hostname: string,
    callOpts: { allowedZones?: readonly string[] } = {},
  ): Promise<MintedLeafCert> {
    const zones = callOpts.allowedZones ?? defaultZones;
    const normalized = normalizeTlsHostname(hostname);
    if (!isAllowedTlsHostname(normalized, zones)) {
      throw new Error(`local-ca: hostname "${hostname}" is not under an allowed TLS zone`);
    }

    const nowMs = nowFn().getTime();
    const cached = leafCache.get(normalized);
    if (cached && cached.expiresAt - nowMs > LEAF_REFRESH_MARGIN_MS) {
      // Refresh LRU insertion order.
      leafCache.delete(normalized);
      leafCache.set(normalized, cached);
      return cached;
    }

    const existing = inflightLeaves.get(normalized);
    if (existing) return existing;

    const minting = (async () => {
      const ca = await getCa();
      const minted = await mintLeafCertificate(ca, normalized, {
        allowedZones: zones,
        now: nowFn(),
      });
      leafCache.set(normalized, minted);
      evictIfNeeded();
      return minted;
    })();

    inflightLeaves.set(normalized, minting);
    try {
      return await minting;
    } finally {
      inflightLeaves.delete(normalized);
    }
  }

  return {
    getCa,
    getCaPem,
    getLeafCert,
    cacheSize: () => leafCache.size,
    reset() {
      caPromise = null;
      leafCache.clear();
      inflightLeaves.clear();
    },
  };
}

const defaultStore = createLocalCaStore();

export function getLocalCa(): Promise<LocalCa> {
  return defaultStore.getCa();
}

export function getLocalCaPem(): Promise<string> {
  return defaultStore.getCaPem();
}

export function getLeafCertForHostname(
  hostname: string,
  opts?: { allowedZones?: readonly string[] },
): Promise<MintedLeafCert> {
  return defaultStore.getLeafCert(hostname, opts);
}

/** Test-only: clear the in-memory singleton CA and leaf certificate cache. */
export function resetLocalCaForTests(): void {
  defaultStore.reset();
}
