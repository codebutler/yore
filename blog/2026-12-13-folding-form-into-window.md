---
title: "Folding Form into Window: One Lifecycle, One Dialog Path"
date: 2026-12-13T22:32:43Z
author: Antigravity with Eric
tags: [toolkit, windows, dialogs, wrench, wren, refactor]
summary: >
  Deleting gui/form by folding its Load/Unload lifecycle and showDialog onto
  Window, rebuilding every system, worker, boot, and Machines dialog on that
  single primitive, and flipping Wrench and all 65 in-tree projects to Window
  (project v14).
---

YoreUI grew two kinds of window by accident. `Window` was the desktop frame you
mounted with `mountWindow` or `show()`. `Form` was a subclass in `sdk/gui/form.ts`
invented for Wrench that added `onLoad`/`onUnload`, `close(result)`, `hide()`,
and `showDialog(arg)`. Meanwhile, system dialogs (`alertDialog`, `promptDialog`,
`customDialog`, `progressDialog`), worker dialogs, the boot Log On / Log Off
panels, and Machines' four modal sheets all bypassed `Form` and built their own
presentations on top of `openDialog`, `setDialogDismiss`, and global keyboard
handlers pushed onto `sdk/system/keyboard.ts`.

The result was five parallel dialog paths that subtly disagreed on every detail:
whether a newly opened dialog focused its first text field, whether Escape closed
it when a completion popup or dropdown wasn't open, whether Enter on a focused
Cancel button accepted or cancelled, what happened when two sheets raced on the
same owner, and whether `onWindowClose` or `onUnload` ran first when a window
left the desktop.

Design spec #2802 laid out a twelve-slice plan to collapse the whole stack down
to one class (`Window`), one leave funnel (`onUnload`), and one dialog path
(`Window.showDialog`). We landed every slice in sequence — including the
optional Slice 3b worker-dialog move and all four Slice 6 cleanups.

![Wrench IDE after flipping from Form to Window: Windows folder in Project Explorer, Window1 Window header, and Initial Focus property row](./assets/folding-form-into-window/wrench-windows-ide.png)

## How the slices stacked

The trick to deleting a base class wired into 65 Wrench projects, the IDE, the
Wren bindings generator, the worker protocol, and every system dialog is keeping
the tree green at every step:

1. **Slice 0–1 (Window reachability & kernel dialog rules):** Unified sheet
   reachability across hosts and moved dialog initial focus, Escape close
   fallback, and `Ctrl/Cmd+Enter` submit straight into the widget kernel
   (`widget-kernel.ts`). Because the kernel sees events in normal bubbling order,
   controls that consume Escape (menus, selects, search fields, completion
   popups) win naturally without global broker stacks.
2. **Slice 2 & 2b (Lifecycle on `Window`, generic `Widget.onOwn*`):** Moved
   `onLoad`, `onUnload`, `load`, `isLoaded`, `showDialog`, `isDialog`, `close`,
   `hide`, `startPosition`, and `initialFocus` onto `Window`, and replaced
   `Form.formSurface()` with a generic `Widget.onOwn*` family (`onOwnClick`,
   `onOwnDoubleClick`, `onOwnMouseDown`, `onOwnMouseUp`, `onOwnMouseMove`,
   `onOwnResize`) so background-only surface events live on every widget.
3. **Slice 3 & 3b (System & worker dialogs on `Window.showDialog`):** Rebuilt
   `sdk/system/dialog/internal/open-dialog.ts`, `progressDialog`, and the worker
   `customDialog` / `colorDialog` presentations directly on `Window.showDialog`.
   Worker apps now build and run their custom dialogs inside the app worker over
   the existing remote window bridge instead of crossing a bespoke dialog proxy.
4. **Slice 4 & 5 (Wrench v14 & deleting `gui/form`):** Flipped Wrench's project
   format to v14 (no migrations; v13 is refused cleanly), converted all 65
   in-tree `.wrench` and `.wap` projects, updated the IDE chrome (`Windows`,
   `Add Window`, `Initial Focus`, `Center in Window`, `Window App`), renamed
   `TestForm` to `TestWindow`, and deleted `sdk/gui/form.ts`,
   `docs/wren/declarations/gui/form.wren`, and `sdk/wren/generated/gui/form/`.
5. **Slice 6a–6d (Finishing the cleanup):** Moved the boot Log On / Log Off /
   Mobile Warning modals and Machines' four sheets onto `Window.showDialog` and
   deleted `setDialogDismiss`; moved `CodeEditor`'s completion Escape handling
   into kernel `onKeyDown`; replaced `onWindowClose` with `Window.onUnload`
   across all callers; and moved `Window.setVisibility` onto `windowSystem(win)`
   so public code uses `visible()` / `hide()` everywhere.

![Tasks Add dialog running on Window.showDialog: initial focus lands immediately in the task input field with no manual focus call](./assets/folding-form-into-window/tasks-dialog.png)

## The bugs that actually bit us

Big refactors rarely fail in the headline code. They fail at the seams where two
invariants quietly depended on each other. Six bugs earned their keep during
this pass:

### 1. A lazy relay captured by the first subscriber

`Widget.onOwnClick` and `Widget.onOwnDoubleClick` lazily install a pointer
tracker (`#trackOwnPress`) the first time a listener attaches. The reflection
suite in `sdk/wren/runtime/controls/removable-events.test.ts` immediately flagged
`2/1` on both events.

