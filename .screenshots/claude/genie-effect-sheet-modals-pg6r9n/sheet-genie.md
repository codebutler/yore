# Genie sheet — file picker expanding out of the Run dialog

**Shows:** Start ▸ Run ▸ Browse… — the file-picker sheet (600px) attached to the
Run dialog (360px), which slid to make room. The genie warps the sheet open out
of the Run dialog's box (narrow end = Run dialog, wide end = open picker),
playing *concurrently* with the Run dialog's slide. This is the settled end
frame.
**Area:** js/window-manager/dialog-host.js (sheet open/dismiss genie)
**Used in:** PR #378 · commit pending
**Captured:** 2026-06-28

> Note: the warp is a WebGL overlay (`canvas.cb-genie-stage`) that does not
> composite into headless SwiftShader screenshots, so a static capture only
> shows the end state. The effect was verified by polling the live DOM each
> frame: the genie overlay is up (`stage=block`) WHILE the Run dialog is still
> sliding (its `left` still changing) — the warp's origin tracks the dialog as
> it moves — and the slide + genie are driven by one shared duration so they run
> for exactly the same time and finish together.

![File picker genie-expanding out of the Run dialog](./sheet-genie.png)
