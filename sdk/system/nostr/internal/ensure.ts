// sdk/system/nostr/internal/ensure.ts — NDK singleton (or mock pool). Lazy; not at desktop boot.

import { promiseFrom } from "../../../std/promise.ts";
import { loadOrCreate, requireCurrent, signBytes } from "../../identity/internal/keys.ts";
import { nativeNostrCache } from "../../../platform/nostr-cache-host.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { userRelays } from "./relays.ts";
import { createMockPool, isMockNostrEnabled, type MockPool, type MockNostrEvent } from "./mock.ts";
import {
  nip19 as nip19Raw,
  nip21 as nip21Raw,
} from "../../../../vendor/nostr-tools/nostr-tools.mjs";

const nip19 = nip19Raw as {
  npubEncode: (hex: string) => string;
  decode: (s: string) => { type: string; data: unknown };
};

const nip21 = nip21Raw as {
  parse: (uri: string) => { uri: string; value: string; decoded: { type: string; data: unknown } };
  test: (value: string) => boolean;
};

export type { MockNostrEvent };

export interface NostrNote {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface NostrFilter {
  kinds?: number[];
  authors?: string[];
  ids?: string[];
  since?: number;
  until?: number;
  limit?: number;
  "#p"?: string[];
  "#e"?: string[];
  "#t"?: string[];
  search?: string;
}

export interface NostrHandle {
  pubkey: string;
  npub: string;
  mock: boolean;
  publish(partial: {
    kind: number;
    content?: string;
    tags?: string[][];
    created_at?: number;
  }): Promise<NostrNote>;
  subscribe(filters: NostrFilter[], onEvent: (ev: NostrNote) => void): () => void;
  /** `mustAnswer`: reject when no relay said it had given all it has. */
  query(filters: NostrFilter[], mustAnswer?: boolean): Promise<NostrNote[]>;
  /** NDK instance when not mocking — typed loosely for optional advanced use. */
  ndk: unknown;
  messenger: unknown;
}

let handlePromise: Promise<NostrHandle> | null = null;
/** Whether NDK could not start, and the network in memory stands in for it. */
let fellBack = false;

function toNote(ev: {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags?: string[][] | null;
  content: string;
  sig: string;
}): NostrNote {
  return {
    id: ev.id,
    pubkey: ev.pubkey,
    created_at: ev.created_at,
    kind: ev.kind,
    tags: ev.tags || [],
    content: ev.content || "",
    sig: ev.sig,
  };
}

async function buildMock(): Promise<NostrHandle> {
  await loadOrCreate();
  const me = requireCurrent();
  const pool: MockPool = createMockPool({
    pubkey: me.nostrPubkey,
    async sign(id) {
      return bytesToHex(await signBytes(me.nostrPrivKey, hexToBytes(id)));
    },
  });
  const npub = nip19.npubEncode(me.nostrPubkey);
  return {
    pubkey: me.nostrPubkey,
    npub,
    mock: true,
    ndk: null,
    messenger: null,
    async publish(partial) {
      const ev = await pool.publish({
        pubkey: me.nostrPubkey,
        kind: partial.kind,
        content: partial.content || "",
        tags: partial.tags || [],
        created_at: partial.created_at || Math.floor(Date.now() / 1000),
      });
      return toNote(ev);
    },
    subscribe(filters, onEvent) {
      return pool.subscribe(filters, (ev) => {
        onEvent(toNote(ev));
      });
    },
    query(filters) {
      return promiseFrom(() => {
        return pool.query(filters).map(toNote);
      });
    },
  };
}

// Structural view of the pinned NDK event and subscription APIs. NDK fills
// created_at/signature during publish; callbacks deliver validated wire notes.
interface PublishingEvent {
  id: string;
  pubkey: string;
  created_at?: number;
  kind?: number;
  tags: string[][];
  content: string;
  sig?: string;
  publish(): Promise<unknown>;
}
interface NoteSubscription {
  on(event: "event", handler: (event: NostrNote) => void): unknown;
  on(event: "eose", handler: () => void): unknown;
  stop(): void;
}

function noteSubscription(value: unknown): NoteSubscription {
  // The vendored CommonJS EventEmitter base is opaque to TypeScript. Validate
  // its inherited methods without replacing the subscription or its receiver.
  if (
    value === null ||
    typeof value !== "object" ||
    !("on" in value) ||
    typeof value.on !== "function" ||
    !("stop" in value) ||
    typeof value.stop !== "function"
  )
    throw new Error("Invalid Nostr subscription");
  return value as NoteSubscription;
}

async function buildNdk(): Promise<NostrHandle> {
  await loadOrCreate();
  const me = requireCurrent();
  const {
    NDK,
    NDKEvent,
    NDKPrivateKeySigner,
    NDKCacheAdapterDexie,
    NDKMessenger,
    NIP17Protocol,
    MessagesMemoryAdapter,
  } = await import("../../../../vendor/ndk/ndk.mjs");

  const signer = new NDKPrivateKeySigner(me.nostrPrivKey);
  // The browser uses Dexie; native binds its SQLite cache before programs
  // start. Browser rows transferred into the native profile live in that
  // cache, including unpublished and decrypted events.
  const cacheAdapter =
    typeof indexedDB === "undefined"
      ? nativeNostrCache()
      : new NDKCacheAdapterDexie({ dbName: "yore-ndk-cache" });
  const ndk = new NDK({
    explicitRelayUrls: userRelays(),
    signer,
    ...(cacheAdapter ? { cacheAdapter } : {}),
    enableOutboxModel: true,
  });
  await ndk.connect(4000);

  let messenger: unknown = null;
  try {
    messenger = new NDKMessenger(ndk, {
      storage: new MessagesMemoryAdapter(),
      protocol: new NIP17Protocol(ndk),
    });
  } catch (e) {
    console.warn("[nostr] messenger init failed:", e);
  }

  const npub = nip19.npubEncode(me.nostrPubkey);

  return {
    pubkey: me.nostrPubkey,
    npub,
    mock: false,
    ndk,
    messenger,
    async publish(partial) {
      const ev = new NDKEvent(ndk) as PublishingEvent;
      ev.kind = partial.kind;
      ev.content = partial.content || "";
      ev.tags = partial.tags || [];
      if (partial.created_at) ev.created_at = partial.created_at;
      await ev.publish();
      if (ev.created_at === undefined)
        throw new Error("Published Nostr event is missing its timestamp");
      return toNote({
        id: ev.id,
        pubkey: ev.pubkey,
        created_at: ev.created_at,
        kind: ev.kind,
        tags: ev.tags,
        content: ev.content,
        sig: ev.sig || "",
      });
    },
    subscribe(filters, onEvent) {
      const sub = noteSubscription(ndk.subscribe(filters, { closeOnEose: false }));
      const handler = (ev: {
        id: string;
        pubkey: string;
        created_at: number;
        kind: number;
        tags: string[][];
        content: string;
        sig: string;
      }) => {
        onEvent(toNote(ev));
      };
      sub.on("event", handler);
      return () => {
        try {
          sub.stop();
        } catch {
          /* */
        }
      };
    },
    async query(filters, mustAnswer = false) {
      const sub = noteSubscription(ndk.subscribe(filters, { closeOnEose: true }));
      const out: NostrNote[] = [];
      const answered = await new Promise<boolean>((resolve) => {
        sub.on("event", (ev: NostrNote) => out.push(toNote(ev)));
        sub.on("eose", () => {
          resolve(true);
        });
        setTimeout(() => {
          resolve(false);
        }, 3500);
      });
      try {
        sub.stop();
      } catch {
        /* */
      }
      if (mustAnswer && !answered)
        throw Object.assign(new Error("Your Nostr relays did not answer. Try again."), {
          code: "NO_ANSWER",
        });
      return out;
    },
  };
}

/** Lazy NDK (or mock) singleton. Safe to call from Chirp / settings-yorenet. */
export function ensureNostr(): Promise<NostrHandle> {
  if (!handlePromise) {
    fellBack = false;
    handlePromise = (async () => {
      if (isMockNostrEnabled()) return buildMock();
      try {
        return await buildNdk();
      } catch (e) {
        console.warn("[nostr] NDK connect failed, falling back to mock:", e);
        fellBack = true;
        return buildMock();
      }
    })();
  }
  return handlePromise;
}

/** Who the user is on Nostr. It is this computer's to answer: no relay hears
 *  that somebody asked. */
export async function nostrAccount(): Promise<{ pubkey: string; npub: string; mock: boolean }> {
  await loadOrCreate();
  const pubkey = requireCurrent().nostrPubkey;
  return { pubkey, npub: encodeNpub(pubkey), mock: fellBack || isMockNostrEnabled() };
}

/** Release the lazy NDK singleton before a native profile's cache closes.
 * Browser sessions are page-scoped; native desktops can restart in one Bun
 * process with a different profile. */
export async function disposeNostrSession(): Promise<void> {
  const pending = handlePromise;
  handlePromise = null;
  if (!pending) return;
  const handle = await pending;
  const failures: unknown[] = [];
  const messenger = handle.messenger as { destroy?: () => void } | null;
  try {
    messenger?.destroy?.();
  } catch (error) {
    failures.push(error);
  }
  const ndk = handle.ndk as { pool?: { relays?: Map<string, { disconnect(): void }> } } | null;
  for (const relay of ndk?.pool?.relays?.values() ?? [])
    try {
      relay.disconnect();
    } catch (error) {
      failures.push(error);
    }
  if (failures.length) throw new AggregateError(failures, "NDK session shutdown failed");
}

/** Test helper — drop the singleton so the next ensureNostr() rebuilds. */
export function _resetNostrForTests(): void {
  handlePromise = null;
}

/**
 * A public key (hex) as an npub (NIP-19).
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * System.print(Nostr.encodeNpub("00" * 32).startsWith("npub1")) //> true
 * ```
 */
export function encodeNpub(pubkeyHex: string): string {
  return nip19.npubEncode(pubkeyHex);
}

/**
 * The hex public key an npub, nprofile or hex key names, or null when `input` is none of them.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * var npub = Nostr.encodeNpub("ab" * 32)
 * System.print(Nostr.decodeNpubOrHex(npub) == "ab" * 32) //> true
 * System.print(Nostr.decodeNpubOrHex("hello")) //> null
 * ```
 */
export function decodeNpubOrHex(input: string): string | null {
  const s = (input || "").trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return s.toLowerCase();
  try {
    const d = nip19.decode(s);
    if (d.type === "npub" && typeof d.data === "string") return d.data;
    if (d.type === "nprofile" && d.data && typeof d.data === "object" && "pubkey" in d.data) {
      return (d.data as { pubkey: string }).pubkey;
    }
  } catch {
    return null;
  }
  return null;
}

/** What a `nostr:` link names: a person or a note. */
export interface NostrUri {
  /** The person's public key (hex), when it names one. */
  readonly pubkey?: string;
  /** The note's id (hex), when it names one. */
  readonly noteId?: string;
}

/** What a NIP-21 `nostr:` link (or a bare npub/note/nprofile/nevent) names, or null when it names nothing. */
export function parseNostrUri(raw: string): NostrUri | null {
  const s = (raw || "").trim();
  if (!s) return null;
  try {
    let decoded: { type: string; data: unknown };
    if (/^nostr:/i.test(s) && nip21.test(s)) {
      decoded = nip21.parse(s).decoded;
    } else {
      // Bare bech32 (npub1… / note1… / nevent1…)
      decoded = nip19.decode(s.replace(/^nostr:/i, ""));
    }
    if (decoded.type === "npub" && typeof decoded.data === "string") {
      return { pubkey: decoded.data };
    }
    if (decoded.type === "note" && typeof decoded.data === "string") {
      return { noteId: decoded.data };
    }
    if (decoded.type === "nprofile" && decoded.data && typeof decoded.data === "object") {
      const pk = (decoded.data as { pubkey?: string }).pubkey;
      if (pk) return { pubkey: pk };
    }
    if (decoded.type === "nevent" && decoded.data && typeof decoded.data === "object") {
      const id = (decoded.data as { id?: string }).id;
      if (id) return { noteId: id };
    }
  } catch {
    return null;
  }
  return null;
}
