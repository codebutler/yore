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

App-level Nostr settings — the relay list, Blossom media servers, and the
upload audit log — live in Chirp (today's sole consumer of public Nostr
relays and Blossom): **Profile → Settings…**
