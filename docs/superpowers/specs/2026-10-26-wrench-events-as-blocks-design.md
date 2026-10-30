# Wrench form events as ordinary event blocks

**Status:** done (#1977). **Goal:** the Wren runtime (`sdk/wren/runtime/runtime.ts`)
stops running its own event system. A Wrench form's handlers become what a
Scribe script or a droplet already uses: `on<Event>` blocks on generated
widget handles, delivered by the bindings layer (`sdk/wren/bindings/dispatch.ts`).
What only Wrench needs today either moves into the bindings, where every
Wren program gets it, or is deleted.

This follows #1963 and #1976, which removed the run window's VB6 focus,
label, Default/Cancel and application-modal rules. The event chain is what
is left.

## How a form event runs today

1. A control's widget reports an input through the run view (`run-view.ts`
   `route()`), or the runtime subscribes to the control's event through its
   generated adapter (`wireControl`).
2. `fire(f, from, event, data)` looks up the handler the project file wires to
   that event (`routeOf`: `spec.handlers[event]` → a method name on the form).
   With no handler, nothing reaches the VM.
3. `send()` either hands the event to a waiting dialog's loop
   (`deliverModal`), or queues it on the runtime's promise chain
   (`enqueue`), coalescing MouseMove, Paint, Resize and DragOver "over".
4. When its turn comes, the step sets `current` (the form the event belongs
   to) and `runningHandler` (for error messages). Then it interprets a
   one-line glue source (`eventSource` → `WrenchHost_.run_(form, method,
   arity, data)`), which `raise_`s the method by name and then runs the
   blocks code gave with `b.onClick {|e| … }`.
5. After the step: a runtime error gets the Run-time error sheet "in
   Form1.button1Click"; `afterStep` unwinds dialog loops and ends the program
   when no form is loaded; `cb.settled` refreshes Watches.

Blocks are routed the same way. Wrench overrides the bindings' `callbacks`
hook (`deliverBlock`), so a timer tick or a bus message also goes through
the chain or a dialog's loop instead of `Callbacks_.fire`.

## What the chain does, and where each job goes

