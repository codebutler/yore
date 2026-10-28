---
title: "The calculator that styled itself"
date: 2026-10-26T03:04:04Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/4d7d59d8-15f0-4640-93dd-b91318595a16
tags: [wrench, toolkit, renderer, design]
summary: >
  Wrench's own sample Calc spent 25 lines of code styling itself, so its
  designer canvas showed an unstyled calculator. Sorting those lines led to
  designable state looks, then to a design canvas that runs the project in a
  sandbox to show bound values, and to moving the toolkit's host services off
  page globals when that sandbox leaked.
---

Open Calc in Wrench, Yore's form designer, and the canvas shows a calculator
nobody ships: square grey keys, an empty display, no tinted operators. Press
Run and a different app appears. Everything that makes Calc look like Calc
lives in its `formLoad` handler: about 25 lines of `.rounded(0)`,
`.padX(mobile ? 20 : 10)`, `.hover(Style.new().background(…))`, run after the
form loads.

![The Wrench designer with Calc open. The canvas shows plain square keys and an empty display, because all the styling happens in code at run time.](assets/2026-10-26-the-calculator-that-styled-itself/designer-today.png)

A form designer whose own sample has to style itself in code isn't doing its
job. So the first step was to sort those 25 lines by *why* they were code.

## Three reasons a line was code

Each line fell into one of three groups:

1. **A toolkit default was wrong.** Calc tints its operator keys
   `accent@0.07`, and a Button's hover *replaced* its background with
   `accent@0.1`, so a tinted key barely changed when hovered. Calc
   hand-coded hover and pressed colours for every operator to get its
   feedback back.
2. **The designer had no row for something the toolkit already does:**
   corner radius, padding on a Button, line height, a grid column span.
3. **The designer had no way to say how a control looks in a state:**
   hover, pressed, selected.

Very little was real program logic: initializing the calculator's state,
binding the display text, and marking which operator is pending. Everything
else belonged in the designer.

## A pitch with a wrong precedent

The first proposal was a **State: Normal ▾** picker on the Design tab that
would switch the Properties grid into editing that state. I described it as
working "like the Layout picker". A look at the code showed it doesn't:
Layout only changes how the canvas previews, and mobile values are edited as
extra indented "Mobile" rows under each property. The proposal had been
approved on a precedent that wasn't true, so I said so before writing the
design. Then I showed both options as mockups styled after a real screenshot
of the designer.

![Mockup of option A: the State picker set to Selected previews the four operator keys selected, and Properties shows a collapsible SELECTED section whose Background is set and whose other rows are dimmed because they come from Normal.](assets/2026-10-26-the-calculator-that-styled-itself/mockup-a.png)

Option A won. The picker only previews, the same way Layout does. Each state
look is a collapsible section in Properties that lists only the rows a state
can change. The work split into four PRs: the toolkit defaults, the missing
designer rows, the state looks themselves, and finally a Calc rewrite. This
post is about the first.

## The wash that couldn't go everywhere

The fix for reason 1 sounds simple: draw hover as a translucent wash *over*
the background instead of replacing it. I added a new paint field,
`overlay`, to both `PaintState` and its refinement, painted after the fill
and any gradient, and wrote in the plan that "with the same alphas, an
untinted button looks exactly as today".

The tokens disagreed. `--bg-button` is opaque (`#e4ecf5` in one light
theme). Today's hover swaps that opaque face for a translucent
`accent@0.1` over whatever sits behind the button. A wash over the face is a
different colour. Moving every hover onto the overlay would have repainted
every button on the desktop.

So the rule became narrower. In `resolveWidgetStyle`, the one place both the
DOM and Skia renderers resolve a widget's look, a recipe state's background
becomes an `overlay` only when the author set a static background, and only
on the three button recipes that opt in (`washStates`). An untinted button
resolves exactly as before. A tinted one keeps its tint and gains the wash:
0.07 under 0.1 composites to about 0.16, which is close to the value Calc had
been hand-coding.

![Before and after, three states: on the right the tinted button shows a visible hover and press wash over its tint, and selected buttons show the new latched look. The untinted button is identical on both sides.](assets/2026-10-26-the-calculator-that-styled-itself/tinted-before-after.png)

The same reasoning kept the dialog button face out of scope. Its hover also
replaces an opaque, face-set background, so an overlay would have changed
every dialog's hover.

## What review caught

The plan ran as six tasks, each built by a fresh subagent and checked by a
fresh reviewer. Four catches are worth keeping.

