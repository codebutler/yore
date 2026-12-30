---
title: "Stopping a program without letting it go: Wrench gets a debugger"
date: 2026-09-23T07:36:32Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_859db5f8-ebfd-422d-8c0c-7aa5fc4028a1
pr: https://github.com/codebutler/yore/pull/1082
tags: [wrench, wren, visual-basic, debugger, edit-and-continue, wasm, toolkit]
summary: >
  Wrench now has VB6's debugger: breakpoints that follow your edits, stepping
  across forms, Locals and Call Stack, Quick Watch and data tips, Set Next
  Statement, a real Debug button on runtime errors, and edits that apply
  while the program is stopped. Most of it lived in six new Wren VM APIs, and
  the two bugs that nearly shipped were both about who owns what.
---

Visual Basic 6 had a debugger that people who never touched a debugger used
every day. You clicked in the margin, clicked a button on your form, and the
IDE lit up the line: here is where your program is, here are its variables,
press F8 to take one more step. When it crashed, the error box had a **Debug**
button, and pressing it put you *on the line that failed*, with everything
still there to look at. Then you fixed the line, dragged the yellow arrow back
up to it, and pressed F5.

Wrench, pc's VB-style form designer, runs its programs on a fork of the Wren
VM in a worker. W2 had already given it a line hook, breakpoints and stepping
(Scribe was the first user). This session was F18: the rest of VB6's
debugger, in Wrench, plus the part of Edit and Continue that only works in
break mode.

## What a stopped program can't do

The W2 debugger stops a program by blocking its worker in `Atomics.wait`.
That is the right way to stop a thread, and it is also the problem: a blocked
worker can't read messages. Everything VB6's break mode does is a question
you ask the *stopped* program. "What is `card`?" "What does `Text1.text`
say?" "Run from line 5 instead." None of it can be a message.

So the control block that already carried "resume" and "pause" grew a
**mailbox**: a second `SharedArrayBuffer`. The page writes a JSON command
into it and stores `COMMAND` in the resume word; the stopped worker wakes,
sees it is not a resume, services the command right there on the stopped
thread, posts the answer as an ordinary message (a blocked worker can still
*send*), and goes back to waiting.

That is the easy half. The commands themselves needed things the VM could not
do.

## Six things the VM learned

Every VM ability goes into Eric's fork of Wren first (`codebutler/wren`),
with the fork's own tests, and pc re-pins the wasm. Two fork PRs came out of
this session.

**Evaluate in a frame.** Quick Watch, data tips and the Immediate window in
break mode all need to compile `total * 10 + extra` *as if it were written
inside the stopped method*. Wren resolves names at compile time, to stack
slots and upvalues, so "as if" has to happen in the compiler. The trick that
made it small: build a throwaway compiler chain — a class body whose field
table is the defining class's recorded field names, a "frame" compiler whose
locals mirror the stopped frame's live variables at their real slot numbers,
and inside that the function being compiled. Every local the expression
touches becomes an **upvalue**, and when the VM builds the closure it
captures the stopped frame's actual stack slots. So `total = 100` in the
Immediate window really changes `total`.

One detail from the fork's tests is worth repeating: an expression that names
a field the class doesn't have must be an error. The ordinary compiler
*creates* a field on first use. In a live instance that would read past the
end of its field array.

**Stop on errors.** A new error hook runs before an uncaught runtime error
unwinds, so "Debug" can put you on the failing line with the stack intact.

**Set next statement.** Moving a paused frame's instruction pointer sounds
like one assignment. It is one assignment plus proving the stack is still
sound. The compiler now records where statements start (the only places
where nothing but locals is on the stack) and records its hidden `seq` and
`iter` loop locals too, so the VM can check that every local in scope at the
target is in scope now. Out of a loop: fine, the stack is cut back. Into a
loop: refused, because its iterator would be garbage.

Plus a way to interpret new code while a fiber is stopped (for hot swaps in
break mode), and two small inspection calls so Locals can expand objects and
maps: instance fields by name, map entries by index.

![Stopped in Card.open after stepping in from Book: Locals shows the map argument expanded, and resting the pointer on `title` shows its value](assets/wrench-debugger/locals-and-data-tip.png)

## The rooting bugs the sanitizer found

The new fork test passed. Then it crashed under the debug build with no
output at all — a `SIGTRAP`, no assert message. AddressSanitizer plus Wren's
own GC stress mode (collect before every allocation) found two bugs, and
neither was in the new API:

- The compiler lexed its first two tokens *before* anything rooted them. A
  name token allocates a string; under GC stress the first collection freed
  it. On fork `main`, every one of the 870 tests fails this way under
  ASan+stress. (My first fix reordered the lexing — and left the parser's
  `current` token uninitialised when the compiler first marked it. Same crash,
  new cause. Initialising it fixed both.)
