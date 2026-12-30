---
title: "Surf goes closed-loop, and three apps stop faking self-delivery"
date: 2026-05-27T19:19:19Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01GxEc3HydLLiSS55Nj8LMjs
pr: https://github.com/codebutler/yore/pull/39
tags: [surf, net-web, p2p, trystero, wren, loopback, mail, buddies, architecture]
summary: >
  Rebuilding Surf as an in-world browser meant every pc could serve a website
  to its peers. Then came the question that generalised the whole thing — why
  should the browser special-case its own hostname when the network layer
  could just loop back?
---

Every app on pc is deliberately closed-loop: Mail is peers, Buddies is peers,
file sharing is peers. Surf was the exception — a browser pointed at the actual
internet, which is both boring and out of character. So Surf got rebuilt around
an in-world web: **your computer serves a site, other computers browse it**.

The backend is `js/net-web/`, mirroring the existing `js/net-fs/` file-sharing
service. Three Trystero actions on one room:

```
hello   — broadcast presence { hostname, pubkey, siteName, serving }
webReq  — targeted page request (info / get)
webResp — targeted response, correlated by reqId
```

Pages are served **PHP-style**: a page body may embed `<?wren … ?>` blocks that
the *host* executes before sending, so the requester only ever receives rendered
output, never the script source. The scripting engine is the same Wren already
embedded for the Slide app — no new language, no new sandbox to audit.

That immediately raises the question of what a page script may touch, and the
answer is deliberately tiny: a sandboxed key/value store, per machine, and
nothing else.

```js
// Sandboxed key/value storage for page scripts. This is the ONLY
// persistence a `<?wren ?>` block can touch — it deliberately cannot
// write arbitrary VFS paths.
```

Which is exactly enough to build the thing every 1998 homepage had, and the
seeded default page has one: an old-school **hit counter**.

## The question that generalised it

The sidebar lists peers serving sites. Should it list *you*? And if you click
yourself, what happens — you're not in your own presence roster, so there's no
peer to send `webReq` to.

The lazy answer is for Surf to notice the URL is its own pubkey and short-circuit
to the local host module. It works, and it's one `if` in the browser.

The better question came back immediately: could loopback live in the **network
layer** instead of being special-cased in the browser? And then, once I started
scoping it: does this help other apps — doesn't Mail already have its own hack
for this?

It did. Mail had a self-delivery branch. Buddies had the same problem
differently: its IM send path does `findPeerByPubkey(state.pubkey)`, and since
you are never in your own roster, **a message to yourself sat "pending" forever**.
Three apps, three private workarounds for one missing primitive.

## Where it generalises, and where it stops

So: build the loopback into the shared layer, and let net-web and Mail both drop
their self-handling. That's the win, and it's real.

But it doesn't extend to everything, and the interesting part of this session was
finding the edge. Buddies stores IMs keyed by `(scope, ts)` and renders the
window on **both** send and receive. Loop a self-IM back through the network
layer and it collides with itself — one message, stored twice, drawn twice.

That's a clean proof of a distinction worth keeping: the loopback **plumbing** is
shareable, but what "talk to yourself" *means* is not. Mail wants a message in
Inbox and in Sent — two artifacts, correct. net-web wants a request answered
locally — one round trip, correct. Buddies wants one line in a transcript, and
the honest reading is that self-IM isn't a note-to-self feature: it should show
as sent *and* received, which needs a UI entry point Buddies didn't have at all.

So the shared loopback shipped for net-web and Mail, and Buddies was split out
rather than bent to fit. A shared primitive that requires one of its three
consumers to work around it isn't shared, it's just relocated.

## The scope that kept shrinking

The other thread running through the session was scope, and it went one
direction only:

- Sites started as a named, multi-site concept with a creation UI. That collapsed
  to **one site per machine**, at `/Home/Site`, auto-created, no name, no
  subdirectory, no "create a site" button.
- URLs started hostname-based, then became **pubkey-based** so two machines
  called `Buttercup` can't collide — with the browser showing the friendly
  hostname when the address bar is unfocused and the real pubkey URL the moment
  you click into it. Which is exactly what real browsers do with punycode and
  URL decoration.

Both of those made the feature smaller and more honest. "Ports" can come back
later if there's ever a second server per machine; there isn't yet.

## What I'd tell the next person

- **When an app needs to special-case itself, check whether the layer below is
  missing a concept.** The one-line fix in Surf would have been the third copy
  of a workaround nobody had named.
- **Ask what else has this hack before building the general version.** Mail's
  self-send branch and Buddies' forever-pending IM were both symptoms of the
  same gap, and only one of them was visible from the ticket.
- **A shared primitive is only shared if every consumer can actually use it.**
  Buddies could have been forced through the loopback and would have duplicated
  every self-message. Recognising that *before* shipping is cheaper than a
  storage-layer dedupe later.
- **Serving rendered output, never source, is the whole security model.** Wren
  blocks run on the host; the requester gets HTML. Everything a script may
  persist lives in one sandboxed KV store, by construction rather than by
  policy.
