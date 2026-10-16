# Cyber FX — system-wide effects in the 2advanced idiom

Date: 2026-09-22

## Goal

Give the desktop an optional ambient layer in the style of the early-2000s
Flash agency sites (2advanced Studios and its imitators): scanlines and a
slow scan sweep over the screen, a "SYSTEM LOADING" boot readout with phase
text, interlaced window arrivals, a CRT power-off window close, a flicker on
the Start menu, a small mechanical UI sound scheme, and a HUD-style grid
wallpaper.

It is an **ambient FX layer**, not a skin: one toggle in Appearance layers
the effects over the existing Win2000-era look. Palette, fonts, window-frame
chrome, and light/dark policy do not change.

## Non-goals

- No preset/skin system, no forced dark mode, no new fonts.
- No hover sounds. No ambient hum.
- No per-frame work in the compositor's screen composite (`paintScreenHost`).
  PR #978 removed the idle repaint loop; nothing here reintroduces one.
- No app knowledge anywhere in the shell. Nothing branches on which app owns
  a window.

## Delivery

One branch and one PR, built as four commit series in this order (the
direction was "everything", and one session gets one blog post). The PR
carries before/after screenshots from a known-good rev, the four CI gates,
and the blog post.

| Slice | Contents | Depends on |
|---|---|---|
| 1 | Toggle plumbing + CRT overlay + UI sounds | — |
| 2 | Boot preloader readout | 1 (reads the pref) |
| 3 | Interlace arrival, wipe close, Start-menu flicker, reduced-motion in `animDuration` | 1 |
| 4 | HUD Grid wallpaper | none (standalone wallpaper app) |

## 1. Preferences

`sdk/system/appearance/internal/window-effects.ts` gains two names on the existing `FxName`
storage pattern (`"1"`/`"0"` in localStorage, default otherwise, read from
storage at each gesture so the panel, the console and other tabs agree):

| Key | Default | Meaning |
|---|---|---|
| `yore.fx.cyber` | off | Master. Overlay, boot readout, interlace arrival, wipe close default, Start-menu flicker. |
| `yore.fx.cyberSounds` | on | UI sound scheme. Effective only while the master is on. |

`cyberFx()` returns the master. `cyberSounds()` returns
`cyberFx() && fxEnabled("cyberSounds")`.

`closeEffect()` changes its default: with no stored choice it returns
`"wipe"` when the master is on, `"fade"` otherwise. An explicit stored choice
still wins. The legacy `yore.fx.burn` migration is unchanged.

`yoreFx.list()` includes both new names. Console: `yoreFx.set("cyber", true)`.

### Appearance panel

`apps/settings-display/view.ts` gets a fieldset "Cyber FX" with two
`Checkbox` rows, "Cyber FX (scanlines, boot readout, transitions)" and
"UI sounds". The sounds row is disabled while the master is off. Unlike the
existing effect rows these are **not** disabled when `hostsEnabled()` is
false: the overlay, readout, and sounds work in plain DOM; the GL transitions
no-op there like every other effect. The close-effect dropdown gains a
fourth option, "Wipe".

## 2. Ambient CRT overlay

