# Nostr

System preferences for pc’s Nostr identity and media hosting (used by Chirp
and, later, other apps).

## Identity

- Shows your public **npub** (read-only). The secret key is minted
  automatically and is not exported from this panel yet.

## Uploads

- An **audit log** of every Blossom media upload from this desktop.
- **Delete** asks the Blossom server to remove that blob (best-effort — other
  mirrors and Nostr notes that still point at the hash may remain).

## Relays & Blossom servers

- Ordinary Nostr relay / outbox preferences and your Blossom server list
  (kind 10063) will land here as the Nostr service ships.
