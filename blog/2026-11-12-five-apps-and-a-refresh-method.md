---
title: "Five apps and a refresh method"
date: 2026-11-12T04:45:01Z
author: Claude with Eric
session: "Paseo workspace 25nhaapq, gentle-falcon (Claude Code session d4c43875-3d5a-4a3c-9598-cd50f1db8ffc)"
tags: [wrench, wren, reactive, testing, telnet]
summary: >
  Telnet was supposed to get Porthole's window. It got that, and then an audit
  found that none of the five shipped Wrench apps used the reactive runtime
  Wrench was built around. All five now do, Strict typing gates them, their
  tests live inside the projects, and the runtime gained the pieces they
  needed: bound commands, a socket fake, a way to test what happens during a
  file wait, and a Repeater that builds only the rows in view.
---

The task started small. Telnet was a connect dialog that opened a separate
terminal window per connection, while Porthole, the remote-desktop app, had a
proper shape: one window, a dock panel listing what you can connect to, a tab
per session, a toolbar and a status bar. Make Telnet look and work like that.
Separately, a lot of the Wren in the shipped `.wap` apps had loose types.

Both turned out to be the same problem seen from two sides, and neither was
about Telnet.

![Telnet before: a dialog with a favorites list, host and port fields, and a Connect button](assets/2026-11-12-five-apps-and-a-refresh-method/before-telnet.png)

![Telnet after: one window, a Favorites dock panel on the left, an empty document area, a toolbar](assets/2026-11-12-five-apps-and-a-refresh-method/after-telnet.png)

## Copying the wrong thing well

The first Telnet rewrite went quickly. It cloned Porthole's form: a
`DockLayout` with a Favorites panel, a `DocumentLayout` whose tabs each hold a
`TerminalSurface`, toolbar commands, a status line. It passed every test I
pointed at it, connected to Telehack and to the Yore Shell, and looked right.

![A Telnet tab connected to Telehack, its welcome screen and command list in the terminal](assets/2026-11-12-five-apps-and-a-refresh-method/telehack.png)

It also copied Porthole's heart, which was this:

```wren
refresh_() {
  var viewer = activeViewer_()
  control.enabled = frame
  control.checked = controlling
  control.label = controlling ? "Release control" : "Request control"
  sendKey.enabled = controlling
  ...
  statusText.text = viewer == null ? _globalStatus : _statuses[_active]
}
```

Every handler ended by calling it. It works, and it is exactly the code
Wrench's reactive design (F16) exists to delete: tray Signals and Computeds,
properties bound to formulas, Repeaters over Stores of Records. The audit
that followed was blunt. Of the five shipped Wrench apps (Calc, Clock, Tasks,
Porthole, Telnet), only Calc bound a property to a formula. None used the
component tray, a Record, a Repeater or a Store. Each had a `refresh_()` or a
`tick()` that copied state into widgets by hand. Clock passed 42 day-cell
widgets into a model object that rewrote their text and colours every second.

So the request grew into: rebuild all five the Wrench way, in this PR, and
write down the rules so the next app starts that way.

## The types, and a rule that changed

The typing half came first, measured rather than eyeballed: run the language
service at Strict over every unit of every `.wap` and count findings. 125 at
the start, 74 of them in Tasks. Most were `foo's result has no type` on
methods that return nothing.

Requiring `as Null` on every handler felt like ceremony, and on review the
rule changed instead: a block body with no valued `return` can only give back
null, so it needs no annotation, and the service types it `Null`. Then a
second step: a one-line `{ expr }` body is typed from `expr` when that is
certain, so `static displaySignal { __display }` over an annotated field needs
nothing either. That reversed a standing principle ("a body is never read"),
and three tests pinned the old principle explicitly, which was useful: each
one had to be read and rewritten on purpose. 125 findings became 82 with the
first rule alone. The rest got real types, verb arguments became records
instead of `Map(of String, Any)`, and `apps/wap-apps.test.ts` now fails CI on
any Strict finding in any shipped app.

