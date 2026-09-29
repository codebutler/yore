// The desktop's Nostr service: the user's account on the public Nostr
// network (relays), the NIP-17 direct messages, Blossom media uploads and
// NIP-05 checks. Chirp is one program on it; a Wren program reaches the same
// service (`import "system/nostr" for Nostr`). NDK (or the ?mocknostr=1
// in-memory pool), the Blossom auth, the upload audit store and the mocks
// live under nostr/internal/. Relay events cross as `NostrNote`s with a
// `createdAt`; tag filters are named (`taggedPubkeys` is NIP-01's `#p`).

/**
 * Nostr, as the user: publish notes signed with their key, read and follow what the relays carry, send direct messages.
 *
 * The account is the user's own key (`Identity.me().pubkey` is its public
 * half). The first time a program publishes, sends a DM or uploads media,
 * the user is asked whether it may post to Nostr as them (Always, Once or
 * Never). With `?mocknostr=1` everything stays in memory on this desktop.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * var note = Nostr.publish({"kind": 1, "content": "gm"})
 * System.print(Nostr.query([{"ids": [note.id]}])[0].content) //> gm
 * ```
 *
 * @wren-service
 */

import type { Program } from "./program/internal/program.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import {
  ensureNostr,
  type NostrFilter as WireFilter,
  type NostrNote as WireNote,
} from "./nostr/internal/ensure.ts";
import { blossomUpload as uploadBlob, blossomDelete } from "./nostr/internal/blossom.ts";
import { listUploads, type UploadAuditRow } from "./nostr/internal/audit.ts";
import { DEFAULT_BLOSSOM_SERVERS, DEFAULT_RELAYS } from "./nostr/internal/relays.ts";
import { onDm, sendDm as sendDirect, sessionDms, type DmMessage } from "./nostr/internal/dm.ts";

export {
  encodeNpub,
  decodeNpubOrHex,
  parseNostrUri,
  type NostrUri,
} from "./nostr/internal/ensure.ts";
export { blossomServers, setBlossomServers } from "./nostr/internal/blossom.ts";
export { mediaProxyUrl, resolveMediaDisplayUrl } from "./nostr/internal/media-url.ts";
export { userRelays, setUserRelays, normalizeRelayUrl } from "./nostr/internal/relays.ts";
export {
  verifyNip05,
  parseNip05,
  type Nip05Address,
  type Nip05Status,
} from "./nostr/internal/nip05.ts";

/** A signed event from a relay (or published here). */
export interface NostrNote {
  /** Its id: the hex SHA-256 of its signed fields. */
  readonly id: string;
  /** The author's public key. */
  readonly pubkey: string;
  /**
   * When it was made, in seconds since 1970 (Nostr counts seconds).
   *
   * @wren-int
   */
  readonly createdAt: number;
  /**
   * What it is: 1 a text note, 0 a profile, 3 a follow list, 7 a reaction…
   *
   * @wren-int
   */
  readonly kind: number;
  /** Its tags: lists whose first item names the tag ("p", "e", "t"…). */
  readonly tags: string[][];
  /** Its content. */
  readonly content: string;
  /** The author's signature. */
  readonly sig: string;
}

/** An event to publish: the author, id, time and signature are filled in. */
export interface NostrEvent {
  /**
   * What it is (1 for a text note).
   *
   * @wren-int
   */
  readonly kind: number;
  /** Its content ("" when absent). */
  readonly content?: string;
  /** Its tags. */
  readonly tags?: readonly (readonly string[])[];
  /**
   * When it was made, in seconds since 1970 (now when absent).
   *
   * @wren-int
   */
  readonly createdAt?: number;
}

/** Which events a query or subscription wants: every field given must match. */
export interface NostrFilter {
  /** Event kinds. */
  readonly kinds?: readonly number[];
  /** Authors' public keys. */
  readonly authors?: readonly string[];
  /** Event ids. */
  readonly ids?: readonly string[];
  /**
   * Made at or after this time (seconds since 1970).
   *
   * @wren-int
   */
  readonly since?: number;
  /**
   * Made at or before this time (seconds since 1970).
   *
   * @wren-int
   */
  readonly until?: number;
  /**
   * At most this many events.
   *
   * @wren-int
   */
  readonly limit?: number;
  /** Events that tag one of these public keys (NIP-01's "#p"). */
  readonly taggedPubkeys?: readonly string[];
  /** Events that tag one of these event ids (NIP-01's "#e"). */
  readonly taggedEvents?: readonly string[];
  /** Events with one of these hashtags (NIP-01's "#t"). */
  readonly hashtags?: readonly string[];
  /** Text the relay searches for (NIP-50; relays that support it). */
  readonly search?: string;
}

