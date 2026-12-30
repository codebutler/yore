---
title: "Your own computer under /Network"
date: 2026-07-25T22:38:41Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-42050c6b-7d50-441e-864e-c42aebaab40b
pr: https://github.com/codebutler/yore/pull/774
tags: [networking, net-fs, sharing, vfs]
summary: >
  File sharing put you in peers' /Network folders but never your own.
  Port the Surf self-listing + SELF loopback pattern so the local machine
  appears when sharing is on.
---

Turning Sharing on meant *other people* could see your machine under
`/Network`. Opening `/Network` on *your* desktop still looked empty —
unless a friend happened to be online. Classic Network Neighborhood this
was not.

Surf already had the answer. Net-web lists you first (`selfServer()`),
flags `isSelf`, and routes your own pubkey through the network layer's
`SELF` sentinel so a page load talks to the local host the same way it
talks to a peer. Net-fs never got that port.

## What /Network actually listed

The root listing was the lobby roster, nothing else:

```ts
const idx = buildNameIndex(getRoster());
```

Roster entries only arrive from other peers' `hello` broadcasts. Trystero
never echoes your own messages, so "I never see myself" was true by
construction — and the Settings copy even said so ("peers see your
computer in **their** `/Network`").

Sharing on started the lobby and host. It did not synthesize a folder for
you.

## The port

Same shape as Surf, thinner surface:

1. **`listingPeers(roster, self)`** — self first when sharing is on;
   collision suffixes still apply if someone else stole your hostname.
2. **`client.resolvePeer(pubkey)`** — own key → `SELF`, else the lobby
   peerId.
3. **Host / lobby types** — accept `string | typeof SELF` on the req/resp
   path so loopback responses land in the pending map.

Browsing `/Network/<me>/Shared` now takes the full nfsReq → host → nfsResp
path. No local VFS shortcut, no second policy. If the host would refuse a
peer, it refuses you.

## Toggle semantics

Self appears only while Sharing is on. Flip it off and the folder
disappears (and the lobby tears down, so peers lose you too). Identity is
warmed at bootstrap so the name is ready before the first `/Network`
open — same trick net-web already used for Surf's sidebar.

![Empty /Network with sharing off](./assets/network-shows-self/before.png)

![Local machine listed with sharing on](./assets/network-shows-self/after.png)

![Opening self shows Shared](./assets/network-shows-self/self-open.png)

## Lessons

- "Peers see you" is not the same product as "you see yourself." The UI
  copy had been honest about the former; the expectation was the latter.
- When one subsystem already solved loopback (`SELF` + identity sync),
  copy it — don't invent a parallel "read local /Home when path is me"
  branch that drifts from host policy.
- A missing self-entry looks like a broken toggle. Instrument the listing
  source (roster vs identity) before rewriting the host.
