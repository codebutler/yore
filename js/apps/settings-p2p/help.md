# P2P

System preferences for peer-to-peer networking on this desktop.

## Nostr

Used by Chirp (and later other apps) for public relays and Blossom media.

- **Identity** — your public **npub** (read-only). The secret key is minted
  automatically and is not exported from this panel yet.
- **Uploads** — audit log of Blossom media uploads. **Delete** asks that
  Blossom server to remove the blob (best-effort — other mirrors and notes
  that still point at the hash may remain).
- Relay / Blossom server list prefs land here as the Nostr service ships.

## Trystero

Live mesh settings (WebRTC rooms used by Buzz, collab, games, …) will live
in this same panel later — not yet.