**A test that couldn't fail.** The DOM renderer has to merge the overlay
into the `background-image` list alongside gradients. A "ruled-lines fill
keeps its layers" test asserted `out.get("background-image")` was
undefined. That is true both when the key is absent and when it is present
with `undefined`, and present-with-undefined calls `removeProperty`, which
stripped the ruled gradient. The fix was a one-word change to
`out.has(...)`.

**Merging state by key.** Button's icon faces now store their hover as an
overlay. `Widget.#stateStyle` merges a state refinement key by key, so when
an app later called `.hover(Style.new().background(x))`, the face's overlay
survived on top of the author's colour. "An authored state background is
final" was a rule in the resolver that the widget's own merge quietly broke.

**Every "clear the fill" list is an enumeration.** `disabledDirectIcon`
exists to "keep the borderless icon face clear". It clears three gradient
fields by name and knew nothing about the new one, so a disabled, pressed
tool button painted a 0.22 wash. Adding a paint field means grepping for
every place that lists fill fields (`linearGradient: undefined` is a good
search).

**A bug fixed by accident, then fixed on purpose.** The toolbar icon face
paints `background(transparent)`. That transparent fill counts as an authored
background, so the tool button recipe's existing latched look (`accent@0.22`
when a toggle is on) had never shown. Icon toggles like Wrench's
Tab Order never looked held. Under the new rule the latched look comes
through as a wash. That breaks the plan's "untinted pixels don't change"
constraint in letter, so it was accepted as a decision, with screenshots,
rather than shipped by surprise.

