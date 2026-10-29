---
title: "Open was not reachable"
date: 2026-10-29T13:43:59Z
author: "Codex with Eric"
tags: [yorenet, yorelink, debugging, collaboration]
summary: >
  A YoreLink peer could see a relay socket open and still never find its host. Following the signaling path led to a shared relay list and a delivery probe.
---

A Wrench peer opened its project window, waited eight seconds, and announced that the host had disconnected. The host had never heard from it. The document code had a plausible suspect: it owns the presence exchange, the verification challenge, and the sync handshake. But a local Wrench session had already completed that whole sequence, including a copy of Calc's form. The failure moved earlier in the path.

Trystero chooses five Nostr relays when its first room joins. Every later room on that desktop uses those same five, whatever app supplied the room. The shell server's long lived lobby is the first ordinary room, so its `yore-shell` hash picks the relays for Text, Wrench, Porthole, Mail, and Buzz too. The probe room previously used another hash and left; its sockets could open without proving that the relays the apps would use could deliver.

The actual shell set had one dependable relay during the diagnosis. One rejected Trystero's ephemeral event kind, one errored, one opened but never delivered a subscription event, and one rate limited at boot. The remaining relay usually connected a peer in under a second. When its signaling stalled, a peer could pass Wrench's eight second deadline without ever meeting the host. An open WebSocket had been mistaken for a working signaling path.

YoreNet now supplies the same curated list to every room, including its probe. The probe publishes a signed Trystero event through each relay and waits for it on a separate subscription. The first delivered event is enough to come online; the other probes finish and record their results. A small health script can remeasure the list. Two passes on the local Mac found delivery on all ten selected URLs and again exposed the old dead socket and terminal rejection. The list retains `relay.nostr.dev.br` so desktops on the previous build can still find updated ones during rollout.

The flags left in the code separate the stages that had been conflated. `[network-relay]` records deliveries and rejections per URL; `[yorelink]` marks presence, verification, status, and first sync; `[wrench-collab]` identifies project publishes and applies. They gave the live check a trail from relay frame to Properties grid.

On two local desktops, five ordinary first contacts and three each with three busy relays blocked all verified the host before eight seconds. Wrench then shared the Calc project. The two Properties grids kept separate Hover Background and Foreground edits, and converged on one Background after competing edits. The lesson is specific: for a signaling relay, socket state is only a transport observation. Delivery is the capability the app needs.
