# Screensavers — Design Spec

**Date:** 2026-05-13
**Status:** Draft for review

## Summary

Add true idle-triggered screensavers to the `/dev/codebutler` desktop. After
a configurable idle period, the desktop is taken over by a full-screen visual
chosen at random from a user-enabled pool. The pool includes every existing
"live wallpaper" (Matrix, Conway, Snow, Sonar, Arkanoid, Chomp, Mines, Turing,
Snake) plus two new saver-only visuals: a bouncing `/dev/codebutler` logo and
a starfield warp.

Dismissal goes through a CRT-styled fake "lock" prompt with easter-egg
passwords (each tied to a tiny effect) and escalating snarky rejection
copy. **Escape always bypasses the lock and dismisses immediately** —
visitors are never trapped.

A new "Saver" cb-window app holds the configuration: idle timeout, which
savers are eligible, and a Preview button. Config persists to localStorage.

## Goals

- After idle, the desktop visibly enters "saver mode" — content/windows
  are hidden, the chosen visual plays full-screen.
- The transition in and out is smooth (~200 ms fade) and never traps the
  user.
- Reuse the existing canvas-grid layer system so existing wallpapers can
  be used as savers with zero re-implementation.
- The unlock prompt is funny and personal, but never an accessibility wall.

## Non-goals

- Real authentication / lock screen.
- Per-saver configuration (e.g. star count). Tunables stay as module constants.
- Animated thumbnail previews in the config window — a name list plus a
  "Preview" button is enough.
- Hot corners or other custom triggers.
- Multi-monitor handling beyond what the rest of the desktop already does.

## Architecture

```
┌──────────────────────┐    activates    ┌────────────────────────┐
│ Saver Orchestrator   │ ──────────────▶ │  Registry (savers[])   │
│ - idle timer         │                 │  matrix, conway, snow, │
│ - input listeners    │  picks one      │  sonar, arkanoid, …    │
│ - takeover state     │ ◀────────────── │  bouncing-logo,        │
│ - lock prompt state  │                 │  starfield             │
└──────────┬───────────┘                 └────────────────────────┘
           │ enterSaverMode() / exitSaverMode()
           ▼
┌──────────────────────┐
│  canvas-grid.js      │  ← grid canvas; lifted via body.saver-active
│  - layer registry    │
│  - saver mode flag   │
└──────────────────────┘

┌──────────────────────┐    reads/writes
│  Saver config window │ ─────────────▶  localStorage["cb.saver"]
│  cb-window app       │
└──────────────────────┘

┌──────────────────────┐
│  #saver-lock (DOM)   │  ← CRT-styled unlock prompt overlay
│  - input field       │
│  - rejection state   │
└──────────────────────┘
```

### Registry shape

A single registry exposes every saver through one interface. Existing
wallpapers are wrapped with thin entries that delegate to their existing
start/stop functions; new saver-only visuals (bouncing-logo, starfield)
register their own canvas-grid layers identically.

```js
// js/screensaver-registry.js
export const SAVERS = [
  { id: 'matrix',        label: 'Matrix',        isSaverOnly: false, start: startMatrix,        stop: stopMatrix },
  { id: 'conway',        label: 'Conway',        isSaverOnly: false, start: startConway,        stop: stopConway },
  { id: 'snow',          label: 'Snow',          isSaverOnly: false, start: startSnow,          stop: stopSnow },
  { id: 'sonar',         label: 'Sonar',         isSaverOnly: false, start: startSonar,         stop: stopSonar },
  { id: 'arkanoid',      label: 'Arkanoid',      isSaverOnly: false, start: startArkanoid,      stop: stopArkanoid },
  { id: 'chomp',         label: 'Chomp',         isSaverOnly: false, start: startChomp,         stop: stopChomp },
  { id: 'mines',         label: 'Mines',         isSaverOnly: false, start: startMines,         stop: stopMines },
  { id: 'turing',        label: 'Turing',        isSaverOnly: false, start: startTuring,        stop: stopTuring },
  { id: 'snake',         label: 'Snake',         isSaverOnly: false, start: startSnake,         stop: stopSnake },
  { id: 'bouncing-logo', label: 'Bouncing Logo', isSaverOnly: true,  start: startBouncingLogo,  stop: stopBouncingLogo },
  { id: 'starfield',     label: 'Starfield',     isSaverOnly: true,  start: startStarfield,     stop: stopStarfield },
];
```

