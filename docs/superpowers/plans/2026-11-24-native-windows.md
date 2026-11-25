# Native Windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In a standalone app every top-level Yore window is its own borderless macOS window wearing only the Yore frame, whose titlebar, edges and caption buttons act on the real window, whose active look follows macOS focus, and whose menus, popovers and sheets are real child windows.

**Architecture:** `metal.mm` splits into one app object (SDL, the Metal device, the Skia context, the event pump) and many window objects (an SDL window, its swap chain and its macOS peers); events carry their window. A TypeScript `NativeWindowHost` implements the window system's existing `DesktopRootHost` seam: it mounts each `Window` root into its own OS window and each `Surface` root (menu, popover, tooltip) into a popup child window, keeps Yore frame state and OS window state in step in both directions, and pushes the laid-out frame's hit regions to SDL's hit-test. Window policy (activation, owners, sheets) stays in `DesktopWindowSystem`; the host only realizes it.

**Tech Stack:** Objective-C++ / SDL3 (`sdk/platform/native/skia/metal.mm`), Bun FFI + scriptc symbols, TypeScript (Skia renderer, window system).

**Spec:** `docs/superpowers/specs/2026-11-24-standalone-apps-design.md` (Goals 1–3, 12, 13; plan 3 of 5).

**Depends on:** the standalone launcher (PR #2463, `scripts/native/scriptc/standalone/`).

## Global Constraints

- One borderless OS window per top-level Yore window; menus, popovers and tooltips are borderless popup child windows (`SDL_CreatePopupWindow`).
- No macOS title bar or traffic lights; the only chrome is Yore's (`buildWindowChrome`, `sdk/gui/internal/window-frame/application-window.ts:157`).
- Caption buttons: minimize → `SDL_MinimizeWindow` (to the Dock); maximize → `SDL_MaximizeWindow`/`SDL_RestoreWindow` (zoom); close → the window system's close (prompts included). Roll Up and Tile stay Yore behaviours applied to the real window's geometry; Tile uses the display's usable bounds.
- Active look: a window paints active only while it is the key window of the frontmost app (`Window.setActive`, via `DesktopWindowSystem`); switching to another Mac app paints all inactive.
- Hit regions come from the laid-out frame, never fixed numbers: titlebar band (`windowTitlebarHeight`), caption buttons excluded, edges and grip resizable unless `noResize`.
- Window policy stays shared (`.claude/rules/platform-layering.md`); the native host never decides activation order, ownership or close prompts.
- The full native desktop keeps its single-window behaviour; only the standalone composition uses `NativeWindowHost`.
- No app-specific branches.

## Review Focus

1. **A titlebar drag or live resize.** AppKit's tracking loop can starve the Bun loop (`sdk/platform/native/macos-host/README.md`). Rendering must not freeze and no input may stick after release. Task 7 measures a real (physical) drag and resize; if it starves, stop and report — no in-process pump.
2. **Moving a window to a display with a different scale.** Content must re-render at the new scale, with no blurry frame or wrong hit regions. Task 6 tests the scale-change event.
3. **A menu opened near the screen edge.** It must flip or clamp on screen (the display's bounds), not the owning window's. Task 4 tests the clamp against display bounds.
4. **Closing the last window.** The app quits through the app runtime's `maybeQuit` (unless it keeps running), and a window closed from the Dock/Window menu goes through the same close prompts. Task 3 tests both paths.
5. **Minimize from the Dock vs from Yore.** Either way the frame state and the OS state agree; restoring from the Dock restores the Yore window. Task 3 tests both directions.

---

### Task 1: Many windows in the native host

**Files:**
- Modify: `sdk/platform/native/skia/metal.mm` (`ys_host_create` :612 → an app object plus window objects; `MetalHost::poll` :396 routes by `windowID`; peers at :635-675 attach per window), `sdk/platform/native/skia/abi.ts`, `sdk/platform/native/skia/objects.ts` (`NativeSkiaWindow` :258, `createWindow` :1632, `events` :1820), `scripts/native/scriptc/skia/symbols.ts`
- Test: `scripts/native/multi-window-gpu.test.ts`

**Interfaces:**
- Native: `ys_app_create(int failStage) -> uint32_t`; `ys_window_create(uint32_t app, int w, int h, int flags, uint32_t parent, int offsetX, int offsetY) -> uint32_t` (flags bit 0 borderless, 1 resizable, 2 utility, 3 popup-menu, 4 tooltip, 5 hidden); `ys_window_destroy(uint32_t)`; `ys_app_poll(uint32_t app, double* out)` for app-wide status (dark, reducedMotion, frontmost); `ys_host_poll`/`ys_frame_acquire`/`ys_frame_present` keep their per-window signatures. Each event's `v[15]` is its window handle (0 for app-wide: quit, gamepad, theme).
- TS (`objects.ts`): `createApp(): NativeSkiaApp` with `createWindow(options: { width: number; height: number; borderless?: boolean; resizable?: boolean; kind?: "normal" | "utility" | "menu" | "tooltip"; parent?: NativeSkiaWindow; offset?: { x: number; y: number }; hidden?: boolean }): NativeSkiaWindow`, `events(): Iterable<NativeSkiaEvent & { window: NativeSkiaWindow | null }>`, `status(): { dark: boolean; reducedMotion: boolean; active: boolean }`. The existing `createWindow(width, height)` keeps working as a one-window app for the desktop.

- [ ] **Step 1: Write the failing GPU test** (skips without the FFI library, like the other `*-gpu.test.ts`): create an app and two windows, present a red frame to one and a blue frame to the other, read each back (existing capture helper) and assert the colours; `events()` after `ys_window_destroy` of the second yields nothing for it.
- [ ] **Step 2: Run** `bun test scripts/native/multi-window-gpu.test.ts` with `YORE_SKIA_FFI_LIBRARY` set — FAIL.
- [ ] **Step 3: Implement**; rebuild the FFI library (`scripts/native/build-skia-ffi.mjs`).
- [ ] **Step 4: Run** it plus `bun test scripts/native/desktop.test.ts scripts/native/teapot-gpu.test.ts` — PASS (desktop unchanged).
- [ ] **Step 5: Commit** `feat(native): an app with many windows`.

### Task 2: Window operations and hit-testing

**Files:**
- Modify: `metal.mm`, `abi.ts`, `objects.ts`, `symbols.ts`
- Test: `scripts/native/window-ops-gpu.test.ts`

**Interfaces:**
- Native: `ys_window_set_hit_regions(uint32_t w, const float* rects, const int* kinds, int count)` — rects in window points; kinds 0 normal, 1 drag, 2–9 resize top-left … left (SDL_HitTestResult order). The SDL hit-test callback (`SDL_SetWindowHitTest`) answers from the last table, first match wins, default normal. `ys_window_op(uint32_t w, int op)` op 0 minimize, 1 maximize, 2 restore, 3 raise, 4 show, 5 hide, 6 focus; `ys_window_set_rect(uint32_t w, int x, int y, int width, int height)` (screen points); `ys_window_set_title(uint32_t w, const char*)` (Dock/Window-menu name); `ys_window_set_parent(uint32_t w, uint32_t parent, int modal)`; window events gain moved, minimized, maximized, restored, shown, hidden, display-scale-changed kinds.
- TS: `NativeSkiaWindow` gains `setHitRegions(regions: { x: number; y: number; width: number; height: number; kind: "drag" | "normal" | ResizeEdge }[])`, `minimize()`, `maximize()`, `restore()`, `raise()`, `show()`, `hide()`, `focus()`, `setRect(rect)`, `setTitle(title)`, `setParent(parent: NativeSkiaWindow | null, modal: boolean)`, `screenRect(): Rect`, `displayBounds(): { bounds: Rect; usable: Rect; scale: number }`.

- [ ] **Step 1: Write the failing GPU test:** a borderless window with a drag region; `minimize()` then status `hidden` is true; `restore()` clears it; `setRect` then `screenRect()` matches; `setTitle("Probe")` round-trips through `ys_host_window_info`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Manual: a probe script opens a borderless window with a 20-point drag band; drag it by the band (physical mouse), resize from the bottom-right corner.
- [ ] **Step 5: Commit** `feat(native): borderless windows with hit-test and window operations`.

### Task 3: `NativeWindowHost` — one OS window per Yore window

**Files:**
- Create: `sdk/platform/native/window-host/native-window-host.ts`, `sdk/platform/native/window-host/frame-hit-regions.ts`, `sdk/platform/native/window-host/native-window-host.test.ts`
- Modify: `scripts/native/scriptc/standalone/window.ts` (render loop per OS window: a `SkiaWidgetRenderer` target per window, one shared `SkiaText`/scheduler), `scripts/native/scriptc/standalone/presentation.ts` (pass the host as `DesktopRuntimeOptions.root`)

**Interfaces:**
- Consumes: Task 2's `NativeSkiaApp`/`NativeSkiaWindow`; `DesktopRootHost` (`sdk/system/windows/internal/semantic-window-mounts.ts:37`); `windowSystem(win)` (`watchFrameState`, `applyFrameState`, `onFrameEvent`); `DesktopWindowSystem` (`bringToFront`, `deactivateDesktop`, `minimize`).
- Produces: `export function createNativeWindowHost(app: NativeSkiaApp, render: NativeWindowRenderer): DesktopRootHost & { pump(): void; dispose(): void }`; `export function frameHitRegions(win: Window): HitRegion[]` — titlebar band (minus caption buttons) is `drag`; 4-point edges and corners and the grip are resize kinds unless `noResize`; everything else `normal`.
- Sync rules: Yore minimize/maximize/restore intents → OS ops; OS minimized/maximized/restored/moved/resized events → `applyFrameState`; OS focus gained on a window → `bringToFront(win)`; app deactivated (no key window in this app) → `deactivateDesktop()`; Yore close → window system close; OS close request (Dock, ⌘W from the menu bar later) → the same close.
- `Window` geometry in a standalone app is the OS window's screen rect; Tile and `setGeometry` call `setRect` within `displayBounds().usable`.

- [ ] **Step 1: Write the failing tests** with a recording fake `NativeSkiaApp`: mounting a `Window` creates one borderless OS window sized to the frame; a second `Window` creates a second; a minimize intent calls `minimize()`; an OS `minimized` event sets the frame state minimized; focus on window B makes B active and A inactive; an app-deactivate event makes both inactive; `frameHitRegions` for a resizable window gives a drag band of `windowTitlebarHeight` minus the three caption buttons and eight resize edges, and none for `noResize`; closing the last window calls the runtime's `maybeQuit`.
- [ ] **Step 2: Run** `bun test sdk/platform/native/window-host` — FAIL.
- [ ] **Step 3: Implement** the host and the per-window render loop.
- [ ] **Step 4: Run** — PASS. Manual: standalone Calc has no macOS title bar; dragging the Yore titlebar moves it; minimize sends it to the Dock and clicking the Dock icon restores it; clicking another Mac app paints it inactive. Screenshot each.
- [ ] **Step 5: Commit** `feat(standalone): every Yore window is a real macOS window`.

### Task 4: Menus, popovers and tooltips as child windows

**Files:**
- Modify: `native-window-host.ts` (Surface roots), `sdk/gui/internal/widgets/popover.ts:88,156` and `sdk/gui/internal/tooltips.ts:15-23` only if their clamp reads something other than `environment.services.geometry` (the host supplies display geometry there for popup roots)
- Test: `native-window-host.test.ts`

**Interfaces:** A `Surface` root mounts into a popup window (`kind: "menu"` for menus and popovers, `"tooltip"` for tooltips) whose `parent` is the OS window of the window it was opened from and whose `offset` is its position translated from that window's coordinates; its geometry service reports the display bounds in the parent window's coordinate space, so existing clamping keeps it on screen. Dismissal on outside press and Escape is unchanged (Surface logic).

- [ ] **Step 1: Write the failing tests:** opening a menu at (10, 10) in window A creates a popup window parented to A at that offset; a menu opened at the window's right edge whose width overflows the window but not the display stays where it was (not clamped to the window); one overflowing the display flips/clamps to the display.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Manual: Glyphs' context menu near the window's right edge extends past it; a tooltip shows above another app's window. Screenshots.
- [ ] **Step 5: Commit** `feat(standalone): menus and popovers in their own windows`.

### Task 5: Sheets, modals and utility windows

**Files:** Modify `native-window-host.ts` (`presentWindow`, `ownerOf`), test.

**Interfaces:** `presentWindow(win, request)` with a parent → a borderless child window `setParent(parent, modal: true)` placed centred under the parent's titlebar, moving with the parent; without a parent → an app-modal window centred on the parent's display. An owned utility window (`DesktopWindowSystem.ownerOf`, DockLayout floats) → `kind: "utility"`, parented, never activating the app's other windows' inactive look (it shares its owner's `active`, as sheets do).

- [ ] **Step 1: Write the failing tests:** a sheet is parented and modal and placed under the titlebar; while it is open the parent's hit regions are all `normal` except the titlebar drag; a DockLayout float is a utility window parented to its owner.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Manual: Text's unsaved-changes prompt attaches to its window and moves with it; Burst's floated panel stays above Burst. Screenshots.
- [ ] **Step 5: Commit** `feat(standalone): sheets, modals and utility windows`.

### Task 6: Per-window platform features and appearance

**Files:** Modify `metal.mm` (peers per window: `YoreAccessibilityTree`, `YoreTextAccessibilityPeer`, `YoreFileDragPeer`, `YoreFilePromiseDestination`, `YorePrintPeer` created in `ys_window_create`), `native-window-host.ts` (IME caret per window via `ys_host_text_input`; accessibility tree per window; drag-and-drop events routed by window; print with the window's handle; `display-scale-changed` re-creates the render target at the new scale), `scripts/native/scriptc/standalone/window.ts` (replace the hard-coded `themePalette("light","blue")` and `"light"` preferences at :86/:125/:172 with `createAppearancePreferences` fed by `app.status()`), `sdk/platform/native/cursor/sdl.ts` (cursor follows the window under the pointer).

- [ ] **Step 1: Write the failing tests** (fake native): a `display-scale-changed` event re-renders the window at the new scale; `app.status().dark` true switches the palette to dark on the next pump; text input in window B places the IME area in B.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. Manual: Japanese IME composes in standalone Text; VoiceOver reads a Calc button in a second window; dragging a file from Finder into Text opens it; switching macOS to dark mode repaints; moving a window between a Retina and a non-Retina display stays sharp (or note if only one display is available).
- [ ] **Step 5: Commit** `feat(standalone): per-window input, accessibility, drag and drop and appearance`.

### Task 7: Verification and the drag gate

- [ ] **Step 1:** Build standalone Calc and Glyphs; physically drag each window by its titlebar for 5 s and live-resize for 5 s while the frame clock watch (`yoreFrameClock` equivalent: count presented frames per second from `ys_host_poll`) runs. Record: longest gap between presented frames, and that the pointer is not stuck after release. If the longest gap exceeds 250 ms or input sticks, stop and report to Eric with the numbers.
- [ ] **Step 2:** Enumerate and screenshot: no macOS title bar; drag, resize, minimize/restore from Dock, zoom, close; inactive look when another app is frontmost; a menu past the window edge; a sheet attached; two windows from one app.
- [ ] **Step 3:** `bun run lint && bun run format:check && bun run typecheck` and the targeted tests; open a PR with the screenshots.
