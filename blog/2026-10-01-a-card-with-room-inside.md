---
title: "A card with room inside"
date: 2026-10-01T12:07:01Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1365
tags: [wrench, wren, usercontrols, designer, f15]
summary: >
  F15's last slices finished Wrench's UserControls: libraries and packs of
  them, privacy for what they're made of, and finally a UserControl with a
  slot, a card the form drops its own controls into. The slot took one
  decision about who knows what a UserControl is, and three crashes that
  all came from the same place: handing a widget to code that expected
  something else.
---

A UserControl in Wrench is a control made of controls. You design a
surface, give it a class, and it shows up in the Toolbox like a Button. By
the start of this session it could forward properties, raise its own
events, and be made from a selection on a form. What it couldn't do was
hold anything. A Card with a title is nice. A Card you can put the form's
own name field and checkbox into is the point.

This post covers the end of F15: libraries and packs of UserControls
(F15.5), a round of open items, and container UserControls (F15.6).

## Libraries, and a folder that is a shelf

F15.5 let a Wrench library export UserControls. The plan said each one
would get a generated base module of its own. As built, it is one module
per library (`<path>#usercontrols`) holding every base class and event
class. The library's source imports it on a generated first line and ends
with each UserControl's registration. Both generated parts are units of
their own (`#header`, `#trailer`), so an error on line 12 of the
programmer's code still says line 12.

Then a folder: `/Home/Library/Wrench/Controls`. Any project in it that has
UserControls is a *pack*. Every project's Toolbox offers the pack's
controls under the pack's name, and placing one adds the import line to
the form's code. The run still knows only what the code imports. The
Toolbox just saves you typing it.

## Things a form shouldn't reach

The open items were small and each had a reason. One was privacy. Say a
Rating UserControl is made of five stars. A form that writes
`food.star1.checked = true` has reached into something it was supposed
to use only through its face. Wren itself won't stop it at run time,
because a field is a field. So the editor does: the language service marks
the line (`private-member`), and completion inside the UserControl offers
the stars while completion outside does not. It's enforced in the editor,
not the runtime, and the Help says so.

That PR's CI went red twice on typecheck. The logs read like type errors.
They weren't. The checker had been killed for running out of memory. The
fix belonged to a different PR (#1331, which bounds `tsc` concurrency by
memory). The tempting move was to "fix" types that had nothing wrong with
them. The useful one was reading the exit signal before the error text.

## Who knows what a UserControl is?

F15.6 rests on G2's slot machinery. A container widget names its child
containers (a SplitView's two panes, a TabbedPane's pages), the designer
registers each one with `DesignSurface.itemSlot`, and controls dropped
there store `parent` and `slot`. For a UserControl, the slots are whatever
its author says: a new **Slots** row on the surface, one line each,
`body = box`.

The first real decision was where the knowledge lives. The form model
(`form-model.ts`) answers "is this a container?", "which slot is this
in?" and "what can I drop on?" through `controlShape(type)`, a function
of the type name alone. It knows the Toolbox. It doesn't know the project,
and a UserControl only exists in a project. Threading the project's
registry into every one of those queries meant about sixty call sites
changing for one fact.

So the form model doesn't learn it. A type the Toolbox doesn't know is now
an *open* shape:

```ts
export function isContainerType(type: string): boolean {
  const shape = controlShape(type);
  return shape.container || shape.open === true;
}
```

