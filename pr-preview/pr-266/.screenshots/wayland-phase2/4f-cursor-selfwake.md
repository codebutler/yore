# Wayland 4f — guest wl-eyes tracks the real cursor (idle self-wake)

**Shows:** The guest wl-eyes pupils tracking a real DOM pointer event. Left = pointer at top-left (pupils up-left); right = pointer at bottom-right (pupils down-right). Captured with NO shell pumping between the pointer move and the screenshot — so only the host-injected virtio IRQ could have woken the fully-idle guest. This is the definitive proof of the idle self-wake fix.
**Area:** vendor/linux-wasm/ (runtime kernel-host/kernel-worker + vmlinux.wasm); nix-wasm kernel patch 0014 + runtime
**Used in:** PR #240 · commit (see git log on wayland-phase2)
**Captured:** 2026-06-19

<table>
<tr><th>pointer top-left → pupils up-left</th><th>pointer bottom-right → pupils down-right</th></tr>
<tr>
<td><img src="./4f-cursor-selfwake-pos1.png" alt="wl-eyes pupils pointing up-left"></td>
<td><img src="./4f-cursor-selfwake-pos2.png" alt="wl-eyes pupils pointing down-right"></td>
</tr>
</table>

## Background

Before this fix, the eyes did not track the cursor. When the guest is fully idle
(waylandproxyd + wl-eyes both blocked in `poll()`), the CPU Worker is parked
inside `arch_cpu_idle()`'s `memory.atomic.wait64` on `raised_irqs[0]`, not its JS
event loop — so the old `wayland_in` `postMessage` IN-delivery never ran. The fix
injects unsolicited events from the **main thread** (a host-side `WlDevice` over
the shared queue SAB) and wakes the parked CPU by replicating `raise_interrupt()`
directly on shared memory (`Atomics.or` the irq bit + `Atomics.notify` on
`raised_irqs[0]`, whose address kernel patch 0014's `wasm_raised_irqs_ptr()`
export hands the host post-boot).

weston-flowers (`4f-weston-flowers.png`) renders via the same host path and
receives its frame-callback events host-side; continuous self-animation is a
separate follow-up (a self-sustaining frame-callback cycle vs. this one-shot
event).
