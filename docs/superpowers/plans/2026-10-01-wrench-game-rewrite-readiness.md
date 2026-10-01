# Wrench game-rewrite readiness — survey and gap plan

**Goal.** Each TypeScript game in Start ▸ Games ▸ Beta (`category:
"game-beta"`) will be rewritten as a Wrench project, and that project will
**replace** the TypeScript app completely. The TS app is deleted, wallpaper
twin included. This document covers only the capabilities those rewrites
need: what exists, what is missing, and the order to build the missing
pieces. **It does not plan or schedule the rewrites themselves.**

**Scope.** These 15 games: arkanoid, asteroids, chomp, chopper, egg, glider,
hearts, invaders, mines, pinball, reversi, snake, solitaire, tetris and
walls. Six of them have a wallpaper twin: snake, arkanoid, chomp, invaders,
mines and walls.

**Sources and revisions.**
- Game source was read on `wrench-integration` at `9ca63fbf6`, after the
  main→integration sync #1368 merged.
- The toy games were read again on `g5-5a-toys` (`f29bef584`, G5 slices
  1–5). That branch changes their rendering and twin behaviour, so the
  inventory gives both values where they differ ("today" / "after G5").
- The Wren API was read from `docs/wren/SIGNATURES.md` and
  `docs/wren/declarations/**` at the same rev, plus the G5 branch diffs for
  `system/screen`.

**Rules every gap design below must satisfy.**
- **Bindings are generated.** Each new capability is a TS widget or
  service under a public `sdk/` path, documented with JSDoc, and reaches
  Wren through `bun run build:wren-bindings`. No hand-written per-API
  wrappers.
- **Replacement is data on the app's own registration.** Nothing in
  shell/sdk may say `if (id === "snake-app")`. Shared layers do not know
  which game is running.
- **No VB6 nostalgia.** Copy a VB6 shape only where it is still the best
  design.
- **No back-compat shims.** The one exception is the user's saved data.
  It is migrated once by a declared mapping (gap B3), not read through
  forever.

---

## 1. Per-game capability inventory

### 1.0 Facts that apply to many games

**Registration** (`shell/app-table.ts`). There are two kinds of id:

