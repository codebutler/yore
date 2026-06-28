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
> frame: the genie overlay shows (`stage=block`) while the Run dialog is still
> sliding (its `left` interpolating from 16→132) and the live sheet is hidden,
> then the sheet is revealed at its final rect — i.e. the warp runs concurrently
> with the parent's move and expands from the parent's footprint.

![File picker genie-expanding out of the Run dialog](./sheet-genie.png)
