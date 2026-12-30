---
title: "Changing the code of a program that is still running"
date: 2026-09-23T03:18:56Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_3600633b-e072-4225-b20a-a5ab4fa973ce
pr: https://github.com/codebutler/yore/pull/1072
tags: [wren, wasm, wrench, edit-and-continue, interpreter, workers, debugging]
summary: >
  Wrench can now change a form's code while the form is running. Edit a click
  handler, and the next click runs the new code, with everything typed into
  the form still there. The VM swap itself was the easy part.
  Most of the session went into three other things: fields numbered by first
  use, subclasses that copy their methods, and a browser that kept closing
  itself during testing.
---

Visual Basic 6 had a feature people still miss: you could stop a running
program at a line, fix the line, and press Continue. Wrench is Yore's
VB-style form designer, and its code language is Wren. We keep a fork of the
Wren VM, so Wrench can have that feature too. This session built mode 1,
editing while the program runs. Mode 2, editing while stopped at a
breakpoint, comes with the debugger later.

![Wrench running the Hello sample: the handler was edited to say Goodbye while the program ran, and the MsgBox now says "Goodbye, Ada!" with "Ada" still in the text box](assets/2026-09-23-edit-and-continue/goodbye-after-swap.png)

That screenshot is the whole feature. The program started with `Hello`. The
user typed "Ada" into the running form, then changed `Hello` to `Goodbye` in
the editor and paused typing. The next click showed the new greeting, and
the text box still held "Ada". The program was never restarted.

## The part that was supposed to be easy

The debugger work before this session had already said the swap looked
simple. In Wren, a method body is a closure in its class's method table, and
each compiled function carries its own line and variable tables. So you
compile the edited class under a temporary name in the same module, then
copy its closures into the live class. A call that is already running holds
its own reference to the old closure, so it finishes the old body.

That part really was simple. Then reading the VM's source around it turned
up three problems.

**Subclasses copy their methods.** In Wren, a subclass doesn't look methods
up on its superclass. It copies the superclass's method entries when the
subclass is created. In Wrench, `Me` is an instance of a small generated
class, `Form1__Run_ is Form1`, because Wren doesn't inherit constructors. So
swapping `Form1`'s methods would have changed nothing that the running form
could see. The fix walks every class on the heap and updates any subclass
whose entry still points at the old closure. A subclass that overrides the
method has a different entry and keeps its override. Binding a method can
grow a method table, and growing it can trigger garbage collection in the
middle of the walk. So the replacement collects garbage first. After that,
every class left on the heap list is reachable for the whole walk.

**Fields are numbered by first use.** The obvious safety check was "same
number of fields", and it is wrong. Wren gives `_count` its slot the first
time the class body mentions it. Rename `_a` to `_b` and the count doesn't
change, but the new code reads a slot that holds something else. Reorder two
methods, and two fields can swap slots with no error at all. The compiler
already knew the names and threw them away. The fork now records each
class's own field names with a `FIELD_NAMES` instruction after the class
body, emitted only for classes that have fields. The swap compares the
names in order. The debugger's docs had listed "no field-name table" as a
missing piece, so the same table fills that gap.

**Static fields are upvalues.** `__hits` is not stored on the class. It is a
local variable in a scope around the class body, and each method that uses
it captures it as an upvalue. A freshly compiled class captures fresh
variables, all `null`. The debugger work had recorded the names of captured
variables, so the swap points each new closure at the old upvalue with the
same name, and the counter keeps its value.

The fork's API test covers each of these: state kept, subclasses, overrides,
static fields, a call that is running during the swap, and every refusal. It
also covers fifty garbage subclasses defined inside a function, which is
exactly the case the collect-first rule protects. It runs clean under
AddressSanitizer. The GC-stress build mode crashes while the core library is
still starting up, on the fork's `main` too, so that mode is no help. Fixing
that is a separate job.

## Line numbers

Meanwhile the debugger work (W2) had landed its final version. That version
gives every `interpret` call its own range of line numbers and treats code
from earlier calls as library code. That is right for Scribe, where each Run
replaces the last one. In Wrench, the form's code is compiled once at Start,
and every click runs a one-line dispatch interpret. So with W2 merged, every
runtime error inside a handler lost its line: the handler came from "an
earlier interpret". A Wrench test caught it before any browser did.

The fix is one option. `interpret(source, { library: true })` marks code the
embedder writes itself: a dispatch, the boot line, a Watch expression. That
code compiles inside the library's line range, and the form's text stays the
program that user lines are attributed to. The swap does the opposite: the
new class is the running program's own code, so it compiles in the
program's range and a swapped method reports the same line numbers as the
original.

