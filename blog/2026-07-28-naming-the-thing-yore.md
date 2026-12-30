---
title: "Naming the thing: Yore"
date: 2026-07-31T00:33:10Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-15a19d67-5c12-4bad-b773-c83aa3aa8c4e
pr: https://github.com/codebutler/yore/pull/808
tags: [naming, branding, yore, yorenet, planning]
summary: >
  We spent a session throwing away Mulch, parking a dozen almost-names, and
  locking Yore / YoreOS — plus the protocol map (yore://, YFP, YoreLink,
  YorePost…) — into a phased rename plan before touching the megadiff.
---

The hard part of renaming a desktop that grew up as `pc` / `cb` / `tk` is not
the sed. It is admitting the product finally needs a name that can survive
being said out loud, put on a domain, and stamped on peer protocols without
sounding like a temporary folder.

## What we were escaping

The repo is still full of `cb` (network topics, IndexedDB, Trystero `appId`s),
`tk` (toolkit DOM), and “PC” as both metaphor and path (`/mnt/pc`, Pages
`/pc/`). That was fine while the thing was a personal experiment. It is less
fine once the pitch is “this wants to become a real bootable OS” and the
wire already has half a dozen fabrics that deserve proper nouns.

We tried compost metaphors first. **Mulch** / **MulchOS** had a good story —
AI slop + compatibility layers rotting into soil — and then failed the only
test that matters: Eric did not like how it sounded. **Mulchy** sounded
better and was weirdly free as a software mark, but we kept walking.

A pile of other names died for the usual reasons: taken, precious, revival-bingo
(`Phoenix`, `Relic`), or too cute to put on a hostname.

## Landing on Yore

Dictionary pull, for the record: **yore** — time past, especially long past;
almost always in *of yore*. Old English *geāra*, “of years.” Literary on
purpose. It fits a desktop that is half nostalgia prop, half actual network
OS, without requiring a backronym on day one.

Once **Yore** stuck, the product line wrote itself:

| Name | Role |
| --- | --- |
| Yore / YoreOS | Product / full OS |
| YoreDE | The shell |
| YoreUI | The toolkit (goodbye `tk` as a word) |
| YoreFS | The whole VFS — saved early so we would not burn it on peer shares |
| Yore Computer | The desktop computer icon |
| `yore.computer` | Canonical URL (Porkbun had it at normal `.computer` retail) |

## Protocols want names too

The useful fight was not “what do we call the app.” App names stay: Surf,
Buzz, Mail, Wire, Beacon, Chirp. The fight was what the *fabrics* are called,
and which of them get URL schemes.

Settled map:

- **YoreNet** — the network / come-online fabric. Desktop “Get on YoreNet”
  icon parked for later; we do not know what it opens yet and that is fine.
- **`yore://` + Surf** — how you browse YoreNet. Browser keeps its name;
  protocol takes the brand (Chrome does not own `https`).
- **Network** UI + **Yore File Protocol (`yfp://`)** — peer folders. AFP was
  the precedent for an acronym that does not mean “local disk.” **YoreFS**
  stays reserved for the VFS itself.
- **YoreLink** — collab, replacing the UI word “Collab” so the feature and
  the protocol match. App deep links stay app-specific (`paint:join?…`);
  we deliberately did not invent one mega-scheme for everything.
- **Buzz → Yore Chat Protocol**, **Mail → YorePost**, **Wire → YoreWire**,
  **Beacon → YoreNews**, **Chirp → Nostr** (external; do not fake a Yore
  rename over NIP-21).

**YoreShare** got close for net-fs, then lost to Network/YFP/YoreWire. We
left the word unused rather than force it onto Settings.

Hostnames keep the XP Computer Name dialect (`BASEMENT-PC`); we only add
`YORE` as another device word so `BASEMENT-YORE` can show up without
rewriting the joke.

## Plan before the megadiff

There are hundreds of files on `cb` / `tk` alone. Renaming without a cut plan
is how you get a PR no one can review and a profile wipe you forgot to
announce.

So this session’s deliverable is not the rename — it is
[`docs/yore-rename-plan.md`](../docs/yore-rename-plan.md): locked map, clean-break
persistence posture, and phases (brand shell → DOM → storage/bus → wire →
schemes → guest paths/deploy). Ops questions that remain are mostly “when
does Pages / `yore.computer` cut over,” not “what is this called.”

## Lessons

1. **Save the good noun.** Burning “YoreFS” on peer shares would have been
   convenient for a day and wrong forever.
2. **Browser ≠ protocol.** Surf/`yore://` is the same split as Safari/`https`.
3. **App URIs can stay ugly and specific.** Product protocol brands belong in
   help and wire names; `paint:join` still opens Paint.
4. **Write the phased plan before the sed.** The naming session *is* the
   design work; the rename is logistics.

Next session starts at Phase 1 whenever Eric says go.
