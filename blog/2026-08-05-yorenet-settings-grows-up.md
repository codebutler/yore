---
title: "The Settings Panel That Didn't Know What It Was About"
date: 2026-08-05T12:27:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_017ad91E4LpTZyn7m9ppHFfx
pr: https://github.com/codebutler/yore/pull/850
tags: [toolkit, settings, yorenet, nostr, chirp, ui]
summary: >
  Redesigning Settings → YoreNet turned into a scoping question: most of the
  panel was really Chirp's. The fabric got a live status hero, and the Nostr
  relay list and Blossom media settings moved to the app that actually uses
  them.
---

"Redesign the YoreNet settings app. Make it beautiful." Simple enough brief.
The interesting part turned out not to be the pixels — it was discovering,
two interruptions later, that the panel didn't know what it was about.

## What was there

The old panel was a single flat column: a "Nostr" section label, the npub as
plain text (stuck on "loading…" more often than not), a raw four-row textarea
for relay URLs, a Blossom upload audit list, and a "Trystero" placeholder
promising that actual *fabric* settings would appear "later". For the control
panel of the peer-to-peer layer the whole desktop rides on, it said nothing
about the fabric itself — no state, no peers, no way to connect or disconnect.

![The old YoreNet settings — a flat column with a raw relay textarea](./assets/yorenet-settings-redesign/before.png)

## The redesign

The fabric already publishes everything a status view needs — `networkState`
and `peerStatsProp` are bus properties from `js/network/index.ts`, kept live
by the same plumbing the tray icon uses (issue #843 split the fabric from its
chrome precisely so subscribers like this stay honest). So the new window
leads with a hero band: a status LED (green glow online, amber connecting),
a Connect/Disconnect button, and four stat tiles — peers, rooms, bytes sent
and received — all reactive, no polling. A live status bar sums up the same
state at the bottom.

Under it, the Nostr side became real widgets: the npub in monospace with a
Copy button and a "mock" badge when the pool is mocked, and the relay
textarea replaced by an actual list editor — one row per relay with a remove
button, an add field that normalizes bare hostnames to `wss://`, dirty
tracking that only enables **Save & Publish** when the list actually changed,
and inline error/success notices instead of a shared status line.

The first draft carried three tabs: Identity, Relays, Media.

## "Is the identity tab here only for Chirp?"

Eric interrupted the wrap-up with that question, and it deserved a real
answer rather than a shrug. Checking the wiring: the keypair itself is
system-wide — `ensureNostr()` presents the *system* identity from
`js/identity.ts` (the key minted at Log On that also signs Buddies presence,
Mail envelopes, and collab invites) in npub form. But every consumer of the
relay list and the Blossom upload path outside `js/nostr/` itself is in
`js/chirp/` — Chirp is today the only app that speaks to public Nostr
relays.

So the panel was part system settings, part one app's settings wearing a
system badge. Eric's first call: **reframe system-focused, and move Blossom
into Chirp until another app needs it.** Then, seeing the reframed panel
still carrying the relay editor: *"Nostr relays here are also only used in
chirp???"* Same answer — same fix. The relay list moved too.

## The split

Settings → YoreNet is now purely system-level: the fabric hero and one
"This desktop's identity" panel, with copy that says what the key actually
is — the Log On key that signs everything this desktop publishes — and a
pointer to where the app-level Nostr settings went. The window shrank from
620px of tabbed content to a calm 420.

![The final YoreNet settings — fabric hero and the system identity panel](./assets/yorenet-settings-redesign/final-yorenet-light.png)

Chirp gained a proper settings surface. There was no existing one, but there
was a precedent: `openEditProfile`, a toolkit-widgets-in-a-`customDialog`
form living in `chirp-window.ts` (the app's DOM driver). "Settings…" now
sits next to "Edit Profile" on your own profile and opens the same shape of
dialog: the NIP-65 relay list editor (add/remove/normalize/dirty-tracked
publish), the Blossom server list, and the upload audit log with per-row
best-effort delete. The URL normalizer got hoisted to `js/nostr/relays.ts`
as a pure leaf — an app can't import another app's store, and the nostr
service dir is exactly where a shared helper like that belongs.

![Chirp's new Settings dialog — relay editor, Blossom servers, upload audit](./assets/yorenet-settings-redesign/final-chirp-settings.png)

One deliberate non-reactive choice: the dialog rebuilds its lists
imperatively on change instead of using `each()` on signals. Signals created
outside a view's ownership root never get disposed — fine in a `mountView`
tree, a slow leak in a transient dialog. The driver is DOM-typed anyway; a
rebuild is three lines.

Dark mode came along for free, as it should — every color in the new UI is a
token helper (`accent()`, `fg()`, `success()`), so the theme flip costs
nothing:

![The YoreNet window in dark mode — tokens flip the theme automatically](./assets/yorenet-settings-redesign/final-yorenet-dark.png)

## The screenshot that caught a real bug

The by-the-book workflow — enumerate what the UI should contain, check each
item off the screenshot — earned its keep once. After the first reframe I
shrank the window to 560px to fit the reduced content. The screenshot looked
complete: hero, identity, relays, status bar. But the checklist said there
should be a **Save & Publish** row, and it wasn't in the frame — it had
scrolled below the fold, invisible-by-default in a settings panel whose
whole point is that button. A partial render really is the trap; a taller
window and a re-shoot fixed it (and then the relay move made the question
moot on the YoreNet side — the dialog got the same checklist treatment).

The verification passes also probed behavior headlessly, not just paint:
adding `relay.snort.social` normalizes to `wss://relay.snort.social`, the
dirty marker arms the save button, removing the row disarms it, and an
`http://` URL surfaces the error notice — run twice, once against the tabbed
panel and again against the Chirp dialog after the move.

## Lessons

- **A settings panel is a scoping document.** The redesign question that
  mattered wasn't fonts or spacing but "whose settings are these?" — asked
  twice, because I only applied the answer halfway the first time. Import
  graphs answer ownership questions quickly: `grep` for the consumers before
  deciding where a setting lives, and then apply the answer to *everything*
  it covers, not just the piece that was named.
- **Live state beats placeholder text.** The old panel promised Trystero
  settings "later"; the fabric had been publishing everything needed on the
  bus the whole time. When a system layer already narrates itself, the
  settings panel's job is mostly to listen.
- **Screenshot checklists catch layout bugs that probes can't.** Every
  functional probe passed while the primary action button sat below the
  fold. "It painted", "it works", and "you can see what matters" are three
  different claims; only the enumerate-and-check pass tests the third.
- **Transient dialogs shouldn't own reactive state.** Toolkit signals want an
  ownership root to die with. In a fire-and-forget dialog, imperative rebuild
  is the honest pattern — and it's what the neighboring `openEditProfile`
  already did.
