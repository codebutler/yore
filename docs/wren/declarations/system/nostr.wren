// import "system/nostr" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record NostrEvent {
  kind as Int
  content as String or Null
  tags as List(of List(of String)) or Null
  createdAt as Int or Null
}

record NostrFilter {
  kinds as List(of Num) or Null
  authors as List(of String) or Null
  ids as List(of String) or Null
  since as Int or Null
  until as Int or Null
  limit as Int or Null
  taggedPubkeys as List(of String) or Null
  taggedEvents as List(of String) or Null
  hashtags as List(of String) or Null
  search as String or Null
}

record NostrQueryOptions {
  mustAnswer as Bool or Null
}

record UploadOptions {
  mime as String or Null
  servers as List(of String) or Null
  sourceApp as String or Null
}

// Nostr, as the user: publish notes signed with their key, read and follow
// what the relays carry, send direct messages.
class Nostr {
  // The relays a new account starts with (what "reset" restores).
  static defaultRelays() as List(of String)

  // The Blossom servers a new account starts with.
  static defaultBlossomServers() as List(of String)

  // The user's Nostr account: public key, npub, and whether the network is
  // the in-memory one.
  static account() as NostrAccount

  // Signs `event` as the user and publishes it to their relays; returns it as
  // published.
  static publish(event as NostrEvent) as NostrNote

  // The stored events matching any of `filters`, from the user's relays (it
  // waits a few seconds at most).
  static query(filters as List(of NostrFilter)) as List(of NostrNote)

  // The stored events matching any of `filters`, from the user's relays (it
  // waits a few seconds at most).
  static query(filters as List(of NostrFilter), options as NostrQueryOptions) as List(of NostrNote)

  // Calls `fn` with each event matching any of `filters`: the stored ones,
  // then new ones as they arrive.
  static subscribe(filters as List(of NostrFilter), fn as Fn(NostrNote)) as NostrSubscription

  // Sends `text` to `to` (a public key) as a direct message from the user.
  static sendDm(to as String, text as String) as DirectMessage

  // The direct messages this session has sent (and, on the in-memory network,
  // received), with `withPubkey` only when given.
  static directMessages() as List(of DirectMessage)

  // The direct messages this session has sent (and, on the in-memory network,
  // received), with `withPubkey` only when given.
  static directMessages(withPubkey as String) as List(of DirectMessage)

  // Calls `fn` with each direct message sent or received from now on.
  static watchDms(fn as Fn(DirectMessage)) as NostrSubscription

  // Uploads `bytes` to the first Blossom server that takes them; returns the
  // upload (its `url` is where it is served).
  static blossomUpload(bytes as Bytes) as NostrUpload

  // Uploads `bytes` to the first Blossom server that takes them; returns the
  // upload (its `url` is where it is served).
  static blossomUpload(bytes as Bytes, options as UploadOptions) as NostrUpload

  // Deletes the upload `id` (from `uploads`) from its server, and marks it
  // deleted.
  static deleteUpload(id as String)

  // Sets the relays the user's account reads and publishes through (the
  // defaults when empty).
  static setUserRelays(urls as List(of String))

  // Sets the Blossom servers media is uploaded to, in the order to try them
  // (the defaults when empty).
  static setBlossomServers(urls as List(of String))

  // The media this desktop has uploaded to Blossom servers, newest first;
  // deleted ones only when asked.
  static uploads() as List(of NostrUpload)

  // The media this desktop has uploaded to Blossom servers, newest first;
  // deleted ones only when asked.
  static uploads(includeDeleted as Bool) as List(of NostrUpload)

  // A public key (hex) as an npub (NIP-19).
  static encodeNpub(pubkeyHex as String) as String

  // The hex public key an npub, nprofile or hex key names, or null when
  // `input` is none of them.
  static decodeNpubOrHex(input as String) as String or Null

  // What a NIP-21 `nostr:` link (or a bare npub/note/nprofile/nevent) names,
  // or null when it names nothing.
  static parseNostrUri(raw as String) as NostrUri or Null

  // The Blossom servers media is uploaded to, in the order tried.
  static blossomServers() as List(of String)

  // Build the SW media-proxy URL for an https remote: the one path beside
  // sw.js.
  static mediaProxyUrl(remoteUrl as String) as String

  // Resolve a displayable same-origin URL for remote media. Tries CORS fetch
  // → blob:; falls back to SW proxy URL (no fetch yet — the <img>/<video> src
  // hits the SW).
  static resolveMediaDisplayUrl(remoteUrl as String) as String

  // The relays the user's account reads and publishes through (Chirp also
  // publishes them as a kind-10002 list).
  static userRelays() as List(of String)

  // A relay address as typed, made usable: a bare host gets `wss://`; null
  // when it is not a ws(s):// URL.
  static normalizeRelayUrl(raw as String) as String or Null

  // Whether the NIP-05 address `nip05` names `pubkey`, checked at
  // `https://<domain>/.well-known/nostr.json`.
  static verifyNip05(pubkey as String, nip05 as String) as "unknown" or "verified" or "failed"

  // A NIP-05 address ("ada@example.com", or a bare domain) split into its
  // name and domain, or null when it is not one.
  static parseNip05(fullname as String) as Nip05Address or Null
}

// The user's account on Nostr.
class NostrAccount {
  // Its public key (hex).
  pubkey as String

  // The same key as an npub (NIP-19).
  npub as String

  // Whether this desktop runs the in-memory network (?mocknostr=1), not real
  // relays.
  mock as Bool
}

// A signed event from a relay (or published here).
class NostrNote {
  // Its id: the hex SHA-256 of its signed fields.
  id as String

  // The author's public key.
  pubkey as String

  // When it was made, in seconds since 1970 (Nostr counts seconds).
  createdAt as Int

  // What it is: 1 a text note, 0 a profile, 3 a follow list, 7 a reaction…
  kind as Int

  // Its tags: lists whose first item names the tag ("p", "e", "t"…).
  tags as List(of List(of String))

  // Its content.
  content as String

  // The author's signature.
  sig as String
}

// A live subscription that `subscribe` or `watchDms` made: `cancel` stops it.
class NostrSubscription {
  // Whether it is still live.
  active as Bool // read-only

  // Stops it.
  cancel()
}

// A direct message (NIP-17).
class DirectMessage {
  // Its id.
  id as String

  // The sender's public key.
  from as String

  // The recipient's public key.
  to as String

  // The text.
  text as String

  // When it was sent, in milliseconds since 1970.
  ts as Num
}

// A file uploaded to a Blossom server.
class NostrUpload {
  // The upload's row id in the list of uploads.
  id as String

  // The bytes' SHA-256 (hex): its name on every Blossom server.
  sha256 as String

  // Where it can be fetched.
  url as String

  // The server that took it.
  server as String

  // Its type.
  mime as String

  // Its size in bytes.
  size as Int

  // When it was uploaded, in milliseconds since 1970.
  uploadedAt as Num

  // Who uploaded it.
  sourceApp as String

  // When it was deleted from its server, or null.
  deletedAt as Num or Null
}

// What a `nostr:` link names: a person or a note.
class NostrUri {
  // The person's public key (hex), when it names one.
  pubkey as String or Null

  // The note's id (hex), when it names one.
  noteId as String or Null
}

// A NIP-05 address split in two.
class Nip05Address {
  // The name before the "@" ("_" for a bare domain).
  name as String

  // The domain.
  domain as String
}
