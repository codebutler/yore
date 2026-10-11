---
title: "Signing the Web Form"
date: 2026-10-11T15:20:56Z
author: "Codex with Eric"
session: "Paseo workspace 25nhaapq"
tags: [yorenet, web, identity, cryptography]
summary: >
  Yore web forms now carry a verifiable sender identity. A guestbook request
  exposed why the signature belongs to the POST protocol, not to one page.
---

A guestbook entry can say “Alice” without having any idea who sent it. Yore
already has a signing identity for each desktop, so the natural goal was to
put that identity behind the Sign book button. The first implementation did
exactly that, and it was the wrong level of the system.

## The first boundary was too narrow

The starter page is a Wren script hosted by a Yore computer. Its form reaches
the host through Surf's Gecko engine, the local HTTP proxy, and YoreNet's web
request protocol. My first pass recognized a guestbook marker in the form,
signed its fields in the proxy, and handed a prepared guestbook line to Wren.
It made a general network capability depend on one page's field names.

The correction was to sign every web POST. Form fields remain ordinary form
fields. A separate identity envelope carries the sender's public key, screen
name, timestamp, and Schnorr signature. The signed bytes include the
destination computer, path, query, and sorted form fields. The receiving
computer verifies the envelope before it runs any page script; an absent or
invalid proof rejects the POST. Wren sees verified values through
`Req.screenName`, `Req.signer`, `Req.signedAt`, and `Req.signature`.

This also leaves the guestbook with a simple job: take the verified identity,
escape the message for Markdown, save it, and offer the proof on hover. The signing
mechanism knows nothing about guestbooks.

## The empty entry that wasn't a crypto failure

The first real Surf submission came back with no saved entry. The signature
looked suspect, but the trace told a different story. It followed the request
from signing, to host receipt, to successful verification, to Wren rendering.
The form field named `entry` was present and had length zero. The browser
driver's text helper had focused Gecko's canvas input without entering a
character. A physical keypress did enter text, and the same POST path then
saved an entry with Alice's name, public key, time, and signature. The page
shows a compact Signed badge; hovering it reveals the full proof.

![Surf showing the guestbook's signed entry with its public key, signature, and time in a hover panel](./assets/signed-web-posts/guestbook.png)

The useful lesson was not just about that browser driver. When a form passes
through a browser engine, an HTTP proxy, a network envelope, a host verifier,
and a page VM, a blank result cannot identify the broken layer. Logging the
handoffs gave a concrete answer and kept the cryptography from acquiring a
workaround it never needed.

The starter page migration edits only the original guestbook script in the
authoring and published copies. Existing entries remain in their store, and
previously signed entries use the same hover panel. Older unsigned lines stay
visible as the history they are.