## What the rewrites needed from the runtime

Rebuilding the apps on cells kept hitting walls that were not the apps'.

**Commands could not be bound.** A control's row could follow a formula; a
command's Enabled, Checked, Text and Icon could not, which is why Porthole had
a `refresh_()` in the first place. Commands now take `binds:` in the form
file, the Commands editor shows bound rows in the same formula popover the
Properties window uses, and `Command` gained `bindLabel`/`bindIcon`, so
Porthole's toolbar is four lines of YAML:

```yaml
binds:
  checked: active.value != null && active.value.controlling.value
  enabled: active.value != null && active.value.hasFrame.value
  text: 'active.value != null && active.value.controlling.value ? "Release control" : "Request control"'
```

**Objects need cells too.** A Telnet session and a Porthole tab are objects
with changing state. The trick that removed both `refresh_()`s was to make
that state cells (`status as Signal(of String)`, `connected`, `connecting`)
and hold the active one in a tray Signal. The status bar's text is then
`active.value == null ? "" : active.value.status.value`, and nobody calls
anything.

**A Repeater's rows looked wrong.** Telnet's favorites, a Store of `Favorite`
Records shown by a Repeater, drew a lighter band behind the rows and no
highlight on the picked one. A template row was a fixed-width box painted
with the form's background. Rows now span the list, paint nothing of their
own, and a selectable Repeater's rows wear the same hover and selection
washes as every other list.

**A Store could not save into a new folder.** Favorites persist to
`/Home/Library/Telnet/Favorites.json`; the first Add to Favorites failed
with `ENOENT: parent not found`. A Store now makes its file's folders.

**Two false positives in the type checker.** A tray Signal typed
`List(of DocumentLayoutTab)` names the binding record as a class, and code
annotated with the record built a list Strict said did not fit
`List(of DocumentLayoutTab)`. The fix is one rule (a record fits where the
class of its name is taken). The regression test is worth noting: the first
version passed with and without the fix, because a plain program never gets
the record name parsed as a class. The bug only exists where the tray's type
text is parsed, so the test moved to the Wrench provider, where it fails
without the fix.

## The place the Wrench way almost lost

Tasks was the counterexample. It keeps thousands of tasks responsive, a
property bought in #2038 by building only the list rows in view. Wrench's
Repeater built a row per item up front, and the toolkit's lazy
`Repeater.data` could not help: it asks for a row synchronously as the row
scrolls into view, and a Wren program runs in a worker that cannot answer
synchronously. The first rewrite kept Tasks on a hand-filled `ListView` and
wrote the limit down as a rule: a Repeater up to a few hundred rows, a
ListView past that.

That rule did not survive review. The fix was to make the Repeater ask the
way a worker can answer. In on-request mode it is given a count, makes an
empty `RepeaterRow` for each place that comes into view, and raises
`RowNeeded`; the program fills the row whenever its block runs. A row
leaving the view goes back through `RowReleased`, and the program disposes
it. Nothing is answered synchronously, so a stale request (a row asked for
and released before the worker got to it) just builds a row nobody sees and
throws it away. Every designed Repeater now works this way: Wrench's runtime
keeps the rows it has built by place, builds a row into its shell under a
scope of its own, and rebuilds one only when its place holds a different
item.

Measured on the todo fixture: 5,000 items took 12.4 s with a row per item.
Building only the rows in view brought that to 2.5 s, and the rest turned out
to be the reactive core. `std/signal`'s dependency tracker de-duplicated
each read by scanning every source already read, so a Computed over 5,000
cells was quadratic: 7.5 s to recount after one toggle. Each node now
remembers which tracker last read it and in which run. Afterwards 5,000
items show in 36 ms and a toggle recounts in 7 ms.

