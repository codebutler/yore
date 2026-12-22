---
title: "Calendar becomes a Wrench app, and learns who may share"
date: 2026-12-22T15:00:11Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/pc/pull/2950
tags: [wrench, calendar, mail, wren, security, layout]
summary: >
  Calendar was the last big native app tangled into Mail, YoreNet and the
  tray. Porting it to a Wrench .wap meant turning its engine into a public
  service first. The service then let any program share the user's calendars,
  a minimum-width rule let one chip widen a whole column, and a canvas
  set its own size from its backing store.
---

Mail, Beacon and Cards had already moved from native TypeScript to Wrench
`.wap` projects. Calendar was the one left. It was also the hardest. It does
more than show a month. It sends invitations through YorePost, and Mail draws
them as cards with **Accept** and **Decline**. It answers buddies who ask when
the user is free, publishes `.ics` files to Neighbors, syncs shared calendars
over YoreNet and keeps a tray icon. Some of that has to work when Calendar's
window is closed. Accepting an invitation from Mail has to work even when
Calendar was never opened.

A Wrench app is a form and some Wren. It has nowhere to keep that machinery.
So the port began outside the `.wap`.

## The engine becomes a service

The store, ICS parser, recurrence rules, invitation protocol, free/busy
answers, sharing and publishing all moved from `apps/calendar/` to
`sdk/lib/calendar/internal/`. They are reached through one public module,
`sdk/lib/calendar.ts`, which the bindings generator turns into
`import "lib/calendar" for Calendar`. `Calendar.open()` returns a
`CalendarBook`. Its job is to hand a form values it can bind directly.

```wren
weeks.set(Cal.book.month(focus.value, selected.value, filter))
```

`month()` returns six `CalendarWeek`s of seven `CalendarDay`s. Each day
already has its label, its chips and a "+ 2 more" line. The day's numbers in
the grid and the chips' text and colours are formulas over those records. The
form does no date arithmetic and builds no widgets. A Repeater draws the
weeks, a ListView the agenda and the calendars, and Signals in the component
tray hold the view, the day in focus and the selection. The book's change
event reads them again.

Mail needed something different. Mail draws another app's card through a
registry of preview renderers, and the registry used to load the owning app
module to fill it. With no native Calendar module to load, a desktop
background service now registers a **preview source** for the six calendar
letter kinds. The first try registered it from the shell's host-service
composition, and CI caught that the dynamic `import()` pulled Mail and the
whole calendar engine into the native desktop's slice, which a test forbids.
The background-service table is only part of the full desktop. The first calendar letter Mail opens
loads `sdk/lib/calendar/internal/cards.ts`. That registers the invite, share
and notice cards over the same engine. Accept writes the event whether or not
Calendar runs.

## Five thousand lines of YAML

The form is large: a month grid of 42 day cells, three chip slots in each,
the timeline's column heads, an editor with 40 controls, plus Find a Time,
Share, Publish and Choose Version sheets. Typing every control row by hand
would have produced typos. A short Python script wrote the repetitive rows
(`dayClick0`…`dayClick6`, `chip00`…`chip62`) from loops, and the Wren code,
tray and commands sit in a hand-written template around them. The committed
`calendar.wap` is about 5,600 lines. It is still the Wrench format: open it in
Wrench and it is a form you can edit.

The first launch failed at once:

```
Runtime error (CalendarModel, line 2): Could not find a variable named
'CalendarEventSpec' in module 'lib/calendar'.
```

`CalendarEventSpec` is the `addEvent` verb's argument, a **record**. Records
in the generated bindings exist only as types: an annotation can name one
without importing it, and importing one fails because no class backs it. The
fix was to delete it from the import line.

Before that, a second name problem had already been fixed. The editor form
was called `EventEditor`, the same name as the `lib/calendar` value class
holding an event being edited. Wren tolerates that across modules, but the
editor's tray Signal was typed `EventEditor or Null` and could mean either
one. The form is now `EventWindow`.

## A chip that widened its column

With events in it, the month looked wrong. Tuesday's "12:00 PM Lunch with
Ada" chip had widened Tuesday's column into Wednesday's, and the other
columns shrank to make room.

The cause is a deliberate toolkit rule: a Fill widget keeps its content's
minimum width, so a label is never squeezed unreadable (`sdk/gui/sizing.ts`,
with a test that requires it). A chip that ends in an ellipsis is excused
from that rule. The day cell holding the chip is not. Its minimum was the
chip's full label, and the row of days grew to fit. Two changes fixed it,
both in designer rows: the week row became a seven-column grid, whose tracks
are `minmax(0, 1fr)`, and each day box scrolls sideways, which removes the
minimum on that axis. Nothing actually scrolls, because the chips now fit.

## A canvas that sizes itself

The week view had a stranger version of the same problem. Only three of the
seven days were on screen, each about 200 pixels wide. The hour grid is a
Canvas filling its pane, and its backing store measured 1440 pixels.

A `<canvas>` with `width: auto` takes its intrinsic width from its backing
store, which the renderer sizes to the box it was laid out in. When the box's
container has a content minimum, the backing pushes the container wider, the
wider box gets a wider backing, and the size can only grow. The parent's
minimum width was `min-content`, so the timeline settled at 1440 pixels.

The generic fix would stop a canvas's backing from affecting its box (CSS
`contain: size`). But the engine apps (DOOM, ScummVM, TIC-80) draw on the same
Canvas widget, and some of them depend on attribute-driven sizing. Changing
that without testing every engine was too risky in this PR. The timeline's
boxes now scroll sideways too, so their width comes from the window, and a
stretched canvas takes its container's width. It is written up as a known
issue rather than buried.

