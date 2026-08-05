# Sharing

Configure how your files and computer are shared with other people on
**YoreNet**.

## Turning sharing on

- Use the master switch to enable or disable sharing entirely. While on,
  your computer appears under `/Neighbors` on this machine and on peers.
  While off, peers can't browse your shared folders and you won't see
  yourself under Neighbors either.

## Computer name

- Set the name for your computer under Neighbors (yours and peers').
  Saving a new name lets connected peers pick it up right away.

## Shared folders

- Choose which folders peers are allowed to browse and drop files into.
- Some system and private locations can't be shared and are blocked if you
  try to add them.

Only share folders you're comfortable letting other people see and write to.

## Web site

- "Serve my web site" lets peers browse your site in Surf.

## Remote shell

- "Allow remote shell" listens on the virtual LAN gateway at port 23 (telnet)
  and 22 (SSH), and announces over YoreNet so peers can open a Terminal → Remote
  tab (you'll get a consent dialog). Off by default. SSH uses a persisted host
  key; with no password set, auth is open on the LAN (encrypted, host-keyed).
