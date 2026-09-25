# Wrench — retro-future ideas, second pass: the program as a node

**Status:** ideation. Nothing here is scheduled or built; an idea that goes
forward gets its own plan (`superpowers:writing-plans`) and is checked
against the decisions in § 1.
**Date:** 2026-09-25
**Branch of record:** `wrench-integration` at `748edacc2` (tree reorg area
6, #1150). Assumed landed: F1–F8, F10 Make App, F11, F13, F17, F18, F19,
Edit and Continue mode 1, M1–M3, W1–W3, the History panel, the language
service, YAML projects, and the reorganised tree (`sdk/std`, `sdk/gui`,
`sdk/system`, `sdk/net`, `sdk/lib`, `sdk/wren`, `sdk/platform`, `js/apps`,
`shell/`).
**Companions:** [the first pass](./2026-09-25-wrench-retrofuture-ideas.md)
(PR #1148, whose 21 ideas this pass avoids), [the Wrench plan](./2026-09-19-wrench-visual-basic-app.md),
[the Coverage track](./2026-09-23-wrench-coverage-track.md) (G0–G8),
[the bindings generator](./2026-09-23-wren-bindings-generation.md) (§ 9:
`Signal` option C, `@wren-tray`), [the tree reorg](./2026-09-24-ts-tree-reorg.md).

**The brief.** Yore is a desktop from a timeline that branched, and the
point of the whole system is to make a visitor stop, think about what
might have been, and leave a little surprised and confused. Not nostalgia,
not a museum: history is a source of divergence points, never a catalogue
of things to bring back. The first pass answered "what else could Wrench
do?" with 21 ideas, and the verdict on it was that almost every one was a
variant of the Smalltalk image — live objects, edit-while-running,
inspectors and halos, persistence of the running thing, "the running
program is the document". This pass looks everywhere else, and ends by
saying honestly whether it found anything new.

## 0. What "retro-future, alternate reality" means for Wrench

### 0.1 Why the first pass went to one place

Every idea in the first pass has the same **subject**: the running program
itself — its objects (Peek, X-ray, Take It Apart), its state (Sleep, Wear),
its time (Scrub, The Time Knob), its embedding (Porthole, Desk Controls),
its distribution (Send This Form, Tune In). Different lineages were cited,
but the *object* the feature acts on never changed, and there is only one
tradition in which the running program is the thing you touch: the image.
So the ideas converged, whatever their citations.

That gives this pass its discriminating test, and it is the one thing here
that is deliberately different from the first pass's framing:

> **The program is a node. The subject of a Wrench feature is what the
> program connects to — paper, a phone line, another machine, a control
> room, a hardware knob, an emulated PC — never the program's own insides.**

An idea that treats the running program as the object (however fresh its
citation) is a first-pass idea in a different coat, and two candidates
below were cut for exactly that reason (§ 5).

### 0.2 What passes

The first pass's four-part test holds and is reused here without change:
a **divergence point** you can state in one sentence; a **sentence the
user says out loud** that starts with *wait*; **four parts familiar to one
part strange** (exactly one inverted assumption); and **deadpan** — the
Help page describes it as ordinary. Two more conditions are added, because
the brief asks for them:

5. **It comes from a lineage the canon never mined.** Not Smalltalk, Self,
   HyperCard, Boxer, Sketchpad, Dynamicland, Magic Cap, Genera, Improv,
   Etoys, Acme, NLS. The lineages below are paper forms, telephony, the
   bulletin board, the control room, the arcade cabinet, the studio rack,
   the emulated PC's back panel, the block-mode terminal, the building kit.
   Each one was, for a decade or more, somebody's *actual* end-user
   programming environment; none of them became the desktop's.
6. **It is built from Yore's own organs**, combined in a way nothing has
   yet: YorePost, Buzz and its guest proxy, Neighbors, Machines' serial
   ports, TTS, the History panel, the tray, the disc packages, the VFS's
   versions. A feature that only needs Wrench is suspect; a feature that
   needs Wrench *and* Mail is the shape this desktop produces.

What fails, as before: **merely retro** (a constraint nobody has any more),
**merely modern** (VS Code / Figma / Retool with the font changed), **a
second language** (patch cords, formulas as logic), and — new — **merely
inspective** (a view into the running program, which is the image again).

### 0.3 The ideas compound

A form filled in by phone (§ 2.4 Answers) lands its answers on Carbons
(§ 2.1) — one to a Sheet, one to Mail. A hosted program (§ 2.3 Callers)
plays its Attract Mode (§ 2.6) as a shop window while nobody is calling.
A desktop shortcut carries a Patch (§ 2.7), and a Patch can be Learned onto
a hardware knob (§ 2.8). An Alarm (§ 2.5) raised by a Port (§ 2.9) reading
a DOS program's printer output goes to the same annunciator strip as every
other alarm on the desktop. That is what makes a list feel like a world.

## 1. Decisions this respects

Unchanged from the first pass; every idea below was checked against them.

- **No VB6 nostalgia** for its own sake.
- **No invisible controls on a form.** Non-visual things are code APIs or
  **tray components** (`@wren-tray`) shown below the surface. Every
  non-visual thing below is a tray component or a title-menu command.
- **The designer never references code.** A designer-side setting may name
  controls, tray items, files, people and apps; never a form method.
- **Components (F15), Repeater, Records, per-axis Fixed/Hug/Fill,
  Row/Column,** fluent code-built UI with Signals, styled-text runs,
  theme-token colours, Monaspace Krypton — decided; nothing here re-argues
  them.
- **Every Wren binding is generated from TypeScript**, and **every control
  is a toolkit widget** with a TypeScript first consumer.
- **No app-specific knowledge in a shared layer.** Three ideas below are
  hard precisely because their seam is app-local today (Machines' serial
  channel, Sheet's document model) and must be hoisted to `sdk/` with the
  existing app as the first consumer before Wrench can use it. That is
  named as the hardest part each time.
- **Run interprets on a worker**; **Make App writes a snapshot**; **the
  toolbar rule**; **no backwards compatibility**; **Wren only**. Sample
  apps live in the New Project dialog.
- **Sizes:** **S** one PR, **M** two or three, **L** four or more, **XL**
  its own track.

## 2. The ideas

| # | Name | The branch, in five words | Lineage | Size |
|---|---|---|---|---|
| 2.1 | Carbons | the form has a pink copy | NCR multipart forms (1954) | M |
| 2.2 | Merge | a form runs once per row | mail merge / DTP (1985) | S (with 2.1) |
| 2.3 | Callers | the program stays on my machine | BBS door games (1985) | L–XL |
| 2.4 | Answers | every form can be called | touch-tone IVR (1980) | M–L |
| 2.5 | Annunciator | an alarm waits to be acknowledged | control-room ISA 18.1 (1979) | M |
| 2.6 | Attract Mode | an idle program shows itself off | arcade cabinets (1978) | M |
| 2.7 | Patches | every program has a patch bank | MIDI program change / SysEx (1983) | M |
| 2.8 | Learn | any slider takes a real knob | MIDI learn (1990s racks) | S (blocked) |
| 2.9 | Ports | the form is COM1 | the PC back panel (1981) | M–L |
| 2.10 | Command Field | users type the verbs | 3270 / ISPF / SABRE (1971) | S–M |
| 2.11 | Follow | a project is a booklet of steps | building-kit instructions (1964) | M |
| 2.12 | Scales | a control you read with a straightedge | nomograms / slide rules | S–M |

Each entry: the pitch in the voice of that timeline's Wrench Help, the
divergence point, the moment, how it fits Wrench's model, the size with
the hardest part named against a real seam.

### 2.1 Carbons

**Pitch.** A form can have copies. In the form's Properties, **Copies**
lists where a filled-in form goes when it is **Submitted**: a row in a
Sheet, a YorePost message to a person, a file in a folder, a line in a
Beacon feed. Each copy has a colour, the way paper copies did, and the
status bar says "3 copies" while you design. Every control has a **Carbon**
property, on by default; turn it off and that field does not print
through — the price stays on the white copy and never reaches the
customer's pink one. `Form_Submit(e)` runs first, if you write one, and
`e.copies` lists what is about to go where; `e.preventDefault()` keeps the
form on the desk. Submit is the form's **Default** button, or `Ctrl+Enter`,
or `this.submit()`.

**Divergence point.** In 1954 the National Cash Register Company shipped a
paper that copied itself without carbon, and forms design became a
profession: which of the four sheets goes to whom, and which boxes are
blanked on which copy. In our timeline the GUI form forgot it had ever
been paper and became a single sheet with one OK button. In this one, the
copies stayed: the first form designers were forms designers, and a form
with no copies is a note.

**The moment.** I draw a Purchase Order: six fields and a Submit. In
Properties I add copies — a Sheet in `/Home/Documents/Orders.sheet`, and
Eric, by name, from Buddies. I turn Carbon off on the Cost field. I run it,
fill it in, press Submit, and the form clears with a small sound. Eric's
Mail has a message from my program with every field but Cost, and the
Sheet has a new row with all of them. There is no handler anywhere.
"Wait — the form has a pink copy?"

**Fit.** Copies are a designer-side list naming files, people and apps —
never code — so the standing rule holds. A copy is a **destination**, a
closed value the runtime resolves: `sdk/system/mail.ts`'s `sendEnvelope`
(`to` is a pubkey; the form's fields become `body` + `extras`); a VFS
record write under `/Home/…` via `sdk/system/files.ts`; a Beacon post via
the YoreNews publish path. The per-control **Carbon** flag is a plain
`@wren-control` property on every control (generated). `Submit` is a form
event like `Resize`, and its `e.copies` a list of destination values. The
Sheet destination is the interesting one, and the hard one (below). Submit
does not close the form; it *clears* it — the top sheet is torn off the
pad — unless `Form_Submit` says otherwise.

**Size: M.** Hardest part: **the Sheet destination.** A Sheet document is
a VFS record whose JSON body is `SheetState` (`js/apps/sheet/sheet-model.ts`
— `normalizeState`, `usedBounds`, `cellRef`), and "append a row" is an
app-local operation today. Appending headlessly means hoisting the pure
sheet model to `sdk/lib/sheet.ts` with Sheet as its first consumer, in its
own PR, before Carbons can write a row. Mail and folder copies need
nothing hoisted. The second hard part is small but real: a destination
that fails (Eric is offline, the folder is read-only) must be reported the
way paper would — the copy stays in the form's **Out tray**
(`/Home/Library/Wrench/Out/<app>/`) and goes when it can, through the
same retry that Mail's outbox already has (`retryAllPending`).

### 2.2 Merge

**Pitch.** **Run ▸ Merge…** runs a form once per row of a Records source.
Pick the source (a Sheet, a CSV, a JSON list, a net-web kv table); each
row's fields land in the controls with the same names; the form Submits
itself, its Carbons go out, and the next row loads. A Merge prints forty
purchase orders, or mails forty people their own filled-in form, or writes
forty files. The status bar counts rows. `Form_Merge(e)` runs per row if
you want to look at `e.row` first.

**Divergence point.** In 1985 the mail merge shipped in every word
processor and was the first end-user *batch* most people ever ran. In our
timeline it stayed a feature of letters. In this one it generalised: any
form can be merged, because a form is a document with fields, and a Records
source is a list of the values to fill them with.

**The moment.** I open the Purchase Order project, choose Merge, pick
`Suppliers.sheet`. The form fills, flickers, fills again — forty times in
six seconds — and the Out tray says forty messages queued. "Wait, it just
ran my program forty times?"

**Fit.** It is Carbons run in a loop over F16's `Records`. The name-matching
rule (row field → control name) is the same one `Records` binding already
uses. The visible flicker is deliberate — the timeline's users expect to
*see* the batch, as they saw the printer — and `Program.mergeQuiet = true`
turns it off.

**Size: S** once Carbons exists. Hardest part: a merge that fails on row
23 must stop *there* with the row shown in the form and the first 22 copies
already gone — the honest paper behaviour — and Undo cannot take the
messages back. The Help page says so.

### 2.3 Callers

**Pitch.** **Make App ▸ Host it** installs a program that never leaves your
machine. Neighbors see it on your door as **Bills (open)** and can open it;
what they get is a window of *your* running program — the same form, live,
drawn on their desktop while it runs on yours. One caller at a time unless
you set **Lines** higher; the others take a number and wait, and the window
title says "2 waiting". A hosted program has a **Callers** panel: who is in
it now, and the last twenty callers with when they came and went. A caller
can **Page the host** (`Ctrl+Shift+P` in any hosted window), which flashes
your tray icon and opens a chat line at the bottom of both windows; you can
also **break in** from the Callers panel and type to whoever is there. When
you go offline the door closes and every caller's window says so.

**Divergence point.** In 1985 the bulletin board's door — a program that
ran on the sysop's machine while callers used it down a phone line — was
the ordinary way to share software: you did not send someone a copy, you
let them call. In our timeline the copy won (download, install, run it
yourself) and later the server won (nobody's machine, everybody's). In this
one, the peer-to-peer fabric made the door the default: a program runs
where its author put it, and other people call in.

**The moment.** Eric's board says *Bill Splitter (open)*. I click it and get
a window that looks exactly like a program of my own, except the title bar
says *at Eric's*. I add a line; the total changes; I can see in the Callers
strip that Eric is in it too and just edited the tip. I press Page and a
line appears at the bottom: *Eric: hi — I'm fixing the tax, hang on.* "Wait,
this is running on *his* computer?"

**Fit.** The made-app runtime already owns the run; YoreNet already carries
YoreLink sessions with host/peer roles and read-only-until-host semantics
(`sdk/net/yorelink/`); presence already publishes what a peer offers. The
caller's window is a **remote render**: the toolkit's retained widget state
(`WidgetNode.state`, already a patch stream) sent as patches over a YoreLink
room, and the caller's pointer/key events sent back as the same immutable
input values the kernel already uses, delivered to the host's form through
the *real* input path — never synthesized DOM events. Lines, the queue, the
Callers panel and the chat line are the runtime's, generic to every hosted
program. Nothing of the caller's is trusted: their input is input.

**Size: L–XL.** Hardest part: **the remote renderer.** A renderer target
that realises a widget tree from patches received over a channel is
platform work below the boundary (`sdk/platform/renderer/`), generic to any
window, and it must handle the parts of the tree that are not patches —
canvases (a `Canvas` control's scene commands cross fine; a `PictureBox`
drawing does), text editors (`CodeEditor` and `RichTextEditor` would have to
send documents, not patches — v1 says those controls do not host), and
focus/caret across two machines. Sized honestly as its own track if the
remote renderer is built properly; **L** if v1 sends a rendered scene of the
form (the `Canvas.mirrorWindow` route) and only forwards clicks. The cheap
and delightful half — Lines, the number, the Callers log, Page the host,
break-in — is **M** on top of either.

### 2.4 Answers

**Pitch.** Every form can be called. Tick **Answers** on a form and a made
app answers messages while it runs — and while you are away, if it is a
tray app. A Neighbor who opens an IM to your program in Buzz gets its
**greeting**: the form's title, then a numbered list — one number per
group on the form, in Tab order; inside a group, one per control. They type
a number and the program asks for that field the way the control would
(*Amount?* for a TextBox, *1 Coffee 2 Tea 3 Water* for a ListBox, *Yes or
no?* for a CheckBox), and a Button is pressed by choosing its number.
`Form_Answer(e)` lets the program say something of its own at any step
(`e.say("Thanks — the total is now $42.10")`), and `*` always goes back,
`0` always hangs up. With **Speak** on, the host's desktop reads each
exchange aloud in its own voice as it happens — an answering machine
playing in the room — so the author hears the program take the call.

**Divergence point.** In 1980 the touch-tone menu and the screen form were
designed by the same people with the same tool, and the tool kept both
renderings of one design: a form *is* a call flow, read in Tab order. In
our timeline the two split — "press 1 for sales" became a thing companies
did to you, and forms became things you saw. In this one every form still
has its phone side, and it is generated, not written.

**The moment.** I'm at Eric's, and my Bill Splitter is at home in the tray.
I open Buzz on his machine and message *Bill Splitter @ mine*. It answers:
*Bill Splitter. 1 Items, 2 Tip, 3 Totals.* I type 1. *Items: 1 Add, 2
Remove, 3 List.* I type 1; *Name?* Coffee. *Amount?* 3.50. *Added. Total
$42.10.* When I get home the item is in the list. "Wait, my form picks up
the phone?"

**Fit.** Buzz already has a **guest proxy** — `sdk/system/chat-proxy.ts` and
`chat-proxy/internal/chat-bridge.ts` let an IRC or OSCAR client inside a
Machine sit in Buzz rooms as its own ephemeral identity — so "a program is
one more chat participant" is a pattern the system already has, not a
Wrench side channel. The IM channel is `sdk/net/chat.ts`'s `sendIm`. The
call flow is derived by the runtime from the form model
(`sdk/wren/runtime/form-model.ts`: containers, Tab order, control types)
with no per-app knowledge; a caller's session is a **headless instance** of
the form (G3's instance windows: `Detail.new()`, keyed) whose controls
exist and fire their handlers but whose window is never mounted. TTS is
`sdk/system/speech.ts`. `Form_Answer(e)` is a form event; `e.say` is the
only new verb.

**Size: M–L.** Hardest part: **a form instance with no window.** Today a
form's controls are toolkit widgets realised by a renderer; a headless
instance needs the same control objects — the same generated classes, the
same handler dispatch — over a **recording renderer** target (the one the
toolkit's tests use) rather than the DOM one, so that `list1.items.add`
from a handler is real and `Form_Load` runs once. The second hard part is
taste: the derived menu must read like a service, not a dump — group titles
are the menu, `Label`s are read as prose before the question that follows
them, `Shape`/`Line` are silent — and Help must say plainly what a form
does *not* say on the phone (a `PictureBox`, an `Image`).

### 2.5 Annunciator

**Pitch.** The tray has an **Alarm**. Drop one on the form's tray, give it
a **Condition** (a control or tray value and a limit: `temp.value > 80`,
`items.count == 0`, `eric.online == false`) and a **Sequence**: *Auto*
(clears when the condition does), *Acknowledge* (stays lit until someone
presses Ack, even if the condition has cleared), or *Ringback* (lit until
acknowledged, and then flashes once more when the condition returns to
normal, until reset). When an Alarm trips, the program's window gets a
tile in its **annunciator strip** under the title bar — the alarm's name
on a coloured tile, flashing until acknowledged — and the desktop's
taskbar shows the count of unacknowledged alarms across every program.
Press the tile (or `Alarm.ack("temp")`) to acknowledge; a horn sounds until
you do, if the Alarm's **Horn** is on. Every trip, ack and reset is written
to the program's **alarm log** with its time. A **Trend** control draws the
last minute, hour or day of any control's value as a pen-recorder strip.

**Divergence point.** In 1979 the ISA's annunciator standard defined how a
control room tells an operator something is wrong: a lit tile that stays
lit until a person acknowledges it, sequences with names, a log. In our
timeline the desktop borrowed the *notification* instead — a note that
goes away by itself and can be missed. In this one, the annunciator came
to the desktop with the process-control people, and a program that needs
you to *know* raises an alarm, which is a different thing from telling you.

**The moment.** My Neighbor-watch program has an Alarm on `eric.online ==
false` with Ringback. Eric drops off. The tile *ERIC OFFLINE* flashes under
the title bar and the taskbar shows **1**. I press it; it goes steady. Ten
minutes later he is back — the tile flashes again, a softer tone, and stays
until I press Reset. "Wait, it wants me to acknowledge that he's *back*?"

**Fit.** Alarm is a `@wren-tray` class (Decision 8), its Condition a
designer-side binding naming controls and tray items (F16's `Signal`
machinery evaluates it on the page — this is a *use* of bindings, not a
binding language). The annunciator strip is a window-frame band the
runtime composes into every made app's window that has an Alarm (a
`WindowFrameLook` addition, drawn by `buildWindowChrome`, so a Wrench
run window and a TypeScript app could both wear one). The taskbar count
is a system service beside `sdk/system/notify.ts` — `sdk/system/alarms.ts`,
`@wren-service` — so a TypeScript app (Machines' "VM out of disk", Wire's
"transfer stalled") can raise one too, and the Coverage track's
first-consumer rule is met by giving one to Machines. The alarm log is a
VFS file. `Trend` is a new toolkit widget (a strip chart), first consumed by
Internals' process view or Machines' CPU readout, then `@wren-control`.

**Size: M.** Hardest part: **the sequences must be exact.** Acknowledge and
Ringback are state machines with a horn, and getting them slightly wrong
(a tile that clears itself, an ack that resets) makes the feature a
notification with extra steps; the pure model is one bun-tested file
(`sdk/system/alarms/internal/sequence.ts`) written against ISA 18.1's
sequence tables before any UI. Second: the taskbar count is desktop chrome
(`shell/taskbar/`), and the shell reads the service — never the other way.

### 2.6 Attract Mode

**Pitch.** A made app can demonstrate itself. In Wrench, press **Record
Demo** on the run toolbar, use the program the way you want it shown, press
Stop; the demo is saved with the project and shipped with the app. A made
app whose window has had no input for the **Attract after** interval (five
minutes unless the project says otherwise) starts the demo: the pointer
moves, buttons press, fields fill, at the pace you recorded. The first real
key or click stops it at once and the program is exactly as it was before
the demo began — the demo ran on a fresh instance behind the window, not on
your work. **Play Demo** in the title menu runs it on request. Every sample
in the New Project dialog carries one, so a sample can show you what it
does before you open it.

**Divergence point.** In 1978 the arcade cabinet played itself when nobody
was at it, because a cabinet that stood still earned nothing. In our
timeline attract mode stayed in the arcade and the desktop got the
screensaver — which demonstrates nothing. In this one, the cabinet's
practice came indoors: an idle program shows what it is for.

**The moment.** I leave Bill Splitter open and go to make tea. From the
kitchen I see the pointer moving on its own: it adds *Coffee 3.50*, ticks
*Split evenly*, presses Total. I come back and touch the mouse; the demo
vanishes and my own three items are exactly where I left them. "Wait, my
program was playing with itself?"

**Fit.** Recording captures the immutable input values the toolkit kernel
already dispatches (pointer samples, key strokes, with times) against
control ids, not screen positions, so the demo survives a resized window
and a theme change. Replay feeds them back through the runtime's **real
input path** — the same route a caller's input takes in § 2.3 — into a
second, hidden instance of the startup form (G3 instance windows) whose
window is shown *over* the user's, so the user's instance is never touched
and "restore" is simply closing the demo instance. This is the author
demonstrating their own program through the input path, never the runtime
driving an app's UI for it. Idle detection is the same signal the
screensaver orchestrator uses (`sdk/system/screensaver.ts`), and a saver
that fires first wins; Cyber FX's UI ticks play under a demo if they are on.

**Size: M.** Hardest part: **replay against a program that changed.** A
demo recorded against `button1` at index 3 in a ListBox must fail
*gracefully* when the project has since moved on — the runtime stops the
demo at the first input that has no target and marks the project's demo
stale in the Problems panel ("Demo: step 7 names `total`, which no longer
exists"), instead of clicking the wrong thing. Second: a demo that opens a
Dialog needs the recorded answer to it; the dialog sheet must accept a
replayed choice through its own input, not a bypass.

### 2.7 Patches

**Pitch.** Every made app has a patch bank. In Wrench, tick **Patchable** on
any property in Properties (it gets a small socket glyph in the grid). The
made app's title menu gains **Patches ▸**: *1 Espresso*, *2 Lungo*, … ,
*Store as…*, *Rename*, *Send bank…*. Choosing a patch sets every Patchable
property at once, with no handler; Store writes the current values as a
new patch. A desktop shortcut can carry a patch — **Make App** offers "also
put shortcuts on the desktop for: [patches]" — so *Tea (4 min)* and *Pasta
(10 min)* are two icons of the one Countdown. **Send bank…** writes the
bank as a file; a bank from someone else installs beside yours, with their
name on it. `Program.patch` reads and sets the current one from code;
`Form_PatchChange(e)` runs after a change.

**Divergence point.** In 1983 MIDI gave every instrument a **program
change** and a way to dump its whole memory of patches down a cable to a
friend's instrument. In our timeline that stayed in the studio, and desktop
programs got Preferences — one, buried, yours alone. In this one the
instrument's habit spread: any program has numbered patches, a patch is a
thing you hand someone, and a shortcut is an app plus a patch number.

**The moment.** I open the Countdown sample and see two icons on the
desktop, *Tea* and *Pasta*, both the same program. In the title menu,
Patches lists them, and *Store as…* is there. I set eleven minutes and
store *Rice*. A third icon appears. "Wait, my timer has patches?"

**Fit.** Patchable is a per-property designer flag stored in the form
model beside the property (like Carbon in § 2.1; it never names code). A
patch is a sparse record — exactly the shape the YAML writer already
produces for a control's non-default props — under
`/Home/Library/Wrench/Patches/<app>/bank.yaml`, versioned like any file.
Applying a patch is the runtime's generic property set (the "events come
from the user only" rule: a patch change raises nothing on the controls,
only `Form_PatchChange`). The shortcut carries the patch through the made
app's launch arguments (`registerDynamicApp` → `openApp(id, …args)` already
takes args). Title-menu placement follows the toolbar rule.

**Size: M.** Hardest part: **what a patch stores when the form is not the
whole program.** Properties on controls made in code have no designer flag;
the rule is that a patch stores only designer-placed controls' Patchable
properties plus the form's own, and Help says so. Second: the Make App
sheet's shortcut list is the first place Make App has offered *per-patch*
outputs, and the made-app record needs to carry patch ids without the
registry learning what a patch is (they are opaque launch args to it).

### 2.8 Learn

**Pitch.** Any control that has a value can learn a knob. Right-click a
Slider, CheckBox, or ComboBox in a running made app and choose **Learn**;
the control's border pulses; turn a knob, press a pad or move a fader on
any MIDI device plugged into the machine, and the control is bound to it —
the knob moves the slider, the slider's `Change` fires as if the user
dragged it. The binding is kept per app in the user's own settings, not
the project, and a small socket glyph on the control shows it is learned.
**Forget** unlearns. `Midi.learn(control)` does the same from code, and
`Midi.map` lists what is bound to what.

**Divergence point.** In the 1990s every rack unit and soft-synth got a
Learn button: point at a parameter, wiggle a physical control, done. In our
timeline that stayed a musicians' trick, and the desktop's input stayed a
mouse and a keyboard. In this one, Learn became a right-click on every
control — because once a slider on screen *is* a slider, it is strange that
a real one cannot drive it.

**The moment.** Bill Splitter has a tip slider. I right-click it, choose
Learn, and turn the first knob on the little controller beside the keyboard.
The slider follows it. The total updates. My hand is not on the mouse.
"Wait, I just turned my program's slider with a real knob?"

**Fit.** Learn is an end-user feature of every made app, provided by the
runtime's control host (`sdk/wren/runtime/control-host.ts`) as the same
value-set route a pointer drag takes — so the control's own `Change` fires
exactly as it would for the user, in keeping with the "events come from the
user" rule (a knob is the user). Bindings persist under
`/Home/Library/Wrench/Learned/<app>.yaml`. The visible socket glyph is a
toolkit paint state every value control honours.

**Size: S for Wrench, blocked.** Hardest part: **there is no MIDI input in
the tree.** `sdk/system/midi.ts` is playback helpers; nothing calls
`requestMIDIAccess`. MIDI *input* is a new platform capability
(`sdk/platform/midi-input.ts`: device list, a stream of `{ device, cc,
value }` values, never a `MIDIInput` object upward) with a TypeScript first
consumer before Wrench — Groove's drum pads or Amp's volume are the honest
ones — then `@wren-service Midi` on a thin `sdk/system/midi-input.ts`.
That PR is the cost; Learn itself is a day.

### 2.9 Ports

**Pitch.** A form can be a peripheral. The tray has a **Port**: pick a
Machine and one of its ports — **COM1**, **COM2**, **LPT1** — and your form
is now on the other end of that cable. Whatever the guest writes to the
port arrives in `port1_Receive(e)` as `e.bytes` and `e.text`; `port1.write`
sends bytes back; **DTR** and **CTS** are properties, because some guests
check. A DOS program that prints goes to your form's `LPT1` handler, a
line at a time, and your form can be the printer — or the terminal, or the
modem, or the plotter. A Port shows in the Machine's Settings under
Hardware as *COM1 → Bill Splitter*, and the Machine will not start without
your program running if the port is marked **Required**.

**Divergence point.** In 1981 the PC's back panel had two serial ports and
a parallel port, and for fifteen years the way to make a computer do
something new was to plug a thing into one: a modem, a plotter, a label
printer, a lab instrument. In our timeline the ports went away and "device"
came to mean a driver nobody could write. In this one the ports stayed, and
when the PC became an emulated machine in a window, a program on the
desktop became the most ordinary thing to plug into one.

**The moment.** I have a 1992 DOS accounting program in a Machine. I drop a
Port on my Wrench form, pick *DOS Box › LPT1*, and write a handler that
appends `e.text` to a TextBox. In the Machine I press Print. The invoice
scrolls into my TextBox, line by line, with the form feeds. I add a Submit
and Carbons (§ 2.1), and now a 1992 invoice goes to a 2026 Sheet. "Wait, my
form is the *printer*?"

**Fit.** Machines' backends already expose a byte channel per UART —
`serial(uart)` in `js/apps/machines/backends/backend-types.ts`
(`{ write(bytes), onData(cb) }`; v86's COM2 carries the guest agent, QEMU
maps a virtio-serial port). Port is a `@wren-tray` class over a system
service; bytes ride `callBin`; the handler runs like any event. The Machine
Settings row and **Required** are the Machines app reading the service's
registrations — never Wrench reaching into Machines.

**Size: M–L.** Hardest part: **the serial seam is app-local.** `serial()` is
a method on Machines' backend handle, inside `js/apps/`, where no shared
layer may reach. Ports needs a `sdk/system/machines.ts` (or `sdk/lib/
emulator/ports.ts`) service — enumerate machines and their ports, attach a
byte channel by `(machine, uart)`, report the guest's DTR/RTS — with
Machines as the TypeScript consumer in the same PR (its own guest-agent
channel moves onto it). The parallel port is a second seam: v86 and QEMU
emulate LPT differently (QEMU's `-parallel` is a chardev; v86 has no LPT),
so v1 is honest — COM ports on every backend that has a UART, LPT1 on QEMU
only, and the Port's Properties row greys out what the chosen Machine
cannot do.

### 2.10 Command Field

**Pitch.** A form can have a command field. Tick **Command field** on the
form and its window gets a one-line field at the bottom, under the status
bar, where the *user* types the program's own verbs — the ones the project
declares in **Project Properties ▸ Scripting** and that `App.tell` already
reaches from any script: `add coffee 3.50`, `remove 2`, `total`. The field
completes verb names and argument names as you type, shows the verb's
signature above the line, and `Up` brings back the last command. A verb
that returns a value prints it in the field's own line, and `Form_Command(e)`
sees every line first if the program wants to.

**Divergence point.** In 1971 IBM's block-mode terminal put a command line
at the bottom of every panel, and for twenty years the people who really
used a system typed short codes into it while everyone else tabbed through
the fields above — both on the same screen. In our timeline the GUI threw
the command line off the form; power users got macros, then a floating
"command palette" of menu names. In this one the field stayed where it was,
and every program's verbs are typeable by the people who use it, not only
by scripts.

**The moment.** Bill Splitter has a thin line at the bottom I had not
noticed. I click it and type `a` — it offers `add name amount`. I type `add
Tea 2.20` and press Enter. The item appears in the list; the line says
*Added Tea*. "Wait, the *user* can type the app's verbs?"

**Fit.** G3 puts a made app's verbs in a `Verbs` class, typed in Project
Properties with the scripting dictionary's vocabulary; the same dictionary
already drives completion for scripts. The field is the toolkit's
`CodeEditor.commandLine()` (the REPL prompt Scribe and the Immediate window
use) wired to the app's own dictionary entry, so completion, signature help
and history come from the language service with no Wrench code. The window
band is the runtime's, like the annunciator strip.

**Size: S–M.** Hardest part: honesty about what it is not. It is *not* the
Immediate window for users — it evaluates no Wren, only verbs the program
declared, so a line the dictionary does not know is refused with the verb
list, and `Form_Command` is the only way a program widens it. The
adjacency to command palettes is real and should be said in Help: a palette
lists menu commands; this runs the program's verbs with arguments, and the
two coexist (the title menu's search still works).

### 2.11 Follow

**Pitch.** A project is a booklet of steps. **Open ▸ Follow…** takes any
`.wrench` project — a sample, a friend's — and instead of opening it, Wrench
builds it in front of you: one step at a time, the way a building kit's
instructions do. Each step shows the form so far with the new part
highlighted, the Properties rows that step set, and the handler it wrote;
**Next** adds the part, **Back** takes it off, and you may edit anything
between steps — the booklet waits. When the last step is placed the
project is yours, with the steps as its History. **Print ▸ Instructions**
prints the same booklet, numbered, one step to a panel, for a project of
your own; the steps come from its History, grouped so that a long run of
typing is one step ("Write `addButton_Click`"), a move-and-resize is one
step, and a rename is folded into the step that named the part.

**Divergence point.** In 1964 the building-kit instruction booklet — one
part per step, the model so far, the new part highlighted — became the way
a generation learned to build. In our timeline the source file is what you
get, finished and flat, and "how it was built" is a git log nobody reads.
In this one the booklet is the file's other form: every project can be
followed, and the History panel is the booklet being written.

**The moment.** I choose Follow on the Address Book sample. An empty form
appears with a ghost of a Label on it and the note *Step 1 of 34: Add
label1*. I press Next; it lands. Step 9 writes `addButton_Click` a line at a
time as I watch. At step 12 I move the button somewhere else before pressing
Next; the booklet carries on with my button where I put it. "Wait, it's
building the sample in front of me? From its undo history?"

**Fit.** The History panel already has named steps for every designer and
code edit (`sdk/gui/internal/widgets/history-panel.ts` over the document
history host in `sdk/system/documents/internal/document-history.ts`);
YAML projects have readable, diffable steps in version history. Follow
replays *the project's own recorded steps* through the store's ordinary
operations — `store.addControl`, `setProp`, the code model's `ensureMember`
— which is exactly what Undo/Redo already do in the other direction. The
printed booklet uses F13's print and the form's real widgets (the print
sheet prints live UI) with a step-number overlay.

**Size: M.** Hardest part: **chunking.** Raw History is hundreds of *Typing*
and *Move* steps; a booklet needs thirty. The chunker is a pure, bun-tested
pass over labelled steps (merge consecutive typing in one member; merge a
create + move + resize + rename of one part; keep a property change that
the author later reverted out, since the finished part is what matters)
and it decides how good the feature feels. Second: a project has to
*carry* its steps to be followable — a sample checked in as YAML has no
History — so the booklet is written into the file as an optional `steps:`
block by **Save with Steps**, and the samples get theirs generated once.
This idea is the closest on the list to the first pass's print family
(Print the Manual, The Strip); it is kept because its centrepiece is
construction rather than use, and because Follow is a *live* thing the
manual never was. See § 5.

### 2.12 Scales

**Pitch.** **Scales** is a control: two or three labelled rulers, and a
straightedge the user lays across them. Set each scale's **Min**, **Max**,
**Log** and **Label**; give the control a **Relation** (`c = a / b`,
`c = a * b`, `c = a + b`) and the third scale is drawn so that a line
through any two values crosses the third at the answer. Drag either end of
the straightedge; `value` on each scale updates; `Change` fires. It is an
instrument, not a chart: the user reads it, and a little error is part of
the point.

**Divergence point.** For a century engineers computed on paper with
nomograms and on slide rules, and the graphical calculator was a normal
object to have on a desk. In our timeline the calculator app killed both
in a year. In this one, the nomogram survived as a control, because a
straightedge across three scales is still the fastest way to *see* a
relation between three numbers and to feel how sensitive it is.

**The moment.** The Bill Splitter sample's Totals tab has, beside the
number, a small thing with three rulers: *Bill*, *People*, *Each*. I drag a
line from $84 through 4 people and read $21 off the third scale; I slide the
lower end to 5 and watch *Each* fall. "Wait — is this a slide rule?"

**Fit.** A toolkit widget (`Scales`, `sdk/gui/internal/widgets/scales.ts`)
with a closed value contract — scales, relation, the straightedge's two
values — and a TypeScript first consumer before Wrench: Calc's paper tape
mode, or Sheet's chart palette, whichever wants it. Then `@wren-control`,
and the generator does the rest. The relation is a fixed enum, not a
formula language.

**Size: S–M.** Hardest part: the drawing — a nomogram's third scale is
computed from the relation and must be *right* (log scales for products,
linear for sums, the straightedge snapping to nothing), and it must read at
80 px wide in both themes. Modest, but it is the one idea here that is a
control, and the rule that every control lands first in a TypeScript app
means finding that app before Wrench sees it.

## 3. Build these five first

1. **Carbons (2.1).** The strongest divergence on the list, the cleanest
   fit with Yore's organs (Mail's outbox, the VFS, Beacon), and the one
   sentence — "the form has a pink copy?" — that needs no explanation. M,
   and its one hoist (the Sheet model to `sdk/lib/`) pays for itself the
   first time anything else wants to write a row. Merge (2.2) comes with it
   for the price of a loop.
2. **Attract Mode (2.6).** Every sample in the New Project dialog gets a
   demo, which is the cheapest way this desktop has ever had to show what a
   program is for; and the input-recording seam it builds is the same one
   Callers needs. M.
3. **Answers (2.4).** The most *confusing* idea here in the best sense — a
   form that picks up the phone — and it stands on a pattern the system
   already has (the Buzz guest proxy). The headless form instance it forces
   into existence is the piece Callers and Attract Mode both want. M–L.
4. **Annunciator (2.5).** A system service with a Machines consumer first,
   then a tray component: the Coverage track's ideal shape, and it changes
   what "a program wants your attention" means on the whole desktop, not
   only in Wrench. M.
5. **Patches (2.7).** M, contained in the runtime and the Make App sheet,
   and it gives the samples a second gesture (two icons, one program) that
   people will meet before they open Wrench at all.

Ports (2.9) is the sixth, and the one that most says *Yore* — nothing else
on any desktop lets a form be a DOS program's printer — but its seam (a
system service over Machines' backends) is a hoist the Machines app should
want on its own terms first. Callers (2.3) is the capstone and waits for
the remote renderer.

## 4. Three that are tempting, and wrong for Yore

- **Either Way — a bidirectional relation.** TK!Solver (1982) and the HP
  Solver: enter any N−1 values and the machine solves for the last. As a
  tray `Relation` naming controls it needs no code and demos beautifully —
  type the total and the tip changes. It is also the first pass's cord
  (`=` in every property box) with a second arrowhead: same `Signal`
  machinery, same designer-side grammar, one assumption inverted twice.
  Wrong for the *second pass*, and the solver itself is a Calc or Sheet
  feature, not a form's.
- **Transcripts — play it once, then it is a test.** Interactive fiction's
  skein and blessed transcript: run the program, the transcript is written
  in prose ("You click Add. The list now has three items."), later runs are
  checked against it. Delightful to read, and exactly what our timeline
  built as snapshot and record/replay testing with a prose filter over the
  top. A modern IDE feature in a nice coat. Attract Mode keeps the
  recording gesture and points it at the one thing our timeline never did
  with a recording — showing off.
- **The Calc key — evaluate a selection in any field.** The Canon Cat's
  gesture: select `84 / 4` in any text box of a running made app, press
  Calc, the answer is typed. Small, deadpan, from a lineage nobody mined.
  It is also the Immediate window handed to end users — Wren evaluated
  inside the running program with its controls in scope — which is the
  live-image mechanism the second pass exists to avoid, whatever the
  citation says. It fails § 0.1's test, and it is here so that the test is
  seen to bite.

A fourth, briefly: **schedule codes** (VCR Plus+, 1990 — a six-digit
number that stands for "run this app at this time"). A URL with a hat on.

## 5. Two cut for adjacency, so the reasoning is on the record

- **/Running — every program is a folder.** Plan 9's `/mnt/wsys`: mount a
  running program at `/Running/<App>/`, one folder per form, one file per
  property, `events/` you can `tail` from the Terminal, a FolderAction that
  fires when a button is clicked. The lineage is fresh and the mechanism is
  honest to this desktop (the mount table is dynamic; busybox reads the
  VFS). Strip the filesystem away and what is left is *read and write a
  running program's properties from outside* — Peek with `cat`. The half
  that survives the § 0.1 test is composition (a Sheet cell reading a
  file, a Terminal pipeline over a program's output) and that half is
  Carbons and Ports, which are kept.
- **Soup — records shared with the system's stores.** Newton's soups: a
  form's `Records` bound to the system's contacts so Mail sees what your
  app added. F16's `Records` already opens VFS table sources, and
  `sdk/system/contacts.ts` is a VFS file at a known path; this is one line
  in F16's Help, not an idea.

## 6. Taking one forward

Unchanged from the first pass: an idea goes forward as its own plan under
`docs/superpowers/plans/`, restates its divergence point and its moment at
the top and keeps both through review, names the widget or platform
capability it adds and the existing TypeScript app that consumes it first,
lists which of § 1's decisions it touches, and ships its moment in a sample
in the New Project dialog so the confusion is reproducible. Two additions
for this pass: name the **organ** outside Wrench the idea joins to (Mail,
Buzz, Machines, the taskbar) and the hoist that organ needs, and pass § 0.1
in one sentence — say what the program connects to.

## 7. Closing note — was there anything new?

Yes, and it came from one move: changing the subject. Every first-pass
idea acted on the running program; every kept idea here acts on what the
program is *joined to*. Once the object changed, lineages that had never
produced a desktop feature produced one each, and they do not resemble one
another — a multipart paper form, a bulletin-board door, a touch-tone menu,
a control-room annunciator, an arcade cabinet, a synthesizer's patch
memory, a PC's serial port, a block-mode terminal's command line.

Honestly graded:

- **New lineage and new object** — Carbons, Merge, Callers, Answers,
  Annunciator, Ports, Command Field. None of these has a counterpart in
  the first pass, and none is a modern feature re-skinned; each is a way a
  program relates to something outside itself that our timeline never
  standardised.
- **New lineage, familiar object** — Attract Mode, Patches, Learn, Scales.
  Recording, presets, input mapping and a control are things every IDE
  has some version of; the divergence is in *where they came from* and
  what that lineage's habits do to them (a demo that plays when idle, a
  preset that is a shortcut and a file you send, a knob that is a user).
  They earn their place because the moment is strong and the cost is low,
  not because nobody has had a preset before.
- **Adjacent in object however dressed** — Follow (kept, flagged: the print
  and history family), /Running and the Calc key (cut). These were the
  candidates that felt novel for a day and turned out to be the first pass
  with a different bibliography. The test in § 0.1 is what caught them,
  and that test — not any single idea — is the second pass's most useful
  output.

Where the novelty came from, in one line: Yore has more organs than the
first pass used — Mail's outbox, Buzz's guest proxy, Machines' UARTs, the
taskbar, TTS, the History panel — and every one of them turned out to be
one half of a feature the other half of which was sitting in some other
field's 1980s.