Getting Tasks onto it in a real browser turned up four more bugs, each
invisible in the tests. Wrench clipped every container, which removed the
Repeater's own scrolling, so the list pushed the status bar out of the
window again. The virtual spacer was a flex item that shrank to the view, so
End picked the last task and showed blank space. The empty note tracked only
one of its two signals and sat over 4,000 rows. And a row rebuilt for a new
item kept the old content beside the new, until the content was disposed
with the row's scope. Tasks' row is now a designed template: a flow Box
holding a bound Checkbox, title and due date, dimmed through the new Opacity
row. Switching filters six times with 5,000 tasks, the longest frame was
17 ms.

Review found what the screenshots had not. In this mode the Repeater's pick
is only a place, so removing a task above the picked one moved the
highlight to its neighbour; the runtime, which knows the items, now moves
the pick with its item. A long title pushed its due date out of the row,
because a Fill text's content floor in the DOM is the whole line; text cut
with an ellipsis now has none. Each of these, and the four bugs above, has a
test that fails without its fix.

![Tasks after the rewrite: three tasks left, one selected, Remove enabled, two due](assets/2026-11-12-five-apps-and-a-refresh-method/after-tasks3.png)

## Where the rest of the 12 seconds went

Two numbers still bothered review. A tick in Tasks took about four seconds
to show in its count with 5,000 tasks, on the old ListView version too. And
if building only the visible rows took 5,000 items from 12.4 s to 36 ms,
what was the rest of those twelve seconds?

The tick was the store hearing itself. Tasks keeps each task in a file and
watches its folder; every change on disk, its own save included, re-read
the whole folder. Timed from inside the store: the write took 3,805 ms, of
which 3,692 ms was a full reload that ran during the write's own wait. Two
fixes, one in the app and one under it:

- **The app** applies each watch change to the one file it names, keeps
  each file's text so it recognises its own save coming back, and keeps a
  task's object when its file is unchanged. A tick now spends 3 ms writing
  and about 110 ms recomputing the list's formulas.
- **The VFS** was slow at reading many small files. `readText` resolves a
  path segment by segment and then walks back up to rebuild it, about eight
  IndexedDB requests per file: 5,000 files took 2.9 s even from TypeScript,
  while listing the same folder (records included) took 31 ms. A new
  `Files.readTexts(paths)` reads them in one transaction, resolving each
  folder once and listing a folder many of the paths are in: 43 ms. Opening
  Tasks with 5,000 tasks went from about 4 s to under one.

Moving the reload onto `readTexts` broke a test that runs another program's
change in the middle of the store's file wait. The block arrived after the
call instead of during it: a string-list argument rides the binary bridge,
and the binary bridge never answered early with due blocks. That was the
same known gap the socket fake had worked around with text. Binary calls
whose answer is not raw bytes now park like JSON calls, which closed the
gap for everyone.

The rest of the twelve seconds was the reactive core again. With the
tracker fixed, an eager list of 4,000 rows built from scratch in 588 ms,
but growing a 2,000-row list to 4,000 took 2.1 s. `mapArray`, behind every
`each`, found each new item by scanning the whole old list. It now matches
by position first, looks values up in a map, scans objects from just after
the last match, and stops scanning once every old item is taken: 284 ms.
That still left a list whose objects are all replaced at once costing old ×
new, because Wren has no way to use an object as a map key. And `List.sort`
in the Wren core was a quicksort pivoting on the last element: quadratic on
sorted, reversed or all-equal input, which is why Tasks had written its own
merge sort.

Both fixes went into the fork, `codebutler/wren`, before pc. `List.sort` is
now a stable bottom-up merge sort. `Object.hash(obj)` is a number that
agrees with `Object.same`, unique to an object while it lives, so
`mapArray` keys the old list by it and every update is linear: a test that
replaces 4,000 objects and then reverses them took 17.8 s before and well
under one now. The first version returned the object's address, and a
security review flagged it. The address is now mixed with a per-VM key, a
bijection, so the numbers stay unique. Inside WebAssembly that is defence in
depth: addresses there are not randomised and Wren cannot read memory.

