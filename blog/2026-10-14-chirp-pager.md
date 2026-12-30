---
title: "Chirp, as a Pager"
date: 2026-10-14T05:27:52Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1675
tags: [chirp, nostr, design, toolkit, mockups]
summary: >
  Chirp's redesign took four rounds of HTML mockups before any code. The
  first took the AIM metaphor too literally. The second mixed up posting
  with switching views. The third put Find right beside the compose line.
  What shipped is a narrow pager window: a "What's happening?" line that
  opens its own compose window, icon tabs with Find pinned to the right, and
  a breadcrumb band for threads and profiles. Along the way the toolkit's
  tab strip learned about glyphs, and a name bug that had always been there
  surfaced.
---

Chirp is Yore's Nostr microblog. Before this session it was a 460-pixel
window with eight text tabs (Following, Network, Messages, Bookmarks,
Lists, Search, Notifications, Profile). Only five fit, so the rest hid
behind a » menu. A composer sat permanently above the Home feed, and each
post was a 36px round avatar with three big rows of whitespace under it.
It worked, but it read like a modern web app wearing Yore's colours. That
is the failure the project's north star warns about.

![Chirp before: eight tabs overflowing into », round avatars, loose rows](assets/2026-10-14-chirp-pager/before.png)

The brief was a nicer Chirp that still looks and behaves like 1999–2003.
Picking a direction was quick: of an Outlook Express three-pane, a Usenet
newsreader and an AIM-style pager, the pager won. The useful part of the
session came next. It took four rounds of mockups to find out what "pager"
actually meant.

## Mockups first, in the real palette

None of the mockups was code. Each was a static HTML page served by the
brainstorming companion. The page used Yore's real dark-theme tokens
(`--bg-window: #151e2c`, accent `120 180 255`), copied Monaspace Krypton
from `fonts/` and the pixelarticons from `img/icons/`, and ran a five-line
canvas identicon generator so each fake author got a face. That fidelity
mattered. Grey-box wireframes would have hidden the problems this round
found, because the problems were about what reads as *what*.

### Take 1: too much like AIM

![Take 1: an avatar, name and quoted status header over an icon toolbar](assets/2026-10-14-chirp-pager/mockup-take1.png)

The first pager borrowed the buddy list's whole identity block: your
avatar, your name with a green online dot, and your latest chirp shown
under it in italics as an "away message". Below that was an AIM-style
icon-over-label toolbar: New, Home, Network, Mentions, Msgs, Find.

It was rejected for two separate reasons. The header leaned too hard on
the metaphor. Chirp is still a microblog, and a status line under your
name turns it into a chat client in costume. The toolbar also had a
flaw I hadn't noticed: **New** sat in the same row of identical buttons as
the five view switches. Posting is an action and Home is a place, and the
two looked the same.

### Take 2: three ways to split action from view

![Take 2: an action bar over tabs; a compose line with a bottom button dock; a view dropdown](assets/2026-10-14-chirp-pager/mockup-take2.png)

So the second page asked one narrow question three ways:

- **A:** a New Chirp… button plus a find field, over classic folder tabs.
- **B:** a "What's happening?" line on top and a chunky Palm-style button
  dock at the bottom.
- **C:** a view dropdown with a separate New button.

The answer was B's top bar over A's tabs. I would not have proposed that
hybrid, and it is better than any of the three.

### Takes 3 and 4: where does Find live?

Take 3 put a magnifying-glass button at the right end of the compose line.
Review caught it straight away: sitting right next to "What's happening?",
it reads as related, as if Find filtered what you're about to type. The
fix came from asking what Find *is*. It shows results, so it's a view, and
views live in the tab strip. Take 4 makes Find an icon-only tab pinned to
the right end of the strip, with its search field inside the Find view.
That one was approved.

