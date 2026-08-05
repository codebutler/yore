# YoreNet

System preferences for **YoreNet** — the peer-to-peer fabric this desktop
comes online with.

## Fabric status

The header shows the live fabric state (the LED goes green when online) with
peer, room, and traffic counters, plus a **Connect / Disconnect** button.
Apps also bring the fabric up on demand — you rarely need to connect by hand.

## This desktop's identity

Your system identity key, created at Log On. Everything this desktop
publishes — presence, mail, posts — is signed by it; on the Nostr network it
appears as the **npub** shown here (Copy puts it on the clipboard). The
secret key is minted automatically and is not exported from this panel.

## Nostr relays

Where Nostr-speaking apps (Chirp today) publish and listen for this
identity. Add or remove `wss://` relay URLs, then **Save & Publish** — the
list is stored locally and published as a NIP-65 (kind 10002) note so peers
know where to reach you.

Chirp's Blossom media settings (servers + upload audit log) live in Chirp
itself: **Profile → Media & Uploads…**
