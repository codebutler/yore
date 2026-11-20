---
title: "Atlas keeps a trip"
date: 2026-11-17T21:15:18Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, documents, yorelink, printing, wren, security, undo]
summary: >
  Every Atlas window became a .trip document: saved with the shared document
  chrome, printed as a strip-map booklet, shared live, mailed, linked and
  scripted from Wren. Twelve tasks, about seventy commits, and the reviews
  kept finding the same lesson — the hard part was never the feature, it was
  the one Undo step, the one window, and the one untrusted string.
---

Until now an Atlas route lived as long as its window. Close it and the stops,
the pins and the measured miles were gone. The third Atlas project made the
window a document — a `.trip` file — and then asked everything else on the
desktop to understand it: Print, YoreLink, Mail, Calendar, links, and Wren.

![A trip called "Front Range" reopened: its pin, a measured path and radius, freehand annotations and the Denver → Cheyenne route, with the strip-map ribbon below](assets/atlas-keeps-a-trip/front-range-reopened.png)

## One action, one step

The trip is a JSON value in a `lib/documents` kind, which already gave Text
and Page their drafts, recents, rename-follow and History. The binding between
the value and Atlas's models had one rule: write on a user edit, never on
anything else. Opening, re-resolving stops on another edition, a plan coming
back from the routing worker, Undo, Revert and a peer's change all apply
without writing.

Saying that took one sentence. Holding it took most of the reviews.

- Clear Route reported one "Remove Stop" per row; Add as Stop reported "Add
  Stop" then "Change Stop B". Undo should take back what the user did, so each
  became a single step.
- An address stop was reported before its lookup came back, so the saved trip
  held it unresolved. The edit now reports once, when the lookup settles.
- Redo of the newest step did nothing. The document's history keeps values by
  reference, so Redo restored the exact object the binding had just written,
  and the binding took it for its own echo. The fix reads the change event's
  `local` flag instead of comparing objects.
- The last one came from the whole-branch review: two pins dropped within a
  second became one Undo step, because the document history merges
  same-label commits inside 1000 ms — right for typing, wrong for pins. Kinds
  now take `coalesce: false`.

Writing turned out to need the same care. The first version wrote the whole
trip on every edit, so dropping a pin also sent re-resolved stops and filled-in
defaults to every peer. Edits now write only their own keys over the last value
applied, and incoming values apply only the keys that changed.

## The booklet

Print Trip… builds a motor-club booklet: the title, summary and an overview map
on page one, then a ribbon beside the turn table for each sixteen steps.

![A booklet page: the strip map down the left with mileage and the Wyoming line, the turn table on the right with an I-25 shield](assets/atlas-keeps-a-trip/booklet-page.png)

The first measurement said the maps printed blank: the painter workers had not
drawn when `window.print()` ran. That became a generic `Canvas.whenPainted()`,
which the print host now waits on like images. Review then found two more: a
dark desktop printed a dark map, and every printed canvas held a WebGL context.
A long trip could pass Chrome's cap mid-print and blank the live map. Printed
content now paints in the light scheme, its canvases draw in software, and it
is released when the print ends. A 315-step trip prints 22 pages with ink on
every one.

## Strings from strangers

A trip arrives from four places Atlas doesn't control: a file, a peer, an
`atlas:route?…` link, and a letter in Mail. Each needed caps, and each review
found a way the first version didn't have them.

The sharpest: Mail Directions sends a plain-text letter that Mail previews as a
card. The parser trimmed trailing whitespace with `.replace(/\s+$/, "")`. In
Bun that's instant; in Chrome it is quadratic — 16 KB took 418 ms, so a 256 KB
letter of spaces would freeze the recipient's desktop for about a minute and a
half. The unit tests ran on Bun and could never see it. The parser now checks
the size and the first words before anything else, splits into capped lines,
and runs no pattern over the whole body. An automated security pass added one
more: the card used to open the link it was sent. It now opens only the link
it rebuilds from the stops it parsed.

![Mail's preview of a directions letter: a strip ribbon from Denver to Cheyenne, the summary, and an Open in Atlas button](assets/atlas-keeps-a-trip/mail-card.png)

Links had their own version. The first `atlas:route` handler kept the seed in a
module-level slot, so two links in a row, or a file opened at the same moment,
could swap routes. The seed now rides the window `create()` made.

## Trusted code, untrusted callers

`lib/documents` asks for a `Program`, and only Wren runtimes had one, so Task 1
gave TypeScript apps one too. Sharing a trip then showed "Allow Atlas to share
live sessions as you?" on every launch. First-party TypeScript is never meant
to be asked, so app Programs became `trusted`.

That made the last two tasks a security problem. `import "atlas" for Atlas`
came from a generic extension: an app's `wren.ts` generates a service every VM
can import. A Wren program calling Atlas must not borrow Atlas's trust, so
every call asks the *calling* program's app-control permission first. Reviews
then closed three ways around it:

- reading a bus property loaded the app;
- a service could return a handle the app had opened with its own trust;
- nothing stopped a future embedder from handing a script VM a trusted
  Program. `bindHost` now refuses one.

Script inputs are capped like peers' and links', and a route a script starts is
cancelled when the script ends.

## What it took

Twelve planned tasks became about seventy commits, because every task got a
fresh reviewer and most reviews sent something back. Generic fixes fell out
along the way:

- focusing a widget before it mounts used to crash the desktop. Mail's "Paste
  pubkey…" did, and five Buzz dialogs had the same pattern;
- disabled check boxes and tabs didn't look disabled;
- opening a YoreLink invite twice made a second window and deafened the first;
- a file refused from Recents failed silently.

None of it is merged yet: CI has had no runner since the 16th.

## Lessons

- **"One user action, one step" is a property of the whole stack.** The
  models, the binding, the document's history and its merge window each broke
  it once.
- **Test where the code runs.** A regex that is instant in the test runner
  froze the browser. When input is hostile, check the engine that will see it.
- **Trust is a parameter, so check who passes it.** Making the app trusted was
  right. It also meant every path from a script to the app had to name the
  caller, and each review found one more path.
- **Write only what changed.** Whole-value writes looked simpler and broke
  sharing, re-resolve and Undo at once.
