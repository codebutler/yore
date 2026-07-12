# Cam after driver retype (no behavior change)

**Shows:** The Cam window after `cam-window.ts` was retyped from `const g: any = globalThis` to real DOM types — the driver builds its canvas/video/overlay stack and the getUserMedia `NotFoundError` path (headless sandbox has no camera) still renders the NO CAMERA FOUND overlay + statusbar text.
**Area:** js/apps/cam/cam-window.ts (type-ratchet PR 0, dom-typed driver unit)
**Used in:** shell-migration epic PR 0 · this branch
**Captured:** 2026-07-12

![Cam window showing NO CAMERA FOUND overlay](./cam-after.png)
