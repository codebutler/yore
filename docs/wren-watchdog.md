# Wren watchdog (Wrench W3)

A worker VM that computes for a whole budget without giving control back to
the page is reported as **not responding**. The script keeps running; the
consumer shows **Not Responding: End / Wait**, the way Windows does. End aborts
the running interpret with a runtime error and leaves the VM usable. Wait gives
it another budget.

## What counts as "not responding"

The budget (default 5 s) covers one **stretch of compute**: from the moment the
VM starts or resumes computing until it next gives control back. It gives
control back by:

- finishing the interpret;
- calling a host method (the worker is parked until the reply);
- stopping in the debugger.

Each of these ends the stretch, and the next one gets a fresh budget. So a
script parked in `Dialog.prompt`, an animation loop that sleeps every frame,
and a program stopped at a breakpoint are never flagged. `while (true) {}` is
flagged, and so is a loop that only calls `System.print`: output is
fire-and-forget, so it doesn't give control back. This is Windows' rule: a
program is hung when it hasn't returned to its message loop, not when it has
been running for a long time.

The clock is on the page (`sdk/wren/watchdog.ts`), because a worker can't run
a timer while it computes. Every interpret on the VM is timed: editor Runs,
REPL lines, and Bus dispatch.

## How End reaches a spinning worker

A looping worker never reads its messages, and its wasm memory isn't shared,
so the page can't reach into the VM. End goes through the shared control
block (`debug-protocol.ts`, word `ABORT`). The VM polls it from the fork's
**interrupt hook**:

```c
typedef void (*WrenInterruptFn)(WrenVM* vm);
void wrenSetInterruptHook(WrenVM* vm, WrenInterruptFn hook, int interval);
```

