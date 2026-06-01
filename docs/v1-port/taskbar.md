# Taskbar (+ Start menu) — v1 → v2 functional mapping

Per-surface port audit. The v2 taskbar is the desktop shell (`js/system/desktop-shell.ts`),
built fresh — so this maps v1's `cb-taskbar` features onto it. Status: **DONE** /
**PARTIAL** / **GAP** / **DEFER**.

- **v1:** `js/components/cb-taskbar.js` + `js/taskbar/*` + `css/cb-taskbar.css`. Structure:
  `<cb-taskbar>` → start-button · show-desktop · quick-launch icons · `.cb-tasks` (task
  buttons) · `<cb-tray>` (running-app tray icons) · `<cb-clock>`.
- **v2:** `js/system/desktop-shell.ts` (Start button + task-button strip).
- v1 refs: `scripts/visual/ref-v1/{taskbar,startmenu}.png` (via `ref-v1-chrome.sh`); in the parity page.

## Taskbar

| # | v1 feature | v2 status | notes |
|---|---|---|---|
| 1 | Start button — a **glyph** (⌘-style), opens the Start menu | **PARTIAL** | v2 shows "≡ START" (icon + text), not v1's bare glyph chip. Restyle to match. |
| 2 | Show-desktop button (grid glyph, far left after start) — minimise all windows | **GAP** | not in v2. (v1 `cb-show-desktop`.) |
| 3 | Quick-launch icons (pinned-app glyphs) | **GAP** | not in v2. Needs a pinned-apps list. |
| 4 | Task buttons (`.cb-tasks`) — one per window, **icon + title**, active state, click toggles minimise/restore | **PARTIAL** | v2 has title-only buttons + active highlight + minimise/restore toggle (c81d821c). MISSING the per-window **icon**. |
| 5 | Tray (`cb-tray`) — running-app tray icons (volume, network, …); collapses when empty | **GAP** | needs an app-owned tray service (`pc-os/tray` facade). |
| 6 | Clock (`cb-clock`) — live, "h:mm AM Mon D YYYY", ticks each second | **GAP** | not in v2. Needs `now()` + an interval (pc-os/time is available). |
| 7 | Bar height / pinstripe / accent styling | **PARTIAL** | v2 is token-themed, general shape; pixel-match the bar against the v1 ref. |

## Start menu

| # | v1 feature | v2 status | notes |
|---|---|---|---|
| 8 | App list grouped by category (Apps / Games / …), with icons + labels | **PARTIAL** | v2 lists the 5 registered apps flat (no categories), icons + labels. v1 enumerates installed apps from the registry/mounts. |
| 9 | Section headers / separators / submenus | **GAP** | flat list only (menu-host has no submenus yet). |
| 10 | Footer items (Shut Down / About / etc.) | **GAP/DEFER** | verify against v1; likely present. |

## Summary
The taskbar + Start menu are now PARITY SURFACES (captured + diffed + on the page).
Biggest GAPs, worst-first for the taskbar rebuild: **clock (#6)**, **tray (#5)**,
**task-button icons (#4)**, **show-desktop (#2)**, **quick-launch (#3)**, then the
Start-button glyph (#1) + bar pixel-match (#7), then Start-menu categories (#8).
Each is a tracked follow-up unit. None silently dropped.
