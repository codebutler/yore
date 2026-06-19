# weston-flowers — Phase 4b render attempt (blocked on seat/keymap fd bridge)

**Shows:** The pc desktop after launching the real upstream `weston-flowers`
guest client. It boots, connects through `waylandproxyd`, completes the
`wl_display`/`wl_registry` handshake, and allocates its first `wl_shm` buffer —
then crashes the compositor with a BSOD: `TypeError: Cannot read properties of
undefined (reading 'mkstempMmap')` in Greenfield's `_Keyboard.sendKeymap`
(`greenfield.mjs:19090`) via `feedFromGuest` (`wayland-compositor.js:419`).

The flower itself never renders. Root cause is a host-bridge gap, NOT cairo or
the weston build: binding `wl_seat` → `wl_keyboard` makes Greenfield pass the
xkb keymap to the client over an fd via `client.userData.inputOutput.mkstempMmap`,
but pc's compositor creates guest clients without a `userData`/`inputOutput`, so
the call is undefined. `wl-eyes` is pointer-only and never bound a keyboard, so
this server→client fd path was never exercised before (it's explicitly post-2c
per the `guestClientFor` `onFlush` comment). Cairo (4b M1) and the weston-flowers
wasm32 build (4b M2) both succeed; the blocker is the next Phase increment.

**Area:** js/apps/weston-flowers/, js/linux/wayland-compositor.js, vendor/linux-wasm/
**Used in:** Phase 4b · commit 4aa348a8
**Captured:** 2026-06-19

![weston-flowers BSOD on wl_keyboard keymap fd](./4b-weston-flowers.png)
