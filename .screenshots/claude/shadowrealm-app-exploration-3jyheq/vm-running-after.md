# Machines VM window — running, toolkit port

**Shows:** A booted VM window (mock backend) — the icon toolbar
(pause/reset/power-off), the guest screen host (adopted third-party DOM per
`vm-view.ts`'s `hostEl` escape hatch), and the status bar, auto-sized to the
guest's native resolution via the ported `fitWindowToGuest`.
**Area:** js/apps/machines/
**Used in:** PR #430 · epic #420 Wave 2 (machines toolkit port)
**Captured:** 2026-07-09

![A running mock VM window, auto-sized to the guest's 320x200 screen](./vm-running-after.png)
