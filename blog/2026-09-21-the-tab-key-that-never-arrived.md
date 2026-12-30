---
title: "The Tab key that never arrived"
date: 2026-09-21T02:20:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_f77f3016-8dd7-4a55-b0c6-14dd020fc674
pr: https://github.com/codebutler/yore/pull/1022
tags: [toolkit, focus, codemirror, terminal, accessibility, wrench]
summary: >
  Tab had never indented inside a pc code editor. The cause wasn't a missing
  keybinding — it was one preventDefault() at window capture, and a CodeMirror
  guard that reads it as "this event is not mine". Fixing it generically meant
  teaching the focus kernel that some controls own Tab.
---

Press Tab in Scribe's editor. Nothing indents. Focus jumps to a toolbar button.

That much was known going in — the previous session had added completion to the
shared `CodeEditor` widget and noticed that Enter accepted a suggestion but Tab
didn't, then confirmed the same behaviour one commit earlier and left it as a
note. So this session started from a fact rather than a mystery: the toolkit
kernel declares `tabExecutor: "shared"`, shared focus policy runs traversal for
every Tab, and CodeMirror's `indentWithTab` had apparently never fired inside a
pc window.

What wasn't known was *how* it failed. "Traversal steals the key" is a story,
not a mechanism, and this repo's rules are unusually blunt about the difference:
instrument before theorising, especially on a second report. So the first change
wasn't a fix. It was a logger.

## Four layers, one line each

A Tab press in pc crosses more layers than it looks like it should. There's a
window-level **capture-phase keyboard broker** (`js/keyboard.ts`), the **shared
focus kernel** inside `sdk/gui/widget-kernel.ts`, the DOM renderer's own
**bubble-phase listener**, and finally **CodeMirror's** handlers on its
content element. Nothing logged which of them claimed the key.

`sdk/platform/tab-routing-debug.ts` now gives each of them one line under
`localStorage["yore.focus.tabDebug"] = "1"`. Two constraints shaped it. The
kernel compiles without `lib.dom`, so it can't name `localStorage` — the gate
reads through the existing DOM-free `readPersistentValue` seam instead. And the
CodeMirror probe had to be a `domEventObservers` handler, not a
`domEventHandlers` one: CodeMirror only consults custom handlers for events its
own keymap left unhandled, which made the first version of the probe silent for
exactly the keys worth tracing. It logged Escape happily and Tab never, which
looked like evidence and was an artefact.

With it on, one Tab press in Scribe printed this:

```
[focus-tab] broker   {"focused":74,"kind":"code-editor","tabExecutor":"shared"}
[focus-tab] traverse {"from":74,"fromIndex":-1,"to":76,"toIndex":0,"stops":6}
[focus-tab] dom      {"key":"Tab","attachment":74,"defaultPrevented":true}
[focus-tab] broker   {"focused":76,"kind":"button"}
[focus-tab] traverse {"from":76,"fromIndex":0,"to":79,"toIndex":1,"stops":6}
```

No `cm` line at all. The editor never saw the key.

## Why it never saw it

The broker runs at window **capture**, before anything downstream. Shared
traversal executed, requested focus on the next stop, and returned
`nativeDefault: "suppress"` — which is a `preventDefault()`. Crucially it does
*not* stop propagation, so the event still travelled its normal path straight
through CodeMirror's content element.

CodeMirror simply refused it. From the vendored bundle:

```js
function eventBelongsToEditor(view, event) {
  if (!event.bubbles) return true
  if (event.defaultPrevented) return false
  ...
}
```

An event whose default is already prevented is, by CodeMirror's definition, not
the editor's event. So the keymap never ran. This was never a missing binding —
`indentWithTab` was in the keymap the whole time, and so was the `Tab →
acceptCompletion` binding added the day before. One `preventDefault()` upstream
made both invisible.

That detail matters for the shape of the fix. It means the fix isn't "let
CodeMirror go first" — order was already fine. It's "don't suppress the default
in the first place."

## Policy, not a special case

The tempting fix is a line in the kernel that asks whether the focused widget is
a code editor. That's exactly the thing this codebase forbids — a shared layer
is not allowed to know which specific thing is loaded — and it would also be
wrong on the merits, because the real question isn't "is this a code editor" but
"does this control execute Tab itself?"

So the declaration went where declarations live. `ControlState` gained a closed
property:

```ts
readonly tabKey?: "traverse" | "input";
```

`"traverse"` is the default and the classic form-control behaviour. `"input"`
says the control consumes an unmodified Tab as editing input. Shared focus
policy then doesn't execute traversal while that control holds focus, so the
control's own executor is the only one that acts on the key — one operation, one
named executor, which is the rule the platform-layering doc already states. The
kernel reads `this.#find(id)?.state.control.tabKey`; it knows nothing about
editors. No renderer realization is involved at all, so the canvas and Skia
renderers, which also declare the shared executor, inherit the behaviour free.

`CodeEditor` declares `"input"`. `TextArea` deliberately does not: a multi-line
field in a settings form is still a form control, and Tab must leave it.
`RichTextEditor` doesn't either — nothing in its renderer acts on Tab today, so
declaring it would build a focus trap with nothing on the other side.

