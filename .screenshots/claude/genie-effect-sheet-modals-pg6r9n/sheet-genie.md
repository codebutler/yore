# Genie sheet — file picker pouring out of the Run dialog (mid-warp)

**Shows:** Start ▸ Run ▸ Browse… mid-animation: the file-picker sheet is a genie
funnel — pinched narrow at the top (at the Run dialog) and fanning out downward
into the full picker, pouring *up into* its parent. Same tapering-funnel
character as the window-minimize genie, mirrored vertically (the parent sits
above the sheet, where minimize's dock target sits below).
**Area:** js/window-effects/genie.js (neck direction) · js/window-manager/dialog-host.js
**Used in:** PR #378 · commit pending
**Captured:** 2026-06-28

> Captured headed under xvfb (the WebGL genie overlay doesn't composite into the
> default headless build). The genie runs concurrently with the parent's slide,
> its origin tracks the dialog, and both run for the same duration.

![File picker genie-funneling out of the Run dialog](./sheet-genie.png)