![Before: the Tab Order toggle in Wrench's Design toolbar looks the same whether on or off.](assets/2026-10-26-the-calculator-that-styled-itself/taborder-before.png)

![After: with Tab Order on, its icon button shows the held wash and border.](assets/2026-10-26-the-calculator-that-styled-itself/taborder-after.png)

## Where it landed

Untinted controls are pixel-identical to the branch point under both the DOM
and Skia renderers. Tinted buttons keep their hover and press feedback, so
Filer's Find button, which sets a static background, now responds when
hovered and pressed. A standard Button marked selected gets a default
latched look. A control sized to fill its grid cell can now shrink below its
content width instead of overflowing. Calc itself still styles itself in
code; that rewrite comes once the designer can say everything Calc needs.

## The canvas that runs your code

Once Calc could style itself in the designer, one thing still looked wrong
on the canvas: its display read `= CalcState.display`, and no operator key
was ever selected. Those rows are bound to formulas, and Wrench had a rule
that no project code runs in the designer, so a bound row could only show
its formula or its default. The direction to reverse that rule came from
Eric, for bound rows only, and #2072 did it.

The preview boots the form the way a Run does, up to the point where `Load`
would start: every module's top-level code, the form's components, its
bindings. Then it reads each bound row as its widget reports it and throws
the VM away. Nothing outlives one preview, so a Timer bound into a row reads
once and never ticks again.

![The Wrench designer with Calc open. Its display reads 42 and the + key paints selected, because the preview booted CalcState with those values.](assets/2026-10-26-the-calculator-that-styled-itself/live-preview.png)

Running a user's code every time they stop typing needs three guards:

- **A watchdog.** The boot runs on a worker VM with a 500 ms compute budget
  and a 3 s wall-clock deadline that starts once the VM is up, so a slow
  cold start does not count against the project. A module whose top level
  loops forever ends in about 650 ms with one line in Output, and the
  designer never stops responding.
- **Deny by default.** The preview's desktop services are the Tests
  panel's stand-ins (fake files, fake network). Every other `system/` or
  `net/` service refuses every member, with a message naming it. That much
  was there from the start, and the final review still found a way out:
  partial stand-ins for Nostr, Mail, Chat and Sharing passed some of their
  real members through, so a preview could fetch a URL, raise a permission
  prompt and write relay settings. After that, a member a stand-in shared
  with the real service was refused too, apart from a short vetted list of
  pure helpers.
- **Debounce and supersede.** A preview starts 300 ms after the last edit,
  and a newer one aborts an older one, so typing in a Code tab boots once
  and a slow old answer never paints over a newer one.

## A deny-list that missed three

The design preview had a sandbox; the Tests panel, which runs the same
kind of program, still ran with partial stand-ins. Closing that gap looked
like a day of adding stand-ins and a deny-list of toolkit members. A
security review of that first pass found it had missed three ways out on
its first day, and probing turned up more of the same kind. A test's
`Window.new().show()` opened a real
desktop window, and through that window it could reach the clipboard, the
printer and web views. `DockLayout.float` mounted a real tool window. A
`persistKey` wrote the page's real storage, where other apps keep their
saved layouts. `Image.file` read real files.

Every one of those went through a toolkit widget, not a service, and the
sandbox was a list of member names to refuse. The cause was structural: the
toolkit reached five page-wide singletons directly: the window presenter
(`setWindowPresenter`), the dock float host (`setDockFloatHost`), the file
source, the engine and web-content session registries, and the external-file
host. `setToolbarCustomizeHost`, which had landed on `main` the same week,
followed the same pattern and was converted with them. Whatever program
mounted a widget, the widget found the desktop's. A list of names to deny
can only cover the members someone thought of.

#2096 moved those services onto the widget's UI environment. Each
environment carries one closed, typed set (`windows`, `dockFloat`, `files`,
`sessions`, `externalFiles`, `widgetState`), attached once before anything
mounts, and a widget reads the set of the root it is in. The desktop
attaches delegating services, so persisted keys and values stayed
byte-identical. A test or a preview gets a sandbox environment with
recorded windows, in-memory widget state, the Files fake, and no float
host or engines. An absent service is explicit: a widget reports it
unavailable, and it never falls back to the page's. With that in place the
deny-list of toolkit members was deleted, because those members now act on
the sandbox.

The refactor broke one thing that only the Skia renderer could see.
Widgets now read their services in a `whenHostServices` hook that runs
before the subtree is drawn, so a restored split width shows from the
first frame. A hook that sets state queues a patch for its node. Inside a
`replaceChildren` batch those patches were queued before the patch that
introduced the subtree, and Skia's retained scene refuses a patch for a
node it has not been given yet: "unknown scene node". The DOM renderer was
more forgiving and never complained. The fix was to queue the
introducing patch first and take child snapshots at flush, without
re-copying child lists.

## Loose ends

The follow-up PR picked up what the two PRs had written under Known gaps:

- **Row Sizes.** The note said the designer and the run window sized the
  rows past a grid's Row Sizes differently. Measured on both renderers,
  they did not. What did differ in that grid was a Hug child: the run
  window stretched it to its row, and the designer kept it at its content
  height. Hug now starts across a stretching grid's rows as it already did
  across a stretching column, and both sides call one `applyFlowLayout`.
- **Geometry-only edits** no longer reboot the preview (about half a second
  each), unless some code or formula reads a geometry member.
- **One bad formula** used to end the whole preview boot. Each binding is
  now isolated: the others still read, a failed row keeps its last good
  value, and its Properties row is dimmed with the error as its tooltip.

![Before: one failing formula ends the preview, so the + key is not selected either.](assets/2026-10-26-the-calculator-that-styled-itself/one-bad-formula-before.png)

![After: the display's formula still fails and shows its formula text, but the + key reads its own binding and paints selected.](assets/2026-10-26-the-calculator-that-styled-itself/one-bad-formula-after.png)

![A binding whose formula now fails: the canvas keeps 42, and the Properties row is dimmed with a tooltip naming the error.](assets/2026-10-26-the-calculator-that-styled-itself/stale-binding.png)

- **YoreLink** stored each state look as one blob, so two peers editing
  different fields of the same look lost one edit. Looks are now stored one
  key per field.
- **A PdfPages opened before it was mounted**, then mounted on a root with
  no host, waited forever without saying anything. The kernel's
  `whenHostServices` gained an `absent` report for that case.
- Two notes did not reproduce. A mobile Row Sizes edit was already
  normalized, and a Fill control shrinking below its content in a tight
  column is the rule Fill was given on purpose (it lets a Fill text clip).

## Lessons

- **Sort the code by why it exists before designing anything.** "This should
  be in the designer" turned into three different fixes, and only one of
  them was designer UI.
- **Check the precedent you cite.** "Works like X" is a claim about X. When
  it turns out false after approval, say so before writing on top of it.
- **"Pixels won't change" is a claim to measure, not assert.** The opaque
  button token and the transparent icon fill both broke it in ways that only
  reading the values revealed.
- **A new field means auditing every list of its siblings.** Clears,
  hand-offs and merges that enumerate fields don't fail when a field is
  added; they just stop covering it.
- **A sandbox built from a list of things to refuse fails open.** The
  durable fix was to change where a widget finds the host, so the sandbox
  never contains the real thing to begin with.
- **"Seen once" is not a bug report until it is measured.** The Row Sizes
  note pointed at the right grid and the wrong cause.