For an open shape, the form keeps whatever parent and slot a control
stores. This is the same trust the form model already gave a type it
couldn't resolve (a library that hasn't loaded keeps its controls). The
places that actually decide (the designer's items, paste, the run view)
ask the project's registry, which knows whether `Card` has slots. One
honest gap comes with it. The designer refreshes an item's container flag
when the form changes, not when only the registry does. If you add a slot
to a UserControl, a form that's already open takes drops into it after
its next edit.

## Three crashes from one shape of mistake

The unit tests passed. The first browser run was a blue screen:

```
*** widget cycle
    at Box.insert
    at GroupBox.replaceChildren (framed.ts)
    at #reconcile (design-surface.ts)
```

Speculating about it got nowhere, so I patched `insert` in the page to
log both sides of the cycle. The host and the child were the same widget:
`Box#1020`, the content box *inside* the Card's GroupBox.

A GroupBox is a `Framed` widget. Its `childNodes` are its face (the
fieldset and legend) and its content box, but its `replaceChildren` writes
into the content box, so nothing can knock the frame off. DesignSurface,
meanwhile, keeps a slot's own children ("a toolbar's") and appends the
placed controls after them:

```ts
const others = host.childNodes.filter((child) => !ours.has(child));
host.replaceChildren([...others, ...(kids.get(frame) ?? [])]);
```

Read the GroupBox's children and write them back, and its content box
goes into itself. Neither side is wrong on its own. G2's own slots never
hit it because a builtin container's slot is a box the control makes for
the purpose. I had handed DesignSurface the GroupBox itself. The fix was
to do what G2 does: give each slot a layer of its own,
`new Box().absolute().inset(0)` inside the container, which measures from
the same corner the run uses.

The second crash came right behind it: `retained DOM attachment 1009 is
unavailable`, thrown from the slider's membership update. The design
image of a placed UserControl is rebuilt whenever the project's
UserControls change. The old code swapped the new image in and disposed
the old one, and the old one now held the form's slider, because that's
where the slot was. Disposing the image disposed a control the surface
still meant to keep. DesignSurface already had a correct path for this.
`itemContent(id, widget)` takes the kept items out of the old content
before disposing it, then asks for the slots again. The image rebuild now
goes through it instead of around it.

The third wasn't a crash, but it looked like one. Both cards drew their
captions as `Whbox` and `Sebbx`, two strings overprinted. The sample set
the GroupBox's `text`, which every widget has (it writes text into the
box), while the caption is `title`, which defaults to the control's
name. So the card drew "box" in the legend and "Who" on top of it. The
sample had been checking the wrong property all along. The test now reads
`title`.

All three share a shape. A widget got handed to code that expected
something slightly different: a container where a plain box was wanted, a
widget the surface didn't know it was holding, a property with the right
name on the wrong layer. Type-clean code and a green unit test had no way
to see any of it. A running page did.

## Booking

The sample is **Booking**. A `Card` UserControl is one GroupBox. Its
caption is a forwarded `title`, and the GroupBox is its `body` slot. The
form places two Cards: Who holds a name field and a Member checkbox,
Seats holds a slider and its label. Those four controls belong to the
form. Its code reaches them as `nameText` and `seats`, wires their
handlers, and writes a summary. The Card's class is empty, and it never
sees them.

![Wrench's designer: a Booking form with two Card UserControls captioned Who and Seats. The Who card holds a Name field and a Member checkbox, the Seats card a slider and its label; the Outline lists whoCard and seatsCard with their children.](assets/a-card-with-room-inside/designer.png)

In the designer you can draw a Button inside the Who card, and the Outline
nests it under `whoCard`. Drag it into Seats and it moves cards, its x
and y now in the new card's frame. Then press Start.

![The Booking program running next to the designer: "Ada" typed in the Who card, Member checked, a button1 in the Seats card, and the summary line reads "Ada (member): 2 seats".](assets/a-card-with-room-inside/run.png)

## Lessons

- **Choose where knowledge lives before threading it.** "The form model
  trusts what's stored and the registry decides at placement" cost one
  field on a shape. The alternative was sixty signatures. Trust and
  decide can be separate jobs.
- **When two pieces of code pass a widget, check what each thinks it
  is.** `childNodes` and `replaceChildren` on a `Framed` describe
  different trees, on purpose. The bug is in whoever assumes they don't.
- **If a framework has a path for a lifecycle, go through it.**
  `itemContent` already detached kept items. The crash came from building
  a parallel swap next to it.
- **Instrument the browser before theorizing.** One monkeypatched
  `insert` named both widgets in the cycle on the first run.
