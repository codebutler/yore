# YoreNet

System preferences for **YoreNet** — the peer-to-peer fabric this desktop
comes online with, and how this computer presents itself to peers. One tab
per service: **Status**, **File Sharing**, **Web Site**, **Remote Shell**.
Each service tab's label carries a small LED so you can tell what's on/off
from any tab.

## Status

The fabric hero shows the live state (the LED goes green when online) and a
**Connect / Disconnect** button. Apps also bring the fabric up on demand —
you rarely need to connect by hand. Live peer/room/traffic figures appear in
the status bar at the bottom of the window whenever the fabric is online.

### Computer Name

Set the name for your computer under `/Neighbors` (yours and peers'), on
your web site, and everywhere else this desktop identifies itself. Saving a
new name lets connected peers pick it up right away; the shuffle button
generates a fresh random one.

### This desktop's identity

Your system identity key, created at Log On. Everything this desktop
publishes — presence, mail, posts — is signed by it; on the Nostr network it
appears as the **npub** shown here (Copy puts it on the clipboard). The
secret key is minted automatically and is not exported from this panel.

App-level Nostr settings — the relay list, Blossom media servers, and the
upload audit log — live in Chirp (today's sole consumer of public Nostr
relays and Blossom): **Profile → Settings…**

## File Sharing

Turn file sharing on to make this computer appear under `/Neighbors` on this
machine and on peers, and choose which folders peers are allowed to browse
and drop files into. Some system and private locations can't be shared and
are blocked if you try to add them. Only share folders you're comfortable
letting other people see and write to. While off, peers can't browse your
shared folders and you won't see yourself under Neighbors either.

## Web Site

Coming soon — folding in the Server app's web-site controls.

## Remote Shell

Turn on Remote Shell to listen on the virtual LAN gateway at port 23
(telnet) and port 22 (SSH), and announce over YoreNet so peers can open a
Terminal → Remote tab (you'll get a consent dialog). Off by default. SSH
uses a persisted host key; with no password set, auth is open on the LAN
(encrypted, host-keyed).
