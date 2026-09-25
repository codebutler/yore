# Wrench — retro-future ideas: what a branched timeline would build next

**Status:** ideation. Nothing here is scheduled or built; each idea that
goes forward gets its own plan (`superpowers:writing-plans`) and is checked
against the decisions in § 1.
**Date:** 2026-09-25
**Branch of record:** `wrench-integration` at `c0a0be1c2` (tree reorg area 4,
#1145). Landed and assumed below: F1–F8, F10 Make App (#1092), F11, F13,
F17, F18, F19 YoreLink (#1084), Edit and Continue mode 1, M1–M3, the worker
VM (W1), the debugger hook (W2), the watchdog (W3), the History panel, the
language service, YAML projects (#1125), and the renderer's cross-window
live-subtree adoption (`f0a82ba4d`).
**Companions:** [the Wrench plan](./2026-09-19-wrench-visual-basic-app.md)
(F12/F15/F16 design text), [the Coverage track](./2026-09-23-wrench-coverage-track.md)
(G0–G8), [the bindings generator](./2026-09-23-wren-bindings-generation.md)
(`Signal` option C, `@wren-tray`), [the tree reorg](./2026-09-24-ts-tree-reorg.md).

The question this answers: **what else could Wrench do?** Not "what did
VB6 have" (the parity checklist answered that) and not "what does VS Code
have" (nothing here needs a language server). The brief from Eric: Yore is
a desktop from a timeline that branched, and the point of the whole system
is to make people stop, think about what might have been, and leave a
little surprised and confused. Wrench is that desktop's tool for making
programs, so its features have to come from that timeline too.

## 0. What "retro-future, alternate reality" means for Wrench

Yore already made its divergences. Its personal web is peer-to-peer
(`yore://`, Neighbors, Wire), identity is a keypair rather than an account,
every file keeps its versions, one scripting language lives in the OS and
reaches every app, collaboration is a link rather than a service, and
windows are built from real widgets even at design time. Wrench is the RAD
tool of *that* operating system. So the rule for a Wrench feature is not
"was it in 1998" or "is it in 2026"; it is:

> **Name the branch, then build what the branched world would have built
> next out of Yore's own parts.**

A candidate passes when all four hold:

1. **It has a divergence point you can state in one sentence.** "In 19xx,
   A happened instead of B." The feature is *not* A. It is what a world
   where A happened would have shipped by now, using YoreNet, the VFS's
   versions, the tray, Signals, the debugger, Neighbors, Quick Look, Mail.
   If the feature's name is the old tool's name, it is a revival; rename or
   drop it.
2. **It has the sentence.** The user says something out loud that starts
   with *wait* and ends in a question the feature answers by simply
   working: "wait, I can edit a program while it's running?", "wait, where
   is the server?", "wait, is this an email or a program?" If the sentence
   cannot be written, the idea is a feature, not a moment.
3. **It is four parts familiar to one part strange.** The mechanics are
   ones people already know here: drag from the Toolbox, type in a
   Properties row, double-click, the title menu, a History step. Exactly
   one assumption is inverted. Two inversions at once reads as a demo;
   zero reads as a product update.
4. **It is deadpan.** The Help page describes it as ordinary. Nothing winks
   or says "imagine if". The confusion is the user's discovery, not the
   product's joke. (Cyber FX is an aesthetic layer; a Wrench feature is not
   an effect.)

What fails the test:

- **Merely retro** — it recreates a constraint that no longer exists
  (twips, Procedure View, control arrays, a Components dialog, MDI). The
  parity pass deleted these on purpose; nothing below brings one back.
- **Merely modern** — it exists in VS Code, Figma, Retool or Replay, and
  only the font changed. Git panels, a marketplace, Copilot, a time-travel
  debugger: our timeline built those, so they say nothing about the other
  one.
- **A second language.** Wren only. Patch cords and formulas appear below
  only as *bindings* between controls and tray items, never as a way to
  write logic.

The ideas compound. The cords of § 2.8 run off the form to a Neighbor
(§ 2.12); Peek (§ 2.2) works on a form you tuned in to over `yore://`
(§ 2.16); a form you Send (§ 2.15) arrives asleep (§ 2.4) and sealed
(§ 2.14). That is what makes them feel like one world rather than a list.

## 1. Decisions this respects

Every idea below was checked against these. An idea that needs one of them
bent says so and stops there.

- **No VB6 nostalgia** for its own sake; copy VB6 only where its design is
  still best (§ What stays in the Wrench plan).
- **No invisible controls on a form.** Non-visual things are code APIs or
  **tray components** (`@wren-tray`) shown below the surface, never on it.
- **The designer never references code.** Bindings go designer → controls
  and tray items. A formula or cord may name a control or a tray item; it
  may not name a form method.
- **Components (F15), Repeater and Records, per-axis Fixed/Hug/Fill,
  Row/Column,** fluent code-built UI with Signals (`Window.new()…`,
  `Form is Window`), styled-text runs, theme-token colours — all decided;
  ideas build on them, none re-argues them.
- **Every Wren binding is generated from TypeScript** (JSDoc + `@wren-*`
  tags, no hand-written wrappers), and **every control is a toolkit
  widget** with a TypeScript first consumer. A new widget lands with an
  existing app before Wrench uses it.
- **Run interprets on a worker**, one VM per worker; per-frame drawing goes
  through G4's accumulator.
- **Make App writes a snapshot**, stamped `madeFrom`; an installed app does
  not change under you.
- **The toolbar rule**: toolbars carry tools; undo, clipboard, print,
  options, help live in the title menu and keys.
- **Monaspace Krypton** is the code face; **no backwards compatibility**,
  ever. Sample apps live in the New Project dialog.
- **Sizes** use the Coverage track's scale: **S** one PR, **M** two or
  three, **L** four or more, **XL** its own track (like Track W).

## 2. The ideas

| # | Name | The branch, in five words | Depends on | Size |
|---|---|---|---|---|
| 2.1 | Take It Apart | the EXE kept its form | E&C, Make App | L |
| 2.2 | Peek | every object has a sheet | W2, Properties window | M |
| 2.3 | X-ray | everything is a form | DesignSurface | M |
| 2.4 | Sleep, don't Stop | programs wake, never start | W2 inspection | M (XL for a true image) |
| 2.5 | Scrub | time is an axis of files | VFS versions, E&C | M |
| 2.6 | The Time Knob | the clock is a knob | `std/time`, `std/timers` | S |
| 2.7 | Record a Handler | the Record button beside Run | Peek, code model | M |
| 2.8 | `=` in Every Property Box, and Cords | the spreadsheet married the form | F16 Signal (option C) | M |
| 2.9 | The Back of the Form | a window has two sides | tray (`@wren-tray`) | S–M |
| 2.10 | Wear | interfaces age like objects | made-app runtime | S–M |
| 2.11 | Run Together | multi-user was the default run | F19, F16 | L |
| 2.12 | A Neighbor in the Tray | a data source is a person | G6b rooms, F16 | L |
| 2.13 | Everyone's Toolbox | components are files on a friend's disk | F15, Neighbors | M |
| 2.14 | Sealed Runs | capabilities won in 1975 | G6a identity, `Caller` | L |
| 2.15 | Send This Form | mail carried programs | 2.14, 2.4, 2.17, Mail previews | XL |
| 2.16 | Tune In | the personal web served programs | 2.14, Spin/Surf, net-web kv | L |
| 2.17 | Porthole | every window is a part | live-subtree adoption | L |
| 2.18 | Desk Controls | the desktop is a form you own | G5 hosting | M |
| 2.19 | Floor Plan | an app is a place with doors | symbol index | M |
| 2.20 | The Strip | programs were printed | F13 print, Cam | M |
| 2.21 | Print the Manual | software came with a manual | F13 print, outline | S–M |

Each entry: the pitch in the voice of that timeline's Wrench Help, the
divergence point, the moment, how it fits Wrench's model, the size with the
hardest part named.

### 2.1 Take It Apart

![Mockup: Take It Apart](./assets/wrench-retrofuture-ideas/01-take-it-apart.png)

**Pitch.** Any program made with Wrench can be taken apart while it runs.
Right-click a running form, anywhere on it, and choose **Open in Wrench**.
Wrench opens with that program's project, and the running window becomes
the design surface: the Properties panel shows the button you right-clicked,
and changing its Text changes it in front of you. The program keeps running
the whole time; a handler you edit applies on the next click. If the program
is yours, you are editing your project. If it came from someone else, Wrench
makes you a copy first and says so in the title.

**Divergence point.** In 1993 the form designer and the compiled program
never separated: an installed program kept its form and its source under
it, the way a document keeps its text. "Make EXE" became "Make App", and
"Open in Wrench" appeared on every app made that way.

**The moment.** You are using Bill Splitter, not writing it. The Tip label
is in the wrong place. You right-click it, pick Open in Wrench, drag it two
grid cells down in the *running* window, and it stays there. "Wait, I can
edit an app while it's running? One I didn't write?"

**Fit.** Make App already stamps `madeFrom` (the source inode) and keeps a
full project snapshot in the Droplets folder, so the source is always at
hand. Edit and Continue (mode 1) already applies code edits to a live run.
`DesignSurface` already puts real widgets under a capture layer. What is new
is *attaching* the designer to a run it did not start, and letting the
design surface be the run window rather than a copy of it.

**Size: L.** Hardest part: the attach seam. Today the designer owns its run
(`store` → runtime); here the run was started by the registry under the
made app's id, and Wrench must adopt it — its VM, its windows, its history —
without a second runtime. The snapshot rule stays: edits to a foreign made
app land in a new project, never in the installed snapshot.

### 2.2 Peek

![Mockup: Peek](./assets/wrench-retrofuture-ideas/02-peek.png)

**Pitch.** Hold Alt and click any control in any running Wrench program.
A small sheet opens beside it: the control's live properties, editable; its
events and which method handles each; its bindings, with the cords drawn
to their sources. Type into a property and the running program changes.
Click a handler name and the code opens at that line, if the program's
source is on this machine. Peek is not a debugger and does not pause
anything; it is the same Properties window Filer shows for a file, pointed
at a live object.

**Divergence point.** In 1981 the Star's property sheet became the
operating system's universal inspector rather than one application's
dialog. Every object on screen answers to it, and programs never got to opt
out.

**The moment.** Alt-click the total label in a running Bill Splitter. Its
sheet says `text = "$42.10"`, `bound to: = sum(items.amount) + tip`. You
change the font size and it grows in place. "Wait, this works on running
programs? On any of them?"

**Fit.** Control values live on the page as widget state, so reads and
writes need no VM round trip; the control descriptors (today under
`wrench-runtime/model`, G1's `generated/designer/*` later) already describe
every property row; W2's inspection gives the form's fields when the sheet
is opened on the form itself. The sheet is
`js/properties-window.ts` with a "live object" page beside the file pages.

**Size: M.** Hardest part: a `PropertyGrid` over a live control with no
designer store behind it. Writes must go through the same host route the
runtime uses for `control.prop = v` (so the "events come from the user
only" rule holds: a Peek edit raises nothing), and a made app must expose
its control tree to Peek without Wrench being open.

### 2.3 X-ray

![Mockup: X-ray](./assets/wrench-retrofuture-ideas/03-x-ray.png)

**Pitch.** Open in Wrench works on every window, not only the ones Wrench
made. Mail, Calc, Settings — choose **X-ray** from the title menu and the
window's controls appear in a read-only designer: named, outlined, listed
in the Outline, each with its Properties. You cannot change them (those
programs are made of TypeScript, and Wrench says so in the status bar), but
you can copy a control to your own form and it comes across as the same
kind of thing.

**Divergence point.** In 1995 every application on the desktop was built
from the same widget kit the RAD tool used, so the RAD tool could always
read an application back, whatever language wrote it.

**The moment.** X-ray on Mail. The compose window is a Column with a Row of
buttons and a RichTextEditor, and it looks exactly like something you could
have drawn. You copy its toolbar into your project. "Wait, everything is a
form?"

**Fit.** Every app window *is* a retained toolkit tree (`WidgetNode.state`),
and `DesignSurface` already hosts flow containers with measured hit
testing. X-ray is a read-only surface over a foreign window's frame id.
Unnamed widgets get generated names, greyed. Copy produces a `ControlSpec`
only for widgets that are `@wren-control` after G1/G2; the rest copy as a
placeholder with the widget's name.

**Size: M.** Hardest part: the boundary. An app reading another app's
retained widget tree is exactly what the cross-module DOM rule forbids
today (it is why the Coverage track puts `internals` out of scope), so
X-ray needs a new platform capability first — a read-only, closed tree
value by frame id, realized below the renderer boundary — and only then
the mapping of that tree (nested boxes, sizing modes, slots) onto the
designer's item model with no app-specific knowledge. Flagged like 2.19:
if that capability is judged a hole in the boundary rather than a seam,
this idea stops here.

### 2.4 Sleep, don't Stop

![Mockup: Sleep, don't Stop](./assets/wrench-retrofuture-ideas/04-sleep.png)

**Pitch.** The End button is called **Sleep**. A sleeping program keeps its
place: every control's value, the form's fields as a map, which window was
in front. Open it tomorrow and it wakes where it was — a countdown at 0:42
is still at 0:42, and the History panel shows a *Woke* row. `Form_Wake(e)`
runs with `e.state`, the map of fields it went to sleep with, so a form
that keeps its own data can put it back; controls put themselves back.

**Divergence point.** In 1980 the image won. Programs are not started; they
are woken, and "quit" is a thing that happens to a program only when you
throw it away.

**The moment.** You reload the browser. The Start menu still lists your
stopwatch, and it opens at 00:31.8, running. You never saved anything.
"Wait, it remembered? Across a reload?"

**Fit.** Control state lives on the page (widget state; a snapshot is the
sparse record the YAML writer already produces). Fields come out through
W2's variable inspection at the moment of sleep. The sleep file sits beside
the made app's snapshot under `/Home/Library/Scripts/Droplets/`, versioned
like any file. Timers are re-armed by the author in `Form_Wake`, honestly:
Wren has no image format, so fields are *handed back*, not restored by
magic.

**Size: M** for the shallow sleep; **XL** for a true heap image in the fork
(`codebutler/wren`, fork-first), which would make fields, fibers and
closures survive without any `Form_Wake`. Hardest part: deciding, visibly,
what sleeps and what does not, and making a program that ignores
`Form_Wake` still wake sensibly.

### 2.5 Scrub

![Mockup: Scrub](./assets/wrench-retrofuture-ideas/05-scrub.png)

**Pitch.** Every saved version of a project runs. The History panel lists
them above the steps, and each has **Run this version**; two can run side
by side. Better: while a program runs, drag the History panel's slider, and
the running program follows — the form changes shape, handlers change
behaviour — without stopping. Let go on last Tuesday and you are using last
Tuesday's program.

**Divergence point.** In 1978 the filesystem kept every version of every
file natively (`;1`, `;2`, forever), and tools grew up assuming time is a
dimension of a document, not a separate system you check things into.

**The moment.** The bug appeared "sometime this week". You press Run, grab
the slider, and drag left until the bug goes away, then right one notch.
The diff for that notch is one line. "Wait, I can scrub through my program
while it's running?"

**Fit.** `listVersions`/`readVersionById` on the VFS; Edit and Continue
applies the code half of a version to the live VM; the designer half is a
form-model diff the runtime already applies for E&C's own designer edits.
The History panel gets a scrubber row above the saved versions.

**Size: M.** Hardest part: E&C today applies *code* edits; a version can
also add or remove controls and rewire handlers, so the runtime needs a
"replace form model, keep field values where names survive" step, and a
clear rule for a version that no longer compiles (the scrubber shows it
red and keeps the last good one running).

### 2.6 The Time Knob

![Mockup: The Time Knob](./assets/wrench-retrofuture-ideas/06-time-knob.png)

**Pitch.** While a program runs, the Debug toolbar has a small clock with a
knob. Turn it right and the program's time runs faster: `Timer.every(1000)`
fires ten times a second, `Date.now` advances at ten seconds a second. Turn
it left and time slows, or stops. Only the program's time; the desktop's
clock is not yours to turn. The knob's setting is saved with the project's
Options so a test can be replayed.

**Divergence point.** In 1984 the operating system's clock was a knob on
the front of the machine, and the RAD tool inherited it: every program
gets its own.

**The moment.** Your countdown says 10:00. You twist the knob to the right
and watch it run out in six seconds; the "Time's up!" dialog appears. You
twist it left and the dialog's timer stalls mid-blink. "Wait, I can turn
time?"

**Fit.** `sdk/std/time.ts`'s `now()` is already mockable by rule (never
`Date.now()` in app code), and `std/timers` is a generated service with a
`Caller`, so the scale is per VM, applied in the timers and time adapters.
Nothing in the program knows.

**Size: S.** Hardest part: timers already scheduled with `setTimeout` must
be re-armed when the scale changes, and the knob must not touch the
desktop's `now()` (two clocks, one seam).

### 2.7 Record a Handler

![Mockup: Record a Handler](./assets/wrench-retrofuture-ideas/07-record-a-handler.png)

**Pitch.** Run a program with no code in it. Click a button, and the Output
window says: *button1 was clicked; nothing is written for that yet.* Beside
it, a **Record** link. Press it, and now use the program the way it
*should* behave: Peek a label and set its text, Peek a list and clear its
items, set a field. Press Stop. `button1_Click` exists in the Code tab with
exactly those three lines. Wrench wrote what you did, not what you meant.

**Divergence point.** In 1993 the Record button went next to Run. Every
program can be shown its own behaviour once, and the code it writes is the
plain code you would have written.

**The moment.** You have never opened the Code tab. The program does what
you showed it, and when you finally look, the code is three ordinary
assignments with your name on nothing. "Wait, it wrote that from watching
me?"

**Fit.** The runtime already routes every property set and knows a user
edit from a code effect; Peek (2.2) is the input device; the code model's
`ensureMember` writes the handler as a named History step. No
generalisation is attempted — no loops, no conditionals — and the Help page
says so; that is the honest half of the divergence.

**Size: M.** Hardest part: the recorder must capture *intent* edits (through
Peek and the Properties sheet) and ignore ordinary input (typing into a
TextBox is what a user does, not what the handler should do), and the
generated lines have to read like the samples, not like a macro.

### 2.8 `=` in Every Property Box, and Cords

![Mockup: `=` in Every Property Box, and Cords](./assets/wrench-retrofuture-ideas/08-formula-properties.png)

**Pitch.** Type `=` in any Properties row and the row becomes a formula:
`= slider1.value * 2`, `= list1.selected.name`, `= tip.on ? total * 1.18
: total`. A formula names controls and tray items on this form, and
nothing else. While a formula's row is selected, the designer draws a cord
from that control to each control it depends on. **Show Cords** in the
status bar draws all of them. Cords go off the edge of the form to the tray
below it, and, with 2.12, off the desktop to a Neighbor. Drag from one
control's edge to another's while holding Alt to write a geometry formula
(`= button1.left + button1.width + 10`) without typing it. The **Formulas**
panel lists every binding on the form in a table with its current value.

**Divergence point.** In 1991 the spreadsheet's `=` shipped in the form
designer's property box. Bindings were drawn, code was written, and the two
never mixed.

**The moment.** Width: `= label1.width`. Run. Change the label's text; the
button grows. There is no handler anywhere. "Wait, where's the code for
that?"

**Fit.** This is F16's `Signal` (option C: bindings evaluate on the page
with no worker round trip) with a surface. A formula is a closed grammar —
numbers, strings, arithmetic, comparisons, `?:`, a short function list, and
property paths — evaluated as a page-side `Computed`; anything beyond it is
"write a handler". The designer references controls and tray items only,
never a method, which keeps the standing rule. The Formulas panel is a
`DataTable`.

**Size: M.** Hardest part: two grammars (the page-side formula and Wren)
must feel like one thing to the user while being kept apart in the
implementation, and a formula that names a form method has to be refused
in a way that teaches rather than scolds.

### 2.9 The Back of the Form

![Mockup: The Back of the Form](./assets/wrench-retrofuture-ideas/09-back-of-the-form.png)

**Pitch.** Every form has a back. Press **Flip** on the Design tab and the
artboard turns over. On the back are the things the front does not show:
the tray components (Signals, Timers, Records, a Room), the Formulas panel
(2.8), and a notes pane in the form's own hand. Drop a tray component on
the back, not the front. Flip again and the front is where you left it.

**Divergence point.** In 1987 the card had a back, and the convention
stuck: every window in the system is two-sided, and the reverse is where
its machinery lives.

**The moment.** The status bar says "2 components on the back". You press
Flip and the form rotates on its vertical axis; a Timer and a Signal sit on
a cork-coloured board with a note. "Wait, forms have a back?"

**Fit.** `@wren-tray` already says tray components are shown *below* the
surface, edited in Properties, with events handled as `name_Event`; the
back is where "below" lives. The Artboard gets a `flip()` transition; the
back is another `DesignSurface` whose items are the tray components, so
selection, Properties, delete and undo are the same code.

**Size: S–M.** Hardest part: the flip has to be a real turn of the same
artboard, not a tab, and it must survive the compositor (a transform on the
artboard box, not on the window).

### 2.10 Wear

![Mockup: Wear](./assets/wrench-retrofuture-ideas/10-wear.png)

**Pitch.** A made app remembers how it is used. Each control counts its own
clicks, keys and drags, locally, in a file beside the app. After a while a
button that is pressed a hundred times a day has a worn face; a menu item
nobody chooses is a little pale. In Wrench, **View ▸ Wear** overlays the
counts on the form so you can see where your users actually go. Nothing
leaves the machine.

**Divergence point.** In 1992 edit wear and read wear shipped in the
window system, not in a paper. Interfaces age like objects, and a designer
reads the wear the way a carpenter reads a floor.

**The moment.** Your Bill Splitter after a month: the Add Item button is
darker at its left edge, where you always click it. Open the project and
the Wear view says the Tax field has been touched twice. "Wait, my
buttons get worn?"

**Fit.** The made-app runtime already sees every routed event; counts go to
`/Home/Library/Wrench/Wear/<app>.yaml` (throttled, versioned like any
file). A toolkit paint state `wear(level)` renders it, so the widget draws
it and no app styles anything. `control.wear` is a read-only generated
property.

**Size: S–M.** Hardest part: the paint. Wear must look like use, not like
dirt, in both themes, and be one toolkit paint modifier that every widget
honours the same way.

### 2.11 Run Together

![Mockup: Run Together](./assets/wrench-retrofuture-ideas/11-run-together.png)

**Pitch.** In a YoreLink session, Run runs for everyone. The host presses
F5; each peer gets "Eric started the program — join?" and a window of
their own. Every peer runs their own copy, but the tray components marked
**Shared** are one value for all of them: a Shared Signal, a Shared
Record. Click Add on your side and the list grows on theirs. Fields and
unshared controls stay yours. The designer marks Shared things with the
YoreLink glyph so the line is visible before Run.

**Divergence point.** In 1994 multi-user was the default run mode of the
RAD tool, because the network was a room you were already in. Single-user
was the special case: a session of one.

**The moment.** Two people, two windows, one tally. You type a bill item;
it appears on the other screen with the other person's cursor next to it.
"Wait, we're both inside the program?"

**Fit.** F19 already shares the *project* through a Y.Doc with per-peer
undo; Run Together adds a `run` map to the same document holding the
Shared tray components' values, merged the way the project's keys merge
(last writer wins per key). Each peer's VM binds its Shared Signals to
that map. Nothing else crosses.

**Size: L.** Hardest part: keeping the shared/unshared line legible and
honest. A Shared Record with a per-peer selection, a handler that runs on
one side only, a Timer that must tick once for the group — each needs a
visible answer, and the answer is a Properties row, not a rule in Help.

### 2.12 A Neighbor in the Tray

![Mockup: A Neighbor in the Tray](./assets/wrench-retrofuture-ideas/12-neighbor-in-the-tray.png)

**Pitch.** The tray has a component called **Neighbor**. Drop one on the
back of your form and pick a person from Buddies. Now their published
Signals appear in your formula picker as `eric.total`, `eric.online`, and
any of your controls can bind to one. On their side, a Signal is published
by ticking **Published** in its Properties. No server, no address, no
protocol: a person is a data source.

**Divergence point.** In 1997 the peer-to-peer fabric was part of the
operating system, so "data source" meant a person before it meant a
database. Every program could subscribe to any other program's values,
across machines, by naming who.

**The moment.** Your slider's Value is `= eric.slider`. Eric moves his; yours
moves. You look for the cable. "Wait, where's the server?"

**Fit.** G6b's typed room API (`Room`, presence) is the transport; a
published Signal is advertised in the presence payload, and a Neighbor
component is a `@wren-tray` class over it, so its properties and events
are generated. Bindings are F16's. Trust is YoreLink's: values are signed
by the publisher's key, and a Neighbor that goes offline leaves the last
value with a dim cord.

**Size: L.** Hardest part: the room API does not exist yet (G6b), and
discovery — which Signals a peer publishes, and whether you may read them —
needs a presence shape that is generic to every program, not a Wrench
side channel.

### 2.13 Everyone's Toolbox

![Mockup: Everyone's Toolbox](./assets/wrench-retrofuture-ideas/13-everyones-toolbox.png)

**Pitch.** The Toolbox has a section for every Neighbor who is online.
Under their name are the components they keep in their shared folder. Drag
one onto your form and it is copied into your project, sealed (2.14), with
their name on its Properties sheet. If they change theirs, yours does not;
**Update from Eric** in the right-click menu does that, as one History
step.

**Divergence point.** In 1996 components were files in a folder you copied
from a friend's disk over the network, not registry entries with a GUID.
The Toolbox read folders, and a friend's folder was one more.

**The moment.** The Toolbox says *Eric (online)*, and under it a `Ledger`
control you have never seen. You drop it on your form and it works. "Wait,
I just took a control off Eric's computer?"

**Fit.** F15 packs already live in `/Home/Library/Wrench/Controls/` and are
discovered by folder; Neighbors already mounts `/Neighbors/<peer>/Shared/`
read-only. A peer's `Shared/Wrench Controls/` is one more folder the
Toolbox reads. Copy is an F12 import of a pack by path; Update is a
re-import.

**Size: M** after F15. Hardest part: a pack's code runs in your VM, so this
lands only with 2.14, and a pack that depends on another pack (F12's
imports) must resolve across the Neighbor mount without a second loader.

### 2.14 Sealed Runs

![Mockup: Sealed Runs](./assets/wrench-retrofuture-ideas/14-sealed-runs.png)

**Pitch.** A program from someone else runs **sealed**. Its window frame
carries a small wax seal and the author's name with a check mark. A sealed
program can read and write only its own folder, reach the network only at
its author's `yore://` host, and cannot tell other apps what to do. It can
still be used, Peeked and taken apart. **Break the seal** (in the title
menu) installs it as a normal app, once, and says what it can then do.

**Divergence point.** In 1975 capabilities won in the consumer operating
system, so running a stranger's program was always an ordinary thing to do
and never a decision to agonise over.

**The moment.** A form from Eric opens on your desktop. You try to save to
Documents and the dialog offers only `/Home/Library/Sealed/Eric/`. The seal
on the frame is red. "Wait, it's sealed? It knows it isn't mine?"

**Fit.** Every service call from Wren already carries a `Caller`
(`BindContext.caller`), so the seal is one policy object consulted in the
generated adapters' shared dispatch — never per-API code, which the
bindings directive forbids. Identity is G6a's `sign`/`verify` over the
snapshot. The frame glyph is a `WindowFrameLook` flag. `Net.fetch` keeps
its no-prompt parity for *unsealed* programs (Decision 4); the seal is what
makes a prompt unnecessary for the rest.

**Size: L.** Hardest part: enumerating the world a sealed program can see
so that it is complete, small and enforced in one place — VFS mount table,
network host allow-list, verbs off, tray off — and making "Break the seal"
mean exactly what the sheet says it means.

### 2.15 Send This Form

![Mockup: Send This Form](./assets/wrench-retrofuture-ideas/15-send-this-form.png)

**Pitch.** **Send…** in a running form's title menu puts the program in a
YorePost message: not a screenshot, not an attachment, the program itself,
asleep (2.4) and sealed (2.14). The recipient reads the message and the
form is *there*, in the reading pane, running. They fill it in. **Reply**
sends it back with their answers, still a program.

**Divergence point.** In 1995 mail carried programs. The agent language
that shipped in a pocket communicator became the mail format, so a form
you needed someone to fill in was sent as the form.

**The moment.** A message from Eric with no text, just a Bill Splitter with
his items already in it. You add yours in the reading pane. You press Reply
and it goes back with your line in it. "Wait, is this an email or a
program?"

**Fit.** Mail's preview-renderer registry already hosts other apps'
renderers (Calendar's invites); a `.wrench` snapshot with a sleep file is
one more type. The renderer mounts a sealed run inside the pane through
Porthole (2.17). Reply re-sleeps and re-signs.

**Size: XL** — its own track, the capstone of 2.4, 2.14 and 2.17. Hardest
part: all three of those must exist first, and a program in a reading pane
has to be unmistakably a program (the seal, the author's check, a "This is
a program" band) without being scary.

### 2.16 Tune In

![Mockup: Tune In](./assets/wrench-retrofuture-ideas/16-tune-in.png)

**Pitch.** Your site can serve programs. Put a `.wrench` in your Site folder
with Spin, and `yore://eric/bills` opens in Surf as a running form, not a
page: your program, running on their machine, sealed, with its network
reaching your site's kv store and nothing else. Surf shows the seal in the
address bar. Others do not download it; they tune it in, and when you
publish a change they get it on the next visit.

**Divergence point.** In 1996 the personal web served programs and the
browser was a form host; markup was for documents, forms were for
software, and both had addresses.

**The moment.** You type an address into Surf and get a window with a
Toolbar and a DataTable, and it is faster than any page. The address bar
says *program · from Eric ✓*. "Wait, is this a web page or a program?"

**Fit.** Spin already publishes files under `yore://`; net-web's kv store is
already the personal site's storage; Surf already dispatches by content
type. A `.wrench` type opens a sealed run (2.14) whose allowed host is the
site it came from. Program.onUrl (G3) gives the program its path.

**Size: L.** Hardest part: hosting the run inside Surf's pane (Porthole,
2.17) versus opening it as its own window (simpler, and honest: "a program
opened from Surf"), and the reload semantics of a program that updates
when its author publishes.

### 2.17 Porthole

![Mockup: Porthole](./assets/wrench-retrofuture-ideas/17-porthole.png)

**Pitch.** A control called **Porthole** shows another running program
inside your form. In the designer, drag a window by its title bar and drop
it on your form: it becomes `porthole1`, and the program keeps running in
it. Its Properties sheet names the app and which of its windows; your code
talks to it with the app's own verbs (`porthole1.app.tell(…)`). At run time
the porthole holds a live window; closing your form gives it back to the
desktop.

**Divergence point.** In 1994 compound documents won on the desktop. Any
window is a part, embedding is a drag, and "application" is a word for a
window that has not been put inside another one yet.

**The moment.** You drop the Calc window onto your form. Your form now has
a calculator in it, working, with its own history. You save. Tomorrow it is
still there. "Wait, I just put an app inside my app?"

**Fit.** The renderer already adopts a live subtree across windows (scroll,
focus and caret survive; `f0a82ba4d`), and `Canvas.mirrorWindow` shows one
window inside another for taskbar previews. A Porthole is a widget over a
frame id; the design tile shows the mirrored window; the run adopts it.
F16's Document view is the static cousin; this is the live one.

**Size: L.** Hardest part: ownership. The embedded app still owns its window
record — taskbar button, focus, quit — and the porthole must borrow it
without the window system growing an app-specific case; a closed porthole
returns the window rather than killing the app.

### 2.18 Desk Controls

![Mockup: Desk Controls](./assets/wrench-retrofuture-ideas/18-desk-controls.png)

**Pitch.** Make App has a third target beside Start menu and Desktop
shortcut: **Desk**. A Desk app's form has no window; its controls sit on
the desktop itself, among the icons, on the grid. A slider on the
wallpaper, a Label that shows today's total, a Button that runs your
backup. Windows pass over them; icons avoid them; they are there when you
Show Desktop.

**Divergence point.** In 1998 the desktop became a form you own, and the
RAD tool treated it as one more surface to draw on. Nothing was ever
"active" about it; it was just yours.

**The moment.** You drag a Button from the Toolbox past the edge of the
form, off the Wrench window, and drop it on the actual desktop. It lands on
the grid between two icons and its Properties sheet is still open. "Did I
just put a button on my desktop?"

**Fit.** G5 already hosts a form's content on the desktop layer for
wallpapers and savers; a Desk app is the same hosting with real widgets
instead of a full-desktop Canvas, snapped to the 10 px cell grid and
registered as obstacles (`desktop-obstacles.ts`) so wallpapers avoid them.
This extends Decision 2 rather than bending it: still a form project and
not a new kind, but real widgets on the desktop where that decision
speaks only of a full-desktop Canvas.

**Size: M.** Hardest part: the layer between the wallpaper (pointer-events
none) and the windows, which must take pointer events only where a Desk
control is, and the drag from a Wrench window onto the desktop, which
crosses a window boundary the designer has never crossed.

### 2.19 Floor Plan

![Mockup: Floor Plan](./assets/wrench-retrofuture-ideas/19-floor-plan.png)

**Pitch.** The Project panel has a **Floor Plan** view: every form is a
room, drawn to scale, and every `show()` from one form to another is a
door between them. The plan is read from the code, not drawn; you cannot
move a door, only walk through it. At run time, **Program.transitions =
"hallway"** makes each `show()` slide the new form in from the side of the
door it came through.

**Divergence point.** In 1994 the pocket communicator's rooms and hallways
became the desktop's idea of an application: a program is a place, forms
are rooms, and users walk.

**The moment.** Address Book's plan: Main is a room with one door to Card,
and Card has a door back. You run it and the card slides in from the right,
because that is where the door is. "Wait, it drew the map itself? From my
code?"

**Fit.** The symbol index already resolves `Forms.Card.show()` and
`showDialog` across every unit, so doors are references. The plan is a
`DesignSurface` in read-only flow with each room drawn from its form's
size. This is a view derived from code, not a binding *to* code, which is
the side of the standing rule it stays on; it is flagged here in case that
reading is wrong.

**Size: M.** Hardest part: layout of the rooms (a small force layout that
stays stable across edits so the map does not reshuffle every time you
type), and the transition, which needs the window system to move a
frame in from an edge on request.

### 2.20 The Strip

![Mockup: The Strip](./assets/wrench-retrofuture-ideas/20-the-strip.png)

**Pitch.** **Print** a form and the page has a strip down its margin: a
dense column of bars that is the program's address on YoreNet and its
signature. Hold the page up to Cam and the program opens. A strip printed
last year still opens if anyone on YoreNet still has the program; the strip
says who published it and when. Every printed manual (2.21) carries one on
its cover.

**Divergence point.** In 1985 magazines printed programs as strips you
scanned in, and the practice never stopped: when programs got addresses,
the strip became an address, and paper became a way to hand someone a
program.

**The moment.** You print your stopwatch, take the sheet to another
machine, hold it up to the camera, and the stopwatch opens on that desktop.
"Wait, I just loaded a program from a piece of paper?"

**Fit.** F13's print adds the strip to the page; the strip encodes a Wire
content address plus the author's key. Cam's `CameraSource` exposes only a
drawable frame, so decoding is a platform capability (a worker over the
frame reader) that returns a value, never pixels. Opening goes through
`dispatchUrl`, so it is the same path as a pasted link.

**Size: M.** Hardest part: decoding reliably from a webcam frame with error
correction, in a worker, behind a closed capability contract — and drawing
a strip that reads as *ours* rather than as a barcode from a shop.

### 2.21 Print the Manual

![Mockup: Print the Manual](./assets/wrench-retrofuture-ideas/21-print-the-manual.png)

**Pitch.** **Print ▸ Manual** prints a manual for your program: a cover
with its name, icon and strip (2.20); one page per form with a picture of it
and numbered callouts; under each callout, the control's ToolTip and, for
each handler, the `//` comment above it. A program with three buttons gets
a four-page manual. It is meant to be handed to someone.

**Divergence point.** In 1988 software came with a manual and the RAD tool
printed it, because the form already knew everything the manual needed to
say.

**The moment.** You never wrote documentation. The manual explains the Tip
switch in your own words, from the comment you left above
`tipSwitch_Change`. "Wait, it wrote my manual from my comments?"

**Fit.** `PrintHost` and the shared print sheet exist (F13, I15); the
outline already yields each member's leading comment (hover docs use it);
ToolTips are properties. A `PrintDocument` built in Wren by the IDE, so the
same path a program uses for its own printing.

**Size: S–M.** Hardest part: the picture of the form with callouts must be
the real widgets printed (the print sheet prints live UI), with the
callout numbers overlaid at each control's rect — the first print-time
overlay the toolkit has had.

## 3. Build these five first

1. **`=` in Every Property Box, and Cords (2.8).** It gives F16's `Signal`
   its user-facing shape, it is the mechanism 2.11 and 2.12 bind through,
   and it is the cheapest thing on the list with a full-strength moment
   ("where's the code for that?"). M, and it lands with F16 rather than
   after it.
2. **Peek (2.2).** The largest "wait" for the least code: the Properties
   window already exists, the descriptors already describe every row, and
   the runtime already routes writes. It is also the input device for 2.7
   and half of 2.1. M.
3. **Take It Apart (2.1).** The thesis of the timeline in one gesture, on
   things that have already landed (Make App, Edit and Continue,
   `DesignSurface`). L, and worth its own plan because the attach seam is
   the piece 2.15 and 2.16 need later anyway.
4. **The Time Knob (2.6).** S. Two seams that are already mockable by rule,
   one knob, and a moment every timer sample demonstrates.
5. **Scrub (2.5).** It uses the organ Yore has that nothing else does —
   versions on every file — and the History panel is already there. M, and
   it makes E&C's "replace the form model live" step exist, which 2.1 also
   needs.

Wear (2.10) is the cheap sixth and could ride on any of these.

## 4. Three that are tempting, and wrong for Yore

- **Rewind: a time-travel debugger.** Record every line and every event,
  scrub the program's *execution* backwards, inspect any past state. W2's
  line hook makes it cheap and it demos beautifully. It is also exactly
  what our timeline built (rr, Replay), so it says nothing about the other
  one; it is a modern IDE feature with a CRT filter. Scrub (2.5) keeps the
  gesture and points it at the one axis our timeline never had.
- **Butler writes your handlers.** The most 2026 thing possible, and the
  reason to leave it out. Yore's premise is that the machine is *yours* and
  that programs are made by hand from parts you can see; a model in the
  loop is the precise point at which our timeline stopped being that one.
  Record a Handler (2.7) is the branch's answer to "I don't want to type
  this": show it once, get plain code.
- **A patch-cord language.** Boxes and wires as the way to write logic,
  with Wren as the "advanced" fallback. Every visual-programming lineage
  that got here tried it, the decision is already Wren only, and a second
  language is the surest way to make Wrench a recreation of an old tool
  rather than a new one. Cords (2.8) keep what was good — you can *see* a
  dependency — as bindings, and stop there.

## 5. Taking one forward

An idea goes forward as its own plan under `docs/superpowers/plans/`,
written with `superpowers:writing-plans`, and it must:

- restate its divergence point and its moment at the top, and keep both
  through review — a plan that loses the sentence has become a feature;
- name the toolkit widget or platform capability it adds and the existing
  app that consumes it first (the roadmap's first-consumer rule);
- list which of § 1's decisions it touches and show that it does not bend
  one;
- ship the moment in a sample in the New Project dialog, so the confusion
  is reproducible.

## 6. Eric's `world` project, and the lineage problem

Eric's verdict on § 2 was that almost every idea is a variant of the
Smalltalk **image** style of environment — live objects, edit while it
runs, inspectors, persistence of the running thing. That is right: 2.1–2.7
are that family outright, and 2.9–2.12 lean on it. Two consequences:

1. **A second pass runs on a sibling branch** (`wrench-retrofuture-ideas-2`)
   with the image family ruled out, to find out whether any novelty is left
   outside it.
2. Eric already built the image-style answer once: **`/Users/eric/Code/world`**
   ("Live Wren Platform"), surveyed read-only on 2026-09-25. What it is and
   whether it can come here:

**What `world` is.** A Smalltalk/HyperCard-style live-object substrate with
a VB-shaped IDE on top, in Wren. 622 commits (2026-05-21 → 2026-09-19),
~43k LOC of TypeScript (`src/`) plus ~28k of tests and ~18k lines of YAML
world data; 1430 non-visual tests pass. The running object graph *is* the
codebase — there are no `.wren` source files; classes, methods, instances,
bindings and paused fibers live in memory and are written to YAML layers
only for crash safety and git. Its own interpreter is a tree-walking Wren in
TypeScript (`src/interpreter/`, ~9k LOC, 681/802 conformance), hosted by
Bun, drawn with Dear ImGui through `bun:ffi` (`src/renderers/imgui/`). Its
docs rule out a browser ("No DOM… no WebGL"). Roadmap items WP8–WP13
(refactoring, packaging, collaboration, registry, workers) are open;
`worlds/ide/audit/` has grown to 445 MB of audit log.

**Its five ideas worth having, none of which § 2 has:**

- **Layered image with copy-on-write overrides** (`src/runtime/layers.ts`,
  `HANDOFF.md` § 7): the toolkit and the IDE are read-only layers under
  your app; editing something from a lower layer creates a visible,
  attributed, revertible override in yours. It answers Smalltalk's "my
  image vs. yours" problem, and it is exactly the shape a Wrench sample or
  a Neighbor's component (2.13) wants: open it, edit it, and your edits are
  overrides you can see and drop.
- **Undo stored as data** (`src/runtime/history.ts`, `graph-codec.ts`):
  every mutation carries a serialisable inverse, so Ctrl-Z works after a
  restart. Wrench's History panel forgets on reload; it need not.
- **Fibers that survive a restart** (`src/runtime/fiber-persist.ts`, § 8.6a):
  a paused fiber is saved as block source + captured `this` + an I/O log
  and replayed to the same `yield`, with a hash check for code that changed
  underneath. This is 2.4's "true image" without a heap format — but it
  needs frames the interpreter can reify, which the C VM in `vendor/wren/`
  cannot; it would be fork work, and large.
- **Design mode as an interceptor** (`src/bridge/interceptors/design-mode.ts`):
  the designer is the running form with a click interceptor in front of
  user handlers; the same seam gives `--read-only` and `--record-events`.
  Wrench's `DesignSurface` capture layer is the same idea at the toolkit
  level, so 2.1 is the meeting point.
- **Apps publish their own agent tools** (`Tools.define({…}) { |args| … }`,
  `src/mcp/tools/app-tools.ts`): a program declares MCP tools from Wren,
  hot-swappable and audited per session. In pc's terms this is G3's `Verbs`
  class exposed on the system scripting mechanism, which is already the
  plan — `world` shows the per-session attribution and audit that pc's
  verbs lack.

**Can it be brought into pc?** Three shapes, one recommended:

- **Port it as its own app — no.** It is a second Wren engine (different
  conformance from the vendored C VM), an immediate-mode UI that would need
  a retained renderer against `sdk/gui` that its spec mentions but never
  built, and a second VB-for-Wren IDE beside Wrench. Weeks to months, and
  the result is two of the same thing.
- **Fold its substrate ideas into Wrench — yes.** In order of value:
  durable serialisable undo across reloads (M); explicit Apply/Revert
  drafts keyed by method identity with base-hash conflict detection
  (`src/runtime/drafts.ts`, S–M); layered copy-on-write overrides for
  samples and imported components (M–L); bindings and Computed as visible,
  persisted objects in Properties (already 2.8's direction); per-session
  attribution and audit on `Verbs` (M). Persisted fibers stay out of scope
  unless the fork grows frame reification.
- **Leave the engine and renderer where they are — yes.** `HANDOFF.md`
  §§ 2, 7, 8.6a, 11.9 and 16.5 are the specs worth linking from any plan
  that adopts the above.

The honest cost is that two "VB for Wren" efforts exist from the same
author; deciding which is the flagship is Eric's call, and this document
assumes it is Wrench.
