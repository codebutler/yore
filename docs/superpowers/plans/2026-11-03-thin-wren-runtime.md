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

   Status (2026-11-04):
   - Prerequisites. Documents: done — a document's copy gets its run id before
     any Wren runs (`newCopySource(name, { docId, fid })`, `WrenchForms_.next_`);
     `pendingDocument` is gone. Anchors/layout: already the toolkit's
     (`Widget.anchored`, `widthSizing`, flow setters); the rules in `layout.ts`
     run at emit time and the Wren carries literal values. `placed()` defaults
     stay Wrench's designer defaults, applied by the designer and emitted as
     generated fluent calls (`placedCalls`, widget-control.ts) — no toolkit
     API was needed.
   - 8a + 8b + 8c: done, in one change, because a UserControl's surface and a
     Repeater row are built by the same emitter as a form (a temporary host
     path for either would have been written only to be deleted). Every form
     and UserControl has a controls class (`control-source.ts`,
     `<Name>__Build_`): `build_` makes each control with its generated class
     and fluent setters, places it (sizing, anchoring, z, Tab order, Radio
     groups, slots, state looks) and keeps it in `made_`; a UserControl is an
     object of its class building its own surface; a Repeater's rows are the
     generated `Widget.each` over its Items (`WrenchRepeat_` is now `list_`,
     `rows_`, `index_`, `selected_`). Deleted: `wrench.control`, `place`,
     `group`, `rows`, `forward` and their hosts (run-view.ts, embedPart,
     repeaterRows, placeControl, forwardPart, copyDoc, placedSurface …), in
     runtime.ts and the headless program host. Toolkit additions:
     `Repeater.getRows()`, `Widget.getControlId()`. Binding fixes found on the
     way: a waited call now sees the posts made before it inside a flush, and
     a left-out nullable parameter is its TypeScript default (`Icon.new()`).
     A file's ids are refused unless letters, digits, `_` and `-`, and every
     stored value reaches the emitted source as a Wren literal.
     `runtime.ts` handlers: 13 → 8 (`enter`, `leave`, `form`, `formRef`,
     `dialog`, `newInstance`, `bindingPushed`, `bindingFailed`).
   - Review round (2026-11-04): a row's controls belong to the form whose
     Repeater holds them (their control id's form prefix), not to the form
     current while they were built; a row's index comes from `each`; a grid's
     Row Sizes are the Box's own row (no `Toolkit.fr`, which a design preview
     refuses); a stored value a setter refuses is left at the widget's own
     value again; slots are an ordered list with the first as the default;
     a form's box grows from its designed height, so a printed form is not
     empty. Row builds cost ~3.4x less (one box per row, a faster `JSON_`,
     values crossing as their cached wire text, trace flags read once per
     binding): 200/800 rows ~300/~1360 ms against base 109/596. What is left
     is the cost of a waited host call per fluent setter (~25 µs: the
     host's parking and argument checks, the VM's encoding); posting the
     styling setters (`@wren-nowait`) or a batched setter member would close
     it, and both change error semantics for every program — Eric's call.
     `localStorage["yore.wrench.rowsDebug"]="1"` times each Repeater update
     (`[wrench-rows]`).
   - Known gap: a slot's first laid-out size (a SplitView pane) anchors the
     controls in it through a Wren `onResize` (`WrenchPlace_.watchSlot_`), one
     VM round after the layout; the toolkit has no "anchor to the frame's first
     size" yet. A code-added control in a flowing container is anchored, not
     flowed.
   - Follow-ups (2026-11-04): a Repeater inside a UserControl builds its
     rows (one bound-rows emitter for both base classes; a part's tray,
     wiring and bound rows are made before its Load and dropped after its
     Unload; a UserControl's tray is saved in its file; the toolkit
     Repeater's row changes are untracked, which also fixed a designer crash
     opening such a project). Every synchronous fluent method is a one-way
     post (the generator's rule, no tags); a failed post is the run's error
     at the line that made it (`wren_host.c` reads the frames inside the
     foreign call — no fork change). Rows on a worker VM, 200/800: base
     ~154–191/~676–686, before ~482–540/~2209–2238, after ~433–552/
     ~1735–1901 ms (loaded host). A row still makes 5 waited calls and ~38
     posts; the rest is VM-side encoding and the page applying each call.
     Batching posts at the worker transport measured no gain and is not in.
   - 8d, first half (done): the toolkit `Form` waits for Load — `load()`,
     `show()` and `showDialog()` await every Load handler in turn (async
     ones included), `show()` settles once the window is on the desktop, a
     failing Load leaves the form unshown and fails the show ("Load
     failed"); `Window.show()` answers once its host has put it up;
     `Form.isDialog()`, and `Window.isVisible()` is false for a window never
     shown. The bindings have awaited events (`EventDesc.awaited`: a hook
     whose handler may return a Promise and is no input event the kernel
     answers): the fire's promise settles at the block's BLOCK end or
     rejects at FAILED, and a fire inside a parked host call answers it
     early (the `Call`'s awaited slot), so `show()` never waits for itself.
     The generator reads `Promise<this>` as an async fluent method (waited,
     returns the receiver). `windowSystem(win).presented()` waits for a
     Form's present, which follows its load.
   - Awaited runs settle per run (2026-11-04): every fire is a run with a
     token (`dispatch.ts` `fireCallback`), threaded through `fireQueue_`,
     `early_` and `runBlock_` and named by every BLOCK / FAILED / DROPPED
     post, so a block released mid-run, or an ordinary run beside a queued
     awaited one (ended by End or not), no longer settles another run's
     await (`awaited-runs-vm.test.ts`).
   - 8d, second half — the toolkit part (done, 2026-11-04): `Form.close()`
     awaits its Unload handlers as `show()` awaits Load (`close()` is an
     async fluent method, `Unload` an awaited event): each handler finishes
     (an async one included) before the next and before the window goes;
     a failing one stops neither the rest nor the close, and the call then
     fails ("Unload failed"); a close from inside its own Unload answers at
     once (load-context.ts covers a form's Unload as its Load); handlers
     that finish at once still close the form before the call returns. The
     close box swallows the failure (the handler reported it). This is what
     lets a Wren Unload block run BEFORE the window and the form's lifetime
     go — a plain toolkit event would have run after `close()` returned,
     too late for a form whose blocks end with it.
   - 8d, second half — the Wrench collapse (done 2026-11-04, see "Collapse done" below; the draft as it was). `wrench.*`
     handlers in `runtime.ts` are still 8. Design checks done before
     starting, which correct the first draft of this step:
     - **The close box replaces, it does not stack.** `Window.onCloseRequest`
       keeps ONE handler (`window.ts`), so the base class's
       `onCloseRequest {|e| … }` (hide to the tray, or close) replaces the
       toolkit Form's default `close()`; nothing else is needed.
     - **A base-class constructor does not run for a form with its own.**
       Wren runs a superclass's constructor only through an explicit
       `super(…)`, and form classes with their own constructor do not call
       it (`class Note is Form { construct new(path) { … } }`). So
       `construct new() { super({"frame": …}) }` on the base never runs for
       them: the toolkit Form must still be made on first use (today's
       `id_` override). Making it in Wren then needs one generic binding
       capability: a handle class's host constructor callable on an object
       already allocated (emit-wren.ts already has `init_(ref)`; emit a
       late-constructor member per host constructor next to it), so the
       base's first use calls it with the emitted `formFrameFlags` literal
       and then the emitted Window calls (`setBodySize`, `pageSetup`,
       `allowDrop`, `releaseKeysWhenInactive`, `setGeometryPersistenceKey`).
       Calling the generated wire (`gui/form.Form.new`) by hand from the
       prelude would work and is not the shape to ship.
     - **One host seam replaces `formRef`/`newInstance`/`form`/`dialog`.**
       The base's first use ends with ONE post carrying the handle and its
       Wren-minted fid (`"<docId>~<serial>"`; the default copy keeps
       `docId`, which `docFormId`/`controlOwner` already parse), made right
       after `lateNew_` and BEFORE the base subscribes its Load/Unload/close
       blocks (corrected 2026-11-04, see "Corrections" below). The host
       keeps one `Map<fid, Form>` and a `WeakMap<Form, state>` with what
       survives (document, inode, key, desktop layer, lifetime, userClose)
       and hooks the toolkit Form there: its drawing thread
       (`setWindowDrawing`, which only the host has), a document's chrome,
       and its teardown — on the Form's disposal (`own`), not an `onUnload`.
       `blockCaller`, `formOfInstance` and `currentForm` read that map.
     - **Load/Unload as wired events, in order.** The base subscribes, on
       first use: Load — the system half (`commands_`, `build_`, parts'
       start, `tray_`, `wire_`, `bindings_`), then the user's Load if wired;
       Unload — the user's Unload if wired, then the system half
       (`WrenchBind_.drop_`, `WrenchTable_.drop_`, `trayDrop_`,
       `WrenchParts_.rowsStop_`, parts' stop). Both awaited, so `show()`,
       `showDialog()` and `close()` wait for them. A design preview
       (`WrenchForm_.preview_`) runs the Load system half without wire_ or
       Load; it becomes a static on `WrenchParts_`.
     - **Documents keep a claim (step 9).** A document copy needs
       `document: true` and its icon in its frame at construction, so the
       host's "the next copy of docId is this file's" survives as the
       narrowed documents seam — a document token, no longer a host-minted
       fid. `next_`/`claim_` shrink to that; `add_`/`adopt_`/`unclaim_` go.
     - **The desktop layer (step 10).** A made visual's form does not
       present a window: the base overrides `show()` when the boot seam
       says the run is a desktop visual, loads, then posts to a
       `showOnDesktop` seam.
     - **`Forms.X` once closed** hands out a fresh `runClass.new()` (Eric's
       rule: a fresh instance, Load runs again); `visible`/`visible=` are
       `isVisible()`/`show()`/`hide()`; a dialog's result is the toolkit's
       `close(result)`; `modal_` is `isDialog()`.
     - Deleted then: `WrenchForm_`, the lifecycle rows of
       `FORM_RUN_MEMBERS`, `lifecycle_`, `wrench.form`/`formRef`/`dialog`/
       `newInstance`, `formStep`, `showForm`/`hideForm`/`unloadForm`/
       `dropWindow`/`loadForm`/`installCommands`, `WrenchForms_.add_/
       adopt_/unclaim_`, and the mirror in `testing/program-host.ts`.
     - Left on a narrowed seam, named: documents (the claim,
       `attachDocument`, `setDocumentWindowConfig`, history/revert,
       `closeDocumentWindow` — step 9), the desktop layer (step 10),
       `wrench.enter/leave` (R12) and `formLifetime` (R14).
     - Order, one commit each so any stop is clean: the late-constructor
       binding capability → the emitted base class booting a form end to
       end in `run-forms.test.ts` → the runtime deletions →
       `testing/program-host.ts` → the regression nets.
     - Regression nets: `edit-continue.test.ts` (the base class is
       re-swapped), `library-controls.test.ts` and `user-control-rows.test.ts`
       (UserControl bases), `run-forms.test.ts`, `new-copy.test.ts`, the
       program-host tests, and a browser pass against a reference
       (Porthole's connect sheet, Address Book dialog and reopen, Todo, Star
       Rating, Clock, Notes, a slow Load, Remember Position, close to tray,
       a made wallpaper, Edit and Continue, the Immediate window).
   - 8d, the late constructor (done, 2026-11-04, #2257): every handle
     class's host constructor is also `late<Name>_(…)` with every parameter
     (`Form.lateNew_(options)`), and each arity's `construct` calls it with
     the defaults filled in (gui/toolkit 5921 → 5848 lines). `Form.isClosed()`
     is true from `close()` on, while async Unload handlers run.
   - Corrections (2026-11-04), found while starting the collapse; the
     draft above was wrong in two places and silent in four:
     - **The seam goes BEFORE the subscriptions.** `blockCaller` attributes
       an event block by its instance (`formOfInstance`: `f.host === widget`;
       a Form has no controlId). Until the host holds `fid → Form`, the
       Load/Unload/close blocks fall to `currentForm()` — the form whose
       code made the first use (Main's click making `Forms.Detail`) — and
       are released when THAT form unloads. Posts and waited calls reach
       the host in order (checked on both threads), so the seam posted right
       after `lateNew_` is in place before the first subscription crosses.
     - **So the host's teardown cannot be an `onUnload` after the Wren
       blocks** (it would be the first handler). It goes on the window's
       leave (`windowSystem(win).onLeave`, review round below): the moment
       a Form's close starts its window's departure, right after its last
       Unload handler, while it is still mounted — so the form's lifetime
       ends at the end of Unload (what its code started cannot outlive it
       by the close animation) and a draft's disposition still reads the
       window's state. A Form disposed without leaving runs its Unload
       (toolkit) and is torn down when that has run.
     - **A draft's user close moves to `DocumentCfg.beforeClose`.** The close
       box no longer asks the host (`closeBox` step). The runtime owns its
       DocumentCfg, and `beforeClose` runs only on a close-box close the
       chrome accepted; the teardown then calls `closeDocumentWindow` (the
       draft goes), else nothing (`leave()`'s `destroyWindowGroup` runs no
       prompt and removes no draft).
     - **The caller-signal trap (Eric's call).** The generated `Window.show`
       passes the caller's lifetime (`o.show(c.window, c.signal, …)` →
       `keepWindow(signal, this, () => this.leave())`), and a block's caller
       is `callerOf(f)` with `signal: formLifetime(f.id)`. So
       `Forms.Detail.show()` in Main's click keeps Detail's window with
       Main's lifetime: closing Main `leave()`s Detail with no Unload. Today
       `showForm` passes no signal. Proposed, on the existing narrowed seam
       (R12): the base's `show()`/`showDialog()` enter their own fid
       (`wrench.enter`) around the generated call, and `callerOf(f).signal`
       becomes a getter read through `currentForm()` at call time (the
       bindings spread the caller per call, so getters are re-read), while
       `window` stays the block owner's — a dialog still sheets onto the
       form that asked. The asymmetry is deliberate: what keeps a form's
       window is the form's own lifetime; where its dialog sheets is the
       asker's window. The alternative is a second lifetime on `Caller`
       ("what keeps the windows it shows"), a bindings change.
       **Superseded by R9/R12:** adoption now establishes an independent Window
       lifetime once; caller signals stay fixed, and native callback context
       replaces the temporary entered-fid scope.
     - **Fid namespaces.** VM serials are `docId~<n>` (form-copies.ts' separator), host document tokens
       `docId~d<n>`, the default copy `docId`. Default copies are still made
       at boot (today's behaviour): the boot claims `docId` through
       `next_`/`claim_` before the run class constructs, so `claim_` also
       covers "this is the default copy".
     - **`Forms.X` "closed" is a VM flag**, set by the last (system) Unload
       block and by a failed `load()`/`show()`/`showDialog()` (a Load that
       fails closes the toolkit Form without Unload). Not a waited
       `isClosed()` per `Forms.X` — that is the hottest path
       (`Forms.Main.button1`). Gap: a Form disposed without `close()` (its
       sheet's owner went, the run ended) leaves the flag false, and the
       next `show()` fails "the form was closed".
     - **The desktop layer** needs a narrowed `wrench.desktop` seam for show
       AND hide (the first form shown in a desktop-visual run takes the
       layer, as `showForm` decides today); `visible` reads the VM's own
       layer state.
     - **`testing/program-host.ts`** (31 test files): its `PrintedForm`
       subclass cannot exist once Wren constructs the Form through the
       generated constructor — prints and popups are recorded another way
       (the sandbox, or a stubbed `gui/form` constructor binding). It mounts
       the Form's frame node on its recording renderer at the seam, so
       `present()` short-circuits to `setVisibility` and `visible` is
       `isVisible()`. The forgiving dialog (`holdDialogs`, `modal*` actions
       drained in `wrench.dialog`'s `park` onWait) has no hook under a
       generated `showDialog`: it becomes the host watching the form become
       a dialog (`onShowingChange` + `isDialog()`), draining the queued
       actions on the next turn, then `close()` unless held.
     - So the steps do not stand alone: the base class is shared prelude
       code both hosts run, so the base, the runtime's seam and the program
       host's seam land in ONE change (commits per milestone inside it).
   - Collapse done (2026-11-04), with the corrections above. Every form IS
     its toolkit Form: its base's `boot_` (first use) mints or claims its
     run id, makes the Form with `super.lateNew_` (the designer's frame,
     `WrenchChrome_`), posts `wrench.form` [handle, fid], then sizes it and
     subscribes — through `super`, since a form may name a handler `onLoad`
     — two Load blocks (system half, then the wired method) and two Unload
     blocks (the wired method, then the system half) and the close box.
     `show`/`showDialog`/`load` run as the form (`asSelf_`, the caller-signal
     fix as proposed: `callerOf(f).signal` reads `enteredForm()`), and a
     failed one leaves the form closed. Default copies are made at boot by
     `WrenchForms_.default_`, and `Forms.X` is a fresh one once its last
     closed. Deleted: `WrenchForm_`, the lifecycle rows of
     `FORM_RUN_MEMBERS`, `lifecycle_`, `formStep`, `showForm`/`hideForm`/
     `unloadForm`/`dropWindow`/`loadForm`/`installCommands`/`hostForm`,
     `WrenchForms_.add_/adopt_/byId_/loaded_/closing_`, `wrench.formRef`/
     `dialog`/`newInstance`, and their mirror in `testing/program-host.ts`.
     `runtime.ts` handlers 8 → 6 (`enter`, `leave`, `form`, `desktop`,
     `bindingPushed`, `bindingFailed`). Found on the way:
     - `Window.isVisible()` threw "widget is not mounted" for a window still
       opening (its doc counts that as showing); it now says true.
     - An error passing through a form's base class lines (a show whose
       Load failed) stopped the debugger a second time at no file's line:
       such a stop continues (`passesThrough`, debug-lines.ts).
     - The headless host keeps forms' windows as flags through a stubbed
       `Form` constructor (a `TestForm` whose present/conceal/leave are
       flags for designer forms; a code-built Form still goes to the
       sandbox), and drives a waiting dialog's queued actions from a new
       generic `BindContext.onWait(wire, answered, call)` hook.
     - Semantics that changed, each a test updated: a failing Unload closes
       the form anyway (#2253's rule); `showDialog` on a loaded form fails
       with the toolkit's "the form is already loaded: close() it first";
       a window a form's Load showed is that form's and closes with it; the
       test host's `copies()` no longer carries a key (it is the VM's).
     - Review round (2026-11-04, "fix it all"):
       - #2257: a closing Form stays a valid sheet parent — sheet
         reachability, the retired-owner checks, an app's live-window check
         and a tool window's owner check read `windowSystem(win).onDesktop()`
         (mounted and not closed by its window system), not `isClosed()`;
         `Window.isVisible()` reads the frame. A late constructor runs once
         (`hostMade_` before the host call; `init_` binds once — on #2258,
         where nothing re-binds any more) and its body has a class-unique
         name (`late<Class><Name>_`), so a constructor never reaches a
         subclass's method of the same name.
       - `Forms.X` hands out a fresh copy only once the old one's Unload has
         run (`closed_ && !loaded_`; `unloading_` clears `loaded_` last, a
         failed Load clears it too), and `Forms.find` finds a closing form
         until then — no phantom copy loading inside an Unload.
       - The teardown runs at the window's leave (above); an edited draft
         the user closed goes to the Trash (its edited state and instance
         key read while mounted).
       - The caller's window is the form whose code asks while its window
         is on its desktop (its Unload included), else null — a screen
         modal, never a sheet on an unrelated form.
       - `passesThrough` continues only after an error already stopped the
         program since it was last idle; an error that starts in the glue
         (`hide()` on a dialog) stops.
       - A loaded Form disposed without `close()` runs its Unload (toolkit),
         and its dialog answers null after it.
       - A peer's copy of a shared document has no document chrome
         (`file: false`); a made visual's layer is free again once its form
         closes.
       - Not changed: a default copy made again reuses its run id. With the
         teardown at the end of Unload and a fresh copy only after it, the
         old copy has left `forms` before the new one is adopted; giving
         re-made defaults new ids would break every name lookup the test
         host keys on the designer id.
     - Gaps left: the first form shown in a made visual takes the layer (as
       before); the document claim (`next_`/`claim_`/`unclaim_`) and the
       desktop layer stay seams for steps 9 and 10.
9. R8.

   Design (2026-11-04). What the runtime carried for a document app — a
   DocumentCfg built from the project, opening a file (read, decode,
   debounced save, history, revert, rename-follow), YoreLink host/peer
   binding, the dedup-by-inode raise, the launch policy (launched files,
   else drafts, else a new draft), the window's document chrome (cfg +
   inode, history, revert, YoreLink…), the dirty mark, the draft's
   disposition on a user close, Export ▸ over `Program.onExport` — is not
   Wrench's: any program that shows one value per file needs exactly it.
   It moves into a public service a program declares and the system runs.
   - **Where: `sdk/lib/documents.ts`, not `sdk/system/documents.ts`.** The
     tier ladder forbids `sdk/system → sdk/lib, sdk/net`, and the per-file
     object needs `lib/history` (its Undo) and `net/yorelink` (sharing);
     nothing is ledgered for it. `sdk/lib` is also the right tier by its
     definition — an object a program creates and disposes (a document kind
     lives as long as the program that declared it). It is built ON
     `sdk/system/documents.ts`, which stays the desktop's chrome (drafts,
     recents, the document dialog, close prompt, rename) and which
     TypeScript editors keep using directly with their own content models.
     `system/documents.ts` is not a Wren service: its `DocumentCfg` is a
     record of synchronous callbacks, which is the point of the value
     document — the system answers those hooks without asking a worker.
   - **The API, the same in both languages** (`import "lib/documents" for
     Documents, DocumentKind, DocumentOpen`):
     - `Documents.kind(spec)` → `DocumentKind`: the program's kind of
       document. `spec` is a closed record — `type`, `label` (its folders:
       `/Home/Library/<label>/Drafts`, `/Home/Documents/<label>`), `icon`,
       `content` (`"text"` | `"json"`), `exports`, `share`, `scheme`. It
       lives as long as the caller (its signal). It claims the program's
       open intents and, when shared, its `<scheme>:join?…` URLs.
     - `kind.onOpen {|e| … }` (awaited): the system needs a window for
       `e.document` (a `gui/document` `Document`: a file, or a peer's copy).
       The handler makes one with `{"document": e.document}` in its options
       and shows it. A handler that fails, or shows nothing, closes the
       document.
     - `kind.open(path)`: show a file — raise the window showing it, else
       open it and ask `onOpen`. `kind.join(invite)`: a peer's copy.
       `kind.start()` / `start({"drafts": false})`: the launch — the files
       it was launched with, else (drafts) the drafts it left, else a new
       draft.
     - The window side is generic toolkit: `WindowOptions.document`. A
       window made with a document shows it from construction —
       `window.document`, its frame's document icon and label (a peer's copy
       has no file and no document chrome) — and the document's host hears
       that it is attached, so the system mounts it with the document chrome
       and installs history, revert and YoreLink… before it presents.
     - `Program.openFile(path)` delivers an open intent; the kind claims it.
       Program intents gain claimers (a listener that takes the intents it
       answers, the rest stay pending for `Program.onOpen`/`onUrl`), and
       `ProgramSpec.ask` lets an embedder track an ask (Export ▸ through
       the runtime's ask ledger, so a failing `onExport` block fails its
       own export).
   - **What the runtime keeps:** emitting the kind for the project's
     `app.document` block (the spec as a literal, `onOpen` making the
     document form's copy), calling `start()` as the startup step, and the
     Wrench policy that reads a form's document (no hide-to-tray, no form
     Store history, Remember Position by the file's path, YoreLink… in the
     title list) — emitted Wren reading the `Document` handle. The claim
     shrinks to the VM: `next_(docId, document)` is taken by the next copy
     its run class constructs (no host-minted run id, no `~d<n>`, no
     `unclaim_`: the claim is the object's own field).
   - **Deleted:** runtime.ts's document region (`docCfg`, `documentFiles`,
     `shareHooks`, `openDocumentNow`/`Path`, `joinDocumentNow`,
     `startDocuments`/`openLaunched`, `newDocumentCopy`/`constructCopy`,
     `pendingDocuments`, `addShareCommand`, `closeDocument`, `adoptForm`'s
     document block, RunForm's `document`/`inode`/`userClose`, the
     `deliver` interception, `ProgramSpec.openFile`), `document-copy.ts`,
     `document-runtime.ts` (moved), `WrenchForms_.unclaim_`, `CopyDocument`.
   - `wrench.*` handlers: documents add none (they rode `wrench.form` and
     generated source), so the count stays 6.

   Status (2026-11-04): done as designed. `runtime.ts` 2532 → 2144 lines;
   handlers 6 → 6. The kind is `sdk/lib/documents/internal/kind.ts` (the
   value document beside it, moved from `document-runtime.ts`), its public
   face `sdk/lib/documents.ts` (generated `lib/documents`, 1 service + 2
   classes). Tests: `kind.test.ts` (headless, injected desktop: open, the
   chrome, raise, dirty only on the desktop, a failed handler, rename and
   gone, a user-closed draft, the launch, Export ▸, a YoreLink host and
   peer), `program.test.ts` (claimers), and `run-documents.test.ts` on the
   real run host with a real file system — written first and passing on
   origin/main too, so the move keeps the behaviour (new draft with the
   chrome, edit marks and saves, Undo, launched file over drafts, raise,
   recents, rename-follow, the draft question's Cancel/Delete → Trash, a
   program close keeps the draft, revert, a peer's copy with no chrome).
   Browser pass against origin/main (Notes): run, type with real key
   events, the title palette (YoreLink…, File, Edit, Window), the close
   box's "Delete this draft?" Cancel then Delete → Trash: the same.
   - Changed on purpose: a document that could not be opened, a bad
     invite, a failed YoreLink… or a final save that failed are told to the
     user in an alert — a plain sentence naming the file, the error itself
     on the console (`[documents]`), the alert ending with the program (its
     signal) — since the kind is a system service with no IDE Output pane; a
     launched invite of a shared document app no longer trips the tray
     Share's "invite arrived after the form loaded" note (the kind took it).
   - Review round (2026-11-05):
     - One document, one window: a window made with a document already
       shown in a window that has not closed, or with one whose window has
       closed, is refused (`DOCUMENT_SHOWN` / `DOCUMENT_CLOSED`) — by its
       frame, before the window is built — so the window that shows a
       document is the one its chrome, its close and its draft follow.
     - Intents: a kind takes nothing until `start()` (a kind that never
       starts swallows no Filer open, and `Program.openFile` says there is
       no started kind), and then only its own files — the kind's type as
       the extension, or a file with none in its folders — and its own
       scheme's invites; the rest of an open go on to the next claimer or
       wait for `Program.onOpen`. Two kinds in one program each get theirs.
     - `start()` with no `onOpen` handler fails at once (`NO_HANDLER`) and
       makes no draft. `open()`/`join()` fail with the handler's error (a
       TypeScript caller hears it); the system's own opens — intents, the
       launch, the Open dialog — log it, the program reporting its own
       handler's failure (a Wren block's is the run's).
     - `run-documents.test.ts` ends each run with its documents saved and
       closes the native file system before removing its folder.
   - Guide follow-up: #2335 updates `.claude/rules/document-windows.md` and
     CLAUDE.md's `sdk/lib` row to name `lib/documents` (merged 2026-11-05).

10. R9 — implemented (2026-11-05), validation and review below.

   - `sdk/system/wallpaper.ts` has a generated Wren face. `DesktopLayer`
     owns ordinary widget content or a Window's content without its frame;
     show/hide/dispose and obstacle rectangles are generated bindings.
     Native painter-worker launch stays in `system/wallpaper/worker.ts`:
     a Wren VM already owns its drawing worker and uses Canvas.
   - The prelude mounts the first made-visual form through
     `Wallpaper.mountDesktopLayer`, keeps its handle, and releases it after
     Unload. Deleted `wrench.desktop`, `RunForm.layer`, `showOnDesktop`, and
     the runtime's key policy. Wallpaper command routing and deferred-key
     replay live with the service. Text input is excluded; opted-in content
     hears keys with another window active, but its commands do not.
     Saver layers never register a key route.
   - Window ownership is established once at adoption by
     `establishWindowLifetime`. It is independent of the calling window used
     as a dialog parent. Ordinary windows keep their caller-signal behavior.
     Window's internal presentation claim refuses an empty frame via show()
     while a layer owns its content. Disposing a layer or its environment
     disposes the original Window too, using Form's existing forced-Unload
     semantics; ordinary close() still awaits Unload before the layer goes.
     Duplicate layer mounts are refused, even after disposal; a new form
     instance can reopen. Failed mount/key registration restores the original
     children and removes the partial layer. An aborted owner fails before
     reparenting content.
   - Evidence: `window-lifetime.test.ts` and `desktop-layer.test.ts` cover
     caller/owner independence, hide/re-show, dialog ownership, aborted
     pre-show owners, async Unload, command-only/opted-in/saver routing,
     dynamic shortcuts, held-key prevent/replay/disposal, duplicate mounts
     and transactional mount failure. Real agent-browser comparisons against
     main `c70f6c003d6277a428792d79e8594f94c070fb52` match wallpaper/saver
     placement, Ctrl+S exactly once on the bare desktop, content-only keys
     with an activated window, text input exclusion, Main close with Detail
     still usable, layer reopen, form sheets and Unload prompts.
   - Review regressions: six ownership tests cover the admission / teardown
     corrections; three were demonstrated failing before the fix. Three new
     `run-desktop.test.ts` cases run the real host and generated bindings:
     wallpaper/saver handle
     retention, hide (observed false before show/raise), disposal/Unload,
     mounted Detail survival, and a fresh layer after forced disposal. They caught
     a missing explicit return in the multiline mounting block, then a
     default-copy flag that only changed on Wren close(); toolkit Unload
     now marks the copy closed before its handlers run.
   - Final four gates and generated-binding `--check` pass after review:
     14,577 tests passed, 135 platform skips, zero failures. An earlier run
     hit a transient ANGLE fixture cleanup failure; its isolated rerun and
     the complete final suite pass. The relay test needs local socket access.
   - At the R9 boundary, R12 remained open: `enter/leave` and `asSelf_`
     were retained to preserve synchronous UserControl raises. An owned-callback prototype using Fiber.try preserved
     results and catchability but rethrowing lost the original error trace.
     It is not in this change; do not use reportErrors to report caught errors.
     A generic VM context/trace solution must precede removing these paths.
   - Additional R12 browser regression: Main calls Detail.showDialog();
     Detail's button handler aborts at line 5. After the event block unwinds,
     the error sheet must parent Detail, above its modal surface, and output
     must contain one error at Detail's unit/line. Removing `asSelf_` put that
     sheet behind Detail on Main. Restoring it matches main. A breakpoint
     stops at `failButton_Click()`, unit `f_2`, line 5 on both revisions.
     R12 now covers this in `run-context.test.ts` before removing the scope.

## Final ownership audit — implemented, pending integration (2026-11-05)

The integration candidate is based on main `80a8b2408` and the reviewed
shutdown head `789055204`. R1–R20 are implemented in this candidate. R12 and
the shared-runner follow-ups below remain pending integration into main;
this status does not claim their PRs have merged or that integration CI passed.
R1–R11, R13–R20, the real sandbox Form migration (#2339), and isolated
Documents dependencies (#2344) are already on this main. R9 (#2340) and
R19 (#2343) retain their existing behavior and evidence.

| Pending reviewed phase | PR | Owning source |
| --- | --- | --- |
| Pure source preparation and diagnostic mapping | #2346 | `program-source.ts`, `program-units.ts` |
| R12 captured native callback ownership | #2347 | `bindings/`, VM bridge/backends, generated callbacks |
| Program, VM, Form and caller lifetime | #2349 | `program-session.ts` |
| Nested host-call resume gaps | #2354 | `bindings/dispatch.ts` |
| Shared execution/startup and invocation-specific reports/asks | #2355 | `program-session.ts`, `ask-ledger.ts`, binding settlement |
| Real generated document-copy drivers | #2360 | `testing/program-host.ts`, `form-driver.ts`, `document-host.ts` |
| Service-originated request admission and tracking | #2363 | `ProgramSession.ask`, ProgramSpec admission adapter |
| Automatic sandbox End and real close-box driving | #2365 | session activity, test-host idle policy and drivers |

The production run host retains three messages: form adoption,
`bindingPushed` and `bindingFailed`. Adoption gives the shared session its Form
identity. The binding messages are intentional IDE instrumentation: pulses
are emitted only when requested, and failures identify an isolated bound row
for the amber cord/design-preview diagnostic. They are not widget setters,
application services, or an alternate binding path.

`ProgramSession` exclusively owns the program VM, Program and adopted Form
lifetimes, captured caller context, request ledger, execution queue, report
collection, and bootstrap/start stages. It owns Program.end and service asks;
adapters cannot substitute caller ownership or another interpreter. Prepared
source retains user line/module attribution and has no environment imports.

The necessary adapters remain distinct. `runtime.ts` presents desktop windows,
formats diagnostics, admits requests behind startup, and drives IDE debugging,
Edit and Continue, and terminal I/O. Its busy guard also covers error-sheet
finalization, debugger evaluation and hot swaps; it delegates application
interpretation to the session. `testing/program-host.ts` supplies an isolated UI
environment, service fakes, recordings, modal/input drivers and fake-time
settlement. It observes actual adopted Forms, including generated document
copies, and invokes shared-session disposal when its explicit `endWhenClosed`
policy applies. Closed-driver identity and recorded results remain inspectable
without retaining a VM or subscriptions. `endWhenClosed: false` intentionally
permits lower-level windowless execution.

`testing/document-host.ts` injects isolated file, session and invite dependencies
into the real Documents Kind. It observes already-started claimed work so driver
settlement waits for adoption and drains newly started work; the Kind retains
execution, errors and document lifetimes. The Tests runner's script VM and the
restricted designer Canvas-preview VM execute different programs. Neither is a
duplicate application runtime. No further extraction is required merely to
reduce these adapters' line counts.

Regression coverage retained in the candidate:

- `run-documents.test.ts`: peer frames without file chrome; untouched draft
  removal; initial Load remaining clean; edited Cancel and Delete-to-Trash
  preserving identity and content.
- `form-load-vm.test.ts`: async Unload synchronized by an actual held host call
  on both threads. `run-lifecycle.test.ts` and `run-context.test.ts`: independent
  Form lifetimes, closing identity, nested dialog failure parent, original
  source trace, and IDE error-stop context.
- `program-source.test.ts`, `program-session.test.ts`, and
  `program-session-activity.test.ts`: source/phase parity, two-host isolation,
  one-host abort, late acquisition, queued execution, nested reports and asks,
  caught versus uncaught errors, and authoritative activity through startup.
- `document-driver.test.ts`: explicit preview/named startup, a document Form
  other than the first design, concurrent copies with identical control names,
  stale drivers after id reuse, startup aliases, nested placement, held file
  reads, errors/End, modal Load, quiescence and isolated draft/Trash semantics.
- `service-export.test.ts`: real service exports with success, delayed answer,
  missing answer, handler failure and End on both VM threads. Session admission
  tests cover held admission, rejection, End and late gate resolution.
- `program-end.test.ts`: cancellation, async Unload, hidden kept windows,
  successor Forms, queued work, refused post-close delivery, independent hosts,
  autonomous attached-terminal completion/error and observable disposal failure.
  `runner.test.ts` retains first-read terminal startup, fresh TestRun boot,
  deterministic startup cancellation, debugger and Edit-and-Continue coverage.

The source refresh's obsolete constructor-map comment removal is already
subsumed by session extraction. The R12 remote-root fixture's deterministic
clock correction is included, as is current main's held-clock watchdog fixture.
The R12 and resume-gap evidence below is retained. Generated bindings and the
pinned native artifact must be verified on the final integration tree; prior
phase gates remain phase evidence, not a substitute for the integration gate.

Inherited limitations remain explicit. `WrenchPlace_.watchSlot_` still applies
initial slot anchors one VM round after layout, and code-added children in a
flowing container remain anchored rather than flowed (the historical note
above). JavaScript has no implicit async Load context: calling a Form's own
load/show after the handler's first await joins its pending Load; awaiting that
call inside the handler creates a cycle. Call before awaiting or outside Load.
`gui/internal/load-context.ts` documents the contract and `gui/form.test.ts`
characterizes both methods deterministically. Earlier browser document typing
produced an empty body on both reference and candidate; this extraction does
not claim to fix it. Driver regressions still verify edited content in Trash.
These are inherited documented boundaries, not unfinished ownership work in
this extraction. Publication, integration validation and merge status remain
separate from implementation completion.

## R19 — generated design-preview Paint (2026-11-05)

`control-preview.ts` now interns its existing Canvas through `wrapCanvas` and
subscribes through generated `Canvas.onPaint`. The private
`wrench.previewFrame` handler, frame map and manual `Painter.fromMap_` are gone.
Only that subscription is allowed during trusted bootstrap; before user source
runs, all host members are refused. The generic `VMHosts.refuseMember` policy
is checked per call and composes with existing refusals. No new binding,
descriptor, app-aware shared code, or C change was needed.

Literal defaults/placement values, fresh data on each paint, updates during
startup, color changes, worker disposal, the watchdog and error overlay remain.
Generated block settlement handles uncaught event errors and failed posts;
errors now include their user-source location. Fifty-one focused tests pass, with
generic security checks on both backends and real worker preview coverage.
All four gates pass. Clock was compared against main in the browser, including
property repaint, color changes and errors; its existing clipping is recorded
rather than hidden. Exact sources, commands and limitations:
[design-preview evidence](../../wren-control-preview.md).


## R12 — native callback ownership (2026-11-05)

The merged generic fork API (#18, hardened by #19, pinned at
`c9c0560f5fb7538b2939a53525deb7a2c88f2f2c`) attaches opaque data to individual
closures and reads the nearest active association through the existing frame
and fiber chain. It neither wraps errors nor replaces fibers. The checked setter
rejects nonclosures structurally, including a user class named `Fn`; both pc
backends demonstrated the unsafe class-name check failing before the fix.
The fork's complete native suite passes 912 tests / 4,161 expectations.

Generated event invocations carry their callback id on a fresh invocation
closure. Synchronous owned callbacks capture only an id and resolve the live
function at invocation; release removes the function and its captured owner.
The generic binding dispatcher validates/adopts an explicit owner before the
wrapper can run. An unknown released context yields an aborted caller, never
an outer form's ownership. Host calls, buffered posts, binary calls, debugger
stops and pre-unwind error reports carry that native context on both threads.

The runtime and sandbox host derive form ownership from subscribed objects or
the explicit owned callback's object. Form lifetimes stay independent of their
calling form. Removed `wrench.enter`, `wrench.leave`, `asSelf_`, and the unused
`current-form` stack. UserControl lifecycle/custom raises use owned synchronous
callbacks and release them when their part goes; normal callbacks still use
the generated event subscription and settlement path. Binding pulse/failure
messages remain intentional IDE diagnostics, as explained above.

Final evidence:

- `owned-callback.test.ts` covers both threads, nested/reentrant callbacks,
  synchronous results, caught error identity versus one uncaught original
  trace, explicit release/owner abort, suspended release without stale fallback,
  early host blocks during an await, buffered positional/JSON posts and binary
  calls, invalid owners/ids and spoofed function classes. Worker debugger
  evaluation has an independent context and restores the original context after
  success/error; stop-on-error retains it after nested evaluation. Watchdog End
  preserves the failing owner and restores the next invocation.
- `run-context.test.ts` uses actual mounted Forms and transient windows.
  Detail's nested-dialog event error retains its own sheet and `f_2:5` trace.
  A custom event raised by Detail runs synchronously on subscribing Main:
  its dialog parents Main and its timer stops with Main while Detail survives.
  Caught errors produce no sheet/report; uncaught errors preserve `f_1:9` and
  Main as parent in both app and IDE modes. The IDE case failed before adding
  captured context to DebugPause; using the outer running block selected Detail.
- The sandbox host's main/worker regressions cover nested Load and cross-form
  custom-event timer ownership/lifetime. The latter failed before adaptation
  (timer owner f_2) and passes with the subscribing f_1 owner. The old mutable
  entered-form stack is gone from both hosts.

- Agent-browser comparison against fresh main
  `83d2340789d99143eca6f3eebe50b5975b9f581f` matches wallpaper and made-saver
  rendering, one desktop command per Ctrl+S, content-only key routing with
  Detail explicitly activated, text-field exclusion, and no saver key route.
  Both revisions stop in `Form2.failButton_Click()` at `f_2:5`; debugger
  evaluation works. Main's Unload prompt remains parented to visible Main;
  active Detail can cover that prompt on both revisions until Main is
  activated. After dismissal Main closes and Detail remains usable.
- The first full suite found four low-level Form Load fixture failures: raw
  `Callbacks_.add` ids bypassed adoption and therefore correctly received an
  aborted unknown caller. The fixture now passes its block through a generated
  Probe callback, retaining the deterministic onWait trigger and nested Load
  output/window assertions (25 focused tests pass). No generic ownership
  fallback or compatibility adoption API was added.

- Final lint, formatting, typecheck, generated-binding check and complete suite
  pass: **14,653 tests passed, 135 platform skips, zero failures** across all
  four shards (3,242 / 3,769 / 4,493 / 3,149). Retired enter/leave fixture stubs
  are removed; their 15 focused tests also pass. R9's separate CI run hit two
  runner-test failures at that checkpoint. The later diagnostic/cancellation
  fixture correction landed with #2340; its original named-open failure was not
  reproduced and is not attributed to the cancellation race.

R12 was replayed as only its six implementation/adapter/fixture/evidence commits
onto merged main `9f539f32b`. Current document isolation, generated Form
construction, R19 refusal policy, and R9 startup-cancellation corrections remain.
The native WASM bytes are unchanged from the reviewed reproducible artifact.
Fresh browser comparison against that main preserves the nested Detail error
sheet and `f_2` line 5. The replay also stops at that original breakpoint,
retains the frame after failed nested evaluation, and evaluates the correct
Form2 receiver at the subsequent error stop.

The first replay gate stopped on an unchanged remote-window fixture: its initial
hold assertion read the real clock after acquiring a 12 ms hold. An isolated
clock advance reproduced the failure; the original inter-read delay was not
captured. That fixture now freezes the acquisition/read instant and explicitly
checks the unchanged deadline, restoring the clock and disposing the harness in
`finally`. Its complete 42-test suite passes. The required four gates are rerun
after this fixture correction rather than treating the failed run as green.

### Nested host-call resume gaps (2026-11-05 follow-up)

The shared-runner audit exposed a generic dispatcher bug independent of R12:
completing a nested early-answered host call erased the enclosing call's resume
gap. A callback fired between that completion and the outer `RESUME` was queued
behind the still-suspended interpret. The dispatcher now retains enclosing gaps
and removes only the resumed ticket. Interpret end clears all dead gaps before
requeueing their undelivered callbacks in original fire order.

Six regressions in `bindings/parked-callback.test.ts` fail before and pass after:
nested success/rejection, outer answer first, stale-ticket rejection, ended
interpret cleanup/order, and real callback delivery on both VM threads. The
shared-session execution tests also pass the actual same-handler request
sequence both before and after the preceding handler finishes, including delayed
answers. Invocation run-token accounting is integrated by #2355, separately
from the stable native callback ownership id.

Real browser comparison through repository `agent-browser`, against fresh main
`9f539f32b`, reproduced the blocked callback on both threads. With the patch,
both deliver it before the enclosing wait ends; the nested error is still
reported once. The separate original worker-only timeout was reproduced with a
standalone Worker on Bun 1.4.2 (`744846f84`): pending `.rejects.toThrow` stalls
message delivery. Awaiting the rejection before synchronous assertions makes the
original unsynchronized sequence pass five consecutive times on both threads.
No production transport workaround was added for that test-runner issue.
