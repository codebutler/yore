# #627 Phase 3 — capability hosts: design (REVIEW GATE: Eric, before any fleet)

Per the epic's locked decisions 4 & 7, this section must be approved before
the Phase 3 fleet touches code. It is grounded in the full 103-driver survey
(PR #723): 77 files are blocked on missing primitives — canvas2d 27 (landed),
**keyboard-event-data 22**, selection-range 8 (Phase 5), wheel/touch 7,
media-element 6, mutation-observer 6, svg 5, pointer-lock 5, audio-context 5,
emscripten 2 (plus the whole engine cluster hiding under "other").

The end state this designs toward (from the epic): drivers cease to exist,
`tsconfig.drivers.json` → zero, **no DOM type or DOM `Event` crosses upward —
engine hosts and games included** (decision 5), and programs compose toolkit
widgets + capability seams only.

---

## 1. Typed input events — the decision-5 vocabulary

The single highest-leverage primitive: 22 files blocked on keyboard data, 7 on
wheel/touch, 5 on pointer lock — and every host below consumes these payloads.
All live in `sdk/platform/dom.ts` beside `PointerSample`, same idiom.

```ts
/** One key transition. `key`/`code` are the DOM strings, but the TYPE is
 *  ours — no KeyboardEvent crosses upward. */
export interface KeySample {
  readonly kind: "down" | "up";
  readonly key: string;      // logical: "a", "ArrowLeft", " ", "Escape"
  readonly code: string;     // physical: "KeyA", "Space" (SDL/engines key off this)
  readonly repeat: boolean;
  readonly shift: boolean; readonly alt: boolean;
  readonly ctrl: boolean; readonly meta: boolean;
  /** Consume: preventDefault + stopPropagation. A method, not the event. */
  consume(): void;
}

export interface WheelSample {
  readonly x: number; readonly y: number;        // client coords
  readonly dx: number; readonly dy: number;      // normalized to pixels
  readonly shift: boolean; readonly ctrl: boolean;
  consume(): void;
}

/** Free pointer stream (down/move/up/cancel — NOT the capture-drag loop
 *  onDrag already provides). Games that hit-test and paint per-move use
 *  this; `capture: true` maps to setPointerCapture on down. */
export interface PointerStreamOpts {
  capture?: boolean;
  onDown?(p: PointerSample): void;
  onMove?(p: PointerSample): void;
  onUp?(p: PointerSample): void;
  onCancel?(p: PointerSample): void;
}
```

New `El` members: `onKeys(fn: (k: KeySample) => void): Dispose` (keydown+keyup
on the element), `onWheel(fn): Dispose`, `onPointerStream(opts): Dispose`.
Module-level (window-scoped — the games' "keyup anywhere / blur clears held
keys" pattern, asteroids/tetris/chopper): `onGlobalKeys(fn): Dispose`,
`onWindowBlur(fn): Dispose`.

Pointer lock is its own tiny capability (5 files, chopper/doom-adjacent):

```ts
export interface PointerLock {
  request(): void;                       // must be called inside a gesture
  exit(): void;
  locked(): boolean;                     // shadow-root-aware read
  onDelta(fn: (dx: number, dy: number) => void): Dispose;  // movementX/Y
}
export function pointerLock(el: El): PointerLock;
```

**Kill rule:** once these land, `el.on("keydown", …)` handlers in program code
and every `as KeyboardEvent`/`as WheelEvent` cast become gate errors. The
generic `El.on(event, (e: Event) => void)` shrinks to a platform-internal
detail over Phase 3–6.

## 2. CanvasStack host — the toy-shell seam (unblocks the 7 toy games + wallpapers)

`ToyHost` v2 goes DOM-free. `sdk/lib/toy-shell.ts` stays a PROGRAM-layer frame
(it composes; it is not platform) but its hand-outs become opaque:

```ts
interface ToyHost {
  readonly surface: CanvasSurface;   // ← replaces canvas + ctx
  readonly isWindowed: boolean;
  getWidth(): number; getHeight(): number;
  onResize(fn: () => void): void;
  // obstacle queries lose the `el` field (nobody uses it as an element —
  // survey-verified) → plain rects
  getObstacleRects(selectors?: string[]): Rect[];
  getObstacleCellSet(...): Set<string>;
  fillObstacleMask(...): void;
  registerKeyHandler(name: string, fn: (k: KeySample) => boolean | void): Dispose;
  addPointer(opts: PointerStreamOpts): Dispose;   // replaces addPointerListener
  isDark(): boolean;
  onQuit(fn: () => void): void; teardown(): void; requestQuit?: () => void;
}
```

`CanvasSurface` = the landed `CanvasEl` minus its `.el` exposure: `ctx()`,
`setBacking(w,h)`, `fitBackingToClientBox()`, `clientBox()`, `dpr()`. The
transfer-based context is correct here — the games draw their own pixels.
`buildToyShell()` returns toolkit widgets (Toolbar/StatusBar/Box), not raw
elements; `makeWindowedHost` takes the opaque window handle the mount already
produces, killing the `win.raw` / `as HTMLElement` casts in all 8 `app.ts`
files at once.

## 3. EngineHost — emscripten engines (DOOM, ScummVM, TIC-80, DOSBox, tuxracer, classicube, wasm4, wine/executor) + the machines emulator screens

**The binding constraint (proven twice this wave):** an engine owns its canvas
ELEMENT — SDL glue calls `getContext` itself, sizes via attrs/CSS probing,
resolves it through `specialHTMLTargets`/`getElementById`, and the machines
worker-host calls `canvas.getContext("2d")` for SAB blits. So EngineHost is
the ONE capability that hands a real canvas to third-party code — *inside
platform*. Nothing above the boundary ever sees it.

`sdk/platform/engine-host.ts` absorbs the DOM half of today's per-app
`engine.ts` files, which is exactly the hard-won inventory in
`.claude/rules/sdl-emscripten.md`:

```ts
export interface EngineHostOpts {
  canvasId: string;                       // "canvas" for PROXY_TO_PTHREAD builds
  sizing: "attr-driven" | "external" | "once-then-css";  // the 3 modes from the rules doc
  attach: El;                             // the stage box the view hands out
  tabIndex?: number;
  contextMenu?: "suppress";
  onGeom?(w: number, h: number): void;    // engine re-asserted size → window follows
}
export interface EngineHost {
  /** Load a classic/MODULARIZE glue script and wire the canvas into it:
   *  specialHTMLTargets (all 4 alias forms), getElementById shim,
   *  adaptShadowCanvas, refocus. Returns an opaque module bridge. */
  boot(opts: { scriptUrl?: string; moduleConfig: Record<string, unknown> }): Promise<EngineBridge>;
  /** For worker-blit engines (machines): the host-side 2d context stays
   *  INSIDE platform; programs push frames as ImageData/SAB descriptors. */
  blitTarget(): BlitTarget;
  focus(): void;                          // preventScroll baked in
  setCssSize(w: number, h: number): void; // once-then-css mode rescales
  requestFullscreen(): Promise<void>;
  teardown(): Promise<void>;              // ABORT/calledRun/JSEvents/audio-close/canvas-clone choreography
}
```

What stays in the app (DOM-free program): asset/wad fetching, VFS wiring,
Module config *values*, netplay, menus, save timers — everything that is not
element work. The per-engine quirks (TIC-80's once-only resize, ScummVM's
getElementById shim, DOOM's resize no-op) become `EngineHostOpts` flags with
the rules-doc rationale attached, so the knowledge finally lives in typed,
gated code instead of prose.

Machines note: `worker-host.ts` keeps its 2d context but moves under platform
(or takes a `BlitTarget`); the backends' `boot(container)` params become
opaque handles end-to-end — the wave-1 `host.raw as HTMLElement` seams at
`mountGuestScreen` die here.

## 4. Media host (cam and video playback)

```ts
export interface MediaHost {
  video: MediaSurface;                    // element stays inside platform
  startCamera(constraints?): Promise<void>;
  stop(): void;
  frameTo(surface: CanvasSurface): void;  // drawImage(video) inside platform
  snapshot(type?: string): Promise<Blob>;
  onTime(fn: (t: number, dur: number) => void): Dispose;   // playback half
  play(url: string): Promise<void>; pause(): void; seek(t: number): void;
}
```

The MediaPipe segmenter (cam) needs the raw video element → it becomes a
**platform third-party wrapper** (§5) that platform feeds internally.

## 5. Third-party DOM-lib wrappers

Import-gate rule (from the epic): *nothing imports vendored DOM libs except
platform*. Wrappers move/land under `sdk/platform/vendors/`: CodeMirror
(exists as `CodeEditor` — relocates), xterm + ghostty renderers (terminal),
pdfjs (viewer), MediaPipe (cam), Matter (snow), maplibre-ish atlas canvas.
Each exposes a typed, DOM-free API; the wrapper owns its elements and sheets.

## 6. The transitional surface dies on schedule

`El.raw`, `wrapEl`, `wrapUnknown`, `Widget.el`, `DragData.raw()` and the
generic `El.on` raw-`Event` handler exist to let half-migrated code straddle
the boundary. Each host above deletes its cluster's need for them; the ledger
hitting zero (Phase 6) deletes the members themselves plus the gate-allowlist
mechanisms. No standing exceptions (decision 6). The wave-1/salvage commits
that used them were explicitly interim — they get rewritten per-cluster as
their host lands, which is cheap because behavior was already verified once.

## 7. Sequencing + execution (per decision 7: one fleet per cluster, primitive + first consumer in the same PR)

1. **Input events + pointer lock** (§1) — smallest, unblocks the most, zero
   visual risk. First consumer: tetris/asteroids input paths.
2. **CanvasStack / toy-shell v2** (§2) — rewires 8 app.ts + 8 game.ts in one
   sweep; the already-reviewed wave-1 game diffs become the fleet's fixture.
3. **EngineHost** (§3) — DOOM first (both build modes exercised), then
   fleet: scummvm/tic80/dosbox/tuxracer/classicube/wasm4 → machines backends.
4. **Media host** (§4) — cam and video playback.
5. **Wrappers** (§5) — terminal/viewer/atlas/snow as each is touched.

Each fleet wave: Haiku implement in worktrees / Opus default-reject review
with enumerated mustFix (this wave proved the loop, including that the
consolidator must FINISH rejects, not drop them) / flip-arbitration against
the real no-DOM gate / headless smoke per app.

## 8. Open questions for Eric

1. **KeySample.code exposure** — engines want physical `code`; is exposing
   both `key`+`code` strings acceptable under decision 5, or should platform
   own an `enum`-ish key vocabulary? (Strings proposed: they're data, not DOM
   types.)
2. **Does `js/lib/toy-shell` stay program-layer** (composes toolkit widgets)
   or become a platform capability? Proposed: program-layer — it has no
   irreducible DOM once §1/§2 exist.
3. **Where do per-engine adapters live** — one `sdk/platform/engine-host.ts`
   with option flags (proposed), or `sdk/platform/engines/<name>.ts` per
   engine? Flags keep platform small; per-engine files keep quirks isolated.
4. **`Widget.el` retirement timing** — with hosts landing, the toolkit's
   transitional `.el` getter could go readonly-deprecated in Phase 3 rather
   than Phase 6. Cheap ratchet; say the word.