/** The user's account on Nostr. */
export interface NostrAccount {
  /** Its public key (hex). */
  readonly pubkey: string;
  /** The same key as an npub (NIP-19). */
  readonly npub: string;
  /** Whether this desktop runs the in-memory network (?mocknostr=1), not real relays. */
  readonly mock: boolean;
}

/** A direct message (NIP-17). */
export interface DirectMessage {
  /** Its id. */
  readonly id: string;
  /** The sender's public key. */
  readonly from: string;
  /** The recipient's public key. */
  readonly to: string;
  /** The text. */
  readonly text: string;
  /** When it was sent, in milliseconds since 1970. */
  readonly ts: number;
}

/** What a program acting as the user passes (the caller supplies it). */
export interface NostrOptions {
  /** The program asking. A Wren program's call supplies its own; the
   *  desktop's own code passes none and is not asked about. */
  readonly program?: Program;
}

/** How to upload media. */
export interface UploadOptions {
  /** Its type ("image/png"…); sniffed from the bytes when absent. */
  readonly mime?: string;
  /** The Blossom servers to try, in order (the user's list when absent). */
  readonly servers?: readonly string[];
  /** Who uploads, as the upload list shows it ("chirp"; the program's name for a program). */
  readonly sourceApp?: string;
  /** The program asking (the caller supplies it). */
  readonly program?: Program;
}

/** A file uploaded to a Blossom server. */
export interface NostrUpload {
  /** The upload's row id in the list of uploads. */
  readonly id: string;
  /** The bytes' SHA-256 (hex): its name on every Blossom server. */
  readonly sha256: string;
  /** Where it can be fetched. */
  readonly url: string;
  /** The server that took it. */
  readonly server: string;
  /** Its type. */
  readonly mime: string;
  /**
   * Its size in bytes.
   *
   * @wren-int
   */
  readonly size: number;
  /** When it was uploaded, in milliseconds since 1970. */
  readonly uploadedAt: number;
  /** Who uploaded it. */
  readonly sourceApp: string;
  /** When it was deleted from its server, or null. */
  readonly deletedAt: number | null;
}

/** How long a subscription lasts. */
export interface SubscribeOptions {
  /** Cancels it when aborted (its program ended). */
  readonly signal?: AbortSignal;
}

const ASK = ["nostr", "Post to Nostr as You", "post to Nostr as you"] as const;

function note(n: WireNote): NostrNote {
  const { created_at, ...rest } = n;
  return { ...rest, createdAt: created_at };
}

function wireFilter(f: NostrFilter): WireFilter {
  const out: WireFilter = {};
  if (f.kinds) out.kinds = [...f.kinds];
  if (f.authors) out.authors = [...f.authors];
  if (f.ids) out.ids = [...f.ids];
  if (f.since !== undefined) out.since = f.since;
  if (f.until !== undefined) out.until = f.until;
  if (f.limit !== undefined) out.limit = f.limit;
  if (f.taggedPubkeys) out["#p"] = [...f.taggedPubkeys];
  if (f.taggedEvents) out["#e"] = [...f.taggedEvents];
  if (f.hashtags) out["#t"] = [...f.hashtags];
  if (f.search !== undefined) out.search = f.search;
  return out;
}

function upload(row: UploadAuditRow): NostrUpload {
  return { ...row, deletedAt: row.deletedAt ?? null };
}

/** The relays a new account starts with (what "reset" restores). */
export function defaultRelays(): string[] {
  return [...DEFAULT_RELAYS];
}

/** The Blossom servers a new account starts with. */
export function defaultBlossomServers(): string[] {
  return [...DEFAULT_BLOSSOM_SERVERS];
}

/**
 * The user's Nostr account: public key, npub, and whether the network is the in-memory one.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * System.print(Nostr.account().npub.startsWith("npub1")) //> true
 * ```
 */
export async function account(): Promise<NostrAccount> {
  const h = await ensureNostr();
  return { pubkey: h.pubkey, npub: h.npub, mock: h.mock };
}

/**
 * Signs `event` as the user and publishes it to their relays; returns it as published.
 *
 * A program is asked once whether it may post to Nostr as the user; a
 * refusal is a `PERMISSION_DENIED` error.
 */
export async function publish(event: NostrEvent, options: NostrOptions = {}): Promise<NostrNote> {
  await checkProgramMay(options.program, ...ASK);
  const h = await ensureNostr();
  return note(
    await h.publish({
      kind: event.kind,
      content: event.content ?? "",
      tags: (event.tags ?? []).map((t) => [...t]),
      ...(event.createdAt !== undefined ? { created_at: event.createdAt } : {}),
    }),
  );
}

