# pc-ui v2 — Phase 8: Long Tail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 9 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 8; §"pc-os/wallpaper"/"screensaver"/"net-fs"/"net-web"/"wren"/"buddies"/"audio"/"midi"/"llm"/"worker"/remaining facades; §"App kinds → wallpaper/screensaver/game"; §App-shape frames → toy-shell).
>
> **Assumes Phases 0–7 landed:** the full widget catalog + the document/collab/data stack + Canvas-primitive Skia paint + ~14 `pc-os/*` facades. **The catalog is settled** — Phase 8 should be largely mechanical (spec §Phase 8). This plan is therefore a **repeatable recipe + the remaining-service-facade build-out + a categorized app inventory**, not 40 hand-written task lists. Each app is one pass through the matching template; build them in any order, one app per branch/commit.

**Goal:** Port the remaining ~40 apps and finish the `pc-os/*` facade surface, so the v2 desktop reaches feature parity with v1 (minus the canvas-rendering apps, which wait for the separate canvas spec). Ship the remaining service facades; port each windowed app, wallpaper, screensaver, and net app through its template; and triage the canvas-dependent apps as out-of-scope-here.

**Architecture:** Same as every prior phase — each app's `App()` runs once in its SES compartment, imports only `pc-ui`/`pc-os/*`/`pc-os-widgets/*`, returns a widget tree. Wallpapers/screensavers return a single root widget the system mounts in the desktop-background / idle-overlay slot (spec §App kinds). Net apps consume `pc-os/net-fs`/`net-web`/`wren`. The work is repetitive; the value is in the templates being followed exactly (so the 40th app looks like the 1st) and in **not silently skipping** apps that turn out to need a missing widget/variant — those trigger a small catalog addition, logged.

---

## Part A — Remaining `pc-os/*` service facades

