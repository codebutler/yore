# wl-anim — self-sustaining Wayland animation via host self-wake

**Shows:** A minimal self-animating guest Wayland client (`wl-anim`, pure
wl_shm + xdg-shell + a frame-callback loop) running in a pc cb-window. The
orange box slides left↔right driven ONLY by the compositor's frame-callback
`done` events reaching the otherwise-idle, CPU-parked guest over the host
self-wake path (raised_irqs IRQ + async IN-vring delivery). During an 8-second
window of ZERO shell activity the frame counter advanced 1180 (≈59 frames,
~7.4 fps) — proving a real steady-state render loop, with double-buffering and
`wl_buffer.release` working under continuous load. This is the capability GTK
and every animating toolkit need; weston-flowers (static — `flower.c` draws one
random flower and idles) could never demonstrate it.

**Area:** nix-wasm `userspace/wl-anim.{c,nix}` (new client) + `waylandproxyd.c`
(WL_WIRE_TRACE decoder); pc `vendor/linux-wasm/initramfs.cpio.gz`,
`scripts/wl-anim-drive.mjs`
**Used in:** PR #240 · branch wayland-phase2
**Captured:** 2026-06-19

Two frames captured ~1.4s apart during the idle (no-pump) window — the box has
moved, with no shell activity between shots:

<table>
<tr><td><strong>Position A</strong></td><td><strong>Position B (~1.4s later, idle)</strong></td></tr>
<tr>
<td><img src="./4f-wl-anim-pos-a.png" alt="wl-anim box position A"></td>
<td><img src="./4f-wl-anim-pos-b.png" alt="wl-anim box position B, moved"></td>
</tr>
</table>

![wl-anim animating in a pc window](./4f-wl-anim.png)
