# Thin Wren runtime — plan (2026-11-03)

Goal: the Wrench/Wren app runtime (`sdk/wren/runtime/`) is as thin as
possible. Everything a Wren program needs from the desktop reaches it
through GENERATED bindings (`.claude/rules/wren.md`). What remains is what is
intrinsic to running a project in a Wren VM: compiling and booting it, the
VM's parked-call protocol, attributing host calls to the running form, the
debugger, Edit and Continue, the watchdog, the Immediate window, IDE
callbacks, made-app registry glue.

Two duplications drive most of the remaining host protocol (24 `wrench.*`
handlers in `runtime.ts`):

1. **Designed controls are built in TypeScript and handed to Wren as
   handles** (`wrench.control`, `place`, `group`, `newInstance`, `forward`,
   `WrenchForms_.own_/adopt_/add_`). The component tray already shows the
   alternative: `trayMakerSource` (tray-model.ts) emits Wren that calls
   generated classes. Controls should be emitted the same way, from the one
   `DESIGNER_CONTROLS` table `widget-control.ts` `put()` already applies.
2. **The form lifecycle is run twice**: `WrenchForm_` + `FORM_RUN_MEMBERS`
   in the prelude beside the toolkit `Form` (`sdk/gui/form.ts`), whose
   generated `showDialog` already waits and gets the caller's context.

## Decisions (Eric, 2026-11-03)

- **Reopening a closed form is a fresh instance.** `Forms.X` hands out a
  new `Form` after the old one closed (fresh controls, Load runs again). The
  toolkit `Form` stays one-shot.
- **The toolkit waits for Load.** `Form.show()` / `showDialog()` await
  async Load handlers before presenting, for every program. No Wrench shim.

## Work items

Class: 1 intrinsic · 2 existing generated binding · 3 new generated
binding · 4 toolkit/system gap first.

| # | What | Class | Target | Size |
|---|---|---|---|---|
| R1 | Designed controls emitted as Wren over generated widgets (`control`, `place`, `group`, `newInstance`, `forward`, `WrenchForms_` own/adopt/add, per-control getters, `form-copies.ts`) | 2 (+4: `Widget.remove`) | generated constructors, fluent setters, `move`, `child`, `tabIndex`, `radioGroup`, `controlId`, `tag` | L |
| R2 | Form lifecycle on the generated `Form` (`wrench.form` steps, `dialog`, `formRef`, `WrenchForm_`, `FORM_RUN_MEMBERS`, runtime `hostForm`/`showForm`/`hideForm`/`dropWindow`/`unloadForm`) | 2 (+4: Form awaits async Load) | `Form.show/showDialog/hide/close`, Load/Unload, frame options | L |
| R3 | Close box / dispatcher (`dispatcher`, `listen_`/`dispatch_`, `actionEnter/Leave`, `closeRequested/closeStarted`, `onRunWindowClose`, `hostAction`) | 2 (+3: public per-program tray count) | `Window.onCloseRequest`; emitted `if (Tray.count > 0) hide() else close()` | M |
| R4 | Commands, popups, toolbar, title list (`buildFormCommands`, `installCommands`) | 2 (+4: `Command.shortcut` accepts "Ctrl+S" spelling) | `Command.new…`, `Menu`, `Window.addCommand/toolbar/titleCommands` | M |
| R5 | Tray Share's Share… and the document share sheets | 2 | `Session.showInvite` (branch `yorelink-invite-sheet`) | S–M |
| R6 | Tray Store history in the History panel (`storeHistory`, `WrenchTray_.history_`, `formTray` mirror) | 3 | a public history handle (timeline value + onUndo/onRedo/onJumpTo) + `Window.history(h)`; Undo/Redo alone via generated `bindEditOperations`/`onEditCommand` | M |
| R7 | Verbs / Exports (`verbResult`, `WrenchVerbs_`, `callVerb`/`callExport`) | 3 | `Program.onVerb(name) {|req| req.answer(v) }`, `onExport` | M |
| R8 | Documents (G7): runtime 814–1069, `document-runtime.ts` | 4 | async, program-facing documents service with a Wren face (`sdk/system/documents.ts`) | L |
| R9 | Made wallpaper/screensaver layer + key routing | 3 (+4) | Wren face of `sdk/system/wallpaper.ts`, key policy there | M |
| R10 | Launch invite (`wrench.invite`) | 3 | `Program.launchUrl` | S |
| R11 | Repeater rows (`rows`, `WrenchRepeat_`) | 2 | generated `Widget.each` + a small `selected_` helper | M |
| R12 | `wrench.enter/leave` | 1 → mostly gone after R2 | blocks attributed by `blockCaller` | S |
| R13 | Wiring side channel (`wiring/wiringDone`, `pendingWiring`; `Wiring.command` unused) | 4 | `blockCaller` gets the subscribing handle; labels from the error's frame | S |
| R14 | Releasing blocks on unload | 4 | release a block when its caller signal aborts | S |
| R15 | DragStart `preventDefault` via `cancelDrag` in the prelude | 4 | the sample's VM body cancels the drag itself | S |
| R16 | Binding cord pulse sniffs every host post | 1, wrong shape | explicit post from `WrenchBind_` | S |
| R17 | Dead code in `run-bridge.ts` (`mouseData`, `buttonName(s)`, `accessKeyOf`, `canActivateControl`, `MouseEventData`) | — | delete | S |
| R18 | `wrench.watch` + hand-built Fiber | 1, wrong home | an evaluate-with-value on `WrenVM`/`repl.ts` | S |
| R19 | Design-preview painter (`previewFrame`) | 2 | generated `Canvas.onPaint` | S |
| R20 | `Terminal` class + `terminal*` handlers | 3 | program stdio binding (in progress) | M |

## Sequence

1. Cleanup: R17, R16, R18, `actionEnter/Leave`, `Wiring.command`.
2. R5 (after `yorelink-invite-sheet`).
3. R4.
4. R3.
5. R13, R14, R15.
6. R6 (deletes the dispatcher).
7. R7 + R10.
8. R1 + R11 + UserControls + R2, once anchors/layout and `placed()` defaults
   are the toolkit's and documents are separated from `newCopy`:
   8a emitted controls for plain forms · 8b Repeater on `each` ·
   8c UserControls as Wren composition · 8d lifecycle on the generated Form.
9. R8.
10. R9.

The headless test host (`testing/program-host.ts`) is NOT to be unified with
the runtime's current protocol: after steps 1–8 most of it disappears, and
what is left runs in the sandbox environment like any program.
