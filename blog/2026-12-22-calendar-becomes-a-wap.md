---
title: "Calendar becomes a Wrench app, and learns who may share"
date: 2026-12-22T15:00:11Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
pr: https://github.com/codebutler/yore/pull/2950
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

## Held for regressions

Review held the first version back with a list: Find a Time blank in its
sheet, a month whose rows did not fill the window, no labelled view switch,
`.ics` files claimed outright, and an invitation never accepted for real.
Each one turned out to be a gap one layer down.

**The blank chart was not the compositor.** The first theory was Chrome's
html-in-canvas compositor, since the same window drew fine with `show()`.
With the compositor switched off (an init script deleting
`drawElementImage`), the sheet was still blank, so that theory was wrong.
The difference was `showDialog`. It parks the calling Wren handler on a host
call, and while it waits the bindings run event blocks early, Paint included.
The Wren worker flushes its drawing surfaces only when an interpret ends, so
those early frames were drawn and never committed, and the canvas never heard
it was idle. The worker now flushes, and tells the page, when a parked call
goes back to waiting (`__wren.resume`). Every program that paints from inside
a dialog benefits.

![Find a Time in its sheet: Eric's and Bob's lanes and the proposed hour](assets/2026-12-22-calendar-becomes-a-wap/findtime.png)

**The month took two tries.** A Repeater windows its rows, so a row has no
share of the list's height to fill. The first fix avoided the Repeater:
six static weeks, 252 controls and 252 handlers generated into the YAML. The
app's VM then failed to start ("bootstrap failed"), and Wrench went Not
Responding when the project was started from it (the designer itself
opened the form). The suspected cause, not yet measured: a form's build
method declares one Wren local for each control, and the VM allows 256
locals in one function. The static month added 252 controls to a form that
already had about a hundred. It is listed as a gap. The fix went into the Repeater
instead. A new `rowsFill` row builds every row in flow and gives each an
equal share. The `@wren-template` tag gained `fills=` so the Wrench runtime
lets the row box Fill rather than fixing it to the template's height. With
that, the six weeks fill the window on the desktop and on a phone.

**Subscribing is a file action again.** Native Calendar never claimed `.ics`.
It offered **Subscribe in Calendar** on a right-click inside `/Neighbors`. A
`.wap` could not declare a file action, so the port claimed the extension.
A made app's `app:` block now takes `fileActions` in the native manifests'
shape (`id`, `label`, `icon`, `match`). The registry offers the row without
loading the app, and choosing it reaches the new `Program.onFileAction`.

The view switch is native's labelled Month / Week / Day / Agenda again, the
CALENDARS caption has its **+** back, and the steps live only in the mini
month (and a period bar on a phone). The phone window is maximized: the
earlier gap was only the missing `&mobile=1` when the screenshot was taken.

The phone pass found two more gaps. The editor's rows were laid out for 520
pixels, and on a 390-pixel screen the form ran past its left edge. Box
gained a **Wrap** row, and the editor's rows now wrap, as native's did. Find
a Time then opened zero pixels wide on a phone. A phone window is maximized,
so the window system skipped the body size a window asks for. A dialog is
never maximized, so it got no size at all. A sheet or modal now takes the
size it asks for, clamped to the screen.

On a phone, native Calendar opened on today's day with the rail closed. The
`.wap` had opened on the month, and now opens on today's day too.

**An invitation, accepted for real.** A sealed letter signed by a second key
went through the same open-and-verify path a delivered letter takes
(`openLetterAsMe`), then into the Inbox. Mail drew the card. **Accept**
put the event on the calendar and queued the RSVP to the organizer in the
Outbox. This worked with Calendar closed and with it open. Mail rebuilds its
reading pane when the Outbox changes, which wiped the card's "Added to your
calendar." The card now says "On your calendar." whenever it is drawn for an
event already accepted.

## What ships, and what doesn't

![After: the Wrench Calendar with the labelled view switch and six weeks that fill the window](assets/2026-12-22-calendar-becomes-a-wap/after-desktop.png)

For comparison, [the native Calendar before the port](assets/2026-12-22-calendar-becomes-a-wap/before-desktop.png),
and on a 390×844 phone [before](assets/2026-12-22-calendar-becomes-a-wap/before-phone.png)
and [after](assets/2026-12-22-calendar-becomes-a-wap/after-phone.png), with the phone
[editor](assets/2026-12-22-calendar-becomes-a-wap/phone-editor.png) and
[Find a Time](assets/2026-12-22-calendar-becomes-a-wap/phone-findtime.png).

Checked in the browser: month, week, day and agenda views; creating, editing
and deleting events; inviting someone and Find a Time; the Share and Publish
sheets; the editor on a short screen (the fields scroll, Save and Cancel
stay); accepting invitations from Mail with Calendar closed and open; the
Subscribe file action; the tray and its attention dot. The gaps:

- The project's tests do not reach the editor (it is built with arguments),
  so invite, save-with-invitees and Find a Time are covered by the book's
  TypeScript tests and the browser, not by `tests:`.
- A dialog's argument and answer still cross the host as `Any`, so value
  objects arrive as Maps. The sheets take ids and Find a Time answers a
  record. A proper fix would hand values over inside the VM, which touches
  the toolkit's dialog contract and the prelude's Load dispatch.
- An Input's date and time kinds are set in Load. Wren's `type` is every
  object's class, and a designer row cannot use another Wren name, because
  the designer calls the setter by its TypeScript name.
- The week and day timeline is a painted Canvas. The native version had a
  widget per event; screen readers now get one labelled region per canvas.
- The timeline opens at midnight, as the native one did.
- An RSVP to an organizer who is not online waits in the Outbox; the browser
  check could not deliver it to a second desktop.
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
- **Measure before blaming the compositor.** Turning it off took one init
  script and ruled it out at once. The real cause was frames that were drawn
  and never committed.
- **When a generated workaround gets big, fix the widget.** 252 controls
  to dodge one Repeater limit broke the VM and the IDE. One declared row
  fixed it for every app.