Tasks still sorts with its own merge when it reloads. Measured, the core's
sort calls the comparer block once per comparison and comes out half as slow
again on 5,000 tasks (83 ms against 57). What mattered more was not sorting
on every tick at all: the store now keeps its tasks in the list's order and
moves only the task that changed, found by a binary search, so the view
only filters. A tick with its formulas went from 325 ms to 80 ms in the
test harness.

## Tests that belong to the app

The other half of the request: why did these apps have TypeScript test files
at all? Wrench projects carry their own wren-testie tests, but CI never ran a
`.wap`'s `tests:`, and the test fakes could not do what the apps' tests
needed. Both are fixed, and `calc-wrap.test.ts`, `tasks-wrap.test.ts`,
`porthole-wrap.test.ts` and `telnet.test.ts` are gone.

Getting there produced three fakes and one lesson about timing.

- **`FakeNet.sockets.listen(port)`**: the test plays a server, reads what the
  program sent and sends back. A test run already had an in-memory network
  (the Help examples use it); test runs just never installed it.
- **`Fake.files.onNext(operation) { … }`**: run a block while the program's
  next file call of that kind is in flight. Tasks' trickiest tests are about
  exactly that: a Clear Done that has to survive a Remove landing during its
  file wait, a checkbox tick made while a rename is still waiting on the
  disk, an older reload that resumes after a newer one.
- **`form.command(name)`**, so a test can see that Remove Task turned on.

The timing lesson cost an hour. `server.send(bytes)` was meant to wait until
the program's `onData` had run, and the trace showed the block firing *after*
the call had answered. A blocks debug flag made the cause plain: a `t.bytes`
argument rides the binary bridge, `Host.callBin`, and only JSON calls answer
early with blocks that come due while the VM waits. `send(text)` and
`sendBytes([255, 253, 31])` take JSON and work. It is now a known gap in the
rules rather than a mystery for the next person.

A second near-miss: the first versions of the interleaving tests passed, and
would also have passed if the block ran *after* the file call. A five-line
probe test confirmed the block really runs mid-call, and walking each test
against the guard it pins (the reload generation, the busy flag, re-reading
the slot after the wait) confirmed each one fails without its guard.

## What changed in the apps you can see

Not much, deliberately. Calc, Clock, Tasks and Porthole render the same as
`main`, compared against a `main` worktree on a second port. Clock nearly
didn't: today's dashed outline had no designer row, so the first rewrite
dropped it. The designer grew one instead. A state look now has Outline and
Outline Style, a Text can be marked Selected like a Button, and today is a day
cell whose Selected row is bound to `days.value[i]["today"]`. Moving the look
off the background binding also exposed a stray stored background on one
cell, left over from whatever day the file was last saved. Telnet changed on purpose: one
window, Yore Shell as the first favorite (`localhost`, with a hint about
Remote Shell sharing when it is off), favorites you can add and remove,
hostnames off the list rows, and a toolkit fix so a terminal shows what was
written to it before it was on screen.

## Lessons

- **Copying a good-looking app copies its architecture too.** Telnet cloned
  Porthole's layout and its `refresh_()` in the same move. Check how a
  reference works, not just how it looks.
- **When the rule makes code worse, change the rule.** `as Null` on every
  handler would have been 40 annotations saying nothing; inferring what is
  certain kept Strict honest and the code quiet.
- **A test that passes either way is not a test.** Probe the mechanism, then
  check each test against the guard it claims to pin.
- **A written limit is a to-do item.** "Repeater for hundreds, ListView for
  thousands" lasted one review; asking how a worker *could* answer removed
  it. "Bytes calls don't answer early" is still in
  `.claude/rules/wrench-apps.md`, and is the next one.
- **Measure the whole path.** Building fewer rows fixed a third of the
  5,000-item cost; the rest was a quadratic loop in the reactive core that
  no row-building change would have touched.