The hook runs every `interval` loop back-jumps and calls (counted together),
in both interpreter loops. Those two points are enough, because a program
can't run for long without jumping back or calling. The check runs before the
jump or call, so an abort names the line of the loop or call
(codebutler/wren#2, #4). pc installs the hook at interval 4096 on VMs that
have a watchdog (`wren_host.c` `wren_watchdog_enable`). It calls one JS
function, which does an `Atomics.load`.

On `ABORT` the hook aborts the running fiber with `WATCHDOG_MESSAGE` ("Ended:
the script was not responding.") and switches to checking at every loop
iteration and call until the interpret ends. A fiber that catches the abort
(`Fiber.try`) is then aborted again at its next iteration, and so on out to
the root. The worker clears `ABORT` when the next interpret starts. The VM,
its variables and its classes all survive.

## Why not the line hook

W2 suggested arming the debugger's line hook for every run. That was measured
first, along with the alternative. The benchmark is `node
scripts/bench-wren-hook.mjs <W2 wren.mjs>` (node 26 / V8, fastest of 9, three
runs; baseline = W2's VM built with the same emcc):

| program | W2 VM | this VM, no hook | + interrupt hook | line hook on |
|---|---:|---:|---:|---:|
| fib(25) | 13.5–14.0 ms | −1.0 to +3.0% | −1.1 to +2.7% | +80 to +86% |
| 2M `for` loop | 120–123 ms | −1.6 to −0.1% | −1.3 to −0.1% | +62 to +65% |
| 3M `while` loop | 121–123 ms | +1.2 to +2.5% | +1.1 to +2.5% | +80% |
| 600K method calls | 31–32 ms | +3.1 to +3.5% | +2.6 to +3.3% | +103 to +107% |
| strings | 55–57 ms | −0.9 to +0.6% | −1.3 to −0.3% | +1.0 to +1.3% |

Natively (the fork's `test/benchmark`, fastest of 7) the interrupt counter
costs −2% to +4.4%. Run-to-run noise on this host is 2–3%.

A "grace period" design (install the line hook only after a few seconds) was
also considered. It can't work without a change to the fork. An unhooked loop
only notices a hook change after a foreign call, and `while (true) {}` makes
none. Once the fork has the interrupt hook, the line hook isn't needed for
End. The interrupt hook may still install the line hook; the fork's tests
cover that.

## API

```ts
import { createVM, WATCHDOG_MESSAGE } from "sdk/wren/index.ts";

const vm = await createVM({
  thread: "worker",           // required, as for `debug`
  watchdog: {
    budgetMs: 5000,           // optional
    onNotResponding(control) { /* show End / Wait; control.end() / control.wait() */ },
    onResponding() { /* the script yielded or finished: dismiss the prompt */ },
  },
});
vm.watchdog?.notResponding(); // also end() / wait()
```

- `end()` and `wait()` only act while the VM is not responding. A click that
  arrives after the script recovered does nothing.
- An ended interpret resolves `2` (runtime error). `onError` receives
  `WATCHDOG_MESSAGE` and a stack frame at the loop or call.
- `onResponding` fires once each time a not-responding spell ends: the script
  yielded or finished on its own, or finished after End.
- `sdk/wren/not-responding.ts` `notRespondingSheet({ parent, title, name })`
  returns ready-made `watchdog` options. They open one confirm sheet per VM
  on `parent` (End / Wait) and close it themselves when the script recovers
  or the VM is disposed.
  `dialog.ts`'s dialogs gained `dismiss()` for this.
- Main-thread VMs refuse a watchdog, the same way they refuse `debug`.
- `timers` (optional) is the clock the budget runs on, the global timers by
  default. A test passes its own so a budget runs out when the test says, not
  when a loaded runner is slow (`hot-swap.test.ts`'s watchdog test).

## Tracing

`localStorage["yore.wren.watchdogDebug"]="1"` (`sdk/wren/watchdog-debug.ts`)
logs every clock transition with a `[wren-watchdog]` prefix and a wall-clock
time: a timed interpret sent and settled, a host call parked and unparked,
the budget armed, stopped and fired (with how long it actually took to fire).
A worker VM then stamps each result with when it started and finished, and the
client logs `worker ran N ms, started N ms after send, read N ms after it
finished`, which separates a slow script from a worker that had not been
scheduled yet and from a page that had not read the result. Under `bun test`,
`YORE_WREN_WATCHDOG_DEBUG=1 bun test sdk/wren/hot-swap.test.ts` turns it on.

On a 1-CPU container running the suite's four workers, a trivial interpret
logged `worker ran 0.8 ms, started 86.6 ms after send`, and a 150 ms budget
fired after 199.8 ms. A budget measures wall time: on a starved machine a
script that does nothing can outlast it. Tests that need an exact outcome
use `timers`.

## Consumers

- **Scribe:** the sheet opens on the Scribe window. While it's up the status
  bar reads "Not responding"; after End it reads "Ended (not responding)",
  and the output shows the message and the line.
- **Droplets** now run on a worker VM. On main, `while (true) {}` froze the
  desktop. The sheet opens on the droplet's console window. `onIdle` never
  queues a second call behind a slow one. Quitting a hung droplet disposes
  its worker, and if it hangs during `Main.onQuit()` the watchdog disposes it
  then.
- **Slide:** each Play or Present has a VM of its own, and the sheet opens on that
  stack's window (centered while the stack fills the screen). End stops the script
  and drops the clicks that waited behind it; the stack's `G` stays. A script that
  still loops when its stack stops playing is ended without a question.
- **Buzz:** each script has a VM of its own. There is no sheet: the Console names
  the script on a bar with End (opening on it the first time), and the others go
  on. A line being sent does not wait for a script that does not respond. Events
  do not stop coming, so the host lets a hundred wait (`hosts.waitingBlocks`) and
  drops the rest, and a repeating timer skips a tick while its last one waits.
- **Pages of a web site** (`sdk/wren/page-vm.ts`) have the watchdog only so that
  `dispose()` ends a loop. Nobody is there to ask: a page has three seconds.

## Gaps

- **End needs the script to reach a check.** A script parked in a host call
  that never returns is not computing, so it is never reported. A single
  native call that runs long (a giant `List.sort`, a huge string join) is
  ended only when it returns.
- If the script's window is minimized, hidden or on another desktop, the
  prompt falls back to a centered screen modal. Its backdrop blocks the
  desktop until it is answered. The 61 fps measurement was taken with a
  sheet.
- The sheet's Enter key answers End (the confirm dialog's primary button).
  Windows defaults to Wait.
- In Scribe, the line where End stopped the script is marked in the gutter,
  like any runtime error.
- After End, the events that waited for a Buzz script are run. If their handler is
  what loops, it is asked about again for each; unticking the script stops it.