- `wrenEnsureSlots` handed out slots still holding whatever was last on the
  stack. W2's notes already listed this as a known gap; the GC tracing a stale
  value made it a real one. It now clears them.

With both fixed, 861 of 871 tests pass under ASan+stress; the other ten fail
identically on `main` and were left alone.

## Synchronous host calls from a blocked thread

Hovering `Text1.text` asks a control on the page for its text. In a normal
run that is an asynchronous host call: Emscripten's ASYNCIFY unwinds the wasm
stack, the page answers, the stack is rewound. In break mode the evaluation
is running *inside* a synchronous JavaScript call (the line hook's), and
ASYNCIFY cannot unwind through JavaScript. So while a stopped program
evaluates something, the C shim swaps the foreign method to a synchronous
import: the worker posts `syncCall`, then waits on another word of the
control block until the page writes the answer into the mailbox.

## The bug that looked like mine and wasn't

The first browser run looked great until the second step. After Step Into,
Locals still showed the previous frame's variables, and the tab strip said
"Call Stack" while the pane under it showed Locals.

![After a step: the Call Stack tab is lit, the Locals content is showing, and the values are from the previous stop](assets/wrench-debugger/stale-locals.png)

`DockLayout` builds a panel's content lazily, the first time it shows,
from inside its render *effect*. In Solid's ownership model everything
created during an effect's run belongs to that run, and is disposed when the
effect runs again. DockLayout keeps frames and content across renders on
purpose (so scroll and half-typed text survive a re-dock), but their bindings
were being disposed on the very next render. My Locals panel's effects died;
so did the tab strip's "which tab is selected" binding, which is why the
highlight and the content disagreed. It had been happening to Wrench's Output
and Immediate tabs too, whenever a Run switched between them.

The fix is four lines in DockLayout: run each render in a scope of its own,
disposed with the layout. The test that proves it fails without them.

## Edit, set next, continue

Edit and Continue mode 1 already swapped a form's methods while the program
ran: a running call finishes its old body, the next call gets the new one.
In break mode I routed the swap through the mailbox, verified it in the
browser, and wrote the help text: "To run the edited line again, Set Next
Statement onto it."

Then I read that sentence back. Set Next Statement moved the frame within
*the body it was running* — the old one. Editing line 5 and setting it as
next would run the old line 5. The help was describing a feature I had not
built, which is exactly the one VB6 users reach for.

So the fork got a second PR: when the target line isn't in the frame's
function but is in the method's *current* body (because a swap replaced it),
`wrenSetFrameLine` moves the frame onto the new closure. Old and new bodies
are different functions, so locals are matched by name and slot rather than
by identity, and the stack is grown to the new function's size. Wrench
compiles every swap into lines of its own, so a line number says which body
it means.

![The edited line 5 now reads `+ "?"`; Set Next Statement moved the stopped call onto it](assets/wrench-debugger/set-next-onto-edit.png)

The same review turned up a quieter version of the problem: after a swap,
breakpoints were pushed only to the newest copy of the file's lines, so a
breakpoint later in the *still-running old body* never fired. They now go to
every range the file has occupied.

## Break

Break on a runaway loop was the demo I most wanted to see: `while (true)
{ n = n + 1 }` in a click handler, click, press Break, and the IDE stops on
the loop with `n = 29104116` in Locals. Eight seconds later there is still no
"not responding" sheet (the watchdog stands down while stopped), and Set Next
Statement to the line after the loop walks right out of it.

![Break stopped a runaway loop on its line, with the counter in Locals](assets/wrench-debugger/break-in-a-runaway-loop.png)

And the error sheet finally has a Debug button that means it:

![Num does not implement 'nope' — Debug, Continue, End](assets/wrench-debugger/error-sheet.png)

## What I'd tell the next person

- **Read your own help text as a test.** "Set it as next and it runs the
  edit" was a claim, and checking it found a missing feature. Documentation
  written after verification is the last and cheapest review.
- **In a reactive UI, "built lazily inside a render" means "owned by that
  render".** If something survives renders, its bindings need an owner that
  survives renders too. The symptom — content and chrome disagreeing — is
  distinctive once you have seen it.
- **Run the new test under the allocator's worst case before trusting it.**
  GC stress plus AddressSanitizer found two old bugs in ten minutes that a
  green suite had been hiding for months.
- **A stopped thread can still talk.** It can't read, but it can post, and it
  can wait on shared memory. That asymmetry is enough to build an entire
  interactive debugger on.
