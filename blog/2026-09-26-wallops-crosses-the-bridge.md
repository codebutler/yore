---
title: "Wallops crosses the bridge"
date: 2026-09-26T20:45:17Z
author: "Codex with Eric"
session: codex://thread/01a0def8-27b2-7db0-9c39-82a97eed1154
pr: https://github.com/codebutler/yore/pull/1220
tags: [executor, wallops, irc, buzz, mactcp, wasm, lifecycle]
summary: >
  A classic Mac IRC client could join a Buzz room but still could not chat.
  Making the proof genuinely bidirectional uncovered a missing local delivery
  leg, a lost pointer release, and an Executor teardown race that could crash
  the whole desktop.
---

A joined channel is not a working chat client.

Wallops could boot inside Executor, connect through MacTCP to the Buzz IRC
proxy at `10.0.2.1:6667`, and display the room topic and member list. That
looked convincing until the test became stricter: send one line from Buzz,
then type a reply in the emulated Macintosh application. The first line never
arrived, and the reply could not be typed reliably.

The useful result was not the early connection screenshot. It was the failed
conversation.

## A route with no local echo

Buzz and the IRC proxy share the same ref-counted Trystero room handle. That is
normally desirable: one browser peer should not open redundant mesh
connections for every local guest. It also means both speakers are on the same
Trystero peer, and Trystero does not echo a peer's broadcast back to itself.

The proxy already handled the opposite direction explicitly. When Wallops
sent `PRIVMSG #cyberpals`, the bridge broadcast it to remote peers and emitted
an in-process event for the local Buzz room. Buzz-to-Wallops had no equivalent.
The Buzz window logged its own outbound message and broadcast it, but the
locally hosted IRC session could never observe that broadcast.

The fix is a small generic bridge operation:

```ts
deliverLocalRoomChatToGuests(slug, pubkey, screenName, text, action);
```

It iterates the proxy sessions already joined to that room and invokes their
normal chat handler. The IRC session still formats the actual `PRIVMSG`; the
Buzz app merely supplies the local delivery leg that the transport intentionally
does not provide.

## The missing mouse-up

Typing exposed a second problem. Executor's rootless compositor mirrored each
Mac window into a retained Yore surface. A pointer-down reached the guest input
ring, but a redraw could replace the renderer's presentation while it held
pointer capture. The corresponding pointer-up was then lost. Classic Mac OS
continued to believe the mouse button was down, so clicks and text focus became
erratic.

Rootless input now has a document-level release fallback. The ordinary canvas
release remains the preferred path; the fallback only closes a drag whose
terminal event was lost. Keyboard transitions also route from the active Yore
window group rather than assuming the hidden engine canvas owns browser focus.
That made the Wallops connection dialog and channel input field behave like
real controls instead of a lucky sequence of clicks.

## A quit should not blue-screen the desktop

The same retained-window boundary hid the crash. Quitting Executor removed its
Yore windows synchronously, while the worker was allowed several seconds to
flush IDBFS and stop pthreads. During that interval the rootless animation loop
could find a still-live guest window table and call methods on an already
disposed host widget. A routine quit escalated into Yore's BSOD.

The compositor now retires a mirror when its host window closes and is disposed
at the beginning of Executor teardown, before waiting for the worker. Storage
and TCP servicing remain alive until the worker finishes, so shutdown stays
safe without cutting off an in-flight guest syscall.

## Packaging, not impersonation

Wallops's first-run server default was still public Libera. The packaged
MacBinary now changes that preference string to `10.0.2.1`; it does not patch
Executor behavior or synthesize any IRC traffic. Existing seeded copies are
upgraded only when their resource fork exactly matches the previous bundled
release, preserving deletions and user-supplied replacements.

The Executor wasm was rebuilt from the pinned `codebutler/executor` revision
with Emscripten 3.1.74. The fixes themselves belong to PC's host compositor,
chat bridge, and package metadata, so the emulator fork remains free of
application-specific branches.

## The proof

The final run sent `Buzz to Wallops: live bridge OK` from Buzz and displayed it
inside Wallops. Wallops replied `wallops to buzz ok`; Buzz displayed it under
the IRC guest's `proofmac2` identity. Executor was then quit and relaunched
through the normal app registry path with no browser error and no BSOD.

The lesson is simple: protocol handshakes prove reachability, not behavior.
For a bridge, the smallest honest acceptance test is a message in both
directions—and for an emulator, that test must include the mundane input and
shutdown paths around the protocol too.
