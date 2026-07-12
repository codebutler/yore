# Terminal after driver retype (no behavior change)

**Shows:** A Terminal window after `terminal-window.ts` was retyped to real DOM types (structural Renderer/ShellSession seams, zero `any`): the BusyBox ash shell boots, `echo typecheck-ok` was typed through the real keyboard path and echoed back — renderer, session wiring, and tab strip all intact.
**Area:** js/apps/terminal/terminal-window.ts (type-ratchet PR 0, dom-typed driver unit)
**Used in:** shell-migration epic PR 0 · this branch
**Captured:** 2026-07-12

![Terminal window with echo typecheck-ok output](./terminal-after.png)