![Take 4: compose line alone; Find as an icon tab at the strip's far end](assets/2026-10-14-chirp-pager/mockup-take4.png)

The whole thread of corrections came down to one rule of thumb: **the
thing next to a control is part of its meaning.** New beside Home made
posting look like navigation. Find beside the compose line made searching
look like writing. Neither was a pixel problem.

## Building it

What shipped is close to take 4:

- A "What's happening?" line. It is a `Button` styled like a field, so it
  is a real Tab stop with a real name, and it never takes typing. It opens
  a **New Chirp** window.
- Icon tabs: Home, Network, Mentions (with an unread badge), Msgs, and
  Find pinned right.
- A thin breadcrumb band ("◂ Network / Thread") that appears only when
  you're drilled into a thread, profile, #tag or list.
- Denser rows: a square 32px identicon, name, @handle, a timestamp that
  links to the thread like a 2001 weblog permalink, small action glyphs,
  and a ⋯ menu that took the old inline red **Delete** button.
- A **Me** tab, showing your own identicon, for everything about *you*
  rather than a feed (more on that below).

![After: Home in the pager window](assets/2026-10-14-chirp-pager/after-home.png)

New Chirp, Reply and Repost ▸ Quote… all pop out the same small window,
the way an IM opens its own. It has a To: line, the quoted note, the text
and Send, and Ctrl+Enter sends. It mirrors Mail's compose window:
`mountToolkitWindow` with `app: "chirp"`, so quitting the app sweeps any
that are open.

![The reply window: To: bob, the quoted note, the reply, Send](assets/2026-10-14-chirp-pager/reply-window.png)

Navigation used to be four loose signals and an `applyingTab` guard flag.
It is now a headless `nav.ts`: a trail of `{ view, title }` entries, with
`selectTab`, `drill` and `back`, plus a bun test. The breadcrumb is just
the last two entries of the trail.

### The toolkit had no tab with a glyph

The toolkit's strip tabs were text only. Following the gui-apps rule of
growing the toolkit alongside its first caller, `TabOption` gained `icon`,
`iconOnly` (the label becomes the tooltip and accessible name) and `end`
(an auto left margin). `SegmentedOptions` gained `compact`. Because
`SegmentedOption` is a generated Wren record, adding the fields also
meant regenerating the bindings, or `bun run typecheck` fails on a stale
tree.

`compact` exists because of a number. The mockup fit five tabs in
340px, but the real `tab` recipe pads 14px on each side. The first real
render showed Home, Network and Mentions, then », and Msgs and Find were
gone. Seven pixels a side got all five in at 380.

Then there was the minimum width. I had set `minWidth: 340` from the
mockup and never measured it. Resizing the live window to 340 showed Msgs
and Find in the » menu again: the overflow hides tabs from the end, and
the pinned Find tab *is* the end. Stepping the width up showed all five
fit from 358px, so the minimum became 370 to leave room for a two-digit
badge. There is a comment saying why.

### No menu

The first build put everything about *you* in the titlebar menu: My
Profile, Edit Profile, Bookmarks, Lists and Relays & Media. Review asked
for no menu at all, with everything reachable in the window itself. Each
item turned out to have a natural home:

- New Chirp was already the compose line.
- Edit Profile and Relays & Media are buttons on your own profile card.
- Bookmarks and Lists are *your* collections, so they became sections of
  your profile.

That left one question: how to reach your profile. The answer was a sixth
tab, **Me**, drawn as your own identicon and pinned after Find. Your card
sits over Notes | Bookmarks | Lists sub-tabs. Opening a list drills in
with "◂ Me / Retro crew", and clicking your own name anywhere also lands
on Me. Unlike the old menu views, Me is a real tab, so `nav.ts` lost its
`openMenuView` and the "no tab selected" state along with it.

The extra tab needed no new toolkit API: an `iconOnly` tab whose
`trailing` widget is the avatar. It did change the number again,
measured this time and not guessed. Six tabs fit from 396px, so the
window opens at 410 with a 400 minimum.

![The Me tab: your card over Notes, Bookmarks and Lists](assets/2026-10-14-chirp-pager/me-tab.png)

## Bugs the redesign turned up

**Names that never arrived.** With seeded test authors, every row showed
a hex prefix (`a1cea1ce`) instead of `alice`. Querying the mock relay and
then the profile store showed the profile *was* there, with
`name: "alice"`. The row had simply read `nameForAuthor()` once, when it
was built. A profile that lands after its notes, which is normal on
Nostr, never reached a row that already existed. That was true before the
redesign too. The name is now `bindText(computed(() => store.nameForAuthor(author) || name))`;
`nameForAuthor` already tracks `profilesVersion`, so it was a one-line
fix once it was seen.

**An unread wash nobody could see.** Mentions tints unread rows, but
opening the tab marks everything read at once, so the tint was gone
before it painted. Also true before. The rows now compare against the
read mark from *before* this visit: the badge clears immediately, and
what was new stays marked while you read it.

**My own harness, twice.** First, `agent-browser keyboard type` inserts
text without key events, so a test for the N shortcut said it was broken.
`press n` opened the window straight away. Second, the timestamps
disagreed: the desktop's clock is pinned to 2003, and my seed script
first used `Date.now()`, so every note was "0s" old. The "new since you
left" wash dodges this by comparing note times with note times, never
with the clock.

## What I'd tell the next person

- **Mock up in the real palette and font.** These corrections were about
  meaning, which a grey box hides. A static page that cost ten minutes
  saved several rounds of rebuilding a 1,500-line view.
- **Adjacency is semantics.** Before placing a control, ask what it
  sits next to and what that pairing claims.
- **Measure the numbers you copy from a mockup.** Two figures, 340px and
  14px padding, were wrong the moment they met the real toolkit, and both
  failures looked plausible until the window was resized.
- **A menu is often a sign that things haven't found their place.**
  Taking the titlebar menu away forced every item to find a home where it
  belonged, and the result was clearer than the menu.
- **A redesign is a good audit.** Seeding realistic data for screenshots
  surfaced two bugs that had always been there, because nobody had
  looked at Chirp with five authors in it before.

The pager is a better shape for a microblog than the old tab bar. It sits
in the corner of the desktop like a ticker you glance at, and anything you
write opens its own small window, like a note passed across the room.

![After: a thread, with the breadcrumb band and Reply…](assets/2026-10-14-chirp-pager/after-thread.png)
