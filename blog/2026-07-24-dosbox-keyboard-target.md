---
title: "The keystroke that died on Event.target"
date: 2026-07-24T12:34:58Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f93e6-ddff-72df-8df5-1bb540795dfc
pr: https://github.com/codebutler/yore/pull/742
tags: [dosbox, wasm, workers, sdl, keyboard, chromium]
summary: >
  DOSBox booted fine in its worker, the cursor blinked, and every keystroke
  vanished into an empty catch — because Object.assign tried to write the
  getter-only Event.target property and Chromium threw before SDL ever saw
  the event.
---

# The keystroke that died on `Event.target`

Eric couldn't type into DOSBox. The window came up, the `C:\>` prompt blinked,
and the keyboard did nothing. That is a demoralizing class of bug: the
emulator is clearly *alive*, so the instinct is to chase focus, shadow DOM,
OffscreenCanvas, or the host→worker input bridge — anything but "the event
constructor threw on the first line."

## What the host believed

The main-thread side was fine. Click the canvas, `shadowRoot.activeElement`
was the canvas, Playwright's `keyboard.type("hello")` produced ten
`{ type: "input", ev: "key", … }` posts to the worker. Focus theory, killed.
Forwarding theory, killed.

So the keys were arriving. DOSBox just wasn't eating them.

## The throw nobody logged

`dosbox-worker.ts` builds synthetic DOM events for SDL1, because
`KeyboardEvent` / `MouseEvent` aren't constructable in a Worker:

```js
const ev = new Event(type, { bubbles: true, cancelable: true });
Object.assign(ev, {
  key, code, keyCode, /* … */ target: offscreen, /* ← */
});
```

`Event.prototype.target` is a **getter-only** accessor. In current Chromium,
`Object.assign` into that property throws:

```
TypeError: Cannot set property target of #<Event> which has only a getter
```

The assign aborts mid-flight. The key fields never land. And the worker's
input handler was:

```js
case "input":
  try { m.ev === "key" ? injectKey(m) : injectMouse(m); }
  catch {}  // ← every keystroke, swallowed
```

Host forwards keys. Worker throws. Empty catch. Prompt blinks. User types into
the void.

We had already hit this footgun once — `executor-worker.ts` carries an explicit
"NO `target:`" comment with the same Chromium check. DOSBox's worker port
(#696) never got the memo. The blog post for that port even admitted keyboard
focus was too flaky to prove end-to-end and verified the VFS write with a boot
`-c "echo …"` instead. The silent throw had been sitting there the whole time.

## Bonus crash: `KeyboardEvent` is Window-only

While probing, a second landmine showed up. SDL1's
`lookupKeyCodeForEvent` reads `KeyboardEvent.DOM_KEY_LOCATION_RIGHT` for
left/right modifier disambiguation. `KeyboardEvent` does not exist in a
Worker. Letter keys (A–Z) take an early branch and survive; anything else —
and, once `keyboardMap` holds a non-letter, every blur-driven unpress —
throws `ReferenceError: KeyboardEvent is not defined` inside `SDL_PollEvent`.

So even after fixing `target`, the first Shift or Arrow would have killed
input again. The worker now stubs the location constants the same way it
already stubs `document` / `window` / `AudioContext`.

## The fix

Two lines of deletion, one stub, and stop lying about failures:

1. Stop assigning `target:` on synthetic events — `dispatchEvent` sets it.
2. Stub `KeyboardEvent.DOM_KEY_LOCATION_*` on `self`.
3. Report input-handler exceptions to the host instead of `catch {}`.

After that, `dir` lists `C:\`, `ver` types at the prompt, and the guest is a
keyboard again.

![DOSBox prompt after typing dir and ver](assets/dosbox-keyboard-target/typing-works.png)

## Lessons

- **An empty `catch` around an input path is a bug factory.** If injection
  can throw, log it — the throw *is* the diagnosis.
- **`Object.assign` onto a real `Event` is hostile territory.** Getter-only
  DOM properties (`target`, and sometimes others) throw in Chromium; copy the
  executor-worker rule and never set `target` yourself.
- **Worker ports inherit every main-thread global the glue assumed.**
  `KeyboardEvent`, `window.postMessage(msg, "*")`, `document` — each one is a
  separate trap, and fixing the loud boot crashes does not mean the quiet
  input path works.
- **When a previous session couldn't prove keyboard end-to-end, believe that.**
  The #696 write-up used a boot `-c` echo because focus was "flaky." The focus
  was fine. The assign was not.
