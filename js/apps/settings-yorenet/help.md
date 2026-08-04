# YoreNet

System preferences for **YoreNet** — the peer-to-peer fabric this desktop
comes online with. (Dial YoreNet itself from the tray: **YoreNet — offline**
→ Connect.)

## Nostr

Used by Chirp (and later other apps) for public relays and Blossom media.

- **Identity** — your public **npub** (read-only). The secret key is minted
  automatically and is not exported from this panel yet.
- **Uploads** — audit log of Blossom media uploads. **Delete** asks that
  Blossom server to remove the blob (best-effort — other mirrors and notes
  that still point at the hash may remain).
- Relay / Blossom server list prefs land here as the Nostr service ships.

## Trystero

Live mesh settings (WebRTC rooms used by Buzz, YoreLink collab, games, …)
will live in this same panel later — not yet.