`isSaverOnly` controls visibility in `desktop-menu`'s "Live Wallpapers"
section — saver-only visuals don't appear there, only in the Saver config
window.

### Canvas takeover

`canvas-grid.js` gains `enterSaverMode()` / `exitSaverMode()`. While in
saver mode, the per-frame `draw()` short-circuits:

1. Fill viewport with solid black instead of `theme.bg`.
2. Skip trail / hover-cell / grid-lines / pulses / crosshair / label
   passes.
3. Run only the registered layers (which is just the active saver).
4. Add `body.saver-active` so CSS lifts `#grid` z-index above
   `cb-window`, `cb-dock`, and `#content`, and fades in `#saver-backdrop`.

`#saver-backdrop` is a fixed full-viewport `<div>` between the desktop
content and the lifted grid canvas — it covers the underlying UI during
the brief 200 ms cross-fade before the canvas becomes fully opaque, so
content never visibly clips.

### Lock prompt

`#saver-lock` is a separate DOM element rendered above `#grid`. It's a
CRT-styled centered box containing:

```
eric@codebutler:~ $ unlock --password
password: ▮
```

Behavior:

- Any input event during a running saver (pointermove > 5 px threshold,
  pointerdown, keydown other than ESC, wheel, touchstart) fades the lock
  prompt in (~120 ms) on top of the still-running saver visual.
- The input field auto-focuses. Typing shows dots; Enter submits.
- **ESC always bypasses the prompt and dismisses the saver immediately.**
  This is the inviolable escape hatch — even from within the password
  field.
- Correct password → run that password's mini-effect (≤ 1.5 s), then
  dismiss.
- Wrong password → rejection counter increments; rejection text updates;
  field clears.

#### Easter-egg passwords

| Password      | Effect                                                     |
|---------------|------------------------------------------------------------|
| `swordfish`   | White flash, then dismiss. (Marx Brothers.)               |
| `joshua`      | Types "SHALL WE PLAY A GAME?" then dismisses. (WarGames.) |
| `hunter2`     | Input briefly redacts to `*******` then dismisses. (bash.org meme.) |
| `xyzzy`       | "Nothing happens." pause, then dismisses. (Colossal Cave.) |
| `0451`        | Door-unlock SFX text "→ access granted" then dismiss. (Looking Glass.) |
| `codebutler`  | Brief portrait/sigil flash, then dismiss.                 |
| `firesheep`   | Tiny wifi sheep glyph, then dismiss.                      |
| `farebot`     | Transit-card swipe glyph, then dismiss.                   |
| `tapchat`     | IRC join message text, then dismiss.                      |
| `letmein`     | Dismisses with a rolled-eyes glyph.                       |

Passwords match case-insensitively. List lives as a module-level
constant in `screensaver-orchestrator.js` so it's trivial to extend.

#### Rejection escalation

Sequential rejections rotate through a fixed list:

1.  `Nope.`
2.  `Wrong.`
3.  `Try again.`
4.  `Cold.`
5.  `Still cold.`
6.  `Colder.`
7.  `That's not it.`
8.  `You're guessing now.`
9.  `Are you Eric? You don't sound like Eric.`
10. `Look, I have all night.`
11. `This is getting embarrassing.`
12. `Have you tried 'swordfish'?`
13. `Have you tried not being wrong?`
14. `OK new strategy: press Escape.`
15. `Seriously. Escape.`
16. `Fine. Have it your way.`
17. (loop back to 1)

Counter resets when the saver dismisses (any path) or when a correct
password lands.

## Components

### New files

- `js/screensaver-orchestrator.js` — singleton. Public API:
  - `initScreensaver()` — boot.
  - `setConfig({ timeoutSec, enabled })` — merge + persist.
  - `getConfig()` — current effective config.
  - `previewSaver(id)` — enter saver mode with a specific id (bypasses
    the random pick; on dismiss, returns focus to the Saver config
    window instead of just resetting the idle timer).
  - `isSaverActive()` — boolean.
