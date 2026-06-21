# Phase 4e — cursor tracking (env fix validated; tracking blocked on guest scheduler)

**Shows:** Guest `wl-eyes` rendered in a pc cb-window after a bare `wl-eyes` typed
at the interactive Terminal (env from `/etc/profile`, no typed `export`). The
pupils are centered: moving the REAL cursor over the window does NOT yet move
them (root cause below). The `-pos1`/`-pos2` images are byte-identical canvas
captures at two different cursor positions — visual proof of no tracking.
**Area:** js/linux/wayland-compositor.js, js/linux/kernel-service.js, vendor/linux-wasm/runtime/
**Used in:** PR (wayland-phase2) · commit <sha8>
**Captured:** 2026-06-19

![wl-eyes rendered, pupils centered](./4e-cursor-tracking.png)

## Env fix: PASS

- No `export WAYLAND_DISPLAY`/`export XDG_RUNTIME_DIR` echoes in the interactive
  Terminal on boot.
- `echo $WAYLAND_DISPLAY $XDG_RUNTIME_DIR` at the guest shell prints
  `wayland-0 /tmp` — set silently from the baked `/etc/profile` (sourced by the
  `login -f root` login shell).
- A bare `wl-eyes` (no env exports) renders end-to-end.

## Cursor tracking: NOT working — root cause is a deep guest-scheduler limitation

The chain was instrumented end-to-end (one boot, REAL DOM pointer events, no
shell pumping):

1. DOM `pointermove` on the surface canvas fires — OK (surface coords sane).
2. Greenfield `pointerMotion`/`forwardLocalMotion` runs, sets pointer focus, and
   emits `wl_pointer.enter` (24B) + `wl_pointer.motion` (20B) on the guest
   client connection — OK (`onFlush` fires for every move).
3. The compositor routes those unsolicited bytes to the async IN-vring sink
   `pushIn` (boot handle) → `os.wayland_push_in` → `cpus[0].worker.postMessage({wayland_in})`
   — OK (`[wayland] pushIn client=1 …` logged for every move).
4. **BREAK:** the worker's `wayland_in` handler NEVER runs (`[virtio-wl] wayland_in RX`
   never logs), so `injectIn` → IN-vring + `raise_interrupt` never fires and the
   guest is never woken. The pupils stay centered.

Why: this runtime schedules guest tasks with **synchronous wasm + `Atomics.wait`**.
When the whole guest is idle (waylandproxyd and wl-eyes both blocked in `poll()`),
the running worker is parked in `Atomics.wait` (idle task / serialize lock) — it is
**NOT in its JS event loop**, so a queued `wayland_in` postMessage is never dequeued.
The kernel-worker source even acknowledges this ("can't service an async
`wayland_in` postMessage" while blocked). The earlier "idle here" assumption in
that comment was wrong: there is no JS-idle state while the guest is parked.

The synchronous handshake worked because guest SENDs drive `injectIn` inline
(OUT-notify → `_serviceOut`); the 3a "tracking" validation used the programmatic
`__comp.pointerMove` interleaved with `sh("true")` shell commands — that incidental
guest CPU activity drained the postMessage queue and masked this bug. With NO
shell activity (the honest real-cursor path), it does not self-wake.

## The fix landed here (correct, but not sufficient alone)

- `vendor/linux-wasm/runtime/boot.js` (+ nix-wasm source): expose `pushIn(clientId, bytes)`
  on the boot handle (the dangling `os.wayland_push_in` was never surfaced).
- `js/linux/kernel-service.js`: install the sink via `compositor.setPushIn`, and
  bracket each guest SEND with `beginGuestSend`/`endGuestSend`.
- `js/linux/wayland-compositor.js`: route `onFlush` bytes to `replyTo` while inside
  a SEND (feedDepth>0) and to `pushIn` otherwise.

This is the correct architecture for server-initiated events and works for ANY app
(no nudge). It is gated on the guest-side fix below.

## Remaining work (guest-side, out of this worktree's scope)

`arch_cpu_idle` (wasm-linux fork, rebuilt via nix-wasm → vmlinux.wasm) must yield
the worker's JS thread periodically while idle (bounded `Atomics.wait` → return to
the event loop so `onmessage`/`wayland_in` is serviced → re-enter), OR the IN-vring
inject + IRQ must be deliverable from the main thread without the worker's event
loop. Both require kernel/scheduler changes + a vmlinux rebuild.