| Id | kind / category | Notes |
|---|---|---|
| Twin wallpaper id: the bare name (`snake`, `arkanoid`, `chomp`, `invaders`, `mines`, `walls`) | `kind: "game"`, `category: "wallpaper"` | Listed in the wallpaper picker (the desktop's Toys menu). |
| Windowed app id: `<name>-app` for the 8 toy-shell games (incl. `tetris-app`, `asteroids-app`); the bare name for the rest (`chopper`, `glider`, `pinball`, `hearts`, `solitaire`, `reversi`, `egg`) | `kind: "app"`, `category: "game-beta"` | Lives in `/Apps/Games/Beta`. |

Each toy windowed app also claims the short URL scheme (`scheme:
"snake"`). Every id implicitly claims its own scheme too (`snake-app:`). No
game exports `openUrl`, so a URL only shows the window.

**What no game declares.** None of the 15 has scripting verbs, file
associations (`opens`/`openFile`), document types or `packages`.

**Data keyed by app id (not stored by the games).** Keeping the ids keeps
this data:
- `yore.window-geoms` is a map keyed by app id. It holds each window's
  saved position.
- `yore.wallpaper` holds the twin id (e.g. `"snake"`). It brings a game
  wallpaper back on reload.
- Awareness counts category `game`/`game-beta` windows as "playing a game"
  (`sdk/system/awareness/internal/activity.ts`).

**Window lifecycle.** Every game uses `toolkitApp`, is `singleton`, and
mounts `minimized: true` (the window is revealed on show).

**Theme.** Every game draws with theme tokens and follows dark mode and
the accent colour. That is part of parity.

**Corrections to the task brief, from the code:**
- Chopper has **no Buddies/presence lobby** and **no `chopper:` invite
  links**. Its only network code is `Rooms.join` on `yore-chopper-lobby`
  and `yore-chopper-match-<id>`.
- Hearts is single-player against three local AIs, with no networking.
- None of the toy games stores a high score.

### 1.1 Toy-shell games (snake, arkanoid, chomp, invaders, mines, walls, asteroids, tetris)

**Frame.** All eight share `sdk/lib/toy-shell.ts`: a Toolbar of
ToolButtons, a canvas area, and a StatusBar of accent-tinted Spans.

**Lifecycle.**
- In a window, Escape only **hides** the window. The game is not
  destroyed: its loop keeps running and reopening resumes the same state.
- No game pauses on blur. Only Tetris stops its music on hide.
- Resizing resets every game except Asteroids and Tetris.

**Rendering.**
- **Today:** the game builds a `CanvasPrimitive[]` scene each frame and
  calls `host.surface.scene(...)`. Primitives: rect, circle, text, line,
  path. Fonts come from the "display" family.
- **After G5 slice 5:** each game posts a plain-JSON frame to its own
  `<game>-worker.ts`, which draws it with the Painter. VT323 stands in for
  the old scene's "display" family. Walls' ↕/↔ HUD arrows become vectors.
- No game uses image or sprite files. Invaders' sprites are `"X."`
  strings, each pixel drawn as a 4 px rect.

**Twin behaviour.**
- **Today:** a full-viewport canvas at z 10000, always `pointer-events:
  none`.
  - Pointer input comes from `onGlobalPointerStream`, where each sample
    carries `overInteractiveChrome`.
  - Keyboard input goes through the `pushHandler` stack, keydown only.
  - Obstacles are read live from the windows, taskbar and icons.
- **After G5 slice 5:** the twin mounts on the desktop layer as a `game`
  with the `pointer: "none"` override, still reading the global pointer
  stream. Escape asks the game to quit.
- No twin has an attract mode or AI play. Every twin is interactive until
  Escape.

| Game | Size (lines) | Input | Timing | Audio | Persistence | Twin specifics | Notable logic |
|---|---|---|---|---|---|---|---|
| **snake** (`snake` / `snake-app`) | 498, low | keydown: arrows, Space pause, Space/Enter restart, Esc | `setInterval(110)`; draws on tick or key only | none | none | 10 px desktop grid (`CELL`). Windows are walls, re-read every tick. Food under a window respawns. | Ring search for a 5-free-cell spawn. Food placement tries up to 500 random cells. |
| **arkanoid** | 662, low-med | pointer move = paddle; down = launch; Space pause; Esc | rAF, dt ≤ 33 ms | none | none | No bricks: **windows/taskbar/icons are the bricks**. A hit calls `punchObstacle`: collapses the window, nudges its group 20 px, 200 ms debounce per obstacle. | Speed 320→720 px/s, ×1.025 per bounce. Paddle maps hit offset to ±60°. Min-penetration AABB. One life. |
| **chomp** | 816, med | arrows queue a turn; Space/Enter; Esc | rAF, dt ≤ 33 ms | none | none | Windows are live walls. `rebalancePellets()` tracks each obstacle **by id** and moves pellets out of the strip a dragged window now covers. Actors are pushed to free cells. | 40 px grid. Random-walk ghosts. Wraps at edges. |
| **invaders** | 713, med | pointer move = ship; left-down fires (one bullet); Esc | rAF; per-alien step timers, faster as aliens die | none | none | Obstacles are windows only (fleet can cross the taskbar). Windows act as cover. | Aliens scattered randomly, not a grid. Bombs ≤ 3. 3 lives. |
| **mines** | 731, med | left click reveal; **right click flag** (consumed, suppresses the desktop menu; capture-phase in twin); R; Esc | rAF renders only; timer ≤ 999 s | none | none | Cells under obstacles carved out at reset only. | Mines placed lazily on first click, 3×3 kept safe. Flood fill. 12% density. |
| **walls** | 896, med-high | Space toggles direction; pointer move preview; left-down builds a wall | rAF, dt ≤ 33 ms | none | none | Obstacle mask refreshed every frame; windows count against coverage. | `Uint8Array` grids, BFS capture from balls, 75% target, levels. |
| **asteroids** (app only) | 1120, high | **only game tracking held keys**: keydown Set of arrows/WASD; **global keyup + window-blur clear** (`sdk/platform/input.ts`); Space fire (180 ms cooldown); Shift hyperspace; P; R; Esc | rAF, dt ≤ 100 ms | none | none | — | Vector paths with wrapped copies. Thrust/drag physics. UFO AI with two accuracy tiers. Background always dark. |
| **tetris** (app only, 420×560) | 1233, high | keydown: ←/→/↓/Space/↑/X/Z/Ctrl/Shift/C/P/R/M; no DAS (OS repeat) | rAF, gravity `max(50, 800-(lvl-1)·60)` ms, 500 ms lock delay | **music only**: `synth()` FluidSynth, `music/tetris-theme-a.mid`, `playSong(..., {loop: true})`, pause/resume/stop, honours `yore-soundfont`; off by default, not saved | none | — | 7-bag, simple kicks (not SRS), fixed 370×440 design scaled to fit, fake-3D block shading. |

### 1.2 Painter-worker windowed games (chopper, glider, pinball)

All three already render through `canvasPainterWorker` on integration.
Each posts a JSON frame per tick and the worker draws it with the
Painter. None has a wallpaper twin.

**Chopper** (`chopper`, 4016 lines, high; 960×480, min 720×440, resizable,
close hides).
- **Layout:** toolbar (New Game ▾ menu, Pause, Mute, FUNDS, typewriter
  alert line), 28 px radar strip, battlefield canvas, status bar
  (HP/FUEL/AMMO/BASE).
- **In-stage overlays:** order panel (6 units with costs), menu, Net Battle
  lobby (players-online and open-matches lists, Host, Join), and result /
  rematch overlay.
- **Rendering:** the battlefield is a painter worker. It uses gradient sky,
  day/night tint, parallax ridge and clouds, and sprites stored as 1-bit
  bitmaps turned into Paths. The radar is a `VectorCanvas`.
- **Input:**
  - The first left click calls `requestPointerLock`. Aim then comes from
    `movementX/Y`.
  - **Left button held = gun, right button held = bombs**, so the context
    menu is suppressed.
  - Keys are edge-triggered: M missile, Tab order panel, 1–6 order a unit,
    P pause, Esc.
- **Timing:** `scheduleFrame` (rAF). dt is in ms, capped at 50.
  Acceleration uses `dt²`, so it is frame-rate dependent.
- **Audio** is procedural Web Audio:
  - a looped rotor noise whose **gain and low-pass cutoff follow the
    helicopter's speed every frame**;
  - one-shots: band-pass noise gun, sine sweeps, blips;
  - it uses its **own gain that bypasses the master volume** (a bug; do not
    carry it over).
- **Persistence:** only `yore.chopper.mute` (`'1'`/`'0'`).
- **Networking:** `sdk/net/rooms.ts` only.
  - Lobby `presence` announce: `{pubkey, screenName, inMatch, ts}`.
  - A `match` announce every 3 s; entries are culled after 10 s.
  - Match channels `stte` (host→joiner, 20 Hz full snapshot) and `inpt`
    (joiner→host every frame).
  - The host is authoritative. There is no prediction or interpolation.
  - Rematch votes; a disconnect means a win.
  - Known bugs: the joiner can't order units; turrets only target the
    host side.
- **AI:** unit spawn bag, enemy helicopter state machine. RNG is
  `Math.random`.

**Glider** (`glider`, 1647 lines, low-med; fixed 512×402, noResize).
- 8 hand-authored rooms (literals).
- **Rendering:** painter worker on a 512×342 `backing` + `pixelated`
  canvas. It uses a halftone fill (`Gradient.halftone`) and inline 1-bit
  sprites, with `Color.adaptive` ink and paper.
- **Input:** keydown via `onKey`. **Keyup via the global key stream** so a
  held key clears even after focus moves. Held ←/→; edge Space/Esc.
- **Timing:** rAF, but **physics is per frame** (refresh-rate dependent).
- **Audio:** procedural tones and noise through the system master gain.
- **Persistence:** none.

**Pinball** (`pinball`, 877 lines, low-med; fixed 360×660).
- **Rendering:** painter worker. The static table is posted once; a
  dynamic frame follows each tick.
- **Input:** held ←/→ flippers; Space held charges the plunger and fires
  on release. Keyup comes from the global key stream.
- **Timing:** rAF, 6 sub-steps per frame. Ball physics is per frame;
  flippers and plunger are dt-scaled.
- **Audio:** none. **Persistence:** none.
- **Physics:** circle–segment and circle–circle collision with
  restitution, a capsule flipper kick, and a stuck-ball nudge.

### 1.3 Widget games (hearts, solitaire, reversi, egg)

None has a twin, networking, verbs, scheme or file types, and none has a
titlebar menu.

**Hearts** (`hearts`, 1105 lines, med; 768×600, min 480×380, board fixed at
720×500).
- **Table:** `CardTable` with felt; overlays added with `.child()` (Pass
  button, score panel, match-over overlay with blur); a `CardTableBar`
  holding New and Mute; keys `n`/`m`.
- **CardTable calls used:** `onCardPress`, `place(..., {animate})`,
  `clearCards`, `flip(..., {animate: false})`, `moveCards`, `removeCards`,
  `setCardState("raised")`, `setStatus`.
- **AI:** deterministic heuristics for passing and play.
  - Parity trap: **aces are low** (rank 1), so the AI's rank-14 check is
    dead code.
- **Timing:** AI plays after 450 ms; a trick resolves after 600 ms; the
  next hand starts after 1200 ms.
- **Sound:** shared `sdk/lib/cards/sfx.ts` (synth bus: triangle+noise deal,
  pink-noise flip, square+sine place, saw sweep invalid, arpeggio win).
- **Keys stored:**
  - `yore-cards-state.hearts` = `{scores, handNum}`
  - `yore-cards-meta.stats.hearts`
  - `yore-cards-muted`
- **Undo:** none.

**Solitaire** (`solitaire`, 2183 lines, med-high; 640×620; board size per
variant).
- **Variants:** Klondike, FreeCell, Spider (1/2/4 suits), Pyramid.
- **Bar:** variant buttons, Spider difficulty, trophy (stats **popover**),
  Undo, New, Mute.
- **Resume toast:** `notify(..., {actions: ["New deal"]})`.
- **Keys:** `n`, `mod+z`, `m`, `1`–`4`.
- **CardTable:** the full drag protocol (`onDragRequest`/`dragCards`,
  `onMove`/`rejectMove`, `onTap`, `onDoubleTap`, `onPileTap`, `onSound`),
  plus `dealAnimate`/`cancelDeal`, `winWaterfall`,
  `removeCards({fade})`, `pyramidSlotPos`, `BOARD_PAD`.
- **Undo:** `makeHistory(200)` per variant.
- **Auto-finish:** timers at 100–120 ms.
- **Keys stored:**
  - `yore-cards-meta` = `{lastGame, spiderSuits, stats{…}}`
  - `yore-cards-state.{klondike,freecell,spider,pyramid}`, each saved after
    every move
  - `yore-cards-muted`
- **Known bug:** Spider resets `completed` on resume, so a resumed game
  that already removed runs can never be won.

**Reversi** (`reversi`, 653 lines, low; noResize, sized to its content).
- **Board:** toolkit Boxes, 8×8 grid of 40 px cells with discs, a
  legal-move dot on hover, and a header with score and status.
- **AI:** 1-ply greedy with square weights, after 350 ms.
- **Keys:** `n`. **Audio:** none. **Persistence:** none.

**Egg** (`egg`, 2167 lines, med; mostly sprite data). A Tamagotchi-style
pet.
- **Window and tray:** `noResize`, `noTaskButton`, `hideOnClose`, tray icon
  (click toggles; menu has Quit).
- **Device:** the `LcdDevice` widget, a 48×32 pixelated screen, buttons
  A/B/C plus keys.
- **Rendering:** rasterises rects and blits pixels at 60 fps while visible.
- **Sim:**
  - A wall-clock tick every 30 s with catch-up.
  - Sleep windows depend on the stage.
  - Random poop and sickness rolls.
  - Evolution branches.
  - Death leads to a graveyard entry and a new egg.
- **Audio:** vendored **Tone.js** (square beep, MembraneSynth munch, short
  melodies), muted with the system.
- **Alerts:**
  - a tray attention dot;
  - a **browser tab title "(!) " prefix** while the tab is hidden;
  - a beep every 45 s.
- **Keys stored:** `yore-tama-state` (whole pet JSON) and
  `yore-tama-graveyard` (≤ 50 entries).

---

## 2. What Wren/Wrench supports today, and after G5

**How the claims were checked.** A throwaway bun test (deleted, never
committed) built a one-form project with `parseProject` and ran it through
`startTestRun` (`sdk/wren/runtime/test-run.ts`), the harness
`apps/wrench/samples.test.ts` uses. Results are marked:
- **P** — proven by that probe;
- **G5** — proven by G5's own tests on its branch;
- **API** — the generated API exists, but the probe could not exercise it
  headless;
- **✗** — missing (see §3).

| Capability | Wren API | Status | Probe evidence |
|---|---|---|---|
| Frame loop with delta time | `Canvas.animate = true`, `onUpdate {|e| e.elapsed, e.now }`, `refresh()` | P (set and subscribed) | `canvas.animate=true` |
| Fixed-step ticks / delays | `Timers.every(ms) {…}`, `Timers.after`, `TimerHandle.interval/enabled/cancel` | P | live timer listed |
| Vector/pixel drawing | `Painter`: rect/roundRect/oval/arc/circle/line/points/path/quad/image/imageRect/text, save/restore/translate/rotate/scale/skew/clip; `Paint` (stroke, cap, join, blend, shader, filters); `Gradient.halftone`; `Path` (+ boolean ops); `Bitmap.new(bytes)`; `Canvas.backing(w, h)` + pixelated; `Font.new("display", px)`; `measureText` | API (G4; runs on the program's drawing thread) | **e.painter is null in a test run** (gap A1) |
| Pixel-art LCD device | `LcdDevice.new()`, `screen()` → Canvas, `onAction {|e| e.action }` | API | — |
| Keys down **and** up, repeat flag | form `KeyDown`/`KeyUp` → `KeySample { kind, key, code, repeat, shift… }`, `preventDefault`/`consume` | P | `down:ArrowLeft:true,up:ArrowLeft` |
| Game keyboard on the desktop layer | made game's form gets every key, down and up; Escape is the desktop's | G5 (slice 3, Serpent) | — |
| Held-key release when focus leaves a window | `Widget.onFocusChange` / `onBlur` on the form; `Window.onSuspendedChange` | API — **verify in browser** (Asteroids/Glider/Pinball use global keyup + blur today) | — |
| Pointer move/press/buttons/drag | `Widget.onPointer {|e| e.phase, e.buttons, e.button, e.clientX, e.movementX… }`, `onPointerPress`, `onWheel` | API | — |
| Pointer lock (mouselook) | `Canvas.requestPointerLock/exitPointerLock/isPointerLocked`, `onPointerLockChange` | API | — |
| Keep keyboard on the canvas | `Canvas.keepFocused()` | P | — |
| Seeded RNG | core `import "random" for Random`, `Random.new(seed)` | P | `rng=true` |
| High scores / settings | `Prefs.get/set/remove/keys(app, key)` (JSON values, `yore.app.<app>.<key>`) | P | `prefs=120` |
| One-shot synthesized sfx | `Audio.tone({freq, endFreq, duration, volume, type: sine/square/sawtooth/triangle/noise, decay, at})`, `Audio.now()` | P | both tones recorded, noise included |
| Sound files | `Audio.play(bytes, {…})` → `Sound` | API (throws in a test run by design) | — |
| Raw sample stream | `Audio.stream(rate, channels)` → `SoundStream.write(list)` | API | — |
| General MIDI music (Tetris) | `Audio.synth()` → `Synth.playSong(bytes, {"loop": true})`, `pauseSong/resumeSong/stopSong`, `noteOn/off`, `program`; SoundFont follows Settings (`Audio.soundFontUrl()`) | API (`synth: Audio.synth: no synthesizer in a test run`) | — |
| Card table | `gui/card-table`: `CardTable.new()`, `felt`, `setPiles`, `place`, `moveCards`, `flip`, `dealAnimate`, `cancelDeal`, `removeCards`, `setCardState`, `shake`, `winWaterfall`, `setStatus`, `cardsIn`, `topCardOf`, `card`, `allCards`, `pileSnapshot`; events `onDragRequest` + `dragCards`, `onMove` + `rejectMove`, `onTap`, `onDoubleTap`, `onPileTap`, `onCardPress`, `onSound`; `Cards.CARD_W/CARD_H/BOARD_PAD/pyramidSlotPos`; `CardTableBar`, `CardTableButton` | P | `cards=1,s-1,2,W60` |
| Popover / toast with action / tray | `Toolkit.openPopover`, `Popover`; `Notify` + `Notification.onAction(label)`; `Tray.add/update({attention})/onClick/onContextMenu` | API | — |
| Window flags | `Form.new({"frame": {noResize, noMaximize, noTaskButton, minimized, minWidth, …}})`; `AppSpec.closeToTray`, `launch: "raise"` | API | — |
| Toolbar / status bar / menus | `gui/bars` `Toolbar`, `ToolButton`, `StatusBar`; form menus; `Menu` | API (every widget is a Wrench control since G1.5) | — |
| P2P rooms (Net Battle) | `Rooms.join(name)` → `Room.channel(n).send(data[, to])`, `onMessage`, `announce(value)` → `Announcement.update`, `onJoin/onLeave`, `peers()`, `peerId` | P for send (`got=[7]` across two runs); **announce did not reach the peer in the harness** (unverified) | — |
| Identity for lobby rows | `Identity.me()` (screen name, pubkey) | API | — |
| URL scheme / file types / verbs for a made app | `AppSpec.scheme`, `opens`, `openExts`, `verbs` + `Program.onUrl/onOpen`, `Apps.tell` | API | — |
| Made app kinds | `AppSpec.kind: app/game/wallpaper/saver`; game → desktop layer | G5 (slices 1–3) | — |
| Desktop grid / obstacles | `Screen.cell()`, `Screen.obstacles()` → `ScreenRect{left, top, width, height}` | G5 (slice 2) | — |
| Other apps' windows | `Apps.windows(id)` → `AppWindow{id, group, bounds, minimized}`, `setBounds`, `minimize`, `restore`, `focus` | API (no collapse/shade; see gap B6) | — |
| VM speed for game physics | — | P | ~**12.5 ms per simulated second** of pinball sub-steps (14,400 closest-point tests), i.e. ~0.2 ms/frame |

**Per-game reading of the matrix.**
- With gaps A1 and B1–B3 in place:
  - Reversi, Hearts, Solitaire, Snake, Glider and Pinball need nothing else.
  - The windowed halves of the toy games, and Asteroids, need nothing else.
- Some games are blocked by a specific gap:
  - Tetris: resources (B4).
  - Twin halves: pointer pass-through (B5) and obstacle identity/shade (B6).
  - Chopper, the card games and Egg: audio voices (B7).
  - Chopper's networking: the room namespace part of B1.

---

## 3. Gap list (deduplicated)

Gaps are grouped as **A** (tooling every rewrite needs first), **B**
(replacement and parity capabilities) and **C** (small items). Each entry
gives:
- **Need:** which games need it;
- **Design:** the proposed TS-side design and its generated binding;
- **Benefits:** who else gains;
- **Size:** S ≤ 1 day, M a few days, L about a week+.

### A1. A headless Painter in `startTestRun` — **first, no G5 dependency**

- **Need:** every rewrite. The probe proved `e.painter` is null for a
  Canvas Paint in a test run, and `TestRun.picture()` only reads
  PictureBox. G5 adds no painter to the harness either. Today a game's
  drawing cannot be unit tested, and the samples' Serpent test can only
  check state.
- **Design:**
  - Give `test-run.ts` a recording `Painter` for `Canvas` Paint and
    Update. It returns the same `PictureCommand[]` shape PictureBox
    produces, extended with the Painter ops.
  - Add `TestRun.paint(name)`: fire Paint, return the commands.
  - Add `TestRun.frame(name, elapsed)`: Update then Paint, for loop tests.
  - Text metrics come from the deterministic stub the help examples
    already use.
  - No binding change.
- **Benefits:** every Wrench Canvas program (Bouncer, Life, Warp, the
  coverage track's apps).
- **Size:** M.

### B1. Built-in made apps: a system app whose source is a Wrench project — **keystone**

- **Need:** all 15 (full replacement).
- **Today:** a made app is a `droplet:<stem>` record the user owns under
  `/Home/Library/Scripts/Droplets/`. Its category is derived from its kind
  (G5: game→`game`, wallpaper→`wallpaper`, app→`app`). It cannot take an
  existing id, sit in Games ▸ Beta, or carry help.
- **Design:** a registry entry can be backed by a project shipped in the
  repo:
  - Example: `apps/<id>/manifest.ts` has `wrench: () =>
    fetchText("./<id>.wrench")`, next to the usual label, icon, category,
    scheme, help and keywords.
  - The registry entry stays lazy: the project is fetched on first launch.
  - The made-app runtime (`sdk/wren/runtime/made-app.ts`,
    `madeVisualInstance`) runs it exactly as it runs a droplet, under the
    manifest's **fixed id**.
- **What the registration carries (data, no special cases):**
  - The **category** (`game-beta`, `wallpaper`), overriding G5's
    kind→category rule within the categories a kind may use.
  - The **scheme**.
  - The **help** path.
  - **Window defaults** (size, min size, flags), which a project can
    already declare per form.
- **Source is read-only.** "Open in Wrench" opens a copy under
  `/Home/Library/Wrench/`, the same as opening a sample.
- **Room namespace (fold-in).** A built-in app may join rooms in its own
  `yore-<id>` namespace. `sdk/net/rooms.ts:458-462` refuses a *program*
  any `yore-*` app id today. Chopper's lobby/match rooms are
  `yore-chopper-*`. The rule becomes "a program may use its own app id's
  namespace", which is generic, not a Chopper carve-out.
- **Already expressible (checked).** `WindowFrameOptions` has `minimized`,
  `noTaskButton`, `noResize`, `noMaximize`, `minWidth/minHeight`.
  `AppSpec.closeToTray` covers Egg's hide-on-close.
- **Benefits:** every future TS→Wrench migration on the coverage track
  (65 apps). Samples could become installable the same way.
- **Size:** L.

### B2. Twin registration: one project, two entries

- **Need:** snake, arkanoid, chomp, invaders, mines and walls. Each must
  keep **two** ids (`snake` as a desktop-layer game in the wallpaper
  picker, `snake-app` as a window in Games ▸ Beta) with shared rules.
- **Design (recommended):** `AppSpec.entries: [{ id, kind, category,
  startup }]`.
  - Each entry registers separately through B1 and starts its own startup
    form.
  - The program learns which entry launched it from `Program.entry()`,
    or simply from which form starts.
  - Make App writes every entry. Project Properties ▸ App lists them.
- **Alternative:** two projects sharing an F12 library (no new mechanism
  beyond libraries resolving for read-only built-in projects). Rejected as
  the default because one game would be three files that must be released
  together. See open question 1.
- **Benefits:** any made app with a desktop face and a windowed face (a
  clock with a wallpaper, a visualizer and its saver).
- **Size:** M (after B1).

### B3. One-time import of a replaced app's saved data

- **Need:** the games that stored anything:
  - Hearts and Solitaire: `yore-cards-meta`, `yore-cards-state`,
    `yore-cards-muted`.
  - Egg: `yore-tama-state`, `yore-tama-graveyard`.
  - Chopper: `yore.chopper.mute`.
- **Already preserved by keeping the ids (B1):** `yore.window-geoms`,
  `yore.wallpaper` and awareness.
- **Design:** a declarative `imports: { "<legacyKey>": "<prefsKey>" }` on
  the built-in registration (B1).
  - On first launch, the system copies each present legacy key into
    `Prefs` for that app id (`yore.app.<id>.<key>`), parsing JSON where
    the old value was JSON, then deletes the legacy key.
  - It is data on the app's own manifest. The mapping is deleted with the
    import once enough releases have passed.
- **Hearts and Solitaire share keys**, so a per-app import must split
  `yore-cards-meta.stats` by game and give `lastGame`/`spiderSuits` to
  Solitaire. Either the import grows a JSON-path selector (`"yore-cards-meta#stats.hearts"`),
  or both apps read one shared namespace. See open question 2.
- **No value changes needed.** `CardSpec` savegames are already the
  generated value shape (documented as "unchanged from the pre-widget
  format").
- **Benefits:** every TS→Wrench migration that has user data.
- **Size:** S–M.

### B4. Project resources: bytes shipped with a project

- **Need:** Tetris (`music/tetris-theme-a.mid`). It is the only one of the
  15 that loads a file; every sprite in the other games is inline code
  data.
- **Today:** `Program.path()` + `Files.readBlob` works only when the
  project has a folder of its own. A made app is a single record, so Make
  App carries no resource files.
- **Design:** a project `resources:` table (name → stored bytes, kept as
  separate VFS records beside the project so the YAML stays text), and
  `Program.resource(name) as Bytes`.
  - A built-in app (B1) resolves names against its repo folder.
  - A user's made app carries them in its record.
  - Wrench gets a Resources panel (add a file, rename, remove).
- **Benefits:** every image- or sound-bearing made app (Bitmap sprites,
  `Audio.play` sfx, PictureBox pictures); much of the coverage track.
- **Size:** M.

### B5. Desktop-layer pointer pass-through, with global pointer samples

- **Need:** all six twin halves keep the windows beneath usable. Arkanoid,
  invaders, mines and walls also read the pointer themselves.
- **Today:**
  - G5's game layer takes the pointer (`pointer: "auto"`) for made games.
  - The TS twins (still, after slice 5) mount with `pointer: "none"` and
    read `onGlobalPointerStream`, whose samples say
    `overInteractiveChrome`, so a click on a window both reaches the
    window and is ignored by the game.
  - The Mines twin also captures right-click in capture phase to stop the
    desktop's context menu over its cells.
- **Design:**
  - Add `AppSpec.pointer: "own" | "desktop"` for a game entry.
  - On `"desktop"`, the layer is pointer-transparent and the program gets
    `Screen.onPointer {|e| … }`: a generated stream of a closed
    `DesktopPointerSample { phase, button, buttons, x, y, overChrome }`,
    not DOM events, for as long as the program runs.
  - A program can claim a right-press it handles (`e.consume()`, recorded
    like `KeySample.consume`). The layer then suppresses the desktop menu,
    but only when `overChrome` is false.
- **Benefits:** any interactive wallpaper (made Life with click-to-seed,
  painting wallpapers).
- **Size:** M. Depends on G5 slices 1 and 5 (`desktop-layer.ts`).

### B6. Obstacle identity, and window shade

- **Need:**
  - Chomp's twin rebalances pellets **per obstacle id**.
  - Arkanoid's twin **collapses** a hit window and nudges its whole
    group.
- **Today:** `ScreenRect` is bare geometry. `AppWindow` has `setBounds`,
  `minimize` and `restore`, but no collapse, and nothing links a rect to a
  window.
- **Design:**
  - `ScreenRect` gains `id` (stable while the obstacle exists), `kind`
    (`"window" | "taskbar" | "icon"`) and `window` (`AppWindow or Null`).
  - `AppWindow` gains `collapsed` with `collapse()`/`expand()`, generated
    from the window system's existing collapse command.
  - Group nudging is `Apps.windows` + `setBounds` over the members sharing
    `group`, so it is the program's code, not a new API.
  - A wallpaper moving other apps' windows is the program's own visible
    act through public API, like any script calling `AppWindow.setBounds`.
    It is not hidden UI driving.
- **Benefits:** window-aware wallpapers and desktop toys; scripts tidying
  windows.
- **Size:** S–M. Depends on G5 slice 2 (`sdk/system/screen.ts`).

### B7. Audio voices: filtered, continuous, modulated

- **Need:**
  - Chopper: a looped rotor noise whose gain and low-pass cutoff follow
    speed every frame, plus band-pass noise one-shots.
  - Hearts and Solitaire: pink/band-passed noise flips, two-oscillator
    "place".
  - Egg: Tone.js MembraneSynth munch and short melodies.
  - Glider: low-passed noise vent.
- **Today:** `ToneOptions` has no filter, no second oscillator, and no
  handle to change a sounding note. `SoundStream` from Wren could
  synthesize anything, but writing ~44k samples/s from the VM costs CPU on
  the program's thread and adds latency (measure before choosing it; not
  recommended).
- **Design:**
  - `ToneOptions` gains `filter: {type: lowpass/highpass/bandpass, freq,
    endFreq, q}` and `noise: "white" | "pink"`.
  - `Audio.voice(options) as Voice` returns a held, possibly looping voice
    with `set({freq, volume, filterFreq}, rampSeconds)` and `stop()`. It
    stops when the program ends.
  - A percussive envelope (`attack`, `decay`, `sustain`, `release`) covers
    the MembraneSynth sound with a pitch drop (`endFreq`).
  - Everything plays through the master gain (Chopper's bypass is a bug,
    not parity).
  - All of it lives in `sdk/system/audio.ts` over the existing platform
    buses.
- **Benefits:** Beat Box-style samples, game sfx generally, the
  Oscilloscope sample.
- **Size:** M.

### C. Small gaps

- **C1. Made-app help.** `AppSpec.help` (Markdown in the project, or a
  resource via B4) opens in Help like `manifest.help`. Built-ins take
  their `help.md` through B1. Size S. Benefits all made apps.
- **C2. Deterministic `Random` for parity screenshots.** The e2e parity
  scripts (`retained-toy-shell.mjs`, `retained-hearts.mjs`, …) seed
  `Math.random`. A made program's unseeded `Random.new()` should take its
  seed from a test flag (`?seed=` or
  `localStorage["yore.wren.randomSeed"]`). Size S. Benefits all e2e
  visual checks of made apps.
- **C3. Tab-title attention.** Egg writes `document.title` itself. Make it
  system-side and generic: while any tray icon has `attention` and the tab
  is hidden, the shell prefixes the tab title. Egg's rewrite then only
  sets `Tray.update(id, {"attention": true})`. Size S.
- **C4. Verify, don't build: held keys across blur in a window.**
  Asteroids, Glider and Pinball rely on global keyup and window blur to
  release held keys. Wren has form KeyUp (P), `onFocusChange`/`onBlur` and
  `onSuspendedChange` (API). Confirm in a browser that a form gets KeyUp
  while a `keepFocused` Canvas holds focus, and a focus-lost event when
  the user clicks another window. Only if either fails is it a gap (a
  generic "keys released" event on focus loss). Size S to check.
- **C5. Verify announce delivery in the harness.** `RoomChannel.announce`
  did not reach the second run in the probe, though `send` did. Determine
  whether `createTestRoomHub` replays announcements to peers already
  present. Chopper's lobby depends on announce. Size S.

---

## 4. Build order (PRs to `wrench-integration`)

**G5 status.** G5 holds these files until its slices land: slice 1 is #1367
(open); slices 2–5 are branches `g5-2-wallpaper` … `g5-5a-toys`, stacked
on it.
- `sdk/system/screen.ts`, `sdk/system/wallpaper.ts`,
  `sdk/system/wallpaper/internal/desktop-layer.ts`
- `sdk/system/apps.ts`
- `sdk/system/scripting/internal/droplet-manifest.ts`, `sdk/wren/droplets.ts`
- `sdk/wren/runtime/{made-app,runtime,run-view,project-model}.ts`
- `apps/wrench/project-properties-view.ts`
- `sdk/lib/toy-shell.ts` and `sdk/lib/toy-shell/**`
- all eight toy game directories (`apps/{snake,arkanoid,chomp,invaders,mines,walls,asteroids,tetris}/`)
- the four savers
- `sdk/gui/internal/window-drawing.ts`, `sdk/platform/z-bands.ts`

**#1368** (main→integration sync, Canvas/Brush/shell) has already merged
(base of this survey).

| # | Slice | Depends on | Touches (conflict risk) |
|---|---|---|---|
| 1 | **A1** headless Painter in `startTestRun` | nothing | `sdk/wren/runtime/test-run.ts` only. Safe to start now, in parallel with G5. |
| 2 | **C5 + C4** checks (harness announce; browser held-key/blur check) | nothing | test files only; may produce no code |
| 3 | **B1** built-in made apps (+ room namespace rule, + C1 help) | G5 slices 1 and 3 merged (`made-app.ts`, `droplet-manifest.ts`, `apps.ts`, `AppSpec.kind`) | `sdk/system/apps.ts`, `droplet-manifest.ts`, `made-app.ts`, `project-model.ts`, `sdk/net/rooms.ts`. Prove it on a sample, not a game. |
| 4 | **B3** legacy data import | B1 | registry/boot path only |
| 5 | **B2** twin entries | B1; G5 slice 2 (wallpaper kind) | `project-model.ts`, `droplet-manifest.ts`, Project Properties |
| 6 | **B6** obstacle identity + window shade | G5 slice 2 (`screen.ts`) | `sdk/system/screen.ts`, `sdk/system/scripting/apps.ts`, regenerated bindings |
| 7 | **B5** desktop pointer pass-through + `Screen.onPointer` | G5 slices 1 and 5 (`desktop-layer.ts`, toy-shell pointer path) | `desktop-layer.ts`, `screen.ts`, `project-model.ts` |
| 8 | **B4** project resources | B1 (built-in resolution) | `project-model.ts`, `made-app.ts`, Make App, Wrench Resources panel |
| 9 | **B7** audio voices | nothing technically; scheduled after the replacement path | `sdk/system/audio.ts`, `sdk/platform/audio.ts`, regenerated bindings |
| 10 | **C2, C3** | B1 for C2's made-app path; nothing for C3 | small |

**Per game, what must land first.** These are prerequisites only; no
rewrite schedule is implied.

| Game(s) | Needs |
|---|---|
| Reversi, Hearts (minus sfx), Solitaire (minus sfx), Glider, Pinball, Snake-app, Asteroids | A1, B1 |
| Card games' sfx and saved games | B3, B7 |
| Toy twins | B2, B5, B6 |
| Tetris | B4 |
| Chopper | B1 (namespace), B7 |
| Egg | B3, B7, C3 |

---

## 5. Open questions for Eric

1. **Twin shape.** Should a twin be one project with two `entries` (the
   recommendation in B2) or two projects sharing an F12 library?
2. **Hearts and Solitaire data.** They already share the generated
   `gui/card-table` API, so the widget is not the question. The question is
   their *project and storage*:
   - one shared "Cards" library for the deck, sfx and stats code;
   - one shared Prefs namespace (`cards`) versus each app importing its
     own slice of `yore-cards-*` (B3's split).
3. **Known TS bugs: reproduce or fix?**
   - Spider resets `completed` on resume, so the game can't be won.
   - Hearts' AI checks for rank 14 although aces are low.
   - Physics is frame-rate dependent in Glider, Pinball and Chopper.
   - Chopper's joiner can't order units.
   - Chopper bypasses the master volume.
   - Invaders' status goes stale after a click restart.

   The recommendation is to fix them all and record each fix in the
   rewrite's parity checklist, so the reference screenshots are compared
   knowingly.
4. **Escape in a windowed toy game.** It only hides the window and leaves
   the game running. Is that parity, or should the rewrite quit or pause
   (closer to how every other window behaves)?
5. **Resources storage (B4).** Should resources be separate VFS records
   beside the project (recommended; keeps the YAML text), or embedded in
   the `.wrench` file?
