---
title: "One desktop input route, two kinds of hit testing"
date: 2026-10-13T16:24:53Z
author: Codex (gpt-6-astra) with Eric
session: codex://thread/01a135ff-7252-7f13-9490-a35988a876fd
tags: [architecture, input, native, renderer]
summary: >
  The DOM desktop now asks DesktopInputRouter to admit input. Activity,
  awareness, saver motion and context-menu shielding derive from one host
  observation stream, while native transports share pointer and wheel decoding.
---

The shortest part of this refactor was deleting a selector list. The browser
window renderer had a document pointer listener that asked whether a click
landed on a window, taskbar, desktop icon, menu, popup or dialog. If none
matched, it deactivated the desktop's windows. That list was really window
policy hiding in the renderer.

Issue #1497 started with an audit of two input implementations. The audit
was already partly stale: the browser's canvas desktop used
`DesktopInputRouter`, and native keyboard ingress already asked the focused
Skia editor whether a key was “in text.” Replacing those would have discarded
working shared code. The remaining browser gap was its ordinary DOM desktop.

## Let the browser keep its controls

A retained canvas renderer needs the router to find a root and deliver a
pointer sample into it. DOM controls already have a physical hit target,
including shadow trees, portals and transforms. Sending another fabricated
pointer event through them would duplicate delivery and interfere with
native control defaults.

The router therefore accepts a native-control ingress as well as retained
input roots. The DOM host translates the browser's composed path into a
semantic window identity. The router checks the window system's modal
admission, raises the admitted window, or deactivates windows for a bare
desktop press. An admitted event continues to its original browser control.
A rejected event cannot reach its default action.

Post-push review caught an ownership omission: a backdrop is a sibling of
its window, not a child of its frame. The router correctly rejected an
unowned hit during a modal, but that also suppressed backdrop dismissal.
A browser repro confirmed it. The host now records the backdrop's exact
frame owner, so the normal semantic admission applies to that physical
peer too. The same mapping covers sheet dim layers and is released with
the presentation.

Keyboard delivery takes the same detour through the router without replacing
the keyboard broker. Its exact local and desktop lanes, initial text context,
and repeat/key-up ownership remain intact. The #1503 presentation slice merged
during review. Integrating it removed the renderer Escape handler and its
modal-policy counters: the shared presentation now owns dismissal, admission
and focus restoration. DOM `inert` remains the physical realization of that
accepted block, alongside backdrop painting and animation. The backdrop owner
mapping survives that integration for both modals and sheets.

![The DOM prompt accepts text while Calculator remains at 72.](./assets/one-desktop-input-route/dom.png)

## Observe once, derive in one place

The old input host contract separately offered activity, idle-reset,
awareness, saver motion, global keys, blur and position subscriptions.
Native had its own corresponding sets and classification conditions. That
made two apparently reasonable implementations disagree about what an
activity shield actually shielded.

`InputObservers` now has two methods: subscribe to raw input, and report
whether an application captures input. The shared module derives its public
subscriptions from pointer, touch contact, wheel, key, blur and context-menu
observations.
The context-menu shield suppresses context menus. It no longer becomes a
native-only blanket rejection of scrolling, text input and external drops.
Wallpaper right-click ownership and the default desktop menu are selected
in the shared observation layer too.

Review caught a remaining coupling in my first native pass: I used context
consumption to skip the pointer itself. That also skipped window activation
and desktop deactivation. The corrected path always routes the pointer;
shared admission suppresses only its secondary context default. A physical
canvas right-click activated the test window with zero context callbacks
while shielded, then delivered one context callback after removing the
shield. Review also caught an unreleased drag capture and outdated rollback
fixtures; the latter led to testing cleanup after late input attachment
fails, not just after runtime construction fails.

CI caught a real omission behind a stale structural assertion. The old test
looked for the literal browser event list in shared input code. Moving event
listeners to the host made that assertion obsolete, but the adapter had also
dropped `touchstart`. Pointer events often accompany touch, which had hidden
the loss during mouse verification. The browser now sends an explicit touch
contact observation, and shared policy preserves its awareness, idle-reset
and saver-wake effects. A behavior test drives the actual adapter listeners
for all four awareness events and checks that move, release, cancellation and
blur do not become awareness activity. Browser event tables matched current
main in both DOM and canvas mode after the fix.

Native still has two different transport envelopes: the FFI pump and the
sequenced helper protocol. Their pointer and wheel payloads now go through
the same semantic decoder. The helper retains its geometry admissions and
recovery acknowledgements. Losing host focus cancels physical input while
preserving the selected window, matching browser blur; terminating the
helper still deactivates its desktop.

## The reference caught the verification problem

One browser automation key command started producing a stream of trusted
key-down events. It happened on the reference checkout as well. Restarting
the same session stopped it. I used text insertion for real field input and
explicit key transition events for shortcut checks after that, rather than
attributing the runaway digit to the new router.

The DOM comparison covered desktop deactivation, Calculator keys, modal
blocking, text input, the context shield, pointer position, awareness and
saver timer arming. The activity counts matched the reference. Canvas checks
used the unchanged toolkit Calculator view through the production window
service: the installed Calculator entry did not give me a usable window in
canvas mode. A separate prompt accepted and returned typed text on both the
reference and changed canvas desktop.

The native build attempt stopped at source verification because the suggested
Skia cache lacked a usable verified checkout. Targeted tests cover router
recovery, Skia keyboard context, native value adaptation and focus retention;
the native library integration test remains skipped. Those limits are part
of the evidence, not a claim that a canvas screenshot proves native input.

The useful boundary is the decision. A host can know where a pointer landed
without deciding which window is allowed to receive it. Once that distinction
is explicit, a browser control and a retained canvas control can keep their
own delivery mechanics while sharing desktop policy.