## The service was too generous

Calendar itself is a shipped `.wap`, so it is trusted and never asked for
permission. `lib/calendar` is a public Wren module, though, so an installed
copy, a droplet or a Scribe script can also call `Calendar.open()`. Opening
asks once ("Use Your Calendar"). After that, a security review of the pushed
branch pointed out, `publish()` could turn on File Sharing and share `/Shared`.
`inviteLink`, `share`, `joinLink`, `stopSharing` and `leave` could create,
join or tear down sync shares, and nothing asked.

Those are exactly the writes `sdk/system/sharing.ts` and `sdk/system/sync.ts`
already protect. The book now keeps the Program that opened it and asks the
same questions the same way: `checkProgramMay(program, "network")` before
publishing and `"sync"` before any share change. A test stubs the dialog to
refuse and checks that an unshipped program sees "Change Network Settings" or
"Pair Folders" and gets an error, while a shipped program sees no prompt.
Moving the engine out of the app had removed the boundary these checks used
to rely on.

A second pass followed the other direction: start from everything the engine
imports from Mail, identity, Sync, Sharing, rooms and the scripting clients,
and trace each back to a book method. That found three more ways a program
could act as the user through the library without being asked. Every letter
(invitations, updates, cancellations, RSVP answers, proposed times and share
cards) went out through `Mail.send` with no program, so Mail never asked;
they now ask "Send Mail as You" first, before anything is written, so a
refusal leaves the calendar unchanged. Find a Time's requests are signed as
the user, so they ask "Sign as You". Opening an event's Buzz room told Buzz to
join as the desktop, so it asks "Chat as You". Stopping publishing asks like
publishing. A letter's `kind` is always one of the library's constants, so a
program cannot get another app's kind vouched by going through it.
Subscribing, unsubscribing and refreshing only read a neighbor's published
file or trash a local copy, which the first "Use Your Calendar" answer
already covers.

## Three Maps where values belonged

Opening each sheet once before calling it done turned up the same bug three
times. Publish to Neighbors opened with a run-time error: `Map does not
implement 'name'`. A dialog's argument and its answer cross the host as
`Any`, so the `CalendarInfo` handed to `showDialog` came back a Map. Share had
the same problem, and Find a Time both took an `EventForm` and answered a
`CalendarSlot`. The sheets now take the calendar's id and look it up again,
the event being timed waits on the `Cal` module, and Find a Time answers a
record. Then Invite failed: the editor built the invitee as a Map literal and
put it in a list of `EventPerson`s, so every row and every `p.pubkey` failed.
The book gained an `invite` method that returns real values.

Strict typing passed all three, and the project's tests never opened those
sheets. The dialog rule is written up in `wrench-apps.md` as a known gap.

## What ships, and what doesn't

![After: the Wrench Calendar with its Calendars panel, a month of even columns and solid category chips](assets/2026-12-22-calendar-becomes-a-wap/after-desktop.png)

For comparison, [the native Calendar before the port](assets/2026-12-22-calendar-becomes-a-wap/before-desktop.png),
and on a 390×844 phone [before](assets/2026-12-22-calendar-becomes-a-wap/before-phone.png)
and [after](assets/2026-12-22-calendar-becomes-a-wap/after-phone.png).

Checked in the browser: month, week, day and agenda views; creating, editing
and deleting events; inviting someone; the Share and Publish sheets; the tray
and its attention dot; and Mail's calendar cards registering with Calendar
closed. The gaps:

- **Find a Time's chart is blank in its sheet.** Its Paint handler runs with
  the right data (two lanes, 624 pixels wide), and the same window opened as
  a plain window draws the chart. Shown as a dialog sheet under Chrome's
  html-in-canvas compositor, the canvas never appears. This is a generic gap
  in how a sheet's canvas is composited, and it is not fixed here.
- Accepting an invitation from a real letter in Mail was not run end to end;
  only the card renderer's registration was checked.
- The project's tests do not reach the editor (it is built with arguments),
  so invite, save-with-invitees and Find a Time are covered by the book's
  TypeScript tests and the browser, not by `tests:`.
- Double-clicking a `.ics` outside Neighbors shows Calendar's "Only a
  calendar in Neighbors can be subscribed" alert.
- The timeline does not scroll to the current hour when it opens, and month
  rows are a fixed 72 pixels tall.

- The week and day timeline is a painted Canvas. The native version had a
  widget per event; screen readers now get one labelled region per canvas.
- Wren's `type` is every object's class, so an Input's kind cannot be a
  designer row. The editor sets its date and time fields in Load, with a
  comment.
- A `.wap` cannot add a right-click item in Filer. "Subscribe in Calendar"
  became opening the `.ics` (Calendar claims the extension and asks before
  subscribing).
- Wrench windows, Mail's included, are not maximized on a phone the way
  native ones were.
- The `changed` event is now `calendar.changed`, the topic every `.wap`
  publishes on. Nothing in the tree listened to the old topic.

## Lessons

- **Move the engine out first.** Once the calendar was a service that returned
  view-ready records, the `.wap` was mostly bindings. Trying to port the UI
  and the engine at the same time would have tangled both.
- **When you move code, move its checks.** Code that ran only inside one
  trusted app relied on that app as its permission boundary. As a public
  module it needs its own checks, applied with the existing helpers.
- **A minimum width spreads upward.** One chip that refused to shrink widened
  its cell, then its row, then the whole month. Look for the box that holds
  the minimum, not only the one that shows the symptom.
- **Any size taken from content is a possible loop.** A canvas whose backing
  follows its box, inside a box sized by its content, can only grow.