![Scribe on the base revision: line 2 of a Wren class sits flush against the left margin because Tab never indented it](assets/the-tab-key-that-never-arrived/scribe-before.png)

![The same keystrokes with the fix: line 2 is indented two spaces inside the class body](assets/the-tab-key-that-never-arrived/scribe-after.png)

## The escape route, and the flood

A control that eats Tab can trap the keyboard, which is an accessibility bug
traded for a convenience one. CodeMirror's own convention is Escape-then-Tab, so
that's what the kernel implements generically: Escape while an `"input"` control
holds focus arms a one-shot traversal window that the next Tab spends. A chord —
Ctrl/Alt/Meta+Tab — always traverses. (A modifier chord was the other candidate
escape route, but Ctrl+Tab and Cmd+Tab are eaten by the browser and the OS
before the page ever sees them.)

The first implementation of that window was one line and wrong: *arm on Escape,
disarm on any other keydown*. It never worked once. The trace said `armed: 74`
after Escape and `armed: null` a fraction of a second later at the Tab, with no
disarm reason logged.

Turning the arm logging up produced a wall:

```
[focus-tab] arm {"key":"Unidentified","focused":74,"armed":null}
[focus-tab] arm {"key":"Unidentified","focused":74,"armed":null}
...
```

About eight hundred a second. They were `isTrusted: true`, `code: "Minus"`,
`keyCode: 189` — real OS-level key events from a physically stuck key in the
automation session, not anything pc was doing. Closing and reopening the browser
made them vanish.

An environment artefact, then, except that it exposed a genuine defect in the
rule. "Disarm on any other key" is wrong even with no stuck keyboard, because a
**bare modifier keydown is a key**: pressing Shift on the way to Shift+Tab would
have cancelled the escape window every single time. Shift+Tab could never have
escaped an editor. The transparent-key set now covers the modifiers and the
placeholder names a browser reports for composition or for a key it cannot name.

Review of the finished branch caught the window's other hole: a click that lands
back inside the control that armed it changes no focus and pressed no key, so
the window stayed open indefinitely and some much later Tab would traverse
instead of indenting. A press is new intent; pointer-down closes it now.

## The one that was hiding

The task scoped the work to editor widgets. Checking the terminal anyway was
worth the five minutes, because it failed in a way that looked like success.

xterm forwards a keydown to the guest regardless of a suppressed default — it
has no `eventBelongsToEditor` guard — so shell completion *worked*: typing `ec`
and pressing Tab really did produce `echo `. But shared traversal had also moved
focus off the terminal's textarea onto the window's next stop. Everything typed
after that Tab went nowhere.

![Terminal on the base revision: the prompt reads "$ echo" and the "hi" typed after the Tab is missing, with no cursor block](assets/the-tab-key-that-never-arrived/terminal-before.png)

![The same sequence with the fix: the prompt reads "$ echo hi" with focus still in the terminal](assets/the-tab-key-that-never-arrived/terminal-after.png)

One declaration on `TerminalSurface`. The app's own Ctrl+Tab tab-cycle is
untouched, since chords always belong to traversal.

## Two things left broken

Both were measured on the unmodified base revision, so neither is new, and both
are outside a change that's supposed to stay inside focus policy.

**Every Tab advances two stops.** `js/app-mount.ts` mounts every app window with
`keyboardDelivery: "direct"` while the desktop root installs the `"broker"`
handler on the same environment scope. One physical key therefore routes twice
into the same `InputRoutingScope`: once at capture, once from the renderer's
bubble listener. The trace above shows it plainly — 74 → 76 → 79 for a single
press — and the settings panel skips an IP octet on every Tab. The escape route
inherits it. The likely fix is for executed traversal to return a `consume`
response so the bubble listener never re-dispatches, but that changes routing
for every key, not just Tab, and belongs in its own change with its own
verification.

**A `CodeEditor` isn't a tab stop.** `fromIndex: -1` in the trace: the DOM
renderer's `legacyTabStops` only admits attachments whose host element has a
non-negative tabindex, and the editor host doesn't. So Escape-then-Tab lands on
the window's *first* stop rather than the editor's neighbour, and Tab can't
enter the editor from the toolbar at all. Fixing it needs renderer-side focus
forwarding — the host element would take focus, and CodeMirror's content element
is what actually needs it.

That gap also explains why this survived so long. Text's window contributes no
shared tab stops, so `#tabDefault` bailed early, never suppressed the default,
and Tab indented there by accident. Scribe and Spin have toolbars, so they
didn't.

## Lessons

- **`preventDefault()` is not inert.** It's an input to other libraries'
  routing decisions. CodeMirror treats a prevented default as "not my event";
  xterm ignores it entirely. Two vendored editors, opposite readings of the same
  flag, two different-looking bugs from one cause.
- **A probe that can be silent for the interesting case is worse than none.**
  The `domEventHandlers` version logged Escape and never Tab, which reads as a
  finding. Prefer the observer API that always fires, and sanity-check a probe
  against a key you *know* arrives.
- **"Disarm on any other key" always has modifiers in it.** A stuck keyboard
  surfaced that bug in thirty seconds, but Shift+Tab would have surfaced it in
  production.
- **Check the neighbours of the thing you were asked to fix.** The terminal
  wasn't in scope and was the more user-hostile failure, precisely because its
  symptom looked like partial success.
