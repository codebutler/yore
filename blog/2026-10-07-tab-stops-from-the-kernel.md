---
title: "Who decides where Tab goes? Moving Tab stops out of the browser"
date: 2026-10-07T22:06:05Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: e22e9aa5-4a5c-4278-98e2-12545fec0237
pr: https://github.com/codebutler/yore/pull/1541
tags: [toolkit, renderer, skia, focus, accessibility]
summary: >
  Under the Skia renderer, Tab skipped dropdowns, links, trees and tabs. The
  cause was one renderer method asking the browser which elements
  had a tabIndex. The kernel now decides Tab stops from widget semantics, and
  a 70-window probe showed the DOM order did not change, with one exception:
  a camera video that claimed to be a Tab stop and could never take focus.
---

Yore's toolkit has two renderers. The DOM renderer realizes widgets as
elements. The Skia renderer paints everything into one canvas. The shared
widget kernel, `sdk/gui/widget-kernel.ts`, already owned Tab traversal for
both: it collects the candidates, orders them, skips radios that are not
their group's representative, and asks the renderer to focus the winner.

The kernel did not own the list of candidates, though. It admitted buttons,
checkboxes, radios, sliders and widgets that declared `focusStop`. Anything
else got in only if the renderer included it in `legacyTabStops()`:

```ts
legacyTabStops(tree: DomTree): readonly WidgetId[] {
  for (const current of tree.attachments.values()) {
    …
    if (nativeControl(current).tabIndex < 0) continue;
    stops.push(current.id);
  }
}
```

The DOM renderer answered by reading each element's `tabIndex` property.
Skia has no elements to read, so it returned `[]`. Text fields, list views
and data tables happened to declare `focusStop` already, so they worked.
Everything that relied on `focusable`/`tabIndex` semantics did not: the
`Select` dropdown, `Link`, `Tree`, the tabs of a tab strip, `Sidebar` rows,
`SplitView` dividers. On Skia, Tab went straight past them. Audit finding
B1 (#1504) asked for the fix the comment above `legacyTabStops` had promised ("Temporary non-Button stops retained until
those controls migrate"): derive the stops in the kernel and delete the hook.

## Turning a browser fact into a rule

The new rule is short. A widget is a Tab stop, under the same exclusions as
before (eligible, not disabled, not hidden, not `focusable: false`, no
negative `tabIndex`), when any of these hold:

- its kind takes input by nature: button, checkbox, radio, slider,
  text-field, text-area, select, link, web-view;
- its semantics say `focusable: true`, or give it a `tabIndex`;
- it is a capability with a private focusable peer (`focusStop`).

Writing the rule was easy. The hard part was showing it matched what the DOM
had been doing. Once the stop set is the same, the Tab sequence is the same,
because both renderers already used the kernel's shared executor and the
renderer hook only ever changed which widgets were in the set, never their
order. So the check was about the set, not the sequence.

Before deleting `legacyTabStops`, I added a temporary probe that was never
committed. On every Tab press, it computed both sets for every node that
passed the exclusions and pushed any node where they disagreed onto
`globalThis.__tabDiff`. Then a script opened 67 app windows one at a time in
agent-browser and pressed Tab in each: every settings panel, Filer, Surf,
Mail, Wrench, the games and the emulator hubs, then a prompt dialog, the file
picker and the Run dialog. In the first 50 windows alone, the legacy side
admitted 360 boxes, 26 text fields, 10 lists, 4 text areas and a few trees
and grids. The rule matched every one of them, with one exception.

## The one stop that lied

The exception was in Cam: a `media-player` node, also admitted by the old
path, that the new rule left out. I had not put `media-player` in the kind
list, because I did not know what Chrome reports for `<video>`. One
`agent-browser eval` answered that:

```
video: 0, videoControls: 0, audioControls: 0, a: 0, iframe: 0, select: 0,
option: -1, contentEditable: -1, canvas: -1, progress: -1
```

A `<video>` reports `tabIndex` 0 whether or not it shows controls. A second
probe called `focus()` on each kind:

```
{"controlsfalse": false, "controlstrue": true}
```

So a video without controls says it is a Tab stop and refuses focus. Cam's
camera feed is exactly that: a `media-player` with `mediaControls: false`.
On main, the kernel offered it as the next stop after the Detail slider. The
renderer rejected the focus request, and Tab fell out of the window into the
taskbar. The rule now admits a media player only while it shows its own
controls.

Recording the Tab sequence on both builds shows the difference. On main, the
fourth Tab lands on the taskbar clock:

![Cam on main: after the Detail slider, Tab focus has left the window and sits on the taskbar clock](assets/tab-stops-from-the-kernel/cam-before.png)

On the branch, it wraps back to the first control in Cam's toolbar:

![Cam on the branch: the fourth Tab wraps back to the ASCII dropdown inside the Cam window](assets/tab-stops-from-the-kernel/cam-after.png)

The other seven windows I recorded on both builds (Speech and Network
settings, Filer, a prompt dialog, Surf's toolbar, Help and Tasks) produced
identical sequences. The only difference was Surf's computer name, which is
random per browser profile.

## Skia, measured

The Skia renderer's browser mode (#1531) had not merged yet, so the Skia
check is a bun test against real CanvasKit,
`sdk/platform/renderer/skia-tab-stops.test.ts`. It mounts a window shaped
like a settings panel (a tab strip, a button, a text field, a checkbox, a
`Select`, a `Link`, a `TextArea`, a disabled field, another button) and
walks it with Tab and then Shift+Tab. On main's kernel, Tab went from the
checkbox straight to the text area, skipping the `Select` and the `Link`,
and then wrapped. On the branch, it reaches all eight stops in order and
walks them back in reverse. A kernel test on the recording
renderer covers the opt-outs: `tabIndex(-1)`, `focusable: false`, disabled,
and a controls-less player.

## Lessons

- **A browser property is a claim, not proof.** `HTMLVideoElement.tabIndex`
  returns 0 for an element that cannot be focused. The renderer had passed
  that claim along as policy, and it broke Tab wrapping in one app without
  anyone noticing.
- **When a refactor must keep behavior, measure the one quantity that
  determines it.** Here that was the stop set, compared on the same live
  tree, not screenshots of focus rings. Over 70 windows it was exact, and its
  one difference pointed straight at a real bug.
- **Build the probe, then throw it away.** The comparison code was about
  thirty lines, never committed, and it settled a question that reading the
  code could not.