- `js/screensaver-registry.js` — `SAVERS` array as above.
- `js/apps/savers/bouncing-logo/index.js` — registers a canvas-grid
  layer. Draws "/dev/codebutler" in `Workbench` / `Bitcount Single Ink`
  at large size. Bounces at 60–90 px/s, color cycles on each wall hit
  through theme accent palette, corner hits trigger a flash burst.
  Positions snapped to the 10 px grid.
- `js/apps/savers/starfield/index.js` — registers a canvas-grid layer.
  ~200 stars with `{ angle, depth }`; each frame `depth -= speed * dt`;
  project to `(x, y)` from viewport center; render as 1–3 px squares
  snapped to the grid. Streak length scales with depth for the warp
  feel. Color: theme accent at varying alphas.
- `js/apps/saver-config/index.js` — `showSaverConfig()` /
  `hideSaverConfig()` / `isSaverConfigVisible()`. Renders the saver
  list (checkboxes with labels), timeout picker (radio or select with
  values 15s, 30s, 1m, 2m, 5m, 10m, 30m, Never), and a Preview button
  (uses the currently selected/focused saver, or a "currently active
  pool — random" mode). Persists to localStorage on change.
- `css/cb-screensaver.css` — `#saver-backdrop`, `body.saver-active`
  rules, `#saver-lock` CRT styling, saver-config window styling
  consistent with the existing apps.

### Modified files

- `js/canvas-grid.js` — add `enterSaverMode()` / `exitSaverMode()`
  exports and saver-mode branch in `draw()`. Add `body.saver-active`
  toggle.
- `js/desktop-menu.js` — add `{ id: 'saver-config', label: 'Saver…' }`
  to the APPS list. (The saver-only visuals do NOT appear under LIVE
  WALLPAPERS — they live behind the Saver config window only.)
- `index.html` — add the saver-config cb-window markup,
  `<div id="saver-backdrop"></div>`, and `<div id="saver-lock">` with
  the prompt structure.
- `js/main.js` — import and call `initScreensaver()` after the rest of
  init.
- `css/main.css` — import the new `cb-screensaver.css`.

## Data flow

### Boot

1. `main.js` calls `initScreensaver()`.
2. Orchestrator reads `localStorage["cb.saver"]` or falls back to
   defaults: `{ timeoutSec: 120, enabled: <all true> }`.
3. Input listeners installed on `window` (capture, passive):
   `pointermove`, `pointerdown`, `keydown`, `wheel`, `touchstart`.
   `visibilitychange` on `document`.
4. Idle timer armed via `setTimeout(timeoutSec * 1000)`.

### Idle fires

1. Orchestrator builds list of enabled saver ids; if empty, do nothing.
2. If a live wallpaper is currently active, call its `stop()` (saver
   replaces wallpaper, per design choice).
3. Pick a random saver from the enabled list.
4. Call `canvas-grid.enterSaverMode()` — fades backdrop in (200 ms),
   adds `body.saver-active`.
5. Call `saver.start()` — registers its canvas-grid layer.

### Dismiss path (with lock)

1. Input event during saver → if `pointermove`, only count if cumulative
   delta since saver start ≥ 5 px (suppresses trackpad twitch).
2. If lock prompt not yet visible, fade it in and focus its input.
3. User types + Enter:
   - If password matches an easter-egg entry → run mini-effect → after
     effect completes, proceed to step 4.
   - Otherwise → increment rejection counter, update rejection text,
     clear field, stay in lock state.
4. **Or:** user presses ESC at any point → skip directly to step 5.
5. Hide lock prompt, fade backdrop out (200 ms), call `saver.stop()`,
   call `canvas-grid.exitSaverMode()`, reset rejection counter.
6. If activation was a preview (started from Saver config window),
   re-show that window. Otherwise re-arm idle timer.

### Config change

1. User toggles a saver checkbox or changes the timeout in the Saver
   config window.
2. Orchestrator updates in-memory config, writes localStorage.
3. If idle timer is currently running, re-arm with the new timeout.
4. If `timeoutSec === null` (Never) or enabled pool is empty, idle
   timer is not armed (preview still works).

### Preview

1. Saver config window calls `previewSaver(id)`.
2. Orchestrator records the activation as a preview, enters saver mode
   with that specific id (no random pick).
3. Dismiss returns to the config window (any dismissal path — ESC,
   password — both restore the window).

## Config schema (localStorage)

Key: `cb.saver`. Value (JSON):

```json
{
  "timeoutSec": 120,
  "enabled": {
    "matrix": true, "conway": true, "snow": true, "sonar": true,
    "arkanoid": true, "chomp": true, "mines": true, "turing": true,
    "snake": true, "bouncing-logo": true, "starfield": true
  }
}
```

- `timeoutSec`: one of `15, 30, 60, 120, 300, 600, 1800, null`. `null`
  means "Never" (idle activation disabled; preview still works).
- `enabled`: only `true` entries are eligible for random pick. Empty
  pool ⇒ idle does nothing.
- Unknown saver ids in stored config are ignored (forward-compat with
  new savers added later).

## Edge cases

- **No savers enabled** — idle timer not armed; the Saver config window
  shows a hint: "Enable at least one saver."
- **Tab hidden** — `visibilitychange` pauses the idle timer; on
  becoming visible, re-arm with the original timeout.
- **Window resize during saver** — canvas-grid already handles resize.
  Saver layers read `W` / `H` / `CELL` from each frame's draw context,
  so they reflow naturally. Bouncing-logo clamps its position into the
  new bounds.
- **Theme change during saver** — savers read `theme` from the draw
  context, same pattern as Matrix. No special handling.
- **Wallpaper running** — stopped before saver starts (saver replaces).
  On dismiss the wallpaper stays off; `desktop-menu` checkmarks update
  correctly via each wallpaper's `isActive()`.
- **Audio Player playing** — unaffected. Saver doesn't touch audio.
- **Rapid pointermove bursts** — debounced via the 5 px cumulative
  threshold (no `clearTimeout/setTimeout` thrashing).
- **Lock prompt visible, then user goes idle again** — the lock prompt
  has its own short re-hide timer (default 30 s; independent of
  `timeoutSec`). If no further input for that window, the prompt fades
  back out while the saver keeps running underneath. The next input
  fades it back in.
- **Multiple ESC presses** — first ESC dismisses; subsequent are
  no-ops.
- **Focus stealing concerns** — the saver lock input only steals focus
  while the saver is active. On dismiss, focus returns to whatever had
  it before (stored on entry).

## Testing approach

No formal test runner in this repo. Manual test checklist:

- [ ] After `timeoutSec` of true idle, a saver activates.
- [ ] Each saver in the pool starts and stops cleanly when picked.
- [ ] Pointermove < 5 px doesn't trigger the lock prompt.
- [ ] Each input type (mouse, keyboard, wheel, touch) triggers the
      lock prompt.
- [ ] ESC dismisses immediately from saver and from inside lock prompt.
- [ ] Each easter-egg password runs its mini-effect and dismisses.
- [ ] Wrong passwords cycle through rejection lines and never
      accidentally accept.
- [ ] Preview button opens the chosen saver and returns to the config
      window on dismiss.
- [ ] Config (timeout + enabled pool) persists across reload.
- [ ] Theme toggle mid-saver re-paints with the new accent color on
      next frame.
- [ ] Window resize mid-saver doesn't break layout.
- [ ] Starting saver while a live wallpaper is active stops the
      wallpaper, and the wallpaper menu reflects that on dismiss.
- [ ] `visibilitychange` (switch tab away and back) doesn't fire the
      saver while hidden; timer re-arms on return.
- [ ] No console errors on any path.

Tunables (`timeoutSec` default, fade durations, pointermove threshold,
lock-prompt re-hide) live as module-level constants at the top of
`screensaver-orchestrator.js` for easy adjustment during testing.

## Alternatives considered

- **Re-implement existing wallpapers as savers with a shared base.**
  Rejected: 10× the work for no functional benefit; current wallpapers
  already paint as canvas-grid layers.
- **Separate fixed canvas above content for saver visuals.** Rejected:
  duplicates DPR / resize / theme / RAF scaffolding and would require
  porting every existing wallpaper.
- **Real "lock screen" with stored password.** Rejected: not the gag.
  Also a UX hazard for visitors.
- **Mouse-move-only dismissal without password prompt.** Rejected:
  the password prompt IS the gag; mouse move alone is too twitchy
  and loses the personality.
- **Probabilistic lock prompt (1-in-N dismissals).** Rejected in favor
  of always-on: the bit lands harder when it's consistent, and ESC
  keeps it accessible.