| The chain's job | Where it goes |
|---|---|
| **Wiring:** an event runs the method the Properties ▸ Events row names (`routeOf`, `WrenchHost_.run_`, `raise_`). | **Ordinary subscriptions.** When a form loads, the prelude subscribes each wired event as a block that calls the method: `button1.onClick {|e| this.button1Click(e) }`. The method runs through the class, so Edit and Continue's hot-swapped body is what runs. Code's own `onClick` blocks follow in subscription order, which is the order today. |
| **One event at a time:** a handler never re-enters, and later events wait. | **Already the bindings'.** The worker VM runs one interpret at a time. A block fired while a host call runs is held for that call (`heldOf`). A block fired while the VM is parked in a host call answers it early (`dueOf`, `Callbacks_.resume_`). |
| **Coalescing:** MouseMove, Paint, Resize and DragOver "over" merge while queued, and a timer tick waits once. | **The bindings, for every program.** An event descriptor declares `coalesce`, and `fireCallback` keeps one queued call per block. Scribe scripts and droplets get the same protection against a flood of mouse moves. |
| **`showDialog()`:** a modal loop inside the calling handler (`modals`, `modalWait`, `deliverModal`, `wrench.modalWait`). | **Deleted.** `showDialog()` shows the form as a sheet or screen modal (#1976) and parks on one promise that settles when the form unloads (`bindings.park` with no `onWait` routing). The dialog's events are ordinary blocks, so the bindings answer the parked call early with them. That is how a script's widgets already behave while `dialog.result()` waits. |
| **Held keys:** a KeyDown with a handler is consumed now, and its default applied after the handler returns unless it called `e.preventDefault()` (`holdKey`, `afterEvents`, `hostSteps`, `wrench.hostStep`, `releaseHeldKeys`). | **The bindings, for every program.** A worker VM can never answer a key event synchronously, and that is as true for a Scribe script's `onKeyStroke` as for a form. The key event's descriptor marks a replayable default. The bindings hold the native default while a block for it is due, read the sample's `@wren-local` `preventDefaultCalled_`, and replay through the widget's own key default or `Window.pressAccessKey` / `pressWindowAction`. The run view's per-control `keyDefault` / `applyKey` table becomes the widget's. |
| **Who is running:** `current` names the form for `caller()` (a dialog's parent window, a timer's lifetime) and `blockOwners` for timer ticks. | **The bindings.** A block records the caller that was current when it crossed to the host (`adopt` does this today), and `fireCallback` sets that caller for the duration of the block. `caller()` then needs no runtime state. |
| **Error attribution:** "Runtime error in Form1.button1Click" and the End / Continue / Show Code sheet. | **Split.** The bindings report a block's runtime error with the event it was running for (`Button.Click on button1`). Choosing the sheet and its buttons stays the runtime's, behind one `onBlockError` hook. Scribe gets the same attribution. |
| **Program end:** no form loaded and no window kept open (`afterStep`). | **The window presenter's lifetime.** `windowsKeptOpen` / `onKeptWindowClosed` already decide this for a program that builds windows in code. A form's window joins the run's lifetime like any other. |
| **Watches refresh** (`cb.settled`). | **A bindings "idle" event:** the VM finished a block and nothing is due. |
| **Debugger:** each event's interpret runs with `debug: true`; the first one after Step Into arms the step. | **The VM's, per interpret.** `interpretLibrary` takes the same debug options, so the bindings' block interprets are debugged when the run is. The glue stays library code, which the debugger never stops in. |
| **Edit and Continue** waits for the running handler (`applyCode` enqueues). | **A VM request.** A hot swap runs between interprets: the VM worker already serializes them. Break mode keeps today's path (swap on the stopped thread). One case needs a decision: an edit while a handler is parked in a dialog. Today it waits until the dialog's handler returns. With blocks it could swap at the next block boundary instead. |
| **Watchdog** ("Not Responding"). | **Unchanged.** It is a `createVM` option and already works at the VM level. |

## What is left in `runtime.ts`

The headless test host loses its copy of the same machinery too (see
Risks).

Snapshotting the project, starting the VM, building forms' controls and
windows (`run-view.ts`), menus, documents and trays, the debugger UI and
Edit and Continue planning (`edit-continue.ts`), and the error sheet. No
queue, no modal loop, no key holding, no per-event routing table. A rough
estimate from the current file is several hundred lines removed from
`runtime.ts` (`fire`, `send`, `enqueue`, the modal loop, `deliverBlock`,
`afterEvents`/`hostSteps`, `onWindowKey`'s hold logic, `raiseKey`), plus
the prelude's `WrenchHost_.run_` / `dispatch_` / `block_` glue. That is
before the bindings gain the pieces above.

## Order of work

Each step ships alone, keeps every sample's own tests green, and is
verified on both renderers.

1. **Coalescing in the bindings.** Declare `coalesce` on MouseMove, Paint,
   Resize and DragOver. Wrench's `COALESCE` set and coalescing map go away.
   *Done:* `@wren-coalesce` on `onMouseMove`, `onResize per=id`,
   `onDragOver state=over` and `onOwnScroll`; Paint never reached `fire`
   (a Canvas paints in the program's thread), so it needed no rule.
   `fireCallback` merges in a parked call's lists and holds a backlog
   behind a queued interpret. Wrench's `COALESCE` set is gone (its keys come
   from the descriptors), but its coalescing map stays until step 4, since
   wired handlers do not ride `fireCallback` yet. A timer's tick still
   "waits once" through Wrench's `deliverBlock`; that moves with step 6.
2. **Caller tracking in the bindings.** A block's caller is recorded at
   adopt and restored at fire. Delete `current`/`blockOwners` routing from
   `caller()`.
   *Done:* `Callbacks_.fire` posts `__wren.block` as a block starts and
   ends; the bindings record `BindContext.caller` at adopt (getters kept,
   read when the block's calls run) and answer the innermost running
   block's host calls with it. A block whose recorded signal aborted is not
   fired. Each queued interpret clears the stack as it starts (a block that
   aborts never posts its end; Wren has no `finally`). A debugger interpret
   while stopped leaves the paused block's caller intact. Wrench synchronizes
   the page's current form when Wren enters or leaves a form, so blocks adopted
   during nested Form Load keep that form's caller. Wrench's caller binds its
   window to the form; `blockOwners` stays for "Form1's timer" in error messages
   and for a tick queued before its form unloaded, until step 6.
3. **Held keys in the bindings**, for every program. This is the hardest
   step. It needs the widget-level key-default contract (`keyDefault` /
   `applyKey` today) moved into the toolkit, then deletes `holdKey`,
   `afterEvents`, `hostSteps` and `wrench.hostStep`.
   *Done:* The toolkit owns replayable defaults and per-root FIFO holds, and generated Wren event bindings answer through `__wren.answer`. Wrench’s wired handlers use the same token path until step 4 replaces their routing. Key prevention counts until the block first waits or the one-second ceiling.
4. **Wired handlers become subscriptions.** The prelude subscribes at form
   Load. `fire` and `routeOf` go, and the run view's input routes report
   only what the toolkit does not already raise as events.
5. **`showDialog()` parks on unload.** The modal loop and `deliverModal` go.
   `wrench.modalWait` becomes a plain `park`.
6. **Drop the `callbacks` override.** Blocks take the bindings' path, and
   the chain and `enqueue` are deleted. Error attribution, idle and program
   end move to the hooks in the table above.

## Risks and open questions

- **Ordering across forms.** Today one chain orders every form's events. The
  bindings order blocks per VM, and a run is one VM, so the order stays the
  same. Confirm with the samples that fire events on two forms at once
  (Address Book's card over its book).
- **Re-entrancy while a handler is parked in a host call other than a
  dialog** (`Time.sleep`, an HTTP request). Today the chain blocks every
  later event until the handler returns. With blocks, they run early inside
  the parked call, as they already do in Scribe. This is the TypeScript
  model (an `await` lets other events run), and it is a behaviour change for
  Wrench programs. It needs a sample-by-sample check, and probably a
  sentence in Wrench's Help.
- **Held keys for native peers** (DOM text fields): the default is the
  browser's. The replay path exists (`applyKey`), but it must move with the
  contract, not be rewritten.
- **Edit and Continue while a dialog waits** (above).
- **Tests.** The headless test host (`testing/program-host.ts`, which
  `TestRun` and Run Tests use) has its own copy of the routing, the event
  sources and the dialog loop (`wrench.modalWait`), kept in step with
  `runtime.ts` by hand. Steps 4 to 6 delete both copies, because both
  then fire ordinary blocks through the same bindings. That is a second
  reason to do this, and also the largest piece of work in it.

## Not in scope

Design-time behaviour (the designer, Properties, the Toolbox), made-app
packaging, and the Wren VM fork. Nothing here needs a VM change.

### Step 4 done

Properties ▸ Events wiring now subscribes ordinary toolkit blocks when a form
loads. Form surfaces and key delivery are toolkit primitives, UserControl
raises stay synchronous in the VM, and Wrench's `fire`/`routeOf` event router
is gone. MouseDown prevention no longer suppresses Click (D1), UserControl
raises are synchronous (D2), container events bubble from descendants (D3),
and Command Run remains refused behind another form's dialog (D4). The Wrench
queue and the behavior of events and edits during waits remain for steps 5–6.

### Steps 5–6 done

`showDialog()` now parks one host call until its form unloads. The bindings
deliver the dialog's events as ordinary blocks inside that wait, and their
generic `blockCaller`, `onEventError`, and `onBlockSettled` hooks replace
Wrench's callback override. A small current-form helper tracks the form whose
raw runtime calls are running. Window close and tray history actions fire
through a dispatcher block. The bindings' idle signal refreshes Watches and
ends a run once no form or code-built window keeps it open. Debug options now
apply to block interprets, and Edit and Continue applies at the next block
idle point after a wait. A worker test showed that pausing the debugger at a
parked call reaches the next handler after it has already entered, so the
planned next-block swap could not be promised without a VM change. The runtime
and test host no longer keep an event
queue or a nested modal loop.

While a handler waits, later events run inside its turn. A KeyDown default
runs when its handler first waits. The window system keeps a sheet's parent
title inactive, so Wrench no longer refuses commands from other uncovered
forms. An error in a nested block is reported for that block while the waiting
handler carries on, and one error sheet at a time is shown while later errors
still reach Output.

### #2175: errors in events delivered during waits

The first fix (#2188) kept the event queue alive after a failed early block;
otherwise later events stopped reaching the program. The VM in the
`codebutler/wren` fork now lets the host mark a fiber with
`wrenSetFiberReportsErrors`. Each early event runs in its own marked fiber, so
its uncaught error reaches the error hook and stack trace without unwinding the
handler waiting for a host call. The host reports that settlement with
`onBlockSettled({ early: true })`. **End** still aborts the whole interpret,
including the waiting handler.
