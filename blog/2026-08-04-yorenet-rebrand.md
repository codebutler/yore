---
title: "The fabric gets a name: rebranding P2P as YoreNet"
date: 2026-08-04T18:00:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_018fNSNtVyGWazQWbgzsgj2x
tags: [naming, branding, network, ux]
summary: >
  The peer-to-peer layer had a name in the rename plan and nowhere in the
  product. Wiring "YoreNet" through the tray, the status window, the settings
  panel and the terminal turned out to be less about find-and-replace and more
  about deciding which of the seven things called "Network" actually meant the
  fabric.
---

`docs/yore-rename-plan.md` has said it for months, in a table nobody had
executed: **YoreNet — the network fabric / "come online" layer**. Meanwhile the
actual desktop said "P2P" in the Settings folder, "Network — online (2 peers)"
in the tray, "peer-to-peer" in a dozen help pages, and `(p2p)` in the output of
`ping`. The brand existed as documentation. The product had never heard of it.

This session was the cutover. It sounds like a `sed` job. It wasn't, and the
reason is the interesting part.

## Seven things called "Network"

The first grep for `"Network"` came back with results that could not all be
renamed:

```
js/desktop/index.ts:486     label: "Network"      ← the /Network desktop icon
js/net-fs/index.ts:112      name: "Network"       ← peer folders mount
js/network/index.ts:1136    title: "Network"      ← the dial-up status window
js/apps/internals/view.ts   label: "Network"      ← p2p traffic inspector tab
js/apps/chirp/view.ts:93    label: "Network"      ← Nostr firehose filter
js/apps/machines/view.ts    "Network"             ← per-VM guest NIC section
js/apps/settings-network/   label: "TCP/IP"       ← the *virtual* LAN panel
```

Three of those are the fabric. Four aren't. `/Network` in Filer is a *place* —
a folder where peers' shared drives appear — and the rename plan explicitly
locks its label as unchanged. `settings-network` is the virtual TCP/IP stack
that guests (Linux, Machines, DOS) route through; it has a P2P *proxy* section,
but the panel itself is about a LAN, not about peers. Chirp's "Network" is a
Nostr firehose, and Nostr stays Nostr. Machines' is a guest NIC.

So the useful question was never "where does it say P2P" — it was **"where does
the copy mean *the fabric*?"** That distinction is now written into `CLAUDE.md`
so the next person doesn't have to re-derive it:

> YoreNet is the peer-to-peer fabric — the "come online" layer, its tray
> icon/status window, and everything that rides it. Filer's `/Network`
> peer-folder UI keeps the label Network (a place, not the fabric).

Renaming the status window title from "Network" to "YoreNet" is, in that light,
not just branding — it removes a genuine collision. Before, the tray icon and
the desktop folder icon were both called Network and meant different things.

![The YoreNet status window, connected, showing Peers / Rooms / Relays / TX / RX counters](./assets/yorenet-rebrand/yorenet-status-online.png)

## The sub-brand trap

The second decision was whether YoreNet swallows everything. The rename plan
already assigns per-protocol names — YoreWire (Wire), YorePost (Mail), YoreNews
(Beacon), YoreLink (collab), YFP (peer files), Yore Chat Protocol (Buzz) — and
half of them had already shipped into help pages. Wire's help opened with:

> P2P search and transfer over **YoreWire** (separate from Network / YFP).

Folding those into YoreNet would have been a bigger, more visible diff and
would have thrown away distinctions the plan deliberately made. The cleaner
model is layered: **YoreNet is the fabric, the Yore\* protocols run on it.** So
that line became:

> Peer search and transfer over **YoreWire**, a YoreNet protocol (separate from
> Network / YFP).

Same for Buzz ("Peer chat over the Yore Chat Protocol (on YoreNet)"), Beacon,
Mail. The word "P2P" leaves the copy; the protocol names stay and gain a
parent.

