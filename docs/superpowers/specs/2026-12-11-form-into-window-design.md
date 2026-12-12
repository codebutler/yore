# Form into Window: one window, with dialog behaviour

Status: design, no implementation. Written 2026-12-11 against `origin/main`
at `d727bedbd8`. Every `file:line` below is at that commit. Statements marked
**(guess)** were not verified in code or in a browser.

## The question

Does Wrench need "Forms" at all, or could it create ordinary system windows
and dialogs?

**Answer: it does not need them.** A Wrench form is a toolkit `Window` plus
three things: a Load/Unload lifecycle, a way to be shown as a dialog that
returns a result, and a mouse-event filter for its background. None of these
is specific to Wrench. The first two are what every dialog on the desktop
needs. The system dialogs have their own implementation of them, and it has
drifted away from Form's. Initial focus is the visible case: a system dialog
focuses its first field when it opens, but a Form does not. PR #2788 fixed
two of the results. Tasks' Add form and Porthole's Connect dialog never asked
for focus, so each now calls `focus()` by hand in its Load. Telnet's Connect
dialog did ask, but the toolkit dropped the request because the window was
not shown yet. The second problem is now handled generically by holding the
request. The first still has to be remembered in every dialog.

So the design moves the lifecycle and dialog behaviour onto `Window`,
rebuilds the system dialogs on that one implementation, and makes the unit
Wrench designs a **Window**.

---

## 1. Inventory

### 1.1 What `Form` adds over `Window`

`sdk/gui/form.ts` (`class Form extends Window`, line 50):

| # | Behaviour | Where |
|---|---|---|
| F1 | **Load.** `onLoad(handler(arg))` registers a Load handler, and handlers may be async (form.ts:450). `load(arg)` runs every registered handler once, in order, each awaited (form.ts:215-247). A failing handler fails with "Load failed", closes the form, and Unload does not run (form.ts:230-241). `isLoaded()` is form.ts:254. A `load()` called from inside its own Load answers at once, which needs `inLoad`/`withLoadContext` in `sdk/gui/internal/load-context.ts:19-37` and the Wren bindings' stack-wide load set (`sdk/wren/bindings/dispatch.ts:545`, `1411-1414`). |
| F2 | **Unload.** `onUnload(handler)` (form.ts:457). `close(result)` runs the Unload handlers in order, each awaited. A failing handler does not stop the close and is reported afterwards as "Unload failed". A `close()` called from inside its own Unload answers at once (form.ts:378-440). |
| F3 | **show waits for Load.** `show()` loads first, presents after Load finishes, then waits for `windowSystem.opened()` so the controls are on the desktop when the call returns. A failed Load leaves the form unshown (form.ts:265-302). The form presents `center: true` (form.ts:275); plain `Window.show` uses `center: false` (window.ts:1950). |
| F4 | **showDialog(arg) → result.** Loads with `arg` and presents `{ sheet: owner !== null, modal: owner === null }` (form.ts:326-334). Resolves to what `close(result)` passes, or `null` when the user closes the dialog (form.ts:312-355). `isDialog()` is form.ts:358. |
| F5 | **hide().** Conceals the window through the host. The form stays loaded (form.ts:363-366, window.ts:2090-2093). |
| F6 | **Close box → close().** `onCloseRequest(() => close())` (form.ts:83). |
| F7 | **Disposal → close.** A form disposed without `close()` (its owner closed, or its sheet went with it) still runs Unload, and a dialog answers `null` (form.ts:87-95). |
| F8 | **One-shot.** A closed form throws on `show`/`showDialog` (form.ts:272-273, 319-320). `isClosed()` is true from the moment `close()` starts (form.ts:444-446). |
| F9 | **Background-only mouse events.** `formSurface(widget)` restricts Click, DoubleClick and MouseDown/Up/Move to presses that *began on* the surface, and drags are excluded (form.ts:103-142). The `onClick`, `onDoubleClick`, `onMouse*` and `onResize` overrides route through that filter (form.ts:144-197). Only Wrench's generated controls class calls it (`sdk/wren/runtime/control-source.ts:587-588`). |

Plain `Window` has **no public `close()` and no public `hide()`.** Its Wren
declaration has `show`, `isClosed`, `onCloseRequest` and `setVisibility`, but
neither of those two (`docs/wren/declarations/gui/toolkit.wren:4016` onward).
A Wren program can build a `Window.new()` and then has no way to close it
from code.

### 1.2 Dialog behaviour of the system dialogs

Everything in `sdk/system/dialog.ts` (alert, confirm, show, prompt, the
pickers) is built on `openDialog`, which lives in
`sdk/system/dialog/internal/open-dialog.ts`. `customDialog`, which is
`Dialog.custom` in Wren, is defined in open-dialog.ts:701 and re-exported by
dialog.ts:78. It is not in a separate `sdk/system/dialog/custom.ts`, so
CLAUDE.md is out of date on this point.

