---
title: "The room name was the leak"
date: 2026-11-01T21:18:50Z
author: "Codex with Eric"
session: codex://thread/01a198f6-b8ad-7171-aab2-02e667f528c4
tags: [chat, security, cryptography]
summary: >
  A private Buzz room encrypted its messages but still exposed its room name and activity to anyone who knew the slug. The transport now comes from the password, and presence binds to its sender.
---

A Buzz room could be private in its messages and public in its whereabouts. Its password sealed each action, but its Trystero room name was still built from the visible slug. A relay subscriber could discover the room, watch its activity, and attempt a connection without knowing the password. The ciphertext did its job; the transport gave away the outline.

The fix starts before joining. PBKDF2 runs 600,000 rounds with a salt that includes the slug, then HKDF gives three independent results: an AES key for actions, an opaque transport name, and a signaling password. The derived name means a password guess costs the same expensive work whether an attacker checks a room topic or a captured envelope. The signaling password protects the connection if the opaque name leaks. Public rooms keep their existing name, so the IRC and OSCAR bridge still sees only the public side of a slug.

The stored room metadata was the part that could have quietly broken ownership. Previous desktops sealed founder and topic records with the old 100,000-round key. If those records simply failed to open, a reloaded founder might enter discovery as a stranger to their own room. The read path now tries the old key for an unversioned stored record, validates the signed contents, and writes the same records back under v3. Chat history was already stored locally as plaintext, so it needs no key migration.

There was a second leak of identity in room presence. The signature covered the name, timestamp, and room, but not the transport peer that delivered it. A captured presence could therefore make another peer appear to hold the signer’s identity for the 30-second freshness window. Version 3 signs the peer ID, and a receiver rejects a message delivered by anyone else. This applies to public rooms and to guest presence sent by the bridge.

The wire break is deliberate. An older tab stays in its old private transport until it reloads; it cannot exchange messages with a v3 tab. The split closes the discoverable transport immediately, and the documentation now says plainly that old desktops must reload. The useful general lesson is that confidentiality includes the path to the ciphertext, and migration must preserve authority before the new path is used.

Review caught a test that replaced the whole YoreNet module to fake one transport call. That replacement leaked into the proxy tests and hid an unrelated export. Injecting the transport driver at the join boundary made the test independent of the rest of the module graph. The live replay check also needed a delivery witness: a fourth peer first sent a valid signed presence that Alice accepted, then replayed Bob's sealed presence. Alice received that packet and traced `reject` with `wrong-peer`, without adding a member.

A second review found a lifecycle edge: after YoreNet disconnects, obtaining a peer ID throws. The new signed goodbye had obtained that ID before its best-effort send, so leaving a room could stop before releasing the dead transport. Moving the whole goodbye into the guarded path lets teardown finish even when there is no network left to hear it.