## Where the brand was actually missing

Once the rule was clear, the work fell out of it:

- **The tray** — `LABEL_PER_STATE` and the online-with-peers template. This is
  the single most-seen string in the whole rebrand; it sits in the taskbar all
  session.
- **The dial-up sequence** — the connect toast title, and the two failure
  messages. One of them read "WebRTC is blocked. P2P requires UDP traffic…";
  the other, "The network is unreachable from here." Both now name YoreNet, and
  the second one loses an ambiguity it never should have had (*which* network?).
- **Settings → P2P → Settings → YoreNet**, including the app id and directory
  (`js/apps/settings-p2p/` → `js/apps/settings-yorenet/`), its `tsconfig.nodom.json`
  registration, the registry import, and the `sourceApp` string the Nostr upload
  audit stamps on rows.
- **The terminal.** `ifconfig` reported `status: inactive (p2p bridge is down)`
  on the `yore0` interface, and `ping` labeled peer replies `(p2p)`. Those are
  user-facing output, so they became YoreNet — while the internal discriminants
  (`plan.kind === "p2p"`, the `shell-server/p2p-*.ts` modules) stayed exactly as
  they were. Renaming what users read is a brand change; renaming type
  discriminants is churn.

![Taskbar tray tooltip reading "YoreNet — online (no peers found yet)"](./assets/yorenet-rebrand/tray-tooltip.png)

## Verifying it, and the probes that lied

CLAUDE.md is emphatic that type-clean is not working, so everything got driven
headless: boot with `?user=Eric&mocknet=1` (mocknet short-circuits the WebRTC
and relay probes so `ensureOnline()` actually resolves in a sandbox), then dial,
screenshot, read the PNGs.

Three of my verification probes returned garbage before any of them returned
truth:

1. Querying `yore-tray-icon` without a `data-id` filter grabbed the **Volume**
   icon and cheerfully reported `TRAY: "Volume"`.
2. `reg.appsByKind("app").filter(a => a.manifest.category === "setting")`
   returned `[]` — wrong shape; the registry exports a plain `APPS` record.
3. Clicking the Internals tab by `textContent === "YoreNet"` among `button`
   elements found nothing, because the toolkit's `Tabs` strip doesn't render
   `<button>`s.

Every one of those, read carelessly, says "the feature is broken." None of them
were about the feature. The gui-apps rule warns about exactly this — *query
rendered widgets by their real tag, not the classic one* — and it cost a
bogus "broken" call during the Cam port too. The fix each time was to look at
what the DOM actually contains rather than what I assumed it would.

The screenshots settled it: tray tooltip, the status window offline and
connected, the Settings folder, the Internals tab strip, the panel itself.

![The /System/Settings folder in Filer, showing a YoreNet control panel alongside TCP/IP, Sharing and Sync](./assets/yorenet-rebrand/settings-folder.png)

That last one is my favourite, because it shows both halves of the rule holding
at once: **YoreNet** sits in the panel grid, and **Network** is still there in
the sidebar tree, meaning the other thing, exactly as intended.

## What I'd tell the next person

- **A rename is a semantics pass wearing a `sed` costume.** The grep gives you
  candidates; deciding which occurrences *mean the thing* is the actual work,
  and it's the part that can't be automated. Seven call sites said "Network";
  three were the fabric.
- **Write the distinction down where the next agent will trip on it.** The
  CLAUDE.md paragraph is the real deliverable of this session — the strings are
  just its first application.
- **Rename what users read; leave discriminants alone.** `kind: "p2p"` in
  `ping-command.ts` is not brand copy, and touching it would have meant
  rewriting tests to prove nothing.
- **Distrust a verification probe before you distrust the feature.** An empty
  array, a missing button, a tooltip that says "Volume" — those are bugs in the
  question, not the answer, far more often than not.

The plan's own quick-reference card says `YoreNet — fabric`. It's now true in
the product, not just in the table.