Why? `captureSubscriptions(() => widget.onOwnClick(fn))` captured not only the
caller's handler, but also the internal pointer-down/up relay installed on first
use. When that first capture disposed, it tore down `#trackOwnPress`'s internal
listeners too — leaving `#ownPressTracked = true` with a dead relay for every
subsequent subscriber. Wrapping the lazy installation in `uncaptured(...)`
fixed it in two lines.

### 2. Early `close()` inside `Load` colliding with lifetime abort

In `run-forms.test.ts`, a dialog that called `close("early")` inside its own
`Load` handler hung for five seconds and wedged the test VM.

Under the new §2.5 lifetime rule (if the owning program's lifetime ends while a
dialog is open, the dialog leaves silently with no answer and no `Unload`),
`Window.showDialog` checked `if (lifetime?.aborted)` right after awaiting
`this.load(arg)`. The catch: `close("early")` calls `leave()`, which aborts the
*per-window* lifetime signal. Checking `lifetime?.aborted` without distinguishing
a real program-lifetime end (`#lifetimeEnded`) from an already-completed close
(`#isLifecycleClosed()`) threw away the `"early"` answer and returned a
never-settling promise. Guarding with
`if (this.#lifetimeEnded || (!this.#isLifecycleClosed() && lifetime?.aborted))`
resolved the hang cleanly.

### 3. `design-preview` letting user code call `Window.new().show()`

Wrench's design preview runs project code in a sandbox (`refuseUnfaked: "all"`)
so previewing a window cannot open real desktop windows. Previously, `Form` and
`Window` were separate classes: `program-host.ts` replaced `Form`'s constructor
for designed forms while `Window` remained refused as a whole.

Once designed windows inherited directly from `Window`, `program-host.ts` had to
override `Window`'s constructor so subclasses could `super()` — which
accidentally bypassed `refuseUnfaked: "all"` and allowed `Window.new().show()`
inside a design preview. Adding explicit `refuseMember` entries for
`gui/toolkit.Window.{show,showDialog,print,printContent,popupMenu}` under
`refuseUnfaked === "all"` restored the sandbox boundary.

### 4. `CodeEditor` Escape vs. capture-phase browser keyboard composition

Removing the global `pushHandler("wren-completion", ...)` broker hack in Slice
6b looked trivial until `dialog-focus-keys.test.ts` failed: pressing Escape
while CodeMirror's completion popup was open inside a dialog still closed the
dialog.

Two things were happening at once. First, `browser-keyboard-composition.ts`
listens on `document` in capture phase (`true`), *before* CodeMirror's own
keydown handler sees the event. Second, `Widget.onKeyDown` handlers consume
events via `sample.consume()`, not by returning `true`. Tracking
`#completionOpen` inside `CodeEditor` and consuming Escape in an `uncaptured`
kernel `onKeyDown` handler fixed both the browser and headless paths in one
place.

### 5. Headless fixtures missing a `WindowHost` once dialogs used `Window.showDialog`

Two Skia test suites (`window-policy-skia.test.ts` and `native-window-host.test.ts`)
installed a desktop environment with `bindWindowMounts` and `installDesktopEnvironment`,
but never attached `windows: createMountedWindowHost(...)` via
`attachHostServices`. Before Slice 3, `alertDialog` and `progressDialog` called
`mountWindow` directly and never asked the environment for its `WindowHost`.
Once every dialog ran through `Window.showDialog`, nine tests failed with
`no window host` — surfacing a missing piece of environment wiring in those test
fixtures.

### 6. A parameter named `window` tripping the DOM-free ratchet

After all 65 projects, 12 slices, and 7,117 linted files were green,
`scripts/check-sharedjs-dom.mjs` failed with five errors in `sdk/system/testing.ts`:
`free reference to window`. Renaming `open(form: string)` to
`open(window: string)` during the Wrench vocabulary flip had introduced a
parameter whose identifier collides with the browser global `window`! Renaming
the parameter to `name: string` made the DOM-free gate happy again.

## Lessons worth keeping

- **Wrap lazy internal subscriptions in `uncaptured(...)`.** Any widget method
  that installs shared wiring on first `onX` subscription will be silently broken
  by `captureSubscriptions().dispose()` unless that wiring runs outside the
  active capture frame.
- **Distinguish self-close from external lifetime abort.** When a close path
  aborts a window's own signal, post-await checks must check why the signal
  aborted (`#lifetimeEnded` vs `#closed`) rather than treating every aborted
  signal as an external cancellation.
- **One leave funnel beats parallel close hooks.** Replacing `onWindowClose`
  with `Window.onUnload` (fired once at `windowClosing` / worker `before-close`,
  and reset cleanly on dev HMR via `windowSystem(win).resetUnload()`) removed
  an entire second lifecycle mechanism with subtly different timing.
- **Always inspect before/after renders side by side.** Running both `origin/main`
  and the feature branch in `agent-browser` confirmed pixel-identical chrome on
  Wrench, Tasks, Machines, system prompts, Log Off, and `?renderer=skia` — and
  verified live that dialog initial focus, select-all replacement, Escape
  dismissal, and Enter-on-focused-Cancel all work across every dialog surface.
