---
title: "An app is a contract"
date: 2026-09-30T03:18:08Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1250
tags: [wrench, wren, made-apps, tray, scripting, runtime]
summary: >
  Wrench's Make App used to produce a program with an icon. Phase G3 made it
  produce an app: one that owns a file type and a URL scheme, lives in the
  tray, opens a window per document and answers other programs. Along the way
  the runtime's event queue turned out to be quietly throwing away the second
  of any two identical-looking calls.
---

Before this phase, a Wrench project you ran through **Make App** was a program
with an icon. It showed up in the Start menu and ran its startup form, and that
was all it did. It couldn't claim a file type, so double-clicking one of its
files opened something else. It couldn't be the target of a link. It couldn't
sit in the tray. It couldn't open two documents at once, and no other script
could ask it to do anything.

A desktop app is mostly those things. Stickies isn't interesting because it
draws a yellow box. It's interesting because you right-click the desktop, pick
**New ▸ Sticky Note**, and a note is there. You close it and the app is still
around, in the tray. And a script can say "make a note that says *call Ada*"
and one appears. That's the difference between a program and an app: the app
has a contract with the rest of the desktop.

Phase G3 of the Wrench coverage track was about writing that contract down. It
shipped as five stacked PRs. The acceptance test was a sample, **Sticky
Notes**, that behaves like the real Stickies with no host code at all.

