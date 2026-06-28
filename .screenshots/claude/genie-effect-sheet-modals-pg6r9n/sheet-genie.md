# Genie sheet — attached modal settled state

**Shows:** A `confirmDialog` opened as a sheet attached to the Calc window's
titlebar (borderless panel, dimmed parent body, Save / Don't Save buttons). This
is the *settled* frame after the genie unfurl completes.
**Area:** js/window-manager/dialog-host.js (sheet open/dismiss animation)
**Used in:** PR (genie sheet modals) · commit pending
**Captured:** 2026-06-28

> Note: the unfurl itself is a WebGL overlay (`canvas.cb-genie-stage`) that does
> not composite into headless SwiftShader screenshots, so a static capture can
> only show the start/end state. The warp was verified instead by polling the
> live DOM each frame — the overlay shows (`stage=block`) for ~650ms with the
> live sheet hidden, then the sheet is revealed at its final position — the same
> lifecycle as the proven minimize/restore genie.

![Genie sheet attached to the Calc window](./sheet-genie.png)
