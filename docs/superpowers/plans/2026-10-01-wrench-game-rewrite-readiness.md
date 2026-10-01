# Wrench game-rewrite readiness — survey and gap plan

**Goal.** Each TypeScript game in Start ▸ Games ▸ Beta (`category:
"game-beta"`) will be rewritten as a Wrench project, and that project will
**replace** the TypeScript app completely. The TS app is deleted, wallpaper
twin included. This document covers only the capabilities those rewrites
need: what exists, what is missing, and the order to build the missing
pieces. **It does not plan or schedule the rewrites themselves.**

Decisions are listed in §5. In short:
- There is no launcher or data back-compat.
- Twins are one project with two entries.
- Hearts and Solitaire are replaced by one new Card Games app.
- Escape in a windowed toy game quits.
- Known bugs are fixed and listed.
- The gaps are built after the post-G5 release PR.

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
- **No back-compat.** This rules out launcher aliases, retired ids and
  saved-data migration.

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
  **Intentional change in the rewrites:** Escape quits, like closing the
  window (decision 4, §5).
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

Hearts and Solitaire are removed. A new **Card Games** app
(`card-games`) holds both games (decision 3, §5). Their inventories stay
separate because each is behaviour Card Games must match. The storage keys
listed below are facts about the TS apps; nothing is imported from them.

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
| Other apps' windows | `Apps.windows(id)` → `AppWindow{id, group, bounds, minimized}`, `setBounds`, `minimize`, `restore`, `focus` | API (no collapse/shade; see gap B5) | — |
| VM speed for game physics | — | P | ~**12.5 ms per simulated second** of pinball sub-steps (14,400 closest-point tests), i.e. ~0.2 ms/frame |

**Per-game reading of the matrix.**
- With A1 and B1 in place:
  - Reversi, Glider, Pinball, Asteroids and the windowed toy games need
    nothing else.
- Some games are blocked by a specific gap:
  - Tetris: resources (B3).
  - Twin halves: B2, plus pointer pass-through (B4) and obstacle
    identity/shade (B5).
  - Chopper, Card Games and Egg: audio voices (B6).
  - Chopper's networking: the room namespace part of B1.

---

## 3. Gap list (minimum to make the rewrites possible)

Each entry gives the games that need it, the minimum design (a TS
widget/service under a public `sdk/` path with a generated binding), and a
size: S ≤ 1 day, M a few days.

### A1. Headless Painter in `startTestRun` (first slice)

- **Need:** every rewrite. The probe showed `e.painter` is null for a
  Canvas Paint in a test run, and `TestRun.picture()` reads only
  PictureBox, so a game's drawing can't be unit tested.
- **Design:** a recording `Painter` for `Canvas` Paint/Update in
  `test-run.ts` (the `PictureCommand` shape extended with the Painter ops),
  plus `TestRun.paint(name)` and `TestRun.frame(name, elapsed)`. No binding
  change.
- **Size:** M.

### B1. Built-in made apps

- **Need:** all 15 rewrites ship as system apps.
- **Design:**
  - A registry manifest can be backed by a project in the repo:
    `apps/<id>/manifest.ts` with `wrench: () => fetchText("./<id>.wrench")`.
  - The manifest also carries the usual label, icon, category, scheme,
    help and keywords.
  - The made-app runtime runs the project under the ids the project
    declares (its entries, B2), with the declared category (`game-beta`,
    `wallpaper`) instead of G5's kind→category rule. Registration stays
    lazy.
  - The source is read-only; "Open in Wrench" opens a copy.
  - A built-in app may join rooms in its own `yore-<id>` namespace.
    `sdk/net/rooms.ts:458-462` refuses programs any `yore-*` id today;
    Chopper needs this.
- **Not included:** no aliases, no hidden ids, no preserved paths or
  schemes for retired ids. A built-in app has exactly the ids it declares.
- **Size:** M–L.

### B2. Two entries in one project (twins)

- **Need:** the six twins — one project with a desktop-layer game entry
  (wallpaper picker) and a window entry (Games ▸ Beta).
- **Design:**
  - `AppSpec.entries: [{ id, label, kind, category, startup }]`.
  - Each entry registers through B1 and runs its own startup form as its
    own instance.
  - The program knows which entry it is by which form started. No new
    Program API.
- **Size:** S–M (after B1).

### B3. Project resources

- **Need:** Tetris's `.mid`, the only file any of the 15 loads.
- **Design:** `Program.resource(name) as Bytes` reads `name` from the
  folder beside the project file. In Wrench that is the project's folder;
  for a built-in app it is its repo folder.
  - Make App copying resources into a user's made app is not needed for
    the rewrites and is left out.
- **Size:** S.

### B4. Desktop-layer pointer pass-through

- **Need:**
  - All six twin halves must leave the windows beneath usable.
  - Arkanoid, invaders, mines and walls also read the pointer.
  - Mines claims right-clicks.
