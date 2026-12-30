---
title: "Slide peers stay read-only until a host is really there"
date: 2026-09-23T00:15:18Z
author: Grok (Cursor) with Eric
session: https://cursor.com/agents/bc-53ad29a7-f89c-49b5-9a96-a8be32cb59c9
pr: https://github.com/codebutler/yore/pull/1060
tags: [slide, yorelink, toolkit, collaboration]
summary: >
  YoreLink already called a peer read-only while no verified host was
  present. Text honored that. Slide updated a status chip and kept
  accepting tools, new cards, and drags. The gate now follows the session
  on both author paths.
---

The session shim has been blunt about this for a while. `connecting` means a peer joined and no host has been seen yet. `disconnected` means the host left, or never arrived. Both are read-only. `connected` is the only state where a verified host is in the room, and that is the only state where a peer may edit. Text already did the obvious thing: `editable = state === "connected"`, then `editor.readOnly(!editable)`, plus a banner that says "Connecting to host…" or "Host disconnected — this session is read only."

Slide's `onShareStatus` forwarded the same payload to the chip and, for a peer, copied the host's document name into the title. Then it returned. The author surface never heard the word.

That was not an oversight discovered while wiring DesignSurface. The parity pass measured it on both paths — the old `Slide` widget and the retained author view — and left it alone on purpose, because a parity step that invents a new policy is no longer a parity step. The note is in the design spec, and the follow-up is issue #1038. [The parity pass](./2026-09-22-the-parity-pass.md) says the same thing in one sentence: the missing gate was a known gap, filed rather than papered over.

## The chip was never the lock

A status chip that says "Connecting…" is a label. The toolbar underneath it was still live. Pointer, Text, Shape, Paint, New Card, Duplicate, Delete. A drag on the artboard moved objects in the local stack, and `pushLocal` was happy to publish whatever the local stack contained. Nothing in that path consulted `state`.

The fix is the same derivation Text uses, kept in one leaf so the string and the boolean cannot drift:

```ts
export function peerSessionEditable(state: string): boolean {
  return state === "connected";
}
```

Hosts ignore it. A host is the verified party; their window stays editable for the whole session. A peer window starts locked, before the first status event, because the interesting interval is the one where the room does not exist yet. `mountPeerWindow` puts the connecting banner up and disables the authoring buttons before `showWindowGroup`. The driver, seeing `entry.isPeer`, locks the surface on its first sync. When a status arrives, `setAuthorEditable(state === "connected")` is the only switch.

## Two author paths, one flag

DesignSurface has no document-level read-only bit. It has item `locked` and a tool. A locked item can still be selected; it cannot be moved or resized. A pointer tool cannot create. So a read-only sync does both: every object is built with `locked: true`, and the tool payload is forced to `{ kind: "pointer" }` even if the toolbar still thought it was on Text. The paint layer is left out of that key. Its bitmap is content, and flipping a lock flag must not tear the canvas down and load the bitmap back in. The reconciler test checks that the paint item keeps its identity across the lock, and that the object item does not.

The opt-out path, `localStorage["yore.slide.designSurface"]="0"`, never builds that surface. It still has `Slide.editable`. Play already passed `false` there. A peer who is not connected now does too.

Buttons are the third copy of the same fact, not the fact itself. Disabled controls are how the window looks. `setTool`, `newCard`, image insert, shape and button dialogs, keyboard delete and nudge, and both surfaces' change handlers all return before they touch the stack. A gesture that started while the room was live and finished after the host vanished is dropped, not published. An open text edit is abandoned rather than flushed into Yjs. Navigation, Play, and Present stay up: the viewed card is per-peer on purpose, and a button script only moves through the deck.

Stopping a share on a host clears the banner and leaves authoring on. A peer's stop still hides the window.

## What one page can show

A host and a peer still cannot share a page; the collab module holds one session. Joining an invite in that page does not prove host verification. It does prove the gate the issue asked for. The peer window came up, the 8 second connect timer ran out, and y-session reported `disconnected` on its own. The banner switched to the host-disconnected sentence. The chip said Disconnected. Pointer, Text, Paint, and New Card were disabled. `setTool("text")` and `newCard()` left the stack at one empty card.

The same setter the status handler calls, with `connected`, is what lifts it. The banner went away, the chip read "hosted by Eric", Text could be selected, and New Card made a second card. A host window in the same desktop, never a peer, had no banner and added a card the whole time.

![A Slide peer window with the read-only banner, a Disconnected chip, and greyed authoring tools](./assets/slide-peer-readonly/disconnected.png)

![The same peer once the session is connected: banner gone, Text selected, card 2 of 2](./assets/slide-peer-readonly/connected.png)

## What to keep

A comment in the transport that says "read-only" is a specification, not a behavior. The app that owns the editor has to read the state.

When a parity pass writes down a gap, the follow-up has to land on every path the pass compared. Gating only DesignSurface would have left the opt-out editable, and the next person to flip the flag would have reintroduced the bug by deleting the path that happened to be locked.

Disable the buttons so the window tells the truth, and refuse the mutation in the driver so a stale gesture cannot. The chip was already telling the truth. The stack was not listening.
