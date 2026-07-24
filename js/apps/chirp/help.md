# Chirp

Chirp is a **Nostr client**. Notes, likes, follows, profiles, and DMs travel
over public Nostr relays (via NDK). Your identity is the desktop secp256k1
key — the same pubkey verifies in Damus, Primal, and other clients.

## Home = Following

The **Following** tab is home. Empty Following is normal for a new key —
paste an npub on someone’s profile and Follow. **Network** is an optional,
throttled sample of public notes (not your default landing tab).

## Messages vs Buzz

|           | Chirp **Messages**             | Buzz **Chat**                   |
| --------- | ------------------------------ | ------------------------------- |
| Transport | Nostr relays (NIP-17)          | Live WebRTC mesh                |
| When      | Async private notes to an npub | “Are they online? Instant chat” |

Cards uses **Chat (live)** → Buzz and **Message** → Chirp DM so the two
never share one ambiguous button.

## Media

Attach images/video/audio from the composer. Uploads go to a Blossom server
(BUD-02) with a signed kind-24242 auth event. Display under COEP uses the
service worker `/media-proxy`. Settings → **P2P** lists uploads and can
request delete (best-effort per server — mirrors may remain).

## Delete

**Delete** on your own posts publishes a NIP-09 deletion _request_. Relays
and other clients may ignore it or keep a copy. Chirp does **not** claim
global erasure.

## Mute / block

Mute publishes a NIP-51 mute list by default (portable across Nostr clients).
Block stays local and rejects that author in your feeds.

## Relays

Ordinary Nostr relays + NIP-65 outbox. There is no peer “be a relay” mode
and no pc-only relay product. Trystero is still used by Buzz/collab/games —
not by Chirp’s feed.