- **Design:**
  - An entry option `pointer: "desktop"` makes the layer
    pointer-transparent (G5's toy twins already mount that way).
  - The program gets `Screen.onPointer {|e| … }`, a closed sample
    `{ phase, button, buttons, x, y, overChrome }`.
  - `e.consume()` on a right press suppresses the desktop menu when
    `overChrome` is false.
- **Size:** M.

### B5. Obstacle identity and window shade

- **Need:**
  - Chomp's twin moves pellets per obstacle id.
  - Arkanoid's twin collapses a hit window and nudges its group.
- **Design:**
  - `ScreenRect` gains `id`, `kind` and `window` (`AppWindow or Null`).
  - `AppWindow` gains `collapse()` and `expand()`.
  - The group nudge is program code over `Apps.windows` + `setBounds`.
- **Size:** S–M.

### B6. Audio voices

- **Need:**
  - Chopper's rotor: a looped noise whose gain and cutoff follow speed.
  - Filtered or pink noise one-shots for Card Games, Chopper and Glider.
- **Design:**
  - `ToneOptions` gains `filter: { type, freq, endFreq, q }` and `noise:
    "white" | "pink"`.
  - `Audio.voice(options) as Voice` adds a held voice with `set({ freq,
    volume, filterFreq }, rampSeconds)` and `stop()`. It plays through the
    master gain and stops when the program ends.
  - Egg's Tone.js sounds map onto `tone` with `endFreq`/`decay`.
- **Size:** M.

### Checks (no build expected)

- **Held keys across blur.** Confirm in a browser that a form gets KeyUp
  while a `keepFocused` Canvas holds focus, and a focus-lost event
  (`onFocusChange`) when another window is clicked. Asteroids, Glider and
  Pinball rely on this. It is only a gap if it fails.
- **`announce` in the harness.** It did not reach the second run in the
  probe, though `send` did. Confirm `createTestRoomHub` delivers
  announcements; Chopper's lobby uses them.

**Parity differences accepted rather than built:**
- Egg's browser-tab "(!)" prefix. The rewrite uses `Tray.update(id,
  {"attention": true})`.
- No seeded-RNG test flag. Parity screenshots of random games are compared
  by eye.

---

## 4. Build order (PRs to `wrench-integration`)

The wrench-integration→main release PR opens right after G5. These slices
are built after that, on the post-release branch with G5 merged.

| # | Slice | Depends on |
|---|---|---|
| 1 | **A1** headless Painter | nothing |
| 2 | Checks (held keys, announce) | nothing |
| 3 | **B1** built-in made apps (+ own room namespace) | G5 |
| 4 | **B2** two entries | B1 |
| 5 | **B3** resources | B1 |
| 6 | **B5** obstacle identity + window shade | G5 slice 2 (`screen.ts`) |
| 7 | **B4** desktop pointer pass-through | G5 slices 1 and 5 (`desktop-layer.ts`) |
| 8 | **B6** audio voices | nothing technically |

**Per game, what must land first.** These are prerequisites only, not a
rewrite schedule.

| Game(s) | Needs |
|---|---|
| Reversi, Glider, Pinball, Asteroids, the windowed toy games | A1, B1 |
| Card Games (`card-games`) | A1, B1, B6 |
| Toy twins | B2, B4, B5 |
| Tetris | B3 |
| Chopper | B1 (namespace), B6 |
| Egg | B1, B6 |

---

## 5. Decisions (2026-10-01)

1. **No launcher back-compat.**
   - Each rewrite is a new built-in app with exactly the ids it declares.
     Retired ids, their Apps-folder paths, schemes and shortcuts are not
     kept.
   - Saved data is not imported: no `yore-cards-*`, `yore-tama-*` or
     `yore.chopper.mute` migration. This is consistent with Wrench's no
     format migrations rule.
2. **Twins:** one project, two entries (B2). Desktop and window are two
   faces of one app.
3. **Hearts and Solitaire are removed.** A single new **Card Games** app
   (`card-games` / "Card Games") holds Hearts and Solitaire's four variants
   and opens the last game played. `cards` stays the address book. It needs
   no gap beyond A1, B1 and B6: `gui/card-table` covers both games.
4. **Escape in a windowed toy game quits** the app, like closing its
   window. This is an intentional change from the TS games, which only hid
   the window and left the loop running. No capability is needed.
5. **Known TS bugs are fixed, and each fix is listed** in the rewrite's
   parity checklist:
   - Spider resets `completed` on resume.
   - Hearts' AI checks for rank 14 although aces are low.
   - Glider, Pinball and Chopper physics depend on frame rate.
   - Chopper's joiner can't order units.
   - Chopper bypasses the master volume.
   - Invaders' status goes stale after a click restart.
6. **Resources sit beside the project** (B3).
7. **Timing:** gaps are built after the post-G5 release PR (§4).

No blocking questions remain.