Each is a thin facade over a carried v1 module (spec §"What carries over" table), built with the **service-facade pattern** from Phase 2 (move-don't-rewrite the impl under `js/system/services/`; export exactly the spec surface; add to `js/system/module-map.ts`; bun-test the exported shape + leaf logic). Build these **first** (apps depend on them). One commit per facade.

For **each** of the facades below, run the cycle: **(a)** carry the v1 impl under `js/system/services/`; **(b)** failing test asserting the spec's exported surface; **(c)** implement the facade + add to module map; **(d)** test passes; **(e)** commit `feat(phase-8): pc-os/<name> facade`.

- [ ] **`pc-os/bus`** ← `js/bus.js` — `on(topic,handler)`/`emit(topic,payload)`.
- [ ] **`pc-os/time`** ← `js/time.js` — `now()` + mockable timers (`setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`). (May already exist from a P4 carry.)
- [ ] **`pc-os/lifecycle`** ← registry hooks — `onBeforeQuit`/`onPageHide`/`quit`. (Phase 0 stubbed it; replace the stub with the real per-compartment-scoped impl.)
- [ ] **`pc-os/clipboard`** ← `js/clipboard.js` — `readText`/`writeText`/`read`/`write`/`readImage`/`writeImage`/`readHtmlOrText`/`readFiles`/`hasType`.
- [ ] **`pc-os/tray`** ← `js/taskbar/tray.js` — `register`/`update`/`unregister`/`flashActivity`/`has` + the `TrayIcon` effects widget (P1 catalog; wire it here if deferred).
- [ ] **`pc-os/menu`** ← `js/menu.js` — `openMenu`/`openContextMenu`/`closeAllMenus` (imperative entry to the same renderer the declarative Menu uses).
- [ ] **`pc-os/window`** ← `js/window-clusters.js` + window-manager — `bringToFront`/`close`/`listOpen`/`getCluster`.
- [ ] **`pc-os/keyboard`** ← `js/keyboard.js` — `register({keys,scope,when,action,preventDefault})` + the `KeyboardShortcut` effects widget.
- [ ] **`pc-os/audio`** ← `js/audio.js` — `getAudioCtx`/`getMasterGain`/`loadScript`/`loadWorklet` + `playMedia`/`MediaController`/master volume + the `Audio` effects widget.
- [ ] **`pc-os/midi`** ← `js/midi-fluidsynth.js` — `createFluidSynth(opts?)` (independent instances on a shared soundfont).
- [ ] **`pc-os/media`** ← `navigator.mediaDevices` facade — `getUserMedia`/`enumerateDevices`/`getDisplayMedia` (SES blocks the raw API).
- [ ] **`pc-os/buddies`** ← `js/buddies/{net,presence,protocol,sounds,debug}.js` — the full roster/presence/IM/chat-room/crypto/sounds surface (spec §pc-os/buddies). Larger; bun-test the leaf crypto + protocol, Playwright/PR-preview the live presence.
- [ ] **`pc-os/wallpaper`** ← `js/canvas-grid.js` + `js/desktop-obstacles.js` — `list`/`getActive`/`setActive`/`getObstacleMask`/`gridCellSize`(10)/`onObstaclesChange`.
- [ ] **`pc-os/screensaver`** ← `js/screensaver-orchestrator.js` — `list`/`getActive`/`setActive`/`getIdleSeconds`/`setIdleSeconds`/`preview`.
- [ ] **`pc-os/net-fs`** ← `js/net-fs/` — `publish`/`subscribe`/`transfer`/`cancel`/`progress`/`library`/`partials`.
- [ ] **`pc-os/net-web`** ← `js/net-web/` — `publish`/`resolve`/`fetch`/`config`.
- [ ] **`pc-os/wren`** ← `js/wren/` (+ `vendor/wren/`) — `createVM(opts?) → {interpret,call,bindForeign,dispose}`.
- [ ] **`pc-os/llm`** ← `vendor/web-llm/` — `listModels`/`createEngine` (worker-backed).
- [ ] **`pc-os/worker`** ← system worker spawn — `spawn(scriptUrl,opts) → WorkerProxy` (structured-clone RPC; SES blocks raw `Worker`). **Note** spec §pc-os/worker open item: whether the worker realm inherits SES lockdown is a Phase-0 spike outcome — apply that decision here.

---

## Part B — Templates

### Template W — Windowed app (the common case)

For each windowed app: one branch, this loop. **Business logic carries from v1; UI is rewritten against the catalog.**

- [ ] **1. Read the v1 app** under `js/apps/<id>/` (the to-be-replaced source) to extract: the business logic (keep), the window/manifest config (translate to the v2 `Window`/manifest), and the UI structure (rewrite as widgets).
- [ ] **2. Manifest** — `js/apps/<id>/manifest.ts` with `id/title/icon/kind/category` (+ `opens`/`creates`/`group`/`schemes`/`trayIds`/`plugins` as the app needs).
- [ ] **3. Carry pure logic** into a co-located `*.ts` (e.g. `engine.ts`/`model.ts`) and **bun-test it headless** (the project's leaf-logic rule).
- [ ] **4. Write `index.tsx`** — `App()` returning the `Window` tree composed from the catalog. Singleton / `instanceKey` / multi-window per the app's nature. Use the established widgets; reach for `styled()`/inline `style:{}` only for genuinely-incidental cases. **If a needed widget variant is missing, add it to the catalog widget** (with a spec-page entry) rather than papering over — log the addition.
- [ ] **5. Wire services** — `pc-os/*` for I/O; `pc-os/intent.onReceive` for launches/deep-links; `onBeforeQuit` for teardown (audio/timers stop here, not in hide — CLAUDE.md app model).
- [ ] **6. Verify** — Playwright smoke (launch via registry, no console errors, key nodes present); **screenshot** (before = v1 if a visual comparison helps, after = v2) via SendUserFile; `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs` green.
- [ ] **7. Spec-page** — add any new widget/variant entries surfaced by this app.
- [ ] **8. Commit** `feat(phase-8): <id> app`.

### Template P — Wallpaper

- [ ] **1. Manifest** `kind:"wallpaper"`, `preview` still image. No task button / Start-menu entry (Settings-only).
- [ ] **2. `App()` returns a single root** (typically a `Canvas` painting via Skia, or an animated `Box` tree). The system mounts it as the desktop background (canvas-grid layer z-index 0).
- [ ] **3. Avoid windows** — consume `pc-os/wallpaper.getObstacleMask()` / `onObstaclesChange` to skip painting over windows; snap entities to `gridCellSize` (10).
- [ ] **4. Theme-aware** — pull colors from the theme object (`theme.fill` etc.) so it flips with light/dark (CLAUDE.md layout rules).
- [ ] **5. Verify** (Settings → pick wallpaper → it mounts behind windows), screenshot, gate, commit.

### Template S — Screensaver

- [ ] Like Template P but `kind:"screensaver"`; mounts as a full-screen overlay on idle; **any user input closes it** (system-handled); mutually exclusive with other screensavers. Verify via `pc-os/screensaver.preview(id)`.

### Template T — Toy-shell wallpaper

- [ ] The 6 toy games (Snake, Arkanoid, Chomp, Invaders, Walls, Turing) port through the carried `js/lib/toy-shell.js` frame (`buildToyShell`/`makeWallpaperHost`) as **wallpapers** (spec §Phase 8 explicitly ports these here). Carry `toy-shell.js`; each toy is a thin host over it. (Their full canvas-*backend* rendering is the separate canvas spec — but the DOM/toy-shell wallpaper versions port now.)

### Template N — Net app

- [ ] Template W plus the net service: **Wire** → `pc-os/net-fs`; **Weave** → `pc-os/net-web` + `pc-os/wren`; **Surf** → `pc-os/net-web` + `Webview` (foreign-page rendering through the `onLoad` seam). P2P discovery/multi-peer paths verify on the **PR-preview deploy** (can't run in the sandbox — CLAUDE.md).

---

## Part C — App inventory (remaining ~44) + which template

> Grounded in the current `js/apps/` tree (54 apps; Phases 2–7 cover filer, calc, text, mail, page, sheet, calendar, viewer, hearts, solitaire). **Triage each on contact** — the category below is a starting guess from the v1 app; confirm against the v1 source before porting.

**Template W (windowed, DOM):** `clock`, `glyphs` (ListView grid — 2000 tiles, the virtualization win), `internals` (Table + Tree), `tasks`, `stickies` (AppRoot theme override — note-paper chrome), `settings-screensaver`, `settings-sharing`, `groove` (audio), `butler` (`pc-os/llm` + `pc-os/worker`), `scribe`, `server`, `buzz`, `egg`, `flick`, `reversi` (board game — DOM grid), `amp` (cluster windows + audio — **the viz canvas waits for the canvas spec; ship the player/playlist/EQ now, viz stub**).

**Template N (net):** `wire` (net-fs), `weave` (net-web + wren), `surf` (net-web + Webview).

**Template P (wallpaper):** `conway`, `mandelbrot`, `sonar`, `starfield`, `pipes`, `bouncing-logo`.

**Template S (screensaver):** `snow`, `matrix`, `flying-toasters`.

**Template T (toy-shell wallpaper):** `snake`, `arkanoid`, `chomp`, `invaders`, `walls`, `turing`.

**Needs triage (classify on contact):** `crosshair` (overlay effect?), `cards` (shared card frame — likely folds into `js/lib/card-engine` from Phase 7, not a standalone app), `cam` (`pc-os/media` + a canvas filter pipeline — **filter pipeline waits for canvas spec; the capture/preview ships now**).

**DEFERRED to the canvas spec (`2026-05-31-pc-ui-canvas-design.md`) — do NOT port here:** `doom` (WASM/WebGL behind `Webview.onLoad`), `pinball`, `mines`, `tetris`, `asteroids`, `paint` (full paint surface), `slide` (stage canvas), and `amp`'s spectrum viz. Spec §"Canvas-rendering apps". **Log them as explicitly skipped** (don't silently omit — leave a tracking note so the canvas-spec work picks them up).

---

## Part D — Completeness sweep (end of phase)

- [ ] **Inventory reconciliation** — list every `js/apps/<id>/` that exists on v1 vs ported on v2 vs deferred-to-canvas-spec. No app silently dropped. (Spec §"No silent caps" principle.)
- [ ] **Catalog-additions log** — collect every widget/variant added during the long-tail port (the "missing variant" cases from Template W step 4). Confirm each has a spec-page entry + test.
- [ ] **Visual-diff baseline refresh** — run `scripts/visual/` across all ported apps; the report is the v2 baseline.
- [ ] **Full gate** — `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs` green across the whole tree; lint confirms **zero** `document.*`/`window.*` in any `js/apps/**`.
- [ ] **Commit** `chore(phase-8): long-tail port complete + inventory reconciliation`.

---

## Self-review (against spec §"Rollout → Phase 8")

- **Remaining 30+ apps, mechanical** → Part B templates + Part C inventory. ✓ (The spec says "should be mechanical" — this plan is a recipe, not 40 bespoke task lists, matching that intent and the project's anti-overplanning rule.)
- **Visual-regression apps not in the POC: Notes, Tasks, Groove, Settings, etc.** → covered under Template W (Tasks/Groove/Settings present; "Notes" maps to the `notes`-type document app — if a standalone Notes app is wanted beyond Text/stickies, it follows Template W). ✓
- **Net apps (Wire/Weave/Surf) port to net-fs/net-web/wren** → Template N + Part A facades. ✓
- **Wallpapers + toy-shell wallpapers port through pc-os/wallpaper** → Templates P + T + the `pc-os/wallpaper` facade. ✓
- **Remaining service facades** → Part A (the ~19 not built in P2–P7). ✓
- **Canvas-rendering apps wait for the canvas spec** → Part C "DEFERRED" + Part D logs them, not silently dropped. ✓

**Open ambiguity flagged:** the spec lists toy shells **both** under Phase 8 (as wallpapers) **and** under "Canvas-rendering apps" (wait for canvas spec). Resolution taken here: the **DOM/toy-shell-frame wallpaper** versions port now (Template T, per the explicit Phase 8 bullet); their canvas-backend rendering is the canvas spec's concern. If that reading is wrong, defer Template T to the canvas spec — confirm with the spec owner on contact.

**This completes the 9-phase plan set.** Phase 0 (foundation) is the only one with hard spikes; Phases 1–8 consume the resolved `pc-ui`/`pc-os` surface. Each plan is independently executable once its predecessor lands.
