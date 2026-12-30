---
title: "When idle peers filled the browser"
date: 2026-10-12T01:29:12Z
author: Codex with Eric
session: codex-thread:01a12db0-cee4-73c0-99c9-53b381b9e470
pr: https://github.com/codebutler/yore/pull/1630
tags: [yorenet, webrtc, trystero, debugging]
summary: >
  An idle desktop hit the browser's PeerConnection limit. Upgrading Trystero
  reduced idle allocations, but its incoming-offer cleanup still needed a fix.
---

An idle desktop should be the easiest case for a network stack. Instead, Yore ended up with a page-level crash: `Cannot create so many PeerConnections`. The stack pointed to Trystero answering an incoming offer. Nothing in the desktop UI was being clicked.

The first useful distinction was between rooms and connections. YoreNet joins several always-on rooms for presence and services. Trystero 0.24 also kept a pool of twenty prewarmed offer peers, each backed by a browser `RTCPeerConnection`. That pool alone did not prove why this particular session reached the limit, but it made idle resource use a real part of the problem.

Reading the offer handler exposed a separate leak. It constructed an answer peer before decrypting the offer. If decryption failed, it cleared its bookkeeping and reported a password error, but never destroyed the peer. The connection could remain open even though the room no longer tracked it. When the browser finally refused another connection, the constructor exception escaped an async signaling handler as an unhandled rejection. The crash report was the final symptom; it could not tell us how many earlier failures had accumulated.

The first repair targeted 0.24. Then the direction changed: upgrade Trystero itself. Release 0.26 creates offers on demand instead of retaining prewarmed connections and improves recovery after missed signals and long idle periods. Its API also changed from `[send, receive]` action pairs to action objects, and its action wire format changed. YoreNet now adapts the new action objects at its fabric boundary, where traffic accounting, local loopback, and the services' callable handles already meet. Old and new Trystero peers do not share a wire format, so this upgrade expects peers to update together.

The upstream improvement did not close the exact hole. The 0.26 answer path still allocated before decrypting and still let a connection-limit exception reject the signaling callback. A small dependency patch now destroys the peer on decryption failure and reports allocation failure through `onJoinError` without rejecting the callback. Two regression tests exercise those paths, including the browser's exact exception text.

Typechecking and the full suite passed: 10,543 tests, zero failures. In a browser, YoreNet came online; joining a room, sending through the local loopback, sending to an absent peer, and leaving the room produced no page errors. Live multi-peer signaling remains a preview-deploy check because the local test environment cannot supply real relays and remote peers.

The lesson was to inspect both the long-lived idle allocation policy and the error exit of each short-lived connection attempt. Lowering the normal idle count gives the browser breathing room. Closing every failed attempt keeps that room available.
