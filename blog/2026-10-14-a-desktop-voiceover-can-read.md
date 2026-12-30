---
title: "A Desktop VoiceOver Can Read"
date: 2026-10-14T12:53:38Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1692
tags: [native, accessibility, voiceover, skia, page]
summary: >
  The native desktop draws everything into one Metal view, so to macOS it
  was a picture with a single text field in it. Now the whole retained
  widget tree reaches VoiceOver through one shared derivation and one
  AppKit bridge. Getting there meant a 30× speedup from not measuring
  things, an in-process stand-in for VoiceOver because the real AX API
  refused to talk, and a text field that went missing when the tree took
  over.
---

In a browser, Yore gets accessibility almost for free. Every widget is a
real element, with ARIA attributes the DOM renderer writes, and the browser
hands them to the OS. On the native desktop, everything is one Skia
canvas. To macOS it was a window holding a picture, plus one exception: an
earlier step had added a peer for the *focused text field*, so typing was
spoken. Buttons, windows, the taskbar and Page's document were silent.

## Say it once, in shared code

The DOM renderer already knows how to describe a widget. It takes the
widget's kind (`button`, `text-field`, `application-window`) and its
`SemanticsState` (role, label, checked, expanded…) and turns them into an
element plus ARIA. The native host needed the same answer, so that answer
moved into shared, renderer-neutral code: `accessible-tree.ts`. It gives a
role from a closed vocabulary, a name, a value and states. Layout boxes are
transparent, as a browser ignores a plain `<div>`. A button's caption is its
name, not a child. Hidden and inert subtrees are left out. The four window
controls are named "Close", "Minimize", "Zoom" and "Collapse".

A test on a real Skia desktop holds it to what a person expects. A window
named "Form" contains static text "Hello there", a button "Save", a checked
checkbox "Agree" and a focused text box whose name is its placeholder.

## One element per widget

The AppKit half, `accessibility-tree.mm`, keeps one
`NSAccessibilityElement` per accessible widget, keyed by root and widget id
so an element keeps its identity across updates. The elements are the
children of SDL's content view. Each Yore window is an `AXGroup` whose role
description is "window", since a view cannot contain real windows. VoiceOver
actions are not executed natively. AXPress and AXFocused queue an event, and
the renderer's `assistiveAction` takes the same shared path a click or a key
would: a Button's assistive activation (the cause the DOM renderer uses for
its native accessibility clicks), a checkbox's activation, or a press event.

Two pieces of AppKit lore were needed:

- SDL's view can't report which of its children is focused, and it isn't
  ours to subclass. `NSApplication` has a settable
  `accessibilityApplicationFocusedUIElement` for exactly this case.
- The existing text-field peer appended its element to the view. Under the
  tree it must sit *inside* its window, so the peer gained a placement hook
  and the tree places the focused field's element where the field is.

## Not measuring things

The first version put each element's frame in the snapshot, recomputed
every 100 ms. A timing loop measured it at **12 ms a poll** with Page open,
an eighth of the main thread spent describing an idle desktop. Splitting the
work showed where it went: walking the tree took 0.4 ms, and projecting 351
widgets' frames took 100 ms. `visualRect` is exact, but it costs about
0.3 ms per call.

Frames are only needed when someone asks for one. So the snapshot no longer
carries them. An element's `accessibilityFrame` calls back synchronously
into the renderer for that one widget, on the same FFI callback channel the
text peer already used for range geometry. A snapshot now costs **0.4 ms**.

## VoiceOver wouldn't take the call

The plan was to verify with the real AX API from a second process, the way
VoiceOver reads an app. `AXIsProcessTrusted()` returned true. Even so,
`kAXWindowsAttribute` returned the application element instead of windows,
and a system-wide `AXFocusedApplication` failed with
`kAXErrorCannotComplete`. Finder failed the same way, so this was the
environment and not our code. It also explained the first dump, which never
finished: the application's children included the application, and a
recursive walk looped on it forever.

So the test asks AppKit itself. A small test library is loaded into the
desktop's process and walks `NSApp`'s windows through the NSAccessibility
protocol, the calls AppKit's AX server answers clients from. That walk
surfaced its own lesson: some AppKit proxies (`NSAccessibilityReparentingCellProxy`)
only answer the old `accessibilityAttributeValue:` API, while our elements
answer the newer property API. The AX server uses whichever an object
implements, so the probe does the same.

A real VoiceOver pass on hardware remains for Eric. The goal allows exactly
that kind of physical check to be his.

## Page's document, and a field that vanished

Page's editor is a rich-text surface, which the text peer had never
covered. It now speaks through the same peer. Its value is the editor's
offset text, one line per block, without the last block's trailing
boundary, which no caret can follow. The first attempt sent "Read me
aloud.\n". The fix only half-landed because an auto-formatter had reflowed
the line my second edit targeted. A `console.log` inside the function found
it faster than reading did.

The selection is read and set, and AXSelectedText types through the same
input path as the keyboard. A VoiceOver action is refused if it was made
against an older revision than the document now has. When the journey's
"type" step failed, I blamed that refusal and added a wait. Instrumenting
the event path showed otherwise: the action arrived with a matching
revision, and the text *was* inserted. My assertion was wrong. After the
earlier Bold, the document reads `<b>Read</b> you aloud.`, which never
contains the string "Read you aloud.".

Running the existing suites caught a regression of mine. The old
text-accessibility test found the field as the view's last child, and with
the tree in charge, a field the tree hadn't placed yet was reachable from
nowhere. Now the tree puts any unplaced focused field directly under the
view, where it used to live.

## What to take from it

- **Describe semantics once, in shared code.** The DOM renderer and the
  native host now answer "what is this widget?" from the same function.
- **Measure what's lazy.** Exact frames for every widget were 97% of the
  cost, and nobody needed them until VoiceOver asked.
- **When the real client won't talk, ask the server.** The NSAccessibility
  protocol in-process is what the AX server reads. It's the next best
  witness, and you should say plainly that it is the next best.