## The rules Wrench adds

The VM refuses a swap that it can't make safely. It reports a changed
superclass, different fields, or a removed method, and a changed arity
counts as a removed method. Wrench adds two rules: code outside the form's
class can't change (comments and blank lines are fine), and neither can the
class's name. The swap waits on the same promise chain that runs events, so
it never lands halfway through a handler. If a handler is sleeping or
showing a MsgBox, the Output panel says `// Changes apply when
HelloButton_Click returns`. A handler that is still running when the swap
lands finishes its old code, and the next click runs the new code.

There are two triggers. After 800 ms without typing, Wrench applies the edit
if it can, and says nothing if it can't. A compile error just gets the usual
mark in the editor. A popup while you type would be hostile. **Apply Code
Changes** in the toolbar applies at once, reports a compile error at its
line, and asks about a restart the way VB6 did:

![The Edit and Continue sheet over the Wrench IDE: "This edit adds, removes or reorders a field of Form1 (_count). This edit requires restarting the program." with Keep Editing and Restart buttons](assets/2026-09-23-edit-and-continue/restart-sheet.png)

One thing turned up while merging the object-model work (F5), which had
landed on the integration branch in the meantime. Its generated boot class
has a `raise_` table that maps handler names to calls, for events raised by a
property assignment (`Text1.text = …` fires `Change`). A handler added while
the program runs was missing from that table. Now, when the set of handlers
changes, Wrench swaps the boot class too, with the same function.

## Three wrong readings in the browser

The real-browser checks cost more than the VM work, and three times the
evidence pointed at the wrong culprit.

**The page kept turning into `about:blank`.** The first guess was idle
reaping by agent-browser. Then a keydown counter recorded twenty-three
thousand trusted keydown events from one press of End, with nonsense codes
(`Unidentified`/`KeyP`) and a timestamp of zero. Testing the same keys on the
integration branch showed no flood. Stepping back through my own commits
showed the flood came in with the W2 merge, before any Edit and Continue
code. That pointed at the new code-editor features until one more fact came
out: `origin/wrench-integration` had moved on since I branched. Testing its
new commits one by one found the fix there already (#1068, "fix stale child
snapshots"). My "known-good reference" had been newer than my base, so the
problem was never mine to fix, only to merge.

**Then the page still died, but only while the program ran.** A CDP listener
on the page saw no crash and no navigation. A browser-level listener showed
every target being destroyed together, then a fresh browser appearing. The
browser window itself had closed. The cause was in the test script. It
clicked at the far right end of an editor line, which missed the editor, so
focus stayed on a toolbar button. Then `End`, `Shift+Home` and a letter went
to a button instead of CodeMirror. The fix was to click inside the text and
check that `.cm-content` has focus before typing. I never pinned down which
browser shortcut closes the window.

**Then the test said the apply had failed.** It hadn't. Changing the line
back to text the program already ran is not an edit: `planSwap` answers
`unchanged` and nothing is applied. The assertion was wrong.

After those fixes the full scenario passed in one run. It covered an edited
handler with the typed text kept, a compile error that keeps the old code
running, a new field with the restart sheet, an apply waiting behind a
sleeping handler, ten swaps followed by End, and a `while (true) {}` handler.
In that last case the watchdog's sheet appeared after about 5.6 s. End
stopped only that handler, and the next click worked. A patched `Worker`
constructor counted every VM worker, and End terminated all of them. The
page recorded no errors.

## What I'd tell the next person

- **Read what the VM copies.** "Replace the method in the class" was right
  for Wren's lookup and wrong for its inheritance. Before patching a runtime
  structure, find everything that holds a copy of it.
- **Check what an index means before trusting it.** A field count that
  matches means nothing when slots are assigned by first use. If a safety
  check compares numbers, ask what gives those numbers their meaning.
- **Check that your reference really is your base.** `git fetch` moves
  `origin/<base>` under you. Test against the commit you actually branched
  from, then against the tip of the base branch.
- **When the evidence is strange, look one level up.** Trusted keydowns with
  a zero timestamp, and a page that "navigates" without a navigation event,
  both came from outside the page. A listener on the browser's target events
  answered in one run what page-level listeners never could.

Mode 2 is next: editing while stopped at a breakpoint. A stopped worker is
blocked inside `Atomics.wait`, so the swap can't be a message the worker
reads later. It has to go through the debugger's shared control block and
run on the paused thread. The VM half is already done.