Realized on a **new body-level overlay**, `#yore-ambience`, outside
`#yore-screen`. Not `#vignette`: under html-in-canvas hosts `#vignette` is
pinned inside the screen host and painted into the screen canvas, so an
animation on it would repaint the whole screen host every frame (the loop
PR #978 removed). A body-level `position: fixed; inset: 0;
pointer-events: none; z-index: var(--z-vignette)` element sits above the
screen host (z 0) and above DOM-mode windows and taskbar, below dialogs,
menus, the saver backdrop, and the boot curtain. The browser composites its
CSS animation itself; nothing is captured into window or cube snapshots.

Closed renderer API, in a new `sdk/platform/renderer/screen-ambience.ts`:

```ts
export type ScreenAmbience = { scanlines: boolean; sweep: boolean };
export function setScreenAmbience(a: ScreenAmbience): void;
```

It creates the element on first enable, removes it when both flags are
off, and toggles `data-scanlines` / `data-sweep` attributes. All visuals are
CSS in a new `css/yore-ambience.css` (imported from `css/main.css` beside
`yore-screensaver.css`), zero JS per frame:

- **Scanlines:** `repeating-linear-gradient(0deg, transparent 0 1px, rgb(var(--c-accent) / 0.05) 1px 2px)` — the boot curtain's recipe, so desktop and curtain match.
- **Edge tint:** the radial vignette deepens to `rgb(var(--c-accent) / 0.10)` at the edge instead of neutral black.
- **Sweep:** a `::after` band, 120px tall, `linear-gradient` of accent at 0.06 peak, `translateY` keyframe from -120px to 100vh over 8s, linear, infinite. Browser-composited transform only.

Policy: `shell/cyber-fx/index.ts` calls `setScreenAmbience({ scanlines: cyber,
sweep: cyber && !prefersReducedMotion() })` at `startSession` and whenever the
panel flips the pref (the panel calls `applyCyberFx()` from that module).
Reduced motion keeps the static scanlines and drops the sweep.

## 3. UI sounds

New cues in `sdk/system/audio/internal/system-sounds.ts`, synthesized with `playSystemTone` from
`sdk/platform/audio.ts` (the `beep` path), which routes through the master
gain so volume/mute apply. Not Tone's `toDestination()`, which bypasses mute
today (the login/logout chimes have that bug; out of scope, noted in the
blog post).

| Cue | Trigger | Sound |
|---|---|---|
| `open` | `yore.window.opened` | two rising square ticks, 1200→1800 Hz, 30 ms each, vol 0.03 |
| `close` | `yore.window.before-close` | descending triangle 900→300 Hz over 90 ms, vol 0.04 |
| `minimize` | `yore.window.before-minimize` | one sine blip 700 Hz, 40 ms, vol 0.03 |
| `restore` | new bus topic `yore.window.restored`, emitted at the top of `restoreWindow` in `sdk/system/windows.ts` | one sine blip 1000 Hz, 40 ms |
| `menu` | new bus topic `yore.startmenu.opened` emitted in `start-menu.ts` where `openState.set(true)` runs | soft click: square 2400 Hz, 12 ms, vol 0.02 |

`playSystemTone` gains two optional fields (platform mechanism, no
policy): `delay` (seconds from now) and `endFrequency` (exponential glide).
A two-tone cue is two calls with a delay. The `open` cue skips a window whose
frame is flagged minimized at registration (document editors mount
minimized and show later).

`shell/cyber-fx/sounds.ts` is the subscriber, armed from `shell/cyber-fx/index.ts`
after `revealDesktop()`, so boot-time window mounts never tick. Cues are
dropped while the AudioContext is not `running` (a suspended context would
queue them and play them all at once on the first gesture). It
subscribes once and reads `cyberSounds()` per event, so flipping the pref
needs no re-install. A pure throttle (`shell/cyber-fx/throttle.ts`, bun-tested)
allows one cue per kind per 80 ms, so a cluster of windows closing together
plays once.

## 4. Boot preloader

When `cyberFx()` is on at boot, the curtain shows a loading readout. Off, the
curtain is unchanged.

Renderer (`sdk/platform/renderer/boot-curtain.ts`):

```ts
export function setBootCurtainReadout(
  curtain: BootCurtain,
  readout: { label: string; fraction: number } | null,
): void;
```

Passing a readout the first time builds the HUD inside the curtain: a title
line `YORE // SYSTEM INITIALIZING` (VT323, tracked out), a 24-segment bar,
the percent in Bitcount, the phase label, and 1px tick marks along the left
and right edges. `null` removes it. The label swap plays a decode settle: for
300 ms the label shows random glyphs from `0123456789ABCDEF/|\\-` resolving
left to right into the target text (a `setInterval` at 30 ms, cleared on
settle; runs only while a swap is in flight). Under `prefersReducedMotion()`
the label swaps instantly.

Policy (`shell/boot-readout.ts`, pure map + thin driver):

```ts
export const BOOT_PHASES = [
  ["vfs",      "MOUNTING YOREFS"],
  ["defaults", "SEEDING SYSTEM DEFAULTS"],
  ["taskbar",  "STARTING TASKBAR"],
  ["hosts",    "COMPOSITOR ONLINE"],
  ["network",  "NETWORK SERVICE"],
  ["desktop",  "DESKTOP"],
  ["startup",  "STARTUP ITEMS"],
] as const;
export function phaseFraction(id: BootPhaseId): number; // index / (n - 1)
```

`shell/main.ts` calls `reportBootPhase(id)` at each matching step in
`startSession` (and `"vfs"` after `initVFS()`). `reportBootPhase` is a no-op
unless the readout is active. The Log On panel remains a modal on the
curtain; the readout runs behind it during `startSession`.

**Display floor:** with the readout active, `startSession` awaits until at
least 1200 ms have passed since the readout appeared before the curtain
dismisses. Skipped when `navigator.webdriver` is true or reduced motion is
on. The floor is a `Promise` race, not a busy wait.

## 5. Window transitions

Both new looks are `DissolveStyle` entries for the existing GL dissolve
engine (`sdk/platform/renderer/window-effects-dissolve.ts`): one fragment
shader each, no particles, flat quad.

**Interlace arrival** (`window-effects-interlace.ts`). Replaces the reverse
fade-tilt in `dom-window-effects.ts`'s `reveal` when `cyberFx()` is on
(policy passes the choice down; the renderer does not read prefs). The
fragment shader shows a texel when its row band is inside the revealed set:
bands are 2 px, the even bands expand from the vertical center as
`abs(v_uv.y - 0.5) * 2 < progress`, the odd bands trail by 0.15 progress.
For the first 20% of progress the sampled `u` is offset by
`sin(row * 13.7 + progress * 90) * 0.004` (the horizontal jitter). Base
duration 350 ms. `WindowRevealEffect = "fade" | "interlace"` is added to the
contract; the noop host ignores it.

**Wipe close** (`window-effects-wipe.ts`). Fourth `WindowCloseEffect`,
`"wipe"`. Progress 0→0.6: the quad's visible band collapses toward the
vertical center (`abs(v_uv.y - 0.5) * 2 < 1 - p/0.6`), texels brighten toward
white as the band thins. Progress 0.6→1: a 2 px line shrinks horizontally
toward the center and fades. Base duration 280 ms. `CLOSE_EFFECTS` gains
`"wipe"`; the dropdown labels it "Wipe".

**Start-menu flicker.** In `start-menu.ts`, when `cyberFx()` is on and
reduced motion is off, the surface's enter transition is preceded by a
the existing 180 ms slide ends in a power-on blink: opacity 0.35 for 45 ms,
then 1. The slide transitions transform only, so the opacity steps are
instant. Toolkit `opacity()` calls, not a CSS rule.

**Per-control flicker-in.** Added after the first pass. On a fresh arrival
with the interlaced open effect, the window's controls are hidden before the
arrival snapshot, the interlace reveals an empty panel, and then each control
flickers on (stepped opacity 0 → 1 → 0.2 → 1, about 180 ms) in reading order,
22 ms apart. Past 25 controls the step compresses so the last starts by
420 ms; at most 48 animate and the rest appear with the last group. Window
policy (`sdk/system/windows/internal/window-actions.ts`) decides when it runs;
restore from minimize does not replay it. Which controls take part, and in
what order, is shared policy too (`sdk/gui/internal/panel-build.ts`): it
walks the window's retained widget tree, takes the outermost leaf kinds and
containers with a control's role, measures them through the renderer's
`measure` command and orders them with `flickerSchedule`
(`sdk/platform/renderer/flicker-schedule.ts`, which also owns the stepped
keyframes and `flickerOpacity`). Policy hands the renderer a value-only
`PanelBuild` (`units()` to hold, `steps()` for the sweep) through
`reveal(members, style, { panelBuild })`. Each renderer only realizes it: the
DOM renderer marks the widgets' elements and plays CSS keyframes generated
from the shared steps (`dom/window-effects-flicker.ts`); the Skia renderer
leaves held widgets out of its paint (the painter's `effectOpacity`) so the
interlace captures an empty panel, then applies `flickerOpacity` per frame
(`skia-window-effects.ts`). Without hosts the DOM stagger follows the CSS
fade-in and the Skia one starts at once. Skipped under reduced motion and on
mobile.

**Reduced motion for the whole suite.** `sdk/system/appearance/internal/anim-speed.ts`'s `animDuration`
returns 0 when `prefersReducedMotion()` is true. Every GL effect already
takes its duration from it, and a zero-duration dissolve completes on its
first frame. The floor is 1 ms, not 0: the dissolve engine divides by the
duration, and 0/0 would leave a run that never finishes. This closes the gap where genie/cube/wobbly/burn/dust ignored
the preference. `cbAnim`'s scale and Shift slow-mo are unaffected when the
preference is off.

## 6. HUD Grid wallpaper

`apps/hud-grid/` — `manifest.ts` (`kind: "wallpaper"`, `icon:
"px-grid"` or a new yore glyph), `index.ts` (factory `create()` returning
`{ start, stop, isActive }`), `layer.ts` (pure geometry, bun-tested),
`help.md`. Registered in `app-registry.ts` next to the other wallpapers.

Painted on `registerLayer` from `sdk/system/wallpaper/internal/canvas-grid.ts`:

- Reticle grid: a 1 px line every 8 cells at `theme.fill` alpha 0.10 and every 32 cells at 0.18 (no per-cell dots: tens of thousands of primitives per frame).
- Corner brackets: 40 px L-shapes in the four screen corners, accent at 0.35.
- Edge ticks: 4 px ticks every 5 cells along all four edges, 12 px every 20.
- Cursor readout: `X:0420 Y:0310` in VT323 12 px near the cursor, from `cursorPosition()` in `sdk/system/appearance/internal/cursor.ts`; hidden when the cursor is over a window (uses `sdk/system/wallpaper/internal/desktop-obstacles.ts`).
- Drift glyphs: 12 two-character hex strings at 0.12 alpha drifting upward at 6 px/s, respawning at the bottom.

Repaints only when the grid's own tick runs (the layer draws with `dt`); it
adds no timers of its own. Colors from the `theme` object so dark mode flips.

## Testing

`bun test`:

- `prefs.test.ts`: `cyber` defaults off, `cyberSounds` requires master, `closeEffect()` default flips with `cyber`, explicit choice wins, `"wipe"` round-trips.
- `shell/cyber-fx/throttle.test.ts`: one cue per kind per window, kinds independent.
- `shell/boot-readout.test.ts`: `phaseFraction` monotonic, last phase is 1, unknown id throws.
- `window-effects-interlace` band math and `wipe` progress split extracted as pure functions and tested (the shaders themselves are verified visually).
- `apps/hud-grid/layer.test.ts`: tick/bracket geometry for a given W/H/CELL, drift wraps.

Browser (agent-browser, `?user=X&saver=0&welcome=0`):

- Overlay: before/after desktop screenshots; confirm the sweep is a transform animation via computed style; confirm `#vignette` attribute flips live from the panel.
- Sounds: after a real click that opens a window, `readFrequencyData` on the master analyser is non-zero within 100 ms; with mute on it stays zero.
- Boot: reload with the pref set and capture the readout mid-boot (use `cbAnim` slow-mo and the display floor); capture with the pref off and byte-compare against a known-good rev.
- Transitions: `cbAnim.set(6)` then capture mid-arrival and mid-close frames; confirm reduced motion completes in one frame.
- Wallpaper: screenshot, then drag a window over it and confirm the readout hides.

## Risks and open items

- The 1200 ms boot floor is a taste call; it is one constant.
- The login/logout chimes bypass mute today; a follow-up should move them to the master-gain path.