/**
 * The stored events matching any of `filters`, from the user's relays (it waits a few seconds at most).
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * Nostr.publish({"kind": 1, "content": "#yore rocks", "tags": [["t", "yore"]]})
 * for (n in Nostr.query([{"hashtags": ["yore"], "limit": 5}])) System.print(n.content)
 * //> #yore rocks
 * ```
 */
export async function query(filters: readonly NostrFilter[]): Promise<NostrNote[]> {
  const h = await ensureNostr();
  return (await h.query(filters.map(wireFilter))).map(note);
}

let makeSubscription: (stop: () => void, signal?: AbortSignal) => NostrSubscription;

/**
 * A live subscription that `subscribe` or `watchDms` made: `cancel` stops it.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * var sub = Nostr.subscribe([{"kinds": [1]}]) {|n| System.print(n.content) }
 * sub.cancel()
 * System.print(sub.active) //> false
 * ```
 */
export class NostrSubscription {
  #stop: (() => void) | null;

  static {
    makeSubscription = (stop, signal) => new NostrSubscription(stop, signal);
  }

  private constructor(stop: () => void, signal?: AbortSignal) {
    this.#stop = stop;
    if (signal?.aborted) this.cancel();
    else signal?.addEventListener("abort", () => this.cancel(), { once: true });
  }

  /** Whether it is still live. */
  get active(): boolean {
    return this.#stop !== null;
  }

  /** Stops it. */
  cancel(): void {
    const stop = this.#stop;
    this.#stop = null;
    stop?.();
  }
}

/**
 * Calls `fn` with each event matching any of `filters`: the stored ones, then new ones as they arrive.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * Nostr.subscribe([{"kinds": [1], "limit": 20}]) {|n| System.print(n.content) }
 * ```
 *
 * @wren-callback fn cancel
 */
export async function subscribe(
  filters: readonly NostrFilter[],
  fn: (note: NostrNote) => void,
  options: SubscribeOptions = {},
): Promise<NostrSubscription> {
  const h = await ensureNostr();
  let live = true;
  const stop = h.subscribe(filters.map(wireFilter), (n) => {
    if (live) fn(note(n));
  });
  return makeSubscription(() => {
    live = false;
    stop();
  }, options.signal);
}

function dm(m: DmMessage): DirectMessage {
  return { id: m.id, from: m.from, to: m.to, text: m.text, ts: m.ts };
}

/**
 * Sends `text` to `to` (a public key) as a direct message from the user.
 *
 * A program is asked once whether it may post to Nostr as the user.
 */
export async function sendDm(
  to: string,
  text: string,
  options: NostrOptions = {},
): Promise<DirectMessage> {
  await checkProgramMay(options.program, ...ASK);
  return dm(await sendDirect(to, text));
}

/**
 * The direct messages this session has sent (and, on the in-memory network, received), with `withPubkey` only when given.
 *
 * @example
 * ```wren
 * import "system/nostr" for Nostr
 * var me = Nostr.account().pubkey
 * Nostr.sendDm(me, "note to self")
 * System.print(Nostr.directMessages(me)[-1].text) //> note to self
 * ```
 */
export function directMessages(withPubkey?: string): DirectMessage[] {
  return sessionDms(withPubkey).map(dm);
}

/**
 * Calls `fn` with each direct message sent or received from now on.
 *
 * @wren-callback fn cancel
 */
export function watchDms(
  fn: (message: DirectMessage) => void,
  options: SubscribeOptions = {},
): NostrSubscription {
  return makeSubscription(
    onDm((m) => fn(dm(m))),
    options.signal,
  );
}

/**
 * Uploads `bytes` to the first Blossom server that takes them; returns the upload (its `url` is where it is served).
 *
 * The upload is listed by `uploads`. A program is asked once whether it
 * may post to Nostr as the user (a Blossom upload is signed with their key).
 */
export async function blossomUpload(
  bytes: Uint8Array,
  options: UploadOptions = {},
): Promise<NostrUpload> {
  await checkProgramMay(options.program, ...ASK);
  const result = await uploadBlob(new Blob([bytes.slice()]), {
    sourceApp: options.sourceApp ?? "program",
    ...(options.mime ? { mime: options.mime } : {}),
    ...(options.servers ? { servers: [...options.servers] } : {}),
  });
  return upload(result.audit);
}

/**
 * Deletes the upload `id` (from `uploads`) from its server, and marks it deleted.
 *
 * A program is asked once whether it may post to Nostr as the user.
 */
export async function deleteUpload(id: string, options: NostrOptions = {}): Promise<void> {
  await checkProgramMay(options.program, ...ASK);
  await blossomDelete(id);
}

/** The media this desktop has uploaded to Blossom servers, newest first; deleted ones only when asked. */
export async function uploads(includeDeleted = false): Promise<NostrUpload[]> {
  return (await listUploads({ includeDeleted })).map(upload);
}