![Sticky Notes made with Wrench: the board, a note, and the app's own tray menu](assets/2026-09-30-an-app-is-a-contract/sticky-notes-tray.png)

## The manifest nobody could write

Static apps already had every piece of this. Their `manifest.ts` declares
`opens`, `scheme`, `creates`, `verbs`, `events` and `packages`, and the file
opener, URL dispatcher, desktop New menu and scripting dictionary read those
fields from the app registry without loading the app. A made app was
registered through `registerDynamicApp`, whose parameter type allowed none of
them.

So the first slice (#1242) was mostly plumbing, in one direction:

1. A project gained an `app:` block (`AppSpec`) in its YAML, edited on a new
   **App** tab in Project Properties.
2. Make App stamps that block onto the made app's record.
3. The droplet registry reads the stamp and passes the fields to
   `registerDynamicApp`.

After that, the desktop offers everything before the app has ever run.

The design choice that mattered was how a program *hears* a launch. A made app
gets `openFile(entry)` and `openUrl(url)` from the registry like any app. But
the handler that cares lives in Wren, inside the startup form's `Form_Load`,
and there's a race: on a cold launch the file arrives before `Form_Load` has
run. So `Program.onOpen`, `onUrl` and `onLaunch` are generated from
`sdk/system/program.ts`, and the `Program` handle keeps a queue. An intent
nobody is listening for waits for its first listener. The file that launched
the app is delivered the moment the program subscribes.

The exception is `launch`. A relaunch nobody hears is over, and replaying
twelve stale "launched again" events at a late subscriber would be absurd.

One small surprise: a made app's registry id is `droplet:Memo Pad`, and the
colon means it can never be an implicit URL scheme. That's documented as
deliberate in `droplet-manifest.ts`, but it meant a made app with no declared
scheme has no URL at all. The Help text had to say so rather than promise
`droplet:Memo Pad:new`.

## The tray, and a public API that was lying

The tray model (`sdk/system/tray.ts`) had an icon spec with `onClick` and
`onContextMenu` *fields*, a raw `Uint8ClampedArray` for guest icons, and two
flags typed `unknown`. The bindings generator refused all of it, and each
refusal was correct:

```
add(spec) field onClick: a function is only a parameter type (a block the script passes).
add(spec) field pixels field data: Uint8ClampedArray<ArrayBufferLike> is a native type
add(spec) field attention: type unknown is not a wire type
```

The project's rule is one public API for TypeScript and Wren. A convenience
Wren can't reach isn't allowed to be public. So the fields became calls
(`Tray.onClick(id) {|e| … }`, `Tray.setPixels(id, w, h, rgba)`), the flags
became booleans, and sixteen TypeScript tray owners moved over. The move was
mechanical enough to script, but it still touched Amp, Mail, Linux, Wine and
the volume flyout.

The move also added a field that made the Wren version *nicer* than the old
TypeScript one: `menu`. An icon can carry a toolkit `Menu`, and the taskbar
opens it on a right-click. A Wren program has no window to pop a menu over,
and now it doesn't need one.

A program's icon ids are named under its app (`droplet:Notes:main`), and that
tripped over the registry's ownership check. `trayOwnerFor` split the id at the
*first* colon, got `droplet`, found no such app, and decided the icon belonged
to nobody. It now tries the longest registered prefix.

**Close to tray** turned out simpler than it sounds. The runtime already
overrides a form window's close box (that's how `Form_Unload` runs first). If
the project says close-to-tray and the process record holds a tray icon, the
close box hides the form instead. The registry already keeps an app alive
while it has a tray icon, so nothing else had to change.

## Copies of a form, and a hidden base class

Stickies means one window per note file. Wrench forms were singletons:
`Forms.Note` was *the* Note.

The plan's sketch said `Note.new(path).show()`. That can't work as written.
Wren doesn't inherit constructors or statics, and a form's control getters
lived on a hidden subclass (`Note__Run_`) that the runtime declared after the
user's code. `Note.new(path)` would build a `Note` with no `body` control on it.

This was Eric's call to make. The options were real constructors or a factory
(`Forms.create(Note)`), and he picked real constructors, with a `key` and
`Forms.find(Note, key)`. Making that work meant inverting the hierarchy:

- A base class, `Note__Form_`, now lives in the prelude, *before* the project's
  text. It holds the control getters, the lifecycle and the `raise_`
  dispatcher.
- The run compiles the form's `is Form` as `is Note__Form_`.

That's one token on one line, so every line number stays where the editor has
it. It turned out columns weren't a worry either: compile errors find their
column by looking the offending token up in the editor's own text, not in what
the VM compiled.

A copy has to be registered somewhere. It gets registered lazily: the base
class overrides `id_`, which every host member of the toolkit `Form` reads
first. So the first time anything touches a copy, including code inside its
own constructor, the copy asks the host for an id of its own (`f_note~2`). The
host gives it a copy of the designer document in which every control and
menu-item id carries the same `~2` suffix. That one convention (a pure module,
`form-copies.ts`) let every map the run keeps by id tell the copies apart, with
no other change to the event routing.

![Four windows of one form: the default copy, two files, and a relaunch](assets/2026-09-30-an-app-is-a-contract/copies.png)

The first browser run showed three windows stacked on exactly the same pixel.
I tried nudging each copy after it mounted, and it didn't work: the window
system centres a window after mount and overwrote the offset. The fix was to
compute a real cascade *before* mounting, 24px down and right of the last
window of the same form, and pass it as the position. The same run also showed
the titlebar saying "MEMO" while the taskbar said "Groceries.memo". A title set
in code before a form first showed had never reached its frame. That bug
predates this phase: the Address Book sample's dialog, which sets its title in
`Form_Load`, had it too.

## The queue that dropped your second file

Opening `Groceries.memo` and `Chores.memo` together produced one window. The
app got two `open` intents, and the runtime delivered each as a call to the
same Wren block. The runtime's `deliverBlock` had this:

```ts
if (op === "fire") {
  if (blocks.has(id)) return;
  blocks.add(id);
}
```

The rule was "a timer's tick waits once": if a block's call is already queued,
a second one is dropped. That's the right behaviour for a clock ticking while
a handler is busy. It's wrong for anything that carries data. The second file
vanished, and so would the second of two `Bus.on` messages that arrived
together. Nobody had noticed because until now nothing fired one block twice
with different arguments.

The fix dedupes by block *and* arguments: an identical call still waits once,
and a different one runs. That touches another phase's plans, because G4's
frame clock was written against the old skip. The PR says so for G4's owner:
frames carrying an `elapsed` will now queue, so they should be gated on the
frame in flight, which G4's own design already requires.

## Verbs that start the app

The last slice (#1249) made made apps answer `Apps.tell`. Verbs live in a
`class Verbs` (a decision from the track plan). The run generates a tiny
dispatcher from its statics, and a verb call goes through the same queue as an
event, so it never runs in the middle of a handler.

It also has to start the app if it isn't running. The first test in the
browser failed with "The app has ended." The verb had been queued *before* the
startup form, because `startRun` returns a handle long before the VM has
booted and queued its startup object. The call arrived at an empty queue,
found the run still "starting", and rejected. Verb calls now wait behind the
startup object.

Declared events get a topic of the form `memopad.made`, and only the app's own
program may `Bus.emit` them. That needed `Bus.emit` to learn who is calling,
which the bindings already supply as a `Program`. The script-visible
`apps` module, the one that gives every scriptable app a class, turned out to
be built once and cached for the whole session. A made app registered
afterwards never got a class, and a re-made app kept its old verbs. It's built
per VM now.

![New ▸ Sticky Note, offered by an app that has never run](assets/2026-09-30-an-app-is-a-contract/new-menu.png)

## What I'd tell the next person

- **A dedupe is a claim about meaning.** "Drop a duplicate while one is
  queued" silently assumed every call was a tick. Key a dedupe on what makes
  two calls the same, not on who they're addressed to.
- **Queue intents at the boundary where the listener is late.** The launching
  file always arrives before the program is ready. The `Program` handle is the
  one place that sees both sides, so that's where the queue belongs.
- **When the generator refuses an API, believe it.** Each of the tray's
  refusals pointed at a TypeScript-only shape. Fixing the API for Wren made it
  better for TypeScript too (`menu` exists because of it).
- **Measure placement, don't nudge it.** Offsetting a window after mount lost
  to the window system's own centring. Deciding the position before mount made
  the problem go away.

The honest gaps: made-app verbs can't take a timeout of their own. Events are
validated only against the primitive types the dictionary knows. And the host
load while this was built (a load average of 232 at one point) kept every perf
budget in the test suite red. The same budgets fail on the base revision, and
every timed-out file passes on its own.