| # | Behaviour | Where |
|---|---|---|
| D1 | **Initial focus.** In order: an explicit `initialFocus` widget; else the first `text-field`/`text-area` in the body, with its text selected; else the primary button. Runs one frame after mount (open-dialog.ts:80-102, 507-515). |
| D2 | **Enter / Escape.** A keyboard-broker handler `"yore-dialog"` (open-dialog.ts:483-506) sees keys in the capture phase, *before* the window does (`sdk/system/keyboard.ts:1-35`). Escape always cancels. Enter accepts unless the primary button is disabled or the focus is a multi-line field; Ctrl/Cmd+Enter accepts even there. Enter accepts **whatever control has the focus, a focused Cancel button included**. A sheet's handler is active only while its parent is the active window. |
| D3 | **Default button.** OK is `.dialog({ primary: true }).defaultButton(!floating)` (open-dialog.ts:403-405), the kernel's window action (below). Cancel is **not** marked `cancelButton`, because the broker handles Escape. |
| D4 | **Primary gate.** `primaryEnabled`, `setPrimaryEnabled`, `accept()` (open-dialog.ts:322-338, 645-661). |
| D5 | **Sheet or screen modal.** A sheet only when given an explicit `parent` that is *reachable*: mounted, visible, not minimized, on its desktop and on the current workspace (`sheetIsReachableOn`, open-dialog.ts:122-132, 233-235). Otherwise a screen modal. On mobile it is always a screen modal (open-dialog.ts:224-225). |
| D6 | **Floating.** `modal: false` with no parent gives an ordinary window that takes no keys and is always on top unless it has an owner (open-dialog.ts:236-239, 439-444, 483). It is used for questions nobody at the desktop asked (`messageDialog`'s `modal`, dialog.ts:182-185). |
| D7 | **Replacement slots.** One screen modal at a time and one sheet per parent. Opening a new one cancels the old one (open-dialog.ts:134-138, 240-243). |
| D8 | **Default title.** The parent's title, else "Confirm" or "Alert" (open-dialog.ts:248-249). |
| D9 | **Owner lifetime.** When `signal` aborts, the dialog leaves **without answering** (open-dialog.ts:308-318). |
| D10 | **Dismiss paths.** Escape or a backdrop press on a screen modal, and a sheet's parent going away, all call `setDialogDismiss` (open-dialog.ts:467-469). The close box calls `setWindowCloseAction` (open-dialog.ts:471-473). Window disposal cancels (open-dialog.ts:517-519). A sheet owner retired mid-mount cancels (open-dialog.ts:521-525). |
| D11 | **Frame.** Hard-coded: `dialog: "alert" \| "resizable"`, `noMinimize`, `noMaximize`, `noResize` (unless `resize` is given), `noTaskButton`, `noActivate` (open-dialog.ts:413-446). Body padding, selectable text, `growBody`, `edgeToEdge`, and the mobile padding (open-dialog.ts:352-381). |
| D12 | **Nested dialogs.** `dialogWindow()` / `customDialogWindow()` give the parent for a dialog opened from inside this one (open-dialog.ts:558-573). |
| D13 | **Worker apps.** Inside an app worker, every standard dialog and `custom` is forwarded to the main thread (`sdk/system/dialog/internal/transport.ts`, `worker-service-proxies.ts:570-600`, `worker-service-handlers.ts:523-560`). Worker-built Forms and Windows, by contrast, present through the worker's own `WindowHost` (`app-worker.ts:1016-1032`). |
| D14 | **Talking Alerts.** `alertDialog` speaks the message (dialog.ts:121-130). |

### 1.3 What both already share

These are in the presentation layer, which both paths reach through
`mountWindow` / `mountBuiltWindow`:

- Sheet and modal placement, backdrop, genie, input admission, and **focus
  returning where it was** (`captureFocus`/`restoreFocus`,
  `transient-window-presentation.ts:441, 459, 484, 517`).
- Mobile fills the working area (transient-window-presentation.ts:450-452).
- A sheet dies with its parent: `onTerminal` → `dismissDialog` + `dispose`
  (transient-window-presentation.ts:609-617).
- The kernel's **default and cancel buttons**: `Button.defaultButton`/`cancelButton`
  (`sdk/gui/internal/widgets/button.ts:396-418`) declare `windowAction`. An
  Enter or Escape that nothing else handled presses the first eligible one
  (`sdk/gui/widget-kernel.ts:5363-5384, 5390-5411`). Enter on a focused button
  or link is that control's own, Enter in a multi-line field is a new line,
  and every modifier is ignored.
- **A focus held until the window shows** (PR #2788): `#requestedFocus`
  (widget-kernel.ts:3046, 4604-4609, 5175-5213). A focus requested while the
  frame cannot take keys is kept, lands once the frame shows *and leads*,
  and never steals from a leading window.

### 1.4 The differences, which are where the decisions are

| Behaviour | System dialog | `Form.showDialog` | Plain `Window` | Target owner |
|---|---|---|---|---|
| Initial focus | D1: field, else primary | none unless Load asks | none | kernel policy for dialog presentations (§2.3) |
| Escape, no cancel button | broker cancels | **nothing** on a sheet. On a screen modal the `modal-host` broker calls `dismissDialog`, but a Form never sets a dismiss, so the call is parked as `pendingDismiss` and nothing happens (window-presentation-state.ts:20-31, transient-window-presentation.ts:577-585) | nothing | kernel: dialog's close request (§2.4) |
| Backdrop press (modal) | cancels | **nothing** (same parked dismiss) | n/a | close request |
| Enter on focused Cancel | **accepts** (broker) | presses Cancel (kernel) | presses Cancel | kernel (Cancel). This changes system dialogs. |
| Ctrl/Cmd+Enter in multi-line | accepts | nothing | nothing | kernel gains it |
| Sheet reachability | `sheetIsReachableOn` | mounted and not closed (`shell/core-host-services.ts:50-55`, duplicated at `app-worker.ts:1029-1032`) | same as Form | one shared rule, the stricter one |
| Owner lifetime ends | no answer (D9) | disposal answers `null`, Unload runs (form.ts:87-95) | leaves (window.ts:1972-1975) | no answer, no Unload (§2.5) |
| Replacement slots | yes (D7) | none | none | window layer (§2.6) |
| Frame on a screen modal | hard-coded (D11) | the designer's switches. A sheet strips titlebar and task button (`prepareSheet`, window.ts:2597-2614), but a built window's other manifest flags are ignored (`semantic-window-mounts.ts:366-410`). Whether a Form screen modal keeps minimize/maximize/task button: **(guess) yes** | n/a | `prepareModal` alongside `prepareSheet` |
| Edit commands | none (`manifest.dialog`) | yes (semantic-window-mounts.ts:461-468) | Window commands | unchanged, keyed on the `dialog` frame option |
| Result | `Promise` + extra-button values | `close(result)` | none | `Window.close(result)` |

---

## 2. Target model

### 2.1 What moves onto `Window`, and what disappears

`Window` (`sdk/gui/internal/widgets/window.ts`, public through
`sdk/gui/toolkit.ts`, Wren `import "gui/toolkit" for Window`) gains F1–F8 as
written, with the decisions below. `Form` is deleted. `formSurface` (F9)
becomes a generic widget capability (§2.7). Whether a window is a dialog is
decided by **how it is shown**, never by its class.

TypeScript and Wren get the same API. Wren is generated from the TypeScript,
and the caller supplies the `owner`/`signal`/`environment`/`drawing`/`program`
parameters, as it already does for `Window.show` and `Form.showDialog`
(`sdk/wren/generated/gui/form/host.ts:25-26`).

| TypeScript (on `Window`) | Wren | Notes |
|---|---|---|
| `onLoad(handler: (arg: JsonValue) => void \| Promise<void>): this` | `onLoad {\|e\| … }`, `e` a `WindowLoadEvent` (`e.arg`) | Generated name `<Class><Stem>Event`. Today's `FormLoadEvent` goes. |
| `onUnload(handler: () => void \| Promise<void>): this` | `onUnload {\|e\| … }`, `WindowUnloadEvent` | |
| `load(arg?: JsonValue): Promise<this>` | `load()`, `load(arg)` | Wrench's "controls exist on first use" needs it (prelude `ensure_`). |
| `isLoaded(): boolean` | `isLoaded()` | |
| `show(owner?, signal?, drawing?, program?, environment?)` | `show()` | Now runs Load first (F3). With no Load handlers it presents synchronously and throws synchronously, exactly as today. With handlers, the host is looked up *before* Load runs, so "no window host" still throws first. |
| `showDialog(arg?, owner?, environment?, drawing?, program?, signal?)` → `Promise<JsonValue>` | `showDialog()`, `showDialog(arg)` | A sheet on the caller's window when it is reachable, else a screen modal; on mobile, a screen modal. |
| `close(result?: JsonValue): Promise<this>` | `close()`, `close(result)` | Programmatic: runs Unload, leaves, answers `showDialog`. **Never asks about unsaved changes.** "Close as the user would" stays `closeWindow(win)` (TS) and the close box. |
| `hide(): this` | `hide()` | The host's hide, so the window stays loaded. See Q9 on `setVisibility`. |
| `isDialog(): boolean` | `isDialog()` | |
| `initialFocus(widget: Widget \| null): this` | `initialFocus(widget)` | §2.3. Honoured by every window, but only dialogs have a default. |
| `startPosition(p: "auto" \| "center"): this` | `startPosition(p)` | Reconciles F3's `center: true` with `Window.show`'s `center: false`. A designed Wrench window sets it from Start Position, with Remember Position staying `setGeometryPersistenceKey`. Default `"auto"`, which is today's `Window.show` behaviour. |

**Unload is the one leave funnel.** It runs on every path a window takes off
the desktop: `close()`, the close box, `closeWindow`, a sheet's parent
closing, and disposal by an owner. On `close()` and the default close request
it is awaited before the window goes, as Form's is today. On a forced
disposal it runs afterwards (F7, unchanged). The one exception is the program
lifetime ending (§2.5).

**Load is the pre-show hook of `show`/`showDialog`.** A window the system
mounts itself (`toolkitApp`, `mountWindow`) has its `build` callback as its
Load. Handlers registered after a window has loaded never run, as with Form
today. This asymmetry is deliberate: a program builds its content before the
first present, and a system-mounted window has already done that.

**One-shot (F8).** A closed window cannot be shown again, as today: present
throws "the window was closed" (window.ts:1976). Form's message becomes the
Window's.

### 2.2 The dialog presentation is a Window fact

`present()` already receives `{ sheet, modal }` (window.ts:1957-2023). The
Window records its presentation as `"window" | "sheet" | "modal"`. The window
system and kernel read it through `windowSystem(win)` (system-only,
`sdk/gui/internal/window-system.ts`). Programs cannot. That one fact drives
§2.3–2.6, so a sheet a program shows and an alert the system shows behave the
same way.

The sheet-or-modal decision moves out of the two duplicated host literals
(`core-host-services.ts:50-55`, `app-worker.ts:1029-1032`) into one shared
helper. The helper uses `sheetIsReachableOn` (open-dialog.ts:122-132), moved
to `sdk/system/windows/internal/`, plus the mobile rule. Every `WindowHost`
calls it. The sandbox host (`sandbox-environment.ts:126`) has no sheets, so it
records the presentation and mounts the window plainly, as it does today. It
must not pretend to be modal.

### 2.3 Initial focus: dialogs by default, every window on request

**Decision:** a window shown **as a dialog** (`showDialog`, or any sheet or
modal presentation) focuses something when it opens. An ordinary window
focuses nothing by default. Any window may name its own initial focus with
`initialFocus(widget)`.

Reasons for not doing this on every window:

- **It would steal Enter.** The kernel gives Enter to a focused button
  (widget-kernel.ts:5294-5296, 5401-5403). Calc's window maps Enter to `=`
  in its KeyDown handler (calc.wap:53, 580, 658), and its tab order starts
  with a display `Text` and a `Box` before the key `Button`s
  (calc.wap:78-127). **(guess)** The first focusable stop is therefore a
  key button, so Enter would press that key instead of reaching `=`.
- **It would steal plain keys.** gui-apps.md: "a widget with a key handler
  claims every plain key, so a plain-key command steps aside while it is
  focused." Tasks' first stop after its body `Box` is the filter `Segmented`
  (`tabIndex: 1`, tasks.wap:79-86), so
  the arrows would switch filters.
- **Document windows already focus their editor** through their own
  capability widgets.
- In both Cocoa and Win32, the *dialog* manager picks initial focus, and an
  application window picks its own.

Reasons for not leaving dialogs at "nothing": Tasks, Porthole and Telnet each
call `x.focus()` by hand in their Load (tasks.wap:431, porthole.wap:404,
telnet.wap:409), and #2788 shows how easy that is to forget.

**The rule (kernel, shared by every renderer).** Resolved after Load, when the
dialog presentation starts:

1. `initialFocus(widget)`, if set and eligible.
2. A focus already requested during Load, which is the held `#requestedFocus`
   and wins unchanged.
3. The first eligible `text-field`/`text-area` in tree order, with its text
   selected (D1's rule, moved down from open-dialog.ts:80-102).
4. The window's default button (`windowAction === "default"`, eligible, enabled).
5. Nothing.

Rule 4 is deliberately not "first tab stop". In a dialog that has only
buttons, the first stop is often Cancel, and Enter on a focused Cancel would
then cancel. Stopping at the default button keeps Enter meaning OK.

**Mechanism.** No new timing: the chosen widget is `focus()`ed while the
frame cannot take keys yet. #2788's hold then lands it once the frame shows
and leads, and the hold already refuses to steal from a leading window. This
replaces open-dialog's `scheduler.frame` focus (open-dialog.ts:507-515). A
floating dialog (D6) is not a dialog presentation (§2.6), so it gets no
default focus. That is correct, because it arrived unasked.
`yore.focus.ownerDebug` gains an `initial` trace line naming which rule
picked the widget.

### 2.4 Enter, Escape and the close box: the kernel's, one path

Delete the `"yore-dialog"` broker handler (open-dialog.ts:483-506) and route
dialog keys through the kernel's window actions, which already run in the
right order: the focused control first, then the window.

- **Enter** stays the kernel's default-button action. It also gains
  **Ctrl/Cmd+Enter presses the default button even in a multi-line field**
  (today widget-kernel.ts:5397 rejects every modifier). This is generic, and
  it is the convention on both platforms.
- **Escape** stays the kernel's cancel-button action. It also gains a
  fallback: **for a window in a dialog presentation with no eligible cancel
  button, an unhandled Escape is a press of its close box**
  (`windowSystem(win).pressCloseBox()`, window.ts:303-307). That runs
  `onCloseRequest` if the program set one, else `close(null)`. A window with
  no close box (`noClose`) gets no Escape fallback. Escape and the close box
  always do the same thing.
- **Backdrop press** on a screen modal also presses the close box. Showing a
  dialog sets the presentation's dismiss to it, which ends the parked
  `pendingDismiss` that Forms hit today (window-presentation-state.ts:26-30).
- The `modal-host` broker Escape (transient-window-presentation.ts:577-585) is
  deleted once the kernel fallback covers it. **(guess)** Keys reach a modal
  through input admission even when nothing inside it is focused. Slice 1 has
  to check this before deleting the broker push.
- Enter on a **focused Cancel** now presses Cancel in system dialogs too (Q6).
- A broker that runs ahead of the focused control (keyboard.ts) is why
  `wireCodeLanguage` pushes its own Escape for a completion list inside a
  dialog (wren.md, "closeCompletion"). With bubbling order that push is no
  longer needed. Removing it is a follow-up, not a requirement.

### 2.5 Lifetimes and answers

| Event | Target |
|---|---|
| `close(result)` | Unload runs, the window leaves, `showDialog` answers `result`. |
| Close box, Escape fallback or backdrop (default request) | `close(null)`. |
| A sheet's parent closes | `close(null)`. Unload runs, and the answer is `null`. Unchanged for both paths. |
| The **program's lifetime** ends (`signal` / `windowLifetime`) | The window leaves; **no answer and no Unload.** |

The last row takes the system dialogs' rule (D9) over Form's (form.ts:87-95).
An answer would resume code whose program is gone. open-dialog.ts:308-311
records the bug this prevents: a Cancel at Wrench's startup mounted a window
for a killed app. It also matches `Program.end`: "A Wrench program's forms
close without their Unload handlers" (`docs/wren/SIGNATURES.md:8735`). A
TypeScript caller that awaits a dialog after its own lifetime has ended
already never resumes under `customDialog` today (open-dialog.ts:604-606).

### 2.6 Replacement slots, floating, frames

- **Slots** move into the window layer: one sheet per parent and one screen
  modal. A new one *replaces* the old, whose `showDialog` answers `null` (the
  system's current rule, D7, kept for parity). See Q4.
- **Floating** (D6) is not a dialog presentation. It is an ordinary `show()`
  of a window with `alwaysOnTop` or an owner, whose buttons call
  `close(value)`. It stays system-internal (`messageDialog`'s `modal: false`)
  and gets no public "floating dialog" API. Today it also needs
  `defaultButton(!floating)` (open-dialog.ts:403-405) because the broker was
  global. That condition can go: with kernel routing, Enter reaches the
  floating window only when it has the focus, and it never takes the focus on
  open.
- **Frames.** A dialog presentation adjusts the frame the way `prepareSheet`
  already does (window.ts:2597-2614). A new `prepareModal` strips minimize,
  maximize and the task button. Program screen modals then stop showing a
  minimize button (Q12). The `dialog: "alert" | "resizable"` frame option
  stays the system dialogs' look and their "no Edit commands" switch
  (semantic-window-mounts.ts:461-468). It is passed as a `Window` frame option
  rather than a manifest key.

### 2.7 Background events: a generic `onOwn*` family

`formSurface` is Wrench policy on one hand: "the designer's form background
is a click target". The mechanism is generic: "this widget's own presses, not
its children's". The toolkit already has the precedent `onOwnScroll`
(`sdk/gui/internal/widgets/widget.ts:3726-3740`). Add to `Widget`, in TypeScript and Wren alike:

`onOwnClick`, `onOwnDoubleClick`, `onOwnMouseDown`, `onOwnMouseUp`, `onOwnMouseMove`

Each fires only for presses that *began on* this widget itself, never during
a drag (form.ts:114-121's rule). The kernel enforces it from the event's `id`,
the same check `onOwnScroll` makes. **(guess)** Both renderers report a
press's `id` at the physical hit, as Form's filter already assumes
(form.ts:114-121); slice 2b tests that on DOM and Skia. Wrench wires a window's Click, DoubleClick
and Mouse* rows to these on its root box. The window's Resize row uses the
existing `onResize` with the `e.id == window.id` check gui-apps.md already
prescribes. Form's overrides (form.ts:144-197) go. See Q11 for the
alternative of a single switch.

### 2.8 The system dialogs on the same capability

**Yes: there should be one implementation.** `openDialog` becomes a builder
over `Window`:

```ts
// sketch, not code to land as-is
const win = new Window({ frame: { name, dialog: resize ? "resizable" : "alert", noResize: !resize, … } })
  .title(title ?? defaultTitle)
  .child(bodyBox).child(buttonRow);          // OK = defaultButton, Cancel = cancelButton
okButton.onClick(() => win.close(okValue));
cancelButton.onClick(() => win.close(cancelValue));
if (initialFocus) win.initialFocus(initialFocus);
const answer = floating ? showFloating(win) : win.showDialog(null, parent, env, undefined, undefined, signal);
```

These are deleted from open-dialog.ts: the broker key handler, the
`setDialogDismiss`/`setWindowCloseAction` wiring, the frame-scheduled focus,
the `screenDialog`/`sheetDialogs` slots, the reachability check (now shared),
and the `settled`/`withdraw` bookkeeping, since `Window` owns answers and
lifetimes. These stay system-side: the body framing (padding, `growBody`,
`edgeToEdge`, mobile padding), the button row, the default title (D8),
Talking Alerts (D14), and the `CustomDialog` handle. `setPrimaryEnabled`
becomes `okButton.enabled(v)`, `accept()` stays a `CustomDialog` method that
closes with the OK value only while OK is enabled (today's
`primary.accept()`, open-dialog.ts:655-660). It is not `Widget.activate()`,
which only brings a window forward (widget-kernel.ts:2318-2324).
`dismiss()` becomes `win.close(cancelValue)`, and
`dialogWindow()` becomes the `Window` itself.

**The public Dialog API does not change.** `Dialog.alert/confirm/show/prompt/
promptDate/pickColor/pickFont/custom/progress` and their TypeScript names
keep their signatures and answers. Scribe droplets and Help's runnable Wren
examples (`apps/help/wren-examples.test.ts`) therefore keep working. The one
user-visible change is Enter on a focused Cancel (Q6).

**Worker apps (D13).** After this change a worker app's `customDialog` could
build its Window in the worker and present it through the worker's own host
(`app-worker.ts:1016-1032`), the way worker-built Forms already present. That
would delete the `dialog.custom` proxy and its embedded-shadow handoff
(worker-service-proxies.ts:570-600, worker-service-handlers.ts:523-560). This
is **(guess)** viable: the worker host already mounts sheets and modals for
Forms. It is a separate slice, after the main thread runs on one
implementation.

### 2.9 What disappears

- `sdk/gui/form.ts` and its generated module `gui/form` (`Form`,
  `FormLoadEvent`, `FormUnloadEvent`), plus `docs/wren/declarations/gui/form.wren`.
- `Form.formSurface`, replaced by `onOwn*`.
- open-dialog's private key, focus, slot and lifetime machinery (§2.8).
- The `"yore-dialog"` and `"modal-host"` broker pushes.
- `setDialogDismiss` as a separate seam: the presentation's dismiss is always
  the window's close box. Its last other caller, the boot Log On modal
  (`shell/boot-session.ts:110-135`), moves in slice 6.

---

## 3. Wrench

### 3.1 What the designer edits

A **window**: its properties, its events, its controls, its commands, toolbar
and popups, and its component tray. Everything a form has today, under the
desktop's own name. The IDE says *Window*: Project Explorer ▸ **Windows**,
**Add Window**, **Center in Window**, Print ▸ **Window Image / Window As
Text**, and a new project's `Window1`. The source says
`class AddTask is Window` and imports `Window` from `gui/toolkit`. The North
Star case for the name: a visitor from our timeline expects an IDE to design
"forms", and finds that here the IDE designs the same windows the OS shows,
with dialogs being windows asked to answer. That is surprising, and also
obviously right.

**Properties** (today `apps/wrench/props.ts:151-301`, from `FormSpec`):
(Name), Text, Width, Height, Resizable, Titlebar, Closable, Minimizable,
Maximizable, Utility, BackColor, Start Position, Allow Drop. This design adds
one row:

- **Initial Focus**: an enum of the window's focusable controls, plus
  "(automatic)". It writes `initialFocus(control)` at load, and "(automatic)"
  leaves §2.3's rule in charge. No "Dialog" switch is needed, because how the
  window is shown decides that.

Button's **Default** and **Cancel** rows stay, and their exclusivity scope is
renamed from `exclusive=form` to `exclusive=window` (button.ts:388, 409;
`apps/wrench/props.ts:1284-1287`).

**Events** (`FORM_EVENTS`, `sdk/wren/runtime/prelude.ts:2529-2608`): the same
rows, with samples `WindowLoadEvent` and `WindowUnloadEvent`. A UserControl's
Load and Unload (`USER_CONTROL_EVENTS`, prelude.ts:2610) are *the window's*
Load and Unload seen from the UserControl, so their sample is also
`WindowLoadEvent` (`e.source` is the window). It stays prelude-run
(`WrenchParts_`), and no toolkit type is added for it.

**Component tray, commands, popups, toolbar**: unchanged. They belong to the
designed window.

### 3.2 Project file format (v13 → v14)

`PROJECT_VERSION` (`sdk/wren/runtime/project-read.ts:27`) becomes 14. Any
other version is refused with `WRONG_VERSION` (project-read.ts:30-31, 419).
That is the existing Wrench rule: no migrations, no readers for old versions.

| v13 | v14 |
|---|---|
| top-level `forms:` | `windows:` |
| entry `form:` | `window:` |
| `startup: f_x` | unchanged (ids are opaque) |
| code `class X is Form`, `import "gui/form" for Form, FormLoadEvent, FormUnloadEvent` | `class X is Window`, `import "gui/toolkit" for Window, WindowLoadEvent, WindowUnloadEvent` |
| `Forms.X`, `Forms.find(cls, key)` | `Windows.X`, `Windows.find(cls, key)` |
| `e as FormLoadEvent(of T)` | `e as WindowLoadEvent(of T)` |
| `userControls:` | unchanged |

The **65** in-tree project files (`git ls-files '*.wrench' '*.wap'`; 62 say
`is Form`) are converted **in the flip slice itself** by a throwaway codemod
run once. Its output is committed and the codemod is not, so nothing ships
that reads v13. The loaders' own tests (`samples.test.ts`,
`project-read.test.ts`, `problems.test.ts`, the scriptc graph and module
tests) prove every file opens at v14. User projects in `/Home` and apps a
user made with Make App stop opening (Q8).

In memory: `FormSpec` → `WindowSpec` and `FormDoc` → `WindowDoc`
(`sdk/wren/runtime/form-model.ts:113-153, 335-352`). The UserControl variant
keeps its in-memory-only `userControl: true` flag (form-model.ts:144-148).
The YoreLink collab document's `forms` map (`apps/wrench/collab-model.ts:130,
144`) becomes `windows`. Peers on different builds then fail to share, which
is accepted under the same rule.

### 3.3 Run-time adoption

Each piece of the prelude and runtime is renamed, not redesigned. The
runtime keeps only Wrench policy (`runtime.ts:14-21, 46-49`).

| Today | Target |
|---|---|
| `class <Name>__Form_ is Form`, `boot_()` with `super.lateNew_` (prelude.ts:1906-1945) | `class <Name>__Window_ is Window`, same `boot_`. The late constructor is generated for `Window`'s public constructor, as it was for Form's. |
| `runnableFormCode` rewrites the `is Form` token (prelude.ts:1877-1893) | rewrites `is Window` |
| `formBaseName` / `runClassName` (prelude.ts:1851-1867) | `<Name>__Window_` / `<Name>__Run_` |
| `class WrenchForms_` (prelude.ts:701-930) | `WrenchWindows_` |
| `class Forms` (prelude.ts:1533-1540) | `class Windows` (no clash: no generated `Windows` class exists) |
| `FORM_RUN_MEMBERS` (form-members.ts:35-90): `load/show/showDialog/hide/close` wrappers over `super.*Now_`, `key`, `visible`, `controls`, `group`, `add`, `remove`, `live` | same members, over `Window`'s. `visible=` keeps calling `show()/hide()`. |
| `PRELUDE_CLASS_NAMES` `"WrenchForms_"`, `"Forms"` (form-members.ts:7-25) | `"WrenchWindows_"`, `"Windows"` |
| `FORM_OBJECT = "Form"` (`code-model.ts:41`) | `"Window"` |
| post `wrench.form` (prelude.ts:1928), `RunForm`, `adoptForm` (runtime.ts:522-531, 670) | `wrench.window`, `RunWindow`, `adoptWindow` |
| `program-session.ts:62, 212` `host: Form` | `host: Window` |
| `form.formSurface(root)` (control-source.ts:587-588) | the window's Click/Mouse* rows wired through `root.onOwn*` (§2.7) |
| `language-provider.ts:214` `help: { wrenClass: "Form" }`, `handlerClass` (line 780) | `"Window"` |

The dialog path doesn't change in shape: `Windows.AddTask.showDialog(arg)`
parks the calling handler's host call, and the window answers through
`close(result)`. The window now also gets §2.3's focus and §2.4's Escape with
no extra code. That lets several hand-written lines in the samples go
(§3.4).

### 3.4 Samples and seeds

The mechanical rewrite of §3.2 covers all 65 files. These hand edits in the
flip slice show the new defaults working:

- **Tasks** `AddTask` (tasks.wap:345-455): delete `titleInput.focus()` in its
  Load (line 431); rule 3 focuses the title. Delete the `titleKey` Enter
  handler (lines 375, 433-435) as the default button already does that job.
  Give Cancel `cancelButton: true` (its props at 397-399 lack it, so Escape
  does nothing today); the Escape fallback would cover it anyway.
- **Porthole** `ConnectHost` (porthole.wap:345-415): delete
  `formLoad { address.focus() }` (line 404) and its `Load` wiring.
- **Telnet** `ConnectHost` (telnet.wap:317-430): keep its Load (it fills
  fields from `e.arg`) but drop `host.focus()` (line 409).
- **Address Book** fixtures (`test-fixtures/wrench/address-book.wrench`, the
  legacy copy): the same pattern; check each focus line individually.
- **Testing service** (`sdk/system/testing.ts`): `TestForm` becomes
  `TestWindow` and `TestRun.open(form)` takes `window`. `TestDialog` and
  `nextDialog` keep their names, since those are still dialogs. Tasks' tests
  (tasks.wap:1064-1115) are updated.
- **Document examples** that say `class Jot is Form` (`sdk/gui/document.ts:17-18`,
  `sdk/gui/internal/document.ts:144-145, 225-226`,
  `sdk/gui/internal/widgets/share-status.ts:64-66`), and the document form
  template (`project-model.ts:641-646`).

---

## 4. Migration slices

Each slice merges on its own and passes the four gates (`bun run lint`,
`format:check`, `typecheck` with `build-wren-bindings --check` included,
`test`). Each slice that changes UI gets a reference render from `origin/main`
in a `git worktree` on a second `dev-server.py` port, with before and after
screenshots, per CLAUDE.md. The agent-browser URLs carry
`?user=X&saver=0&welcome=0`. One browser session at a time, closed at the end.

### Slice 0: one sheet-reachability rule

- **Change:** move `sheetIsReachableOn` (open-dialog.ts:122-132) into
  `sdk/system/windows/internal/`, and add the mobile rule. Make
  `desktopWindowHost` (`shell/core-host-services.ts:50-55`) and
  `workerWindowHost` (`app-worker.ts:1029-1032`) call it. The native macOS
  host also uses `desktopWindowHost` (`shell/platforms/macos-app/runtime.ts:249`),
  so it picks up the change too. Check it with one native run.
- **Files:** `shell/core-host-services.ts`, `sdk/system/apps/internal/worker/app-worker.ts`,
  `sdk/system/dialog/internal/open-dialog.ts`, plus a new helper and its test.
- **Tests:** a unit test of the decision (minimized, hidden, other workspace,
  closing, mobile). agent-browser: minimize Porthole, trigger its Connect from
  the tray or a timer so it becomes a modal and not an invisible sheet. Check
  that an ordinary sheet still slides.

### Slice 1: dialog keys and initial focus in the kernel

- **Change:** `Window` records its presentation (§2.2). The kernel gets the
  initial-focus rule (§2.3), `Window.initialFocus`, the Escape and backdrop
  fallback to the close box for dialog presentations (§2.4), and Ctrl/Cmd+Enter
  in multi-line fields. Showing a Form dialog sets the presentation dismiss to
  the close box. System dialogs keep their broker for now; it consumes first,
  so nothing fires twice.
- **Files:** `sdk/gui/widget-kernel.ts`, `sdk/gui/internal/widgets/window.ts`,
  `sdk/gui/internal/window-system.ts`, `sdk/gui/form.ts` (dismiss),
  `sdk/system/windows/internal/window-presentation-state.ts`, generated
  bindings (`Window.initialFocus`), `docs/wren/SIGNATURES.md`.
- **Tests:** kernel unit tests on the recording renderer: every rule order,
  the held focus winning, no stealing from a leading window, `noClose` with no
  Escape, a disabled default button skipped, Enter on a focused button. A Wren
  VM test of a `Form.showDialog` answering `null` on Escape. agent-browser,
  with no app changes: Tasks ▸ Add (title focused and typeable straight away,
  Escape closes, nothing added), Porthole ▸ Connect, Telnet ▸ Connect, a
  screen-modal Form (backdrop press closes). One pass with `?renderer=skia`
  using raw CDP keys.

### Slice 2: the lifecycle moves onto `Window`

- **Change:** `Window` gains `onLoad/onUnload/load/isLoaded/showDialog/close/
  hide/isDialog/startPosition`, with Unload as the leave funnel and the §2.5
  lifetime rule. `Form` shrinks to a subclass that keeps `formSurface`, the
  mouse overrides and, so the Wren names do not move yet, its own
  `onLoad`/`onUnload` overrides. The generator names an event's sample after
  the class whose declaration it is reading (`${ir.name}${name}Event`,
  `sdk/wren/gen/program.ts:2375, 2402`). So an override declared on `Form`
  keeps `FormLoadEvent`, and `Window`'s own declaration makes
  `WindowLoadEvent`. This is from reading the generator; I did not run it.
  Confirm with `bun scripts/build-wren-bindings.mjs --explain Form` when the
  slice lands.
- **Files:** `sdk/gui/internal/widgets/window.ts`, `sdk/gui/form.ts`,
  `sdk/gui/internal/load-context.ts` (comments: "a window's Load"),
  `sdk/wren/bindings/dispatch.ts` (comments), the generated `gui/toolkit` and
  `gui/form`, `SIGNATURES.md`, the `toolkit.wren` declarations. Check the 6000-line
  module budget in `bindings.test.ts`.
- **Tests:** port `sdk/gui/form.test.ts` to `Window` (load order, failed Load
  unshown, async Unload, close from inside Unload, disposal → Unload,
  one-shot). `sdk/wren/form-load-vm.test.ts` and `late-constructor-vm.test.ts`
  against `Window.new()`. `sheet-on-closing-form.test.ts`,
  `transient-window-presentation.test.ts` and `desktop-layer.test.ts`
  unchanged and green. agent-browser: a Scribe droplet building `Window.new()`
  with an `onLoad`, `show()`, then `close()` from a button; Wrench Run of
  every sample (`scripts/e2e/wrench-samples-smoke.mjs`).

### Slice 2b: `onOwn*` background events

- **Change:** add `onOwnClick/DoubleClick/MouseDown/MouseUp/MouseMove` to
  `Widget` (§2.7), with the press-began-on-self and no-drag rules in the
  kernel. Reimplement `Form.formSurface` over them.
- **Tests:** unit tests on both renderers' event ids (DOM and Skia).
  agent-browser: a Wrench sample with form Click/MouseMove (Sketchbook,
  Bouncing Shapes from the legacy samples). Clicks on controls must not raise
  the window's Click, and a drag must not raise MouseMove. `?renderer=skia` too.

### Slice 3: the system dialogs on `Window`

- **Change:** rebuild `openDialog`/`customDialog` on `Window.showDialog`
  (§2.8). Move the slots into the window layer (§2.6) and delete the broker
  handler and the `modal-host` push (after slice 1 has proved the kernel
  fallback). Add `prepareModal`. Rebuild `progressDialog` on `show()`/`close()`.
- **Files:** `sdk/system/dialog/internal/open-dialog.ts`, `sdk/system/dialog.ts`,
  `transient-window-presentation.ts`, `window-presentation-state.ts`,
  `semantic-window-mounts.ts` (the `dialog` frame option for built windows),
  `sdk/gui/internal/widgets/window.ts`. Callers are unchanged and only need
  re-verifying: `date-picker.ts`, `file-picker.ts`, `document-dialog.ts`,
  `about-sheet.ts`, `toolbar-customize-sheet.ts`, `proof-inspector.ts`,
  `scripting/internal/permissions.ts`, `vnet/internal/wan/consent.ts`,
  `sdk/lib/{clipart,fancytext,gecko/chrome}.ts`, `shell/file-manager/{open-with-dialog,version-history}.ts`,
  `shell/neighbors/sign-in-sheet.ts`, and in `apps/`: atlas (layers,
  trip-settings), calendar (index, actions, publishing), chirp, linux, mail,
  page, slide, spin, terminal (remote-picker), wrench (code-view,
  data-table-editor, debug-view, dock-layout-editor, index, view).
- **Tests:** `open-dialog.test.ts`, `file-panels.test.ts`,
  `native-panels.test.ts`, `alert-announcer.test.ts`, and the worker dialog
  tests (`worker-stage4b-apps.test.ts`). Help's Wren examples
  (`wren-examples.test.ts`) prove the droplet surface. agent-browser,
  compared with an `origin/main` reference render of each: alert, confirm and
  prompt as a sheet and as a screen modal; prompt text selected; Enter/Escape;
  Enter on a focused Cancel (the intended change); Ctrl+Enter in a multi-line
  custom body; the file picker (OK disabled until a selection, double-click
  accepts, resize grip); a dialog opened from inside a dialog (nested sheet);
  the color and font pickers; Talking Alerts on; `progressDialog` (does not
  block, Cancel calls back); the mobile layout (mobile mode); a Wrench
  `Dialog.prompt` from a running form; one `?renderer=skia` pass.

### Slice 3b (optional): worker dialogs present in the worker

- **Change:** inside an app worker, build the dialog `Window` locally and
  present it through `workerWindowHost`, then delete the `dialog.custom` proxy
  and handler and the embedded-shadow handoff (D13). The standard dialogs
  follow.
- **Tests:** `worker-stage4b-apps.test.ts`. agent-browser: a worker app
  (Calendar's publish dialog, Mail's prompts) shows sheets that match the
  reference render.

### Slice 4: the Wrench flip (atomic)

- **Change:** everything in §3, at once, since v14 refuses v13: the prelude,
  runtime, IDE vocabulary, `WindowSpec`/`WindowDoc`, collab keys, testing
  service, the codemod of all 65 project files, the hand edits of §3.4, the
  language provider, Help catalog text. Form's `onLoad`/`onUnload` overrides
  go, so the Wren names become `WindowLoadEvent`/`WindowUnloadEvent`.
- **Files (by area):** `sdk/wren/runtime/` (prelude, form-members,
  control-source, code-model, form-model, form-read, form-chrome,
  project-read, project-model, project-yaml, program-session, runtime,
  made-app, design-preview, test-run, `testing/*`), `apps/wrench/` (store,
  project-store, collab-model, view, index, props, language-provider,
  refactor, format, formula-units, make-usercontrol, sample-catalog, help.md,
  and their tests), `sdk/system/testing.ts` + `testing/internal/host.ts`,
  `sdk/wren/gen/emit-ts.ts`, `scripts/e2e/wrench-runtime-probes.ts`,
  `scripts/e2e/wrench-samples-smoke.mjs`, `scripts/native/scriptc/slice-wren-adapters.ts`
  and its standalone fixtures and tests, `apps/{calc,clock,porthole,tasks,telnet}/*.wap`,
  `apps/wrench/samples/*.wrench`, `test-fixtures/wrench/**`,
  `docs/wren/index.md`, `apps/help/wren-store.ts`. The file list for this
  slice comes from
  `git grep -l -E 'gui/form|is Form|Forms\.|FormLoadEvent|FormUnloadEvent|TestForm|FormSpec|FormDoc|WrenchForms_'`.
- **Tests:** every test that greps above, `samples.test.ts`,
  `problems.test.ts` (zero findings), `language-provider.test.ts`,
  `refactor.test.ts`, `collab-sync.test.ts`, `project-read.test.ts`, the
  scriptc standalone tests. agent-browser: open Wrench and see **Windows** in
  the Explorer; Add Window; design (drop a control, set Initial Focus, wire
  Click); Run (focus lands, Click on the background fires, on a control does
  not); Make App and launch it; launch Calc, Clock, Tasks (Add, Escape, edit),
  Porthole (Connect), Telnet (Connect); Address Book's card dialog. Before and
  after screenshots of the IDE chrome where the vocabulary changes.

### Slice 5: delete `Form`

- **Change:** delete `sdk/gui/form.ts`, `form.test.ts`, the generated
  `gui/form`, `docs/wren/declarations/gui/form.wren`, and every remaining
  comment that names Form as an API. Update CLAUDE.md (including the stale
  `sdk/system/dialog/custom.ts` mention), `.claude/rules/gui-apps.md` (the
  Reference apps line about `Form.formSurface`, the dialog bullets) and
  `.claude/rules/wren.md`. Add the blog post.
- **Tests:** the four gates; `build-wren-bindings --check`; `git grep -w Form`
  finds only prose that does not mean the API.

### Slice 6 (follow-ups, each independent)

- **Hand-rolled sheets onto `showDialog`:** Machines' four
  `mountToolkitWindow({ sheet: managerWin })` sheets (`apps/machines/index.ts:516-535,
  620-630, 695-705, 757-765`), the boot Log On modal (`shell/boot-session.ts:110-135`,
  the last `setDialogDismiss` caller), and `shell/tray/yorenet-status.ts`'s
  close action if it is dialog-shaped. Each gets a reference-render
  comparison.
- **`onWindowClose` → `onUnload`:** the TypeScript-only seam
  (`sdk/system/windows/toolkit-app.ts:209`, 15 callers) duplicates the leave
  funnel (Q10).
- **`wireCodeLanguage`'s completion Escape push**, which is not needed once
  dialogs use bubbling order (§2.4).

---

## 5. Risks and open questions for Eric

Each comes with a recommendation.

**Q1. Should Wrench say "Window" everywhere, or keep "Form" as the designer's
word?** *Recommend Window* in the class (`is Window`), the accessor
(`Windows.X`), the IDE and the file. Keeping "Form" as a designer-only word
would keep the separate concept alive in name, and the point is that the
designed thing *is* the OS window.

**Q2. Keep the names Load/Unload, or switch to onOpen/onClose?** *Recommend
keeping Load/Unload.* They say exactly what they do (build once before the
first show; run once on leaving), and they are the web's own `load`/`unload`
window events, so they are not VB nostalgia. `onClose` would collide in
meaning with `close()` and the close box.

**Q3. Initial focus: dialogs only, every window, or neither?** *Recommend
dialogs only, by default,* with `initialFocus(widget)` available on every
window (§2.3). "Every window" breaks Calc's Enter and Tasks' arrows.

**Q4. A second dialog on the same parent: replace, refuse or queue?**
*Recommend replace* (today's system rule, D7). The old dialog answers `null`.
Queueing is kinder to a program that shows two dialogs from timers, but no
current caller needs it.

**Q5. When the program's lifetime ends: no answer and no Unload, or Form's
answer `null` with Unload?** *Recommend no answer and no Unload* (§2.5). It
matches `Program.end` and prevents the dead-owner resume bug.

**Q6. Enter on a focused Cancel would cancel system dialogs (today it
accepts).** *Recommend accepting the change.* It is classic dialog behaviour,
it is what Form dialogs already do, and it comes free with one key path.

**Q7. Should floating dialogs get a public API?** *Recommend no.* They stay
system-internal (`messageDialog({ modal: false })`). A program wanting one
calls `show()` and closes the window from its buttons.

**Q8. v14 refuses every saved v13 project, and every app a user built with
Make App.** *Recommend accepting this* under the standing Wrench rule (no
migrations). In-tree apps are converted in the same slice. The risk is real
for anyone who has built an app; say so in the release notes.

**Q9. Window would have `hide()`, `visible(false)` and `setVisibility(false)`.**
*Recommend* `hide()`/`visible(false)` both use the host's hide, and that
`setVisibility` moves to `windowSystem(win)`, where only the window system
uses it, in a later slice. "One place per action."

**Q10. Should the TypeScript seam `onWindowClose` be replaced by `onUnload`?**
*Recommend yes, as a follow-up* (slice 6). It is a second leave hook with
different timing (before-close bus topic versus the leave funnel).

**Q11. Background events: an `onOwn*` family, or one switch such as
`ownPointerEvents(true)`?** *Recommend the family,* following `onOwnScroll`.
It is explicit, greppable, and does not change what an existing handler
hears.

**Q12. Should program screen modals lose minimize, maximize and the task
button (`prepareModal`)?** *Recommend yes,* to match sheets and system
dialogs. Whether they show today is a guess. Slice 3 should screenshot a Form
screen modal on `origin/main` first.

**Risk: keys with nothing focused in a modal (§2.4).** If the kernel only
sees keys routed to a focused root, deleting the `modal-host` broker could
lose Escape on a modal whose focus is nowhere. Mitigation: §2.3 almost always
focuses something. Slice 1 tests the empty case before slice 3 deletes the
push.

**Risk: Unload now runs for windows that never had one.** It runs on every
leave path, but only registered handlers run, and no TypeScript app registers
one before slice 6. The awaited-close path applies only to `close()` and the
default close request, so window-system closes (dirty prompts, `hideOnClose`
tray apps) keep their timing.

**Risk: the Wren module budget.** Moving Form's members into `gui/toolkit`
grows that module, and Form's module disappears. Check the 6000-line budget in
`bindings.test.ts` in slice 2.
