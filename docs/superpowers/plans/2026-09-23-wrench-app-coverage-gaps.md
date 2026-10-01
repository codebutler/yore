# Wrench — what stops every app from being a Wrench project

Written 2026-09-23 against `wrench-modernize-plan` (#1085) plus the in-flight
branches. Research only; no product code changed.

> **Status (2026-09-23, later the same day): superseded for scheduling by
> [the Coverage track plan](./2026-09-23-wrench-coverage-track.md).** That
> plan re-verified every gap below against `wrench-integration` at
> `760d768cc` (its § 0 is the diff): **L1 is closed** (F10 Make App, #1092);
> L2–L8, C1–C14 and S1–S10 are still open and are scheduled there as
> phases C0–C10 (plus F12/F15/F16); P2 closes with F16; P3 stays impossible.
> The ranking and the per-app table below remain the ledger until C1's PR
> turns the table into `docs/wrench/app-coverage.json` and the automated
> report (`scripts/report-wrench-app-coverage.mjs`) takes over. Do not update
> the counts here by hand; regenerate the report.

## Summary

There are **88 registered apps** (70 `app`, 6 `game`, 8 `wallpaper`, 4 `saver`;
`js/app-registry.ts`, one manifest per `js/apps/<id>/`). Measured against
Wrench as it stands after F6/F11/F17/M3a plus the planned F10–F16 and M1–M3:

| Verdict | Count | Apps |
|---|---|---|
| Feasible **now** (as a `.wrench` project run from the IDE) | 3 | calc (minus its scripting verbs), clock, reversi |
| Feasible **after the plan** with no new gap (F10 registers it) | 2 | clock, reversi |
| **Blocked** on at least one gap the plan does not cover | 62 | everything else that is not below |
| **Inherently poor fit** | 23 | 18 engine-class hosts + wrench, scribe, filer, installer, internals |

The headline: the plan (F-phases, M1–M3) is about the IDE and the language. It
adds almost nothing to *app coverage*, because what blocks most apps is not a
missing VB6 feature but (a) the made-app registration contract, which today
accepts only `show/hide/isVisible/openFile/onQuit` and none of the manifest
fields real apps depend on (`app-registry.ts:475-500`), (b) toolkit widgets
that already exist as closed-value APIs but are not exposed as Wrench
controls (Toolbar, StatusBar, SplitView, Tabs, Tree, DataTable, …), (c) system
services the Wren stdlib does not reach (network, identity, audio, prefs), and
(d) drawing throughput: PictureBox issues one worker round trip per graphics
call and appends to an immutable op list (`controls/drawing.ts:143-147`), so
anything that animates is out.

Most of the gaps are cheap exposures of things that already exist; § Leverage
order gives the counts per step. The remaining 18 engine-class apps are out of
reach in principle: their value is a vendored wasm engine, a WASI kernel, a
WebGL worker, a webcam pipeline or an in-browser LLM that a Wren VM cannot
host.

### What "Wrench after the plan" means here

Counted as existing or planned (not gaps):

- **Landed** (`wrench-integration` at `50e2d27ec`): F1–F5, F7, F8, F13, F18,
  Edit and Continue; 21 control types (`controls/registry.ts:40-62`);
  `Form`/`Forms`, `MsgBox`/`InputBox`, `Program`, `Screen`, `Printer`, `Now`,
  `Keys`/`Modifiers`/`Mouse`/`Color`/`Align` (`object-model.ts:265-558`); the
  stdlib `App`/`Win`/`Bus`/`Clipboard`/`Dialog`/`VFS`/`Time`/`JSON`/
  `FolderAction` (`js/wren/stdlib/*.wren`); worker-hosted VM (W1) with
  debugger (W2) and watchdog (W3).
- **In flight** (read with `git diff 50e2d27ec origin/<branch>`):
  - `wrench-f6-menus` (#1088, 14 commits): `Menu` objects with `items`/`add`/
    `remove`/`clear`/`onClick`/`popup`, design-time and run-time menubar,
    shortcut routing (`run-menus.ts`).
  - `wrench-f17-drag-drop` (#1086, 195 commits): `draggable`/`allowDrop`
    props, `DragStart`/`DragOver`/`Drop`/`DragEnd` with a `DragEvent`
    (`data`, `paths`, `accept()`, `preventDefault()`), VFS file drops via the
    kernel's `file-transfer-contract.ts`.
  - `wrench-f11-control-arrays` (226 commits, **stacked on F17** — its diff
    contains F17's; counted once): `Button.new()` + `this.add(control)`,
    `controls`, `group(name)`, `onClick { |e| … }`, one `Event` object with
    `sender`.
  - `wrench-toolbox-views` (#1087, 5 commits): list/icon views on
    `ToolPalette`. Designer chrome only; changes no verdict below.
  - `wrench-m3a-designer` (9 commits): folding, Outline in code mode, hover
    docs, Go to Definition, Object Browser removed.
  - `wrench-f10-make-app`: **exists on origin but has 0 commits past
    `wrench-integration`.** F10 is counted as planned, not as in flight.
- **Planned**: F10 Make App (droplet generalization), F12 `import` of other
  projects + auto-discovered Toolbox packs + `wrench.*` verbs for the *IDE*,
  F15 UserControls, F16 `Table` bindings + Document view, F19 collaboration
  for the *IDE*, M1 (`Dialog.*` incl. `openFile`/`saveFile`/`pickColor`/
  `pickFont`, `Timer.every`/`after`, event objects, `showDialog`, `items`
  sequences, `Date`, `Font`, `PrintDocument`), M2 per-form names, M3b window
  switches.

Reading of the rules applied throughout: no app-specific knowledge in shared
layers, apps stay DOM-free, build on existing system APIs, no VB6 nostalgia,
no compatibility shims. Every gap below is stated as the generic capability
an app class needs, never as "make X work".

## Per-app table

Legend — kind: registry `kind`. Verdict: **now** (runs as a project from the
IDE today), **plan** (needs only in-flight/planned phases; F10 registers it),
**blocked** (needs a gap below), **poor fit** (see § Inherently poor fit).
Gap IDs are defined in the next section. L1 (Make App) applies to every row and
is omitted.

| App | Kind | What it is | Verdict | Gaps |
|---|---|---|---|---|
| amp | app | media player: file playlist, AudioWorklet decoders + MIDI synth, canvas visualizer, tray | blocked | L3 L5 C1 C6 S1 S4 |
| archiver | app | zip/tar browser with preview pane (DataTable, media players), extract | blocked | L3 L8 C1 C5 C11 S8 |
| arkanoid | game | toy-shell canvas game, wallpaper takeover | blocked | L6 C6 |
| asteroids | app | toy-shell game in a window (+ wallpaper twin via scheme) | blocked | L2 L6 C1 C6 |
| atlas | app | map viewer: tiled canvas, disc packages, tile fetch | blocked | C1 C6 S1 S7 |
| beacon | app | YoreNews reader: sidebar + WebView article pane, identity, tray | blocked | L2 L5 C1 C2 C3 C8 S2 S3 |
| bouncing-logo | saver | grid-canvas saver | blocked | L6 C6 |
| brush | app | raster paint document: Artboard + Canvas pixel editor, drafts, collab | blocked | L3 L7 C10 S3 S5 S8 S10 |
| burst | app | vector editor: VectorCanvas, DockLayout, PropertyGrid, collab | blocked | L3 L7 C10 S3 S5 S8 S10 |
| butler | app | assistant: in-browser LLM (files package), TTS, AssistantCharacter, tray | poor fit | P3 L5 C14 S4 S7 |
| buzz | app | Yore Chat/IRC: rooms, IM windows, presence, identity | blocked | L4 L5 L8 C1 C2 C13 S2 S3 |
| calc | app | four-function calculator; fresh window per launch; `press`/`evaluate` verbs | now | L4 L8 |
| calendar | app | month/agenda, YorePost invites, tray | blocked | L4 L5 C2 C3 S2 S3 |
| cam | app | webcam through retro filters (getUserMedia, segmenter worker) | poor fit | P3 |
| cards | app | contacts (SelectList + SplitView), `addContact` verb | blocked | L4 C2 |
| chirp | app | Nostr client: feed, media, notifications, tray | blocked | L2 L5 C3 C11 S2 S3 |
| chomp | game | toy-shell canvas game | blocked | L6 C6 |
| chopper | app | **removed 2026-10-01 (Eric's decision)** — was: multiplayer helicopter game: canvas, YoreNet rooms, audio | removed | — (was C6 S2 S3 S4) |
| classicube | app | vendored engine (EngineSurface) | poor fit | P3 |
| clock | app | analog face (PictureBox at 1 Hz), digital readout, month grid | now | — |
| conway | wallpaper | grid-canvas life | blocked | L6 C6 |
| crosshair | wallpaper | pointer-tracking overlay, desktop obstacles | blocked | L6 C6 |
| doom | app | emscripten pthread engine, netplay | poor fit | P3 S2 |
| dosbox | app | worker + SAB emulator | poor fit | P3 |
| egg | app | virtual pet on LcdDevice; background sim, tray, hideOnClose | blocked | L5 C6 C14 S4 |
| executor | app | classic Mac Toolbox emulator, worker + SAB | poor fit | P3 |
| filer | app (shell) | the desktop/file manager: Tree + folder views, Quick Look, versions, mounts | poor fit | L2 L3 L4 L8 C1 C2 C4 C7 S9 |
| flash | app | vendored Flash player (FlashConsole) | poor fit | P3 |
| flick | app | video player over VFS movies (VideoPlayer) | blocked | L3 C11 S1 |
| flying-toasters | saver | grid-canvas saver | blocked | L6 C6 |
| glider | app | canvas platformer with audio | blocked | C6 S4 |
| glyphs | app | icon browser: 1000s of tiles, hydrated grid, manifest fetch | blocked | C2 C7 S1 P2 |
| groove | app | step sequencer over the shared AudioContext | blocked | C1 S4 |
| hearts | app | CardTable card game | blocked | C12 |
| help | app | help browser: Tree contents, markdown → HtmlDocument, full-text search | blocked | L2 C2 C3 C4 C7 C8 S1 S8 |
| hud-grid | wallpaper | grid overlay wallpaper | blocked | L6 C6 |
| installer | app | Setup wizard driven by `packages/install.ts` | poor fit | S6 S7 |
| internals | app | system diagnostics: process/registry/bus/audio/network inspectors | poor fit | C3 C4 C5 C6 S2 S4 |
| invaders | game | toy-shell canvas game | blocked | L6 C6 |
| linux | app | linux-wasm guest (disc package, tray) | poor fit | P3 |
| machines | app | QEMU/v86/Basilisk VMs, TerminalSurface, SAB workers | poor fit | P3 |
| mail | app | YorePost: folders sidebar, DataTable list, compose verb, tray | blocked | L3 L4 L5 C2 C5 S2 S3 |
| mandelbrot | wallpaper | per-pixel fractal render | blocked | L6 C6 |
| matrix | wallpaper | grid-canvas rain | blocked | L6 C6 |
| mines | game | toy-shell canvas Minesweeper (F11's windowed Minesweeper sample is *plan*) | blocked | L6 C6 |
| omnia | app | encyclopedia reader: disc package, HtmlView, virtual lists, fts | blocked | C2 C3 C7 C8 S7 S8 |
| page | app | rich-text document (RichTextEditor), drafts, collab | blocked | L2 L3 L7 C10 S5 S8 |
| pinball | app | 60 fps canvas physics | blocked | C6 |
| pipes | saver | grid-canvas saver | blocked | L6 C6 |
| retro | app | NES emulator (WebView-hosted engine) | poor fit | P3 |
| reversi | app | 8×8 board of widgets, pure rules + AI | now | — |
| scribe | app | Wren script editor: CodeEditor, Console REPL, compile-check, debugger host | poor fit | L3 L7 C9 C13 |
| scummvm | app | emscripten engine | poor fit | P3 |
| settings-display | app | appearance prefs (accent, fx, snap) | blocked | S6 |
| settings-network | app | virtual TCP/IP panel: tabs, leases DataTable, tray | blocked | L5 C3 C5 S6 |
| settings-packages | app | Add/Remove Programs (eject + trash) | blocked | S6 S7 |
| settings-screensaver | app | saver pool + preview + lock | blocked | S6 |
| settings-security | app | identity/key management | blocked | S3 S6 |
| settings-speech | app | default TTS voice, rate slider | blocked | S4 S6 |
| settings-sync | app | sync setup, `settings-sync:` scheme | blocked | L2 S6 |
| settings-yorenet | app | YoreNet prefs, relays, Nostr, tree of peers | blocked | C3 C4 S2 S3 S6 |
| sheet | app | spreadsheet document (Sheet capability), collab | blocked | L3 L7 C10 S5 |
| slide | app | HyperCard-style stacks: DesignSurface author, Slide player, its own Wren VM | blocked | L2 L3 L4 L7 C10 S5 |
| snake | game | toy-shell canvas game | blocked | L6 C6 |
| snow | wallpaper | grid-canvas snow with obstacles | blocked | L6 C6 |
| solitaire | app | four CardTable variants | blocked | C12 |
| sonar | wallpaper | grid-canvas sweep | blocked | L6 C6 |
| spin | app | web studio: CodeEditor, WebView preview, Tree, net-web publish | blocked | L2 C2 C3 C4 C8 C9 C13 S2 S3 |
| starfield | saver | grid-canvas saver | blocked | L6 C6 |
| stickies | app | one borderless window per note file, tray, `stickies:` scheme, verbs | blocked | L2 L3 L4 L5 L8 |
| surf | app | browser: WebView / `yore://` net-web, sidebar, history, packages, verbs | blocked | L2 L3 L4 C1 C2 C8 S1 S2 S7 S9 |
| tama | app | Tamagotchi ROM emulator in a worker | poor fit | P3 |
| tasks | app | todo list over VFS, Segmented filters, tray, verbs | blocked | L4 L5 C3 |
| teapot | app | WebGL in a transferred-canvas worker | poor fit | P3 |
| terminal | app | WASI kernel + busybox, TerminalSurface, DocumentTabs, remote sessions | poor fit | P3 C3 S2 |
| tetris | app | toy-shell game in a window with MIDI music (+ wallpaper twin) | blocked | L2 L6 C6 S4 |
| text | app | plain-text document (CodeEditor), TTS read-aloud, preview, collab, verbs | blocked | L3 L4 L7 C8 C9 S4 S5 |
| tic80 | app | fantasy console engine | poor fit | P3 |
| tips | app | Tip of the Day: startup URL scheme, Startup-folder checkbox | blocked | L2 |
| turing | wallpaper | toy-shell wallpaper | blocked | L6 C6 |
| tuxracer | app | WebGL engine | poor fit | P3 |
| usage | app | disk usage: VFS scan, treemap canvas, DataTable, SplitView | blocked | C2 C5 C6 P2 |
| viewer | app | PDF/image viewer: PdfPages/PdfThumbnails, Tree, tabs | blocked | L3 C2 C3 C4 S8 |
| walls | game | toy-shell canvas game | blocked | L6 C6 |
| wasm4 | app | WASM-4 console | poor fit | P3 |
| wine | app | BoxedWine/wine-assembly host, worker + SAB | poor fit | P3 |
| wire | app | YoreWire transfers: DataTable, tabs, YoreNet rooms, identity, tray | blocked | L5 L7 L8 C3 C5 S1 S2 S3 |
| wrench | app | the IDE itself | poor fit | — |

## Ranked gap list

Ranking is by apps unblocked first, then by cost. "Cheap" means an existing
closed-value toolkit widget, capability or system API only needs a Wrench
control or stdlib class over it; "expensive" means new platform or runtime
work. Counts are from the table above (poor-fit rows included where the gap
applies to them too).

| ID | Gap | Blocks | Category | Cheap / expensive | Size | Plan |
|---|---|---|---|---|---|---|
| **L1** | **Make App.** A `.wrench` project cannot be an app at all. `js/scripting/droplets.ts` registers `.wren` files via `registerDynamicApp`; nothing registers a project, and Wrench's runtime (`prelude.ts`, `runtime.ts`, `run-view.ts`, `controls/`) lives under `js/apps/wrench/`, so a droplet host cannot import it without a cross-app import. | 88 | lifecycle | expensive (a move to `js/wrench-runtime/` + one registration path) | L | **F10** (planned; `wrench-f10-make-app` has no commits) |
| **C1** | **Window chrome controls: Toolbar / ToolButton / IconButton / StatusBar / Spacer / ToolbarSeparator.** 35 apps mount a `StatusBar` and 29 a `Toolbar` (`grep -rl 'new Toolbar\|new StatusBar' js/apps`). Wrench forms have neither; a form is absolute controls in a client box. F6 gives a menubar only. | 35 | control | cheap (widgets exist in `sdk/gui/toolkit.ts`; a `Row` control with fixed height is not the same face) | S | new |
| **C6 / P1** | **Drawing surface v2 + throughput.** PictureBox exposes VB6's `cls/line/box/circle/pset/print` (`controls/drawing.ts:66`). Each call is one worker round trip (`WrenchHost_.call` → `wrench.call`), appended with `ops: [...drawing.ops, op]` (`drawing.ts:143-147`, O(n) per op, O(n²) per frame), with no display-paced frame callback (`Timer.every(16)` drifts; the toolkit's `onWorkerFrameDue` is not reachable) and no worker-side rendering. Missing primitives that `CanvasPrimitive` already has (`sdk/platform/renderer/types.ts:690`): text with fonts, paths, ellipse/sector, images (`blitImage`), pixels (`CanvasPixelsPrimitive`), gradients, `pixelated`/`resolution`, pointer capture and pointer lock. Needed shape: a frame-batched scene — the program builds a scene value in Wren and submits it once per frame, the way `Canvas.scene()` already works — plus a `Frame` event paced by the display. | 30 (6 games, 8 wallpapers, 4 savers, asteroids, tetris, pinball, glider, chopper, mandelbrot, egg, amp, atlas, clock's second hand at scale, usage, internals) | control + performance | cheap for the primitives (closed vocabulary exists), expensive for pacing (a worker-VM frame callback) | M | new (F8 shipped the VB6 set only) |
| **L3** | **File-type ownership for a made app.** `registerDynamicApp`'s manifest has no `opens` / `openExts` / `openMimes` / `secondaryOpens` / `creates` (`app-registry.ts:477-483`), so a made app can never be a default opener, appear in "Open With ▸", or in the desktop "New" submenu. `openFile(entry)` itself already routes to droplets (`droplets.ts` `Main.onOpen`). | 25 | lifecycle | cheap (pass the fields through; the registry already reads them) | S | new — F10 as planned covers `openFile` only |
| **L2** | **URL-scheme handler.** No `scheme`/`schemes` field and no `openUrl` in the dynamic module shape (`app-registry.ts:485-491`), so a made app cannot be a target of `js/url-schemes.ts` (Startup aliases, `tips:startup`, `stickies:new`, `<app>:join?s=…` invites, the toy games' wallpaper twins). | 23 | lifecycle | cheap | S | new |
| **L6** | **Visual kinds (wallpaper / saver / game).** These are `start/stop/isActive` modules on the shared grid canvas (`registerLayer` in `js/canvas-grid.ts`, `js/desktop-obstacles.ts` for window rects, global keys via `js/keyboard.ts` `pushHandler`, mutual exclusion in `VISUAL_KINDS`, `app-registry.ts:513`). `registerDynamicApp` accepts a `kind` string but the module shape is windowed-only, and a Wrench project is a form. Needs: a project kind "layer" whose one surface is a full-desktop drawing target (C6) with obstacle rects and Escape-to-stop, registered into the saver pool / wallpaper picker. | 20 | app kind | expensive (new kind through `mountToolkitWindow`-less lifecycle) | M | new |
| **C2** | **Resizable panes: SplitView / ListDetail / Sidebar.** Every rail/master-detail app. `Row`/`Column` (F8) flow but do not divide, persist or collapse. | 20 | control | cheap | S | new |
| **S3** | **Identity.** `js/identity.ts` (`current()`, screen name, profile, prefs, Nostr keypair, BIP-340 signing) has no stdlib class. Every social/collab app reads it; `settings-security` edits it. | 17 | service | cheap (read side); signing needs `callBin` | S | new |
| **C3** | **Tabs / TabbedPane / Segmented / DocumentTabs.** Fixed option strips and dynamic document tabs. | 15 | control | cheap | S | new |
| **L4** | **Scripting verbs.** A made app cannot declare `verbs`/`scripting` (`app-registry.ts:477`), so it is never an `App.tell` target for Butler, droplets or other Wrench programs. F12 plans `wrench.*` verbs for the IDE, not for made apps. Needs: a per-project verb table (`verb → Wren method on the startup object`) surfaced through the same manifest field. | 14 | lifecycle | cheap (dispatcher exists, `js/wren/app-dispatch.ts`) | S | new — F12 is IDE-only |
| **S2** | **YoreNet fabric.** `ensureOnline()`, `getTrystero().joinRoom`, `installPresenceProtocol`, relays, plus the hoisted protocols (`js/mail/api.ts` YorePost, `js/buddies/` rooms/presence, `js/nostr/`). The stdlib has `Bus` and `App` only; `FUTURE.md` defers network deliberately. | 13 | service | expensive (a room/presence value API with the raise/quit safety rules) | L | new |
| **L5** | **Tray-resident / background apps.** `hideOnClose`, `taskbar/tray.ts` `add/update/remove/flashActivity`, background services that outlive the window (`maybeQuit` keeps the record while a tray icon exists). A made app closes and quits. | 13 | lifecycle | cheap (`Tray` stdlib class + `hideOnClose` passthrough) | S | new |
| **C5** | **DataTable** (sort, resize, reorder, persist, row events). | 9 | control | cheap (closed `columns`/`data` API) | M | new |
| **S4** | **Audio / MIDI / TTS.** Only `Program.beep`. Apps need the shared `AudioContext` mechanisms (`sdk/platform/audio.ts`: PCM player, mix bus, DAC tone bus, worklet loaders), `midi-fluidsynth.js`, `js/tts/` voices. | 9 non-engine (amp, butler, chopper, glider, groove, internals, settings-speech, tetris, text) | service | cheap for tone/PCM/TTS values; expensive for worklet-class synthesis | M | new |
| **S6** | **System preferences services.** Appearance (accent, fx, snap), screensaver pool + lock + preview (`js/screensaver-orchestrator.ts`), default TTS voice, security (identity), sync, YoreNet prefs, the virtual TCP/IP stack, Add/Remove. Each settings panel writes system state through a `js/` module Wren cannot reach. | 9 | service | mixed: one `Prefs` value class is cheap; each subsystem's write API is its own seam | M | new |
| **L7** | **Document-window lifecycle for a made app.** `mountToolkitInstanceWindow` + `document:` cfg (drafts, recents, promotion, rename-follow, close prompts, `_history`/`_revert`, the History panel — `.claude/rules/document-windows.md`). The IDE has it for `.wrench` files; a *program* cannot declare "I edit files of type X". | 9 | lifecycle | expensive (a project-level `document` manifest + `Form` instances keyed by inode) | M | new |
| **L8** | **N windows of one form / instance windows.** `Forms.Detail` is one instance per form class (`prelude.ts` `WrenchForms_`); F11 creates controls, not forms. Apps that open a window per file/peer/folder or a fresh window per launch (calc's uncached mount) need `Form.new()` + `instanceKey`. | 8 | lifecycle | cheap in the prelude, medium in the runtime (per-instance ids) | M | new |
| **C8** | **HtmlDocument / HtmlView / WebView.** Rendered markdown/HTML content and sandboxed documents with typed navigation/message events. | 8 | control | cheap for HtmlDocument (`css`/`loadHtml`/`onLink`); medium for WebView | M | new — F16's Document view is Quick Look, not this |
| **S1** | **Same-origin fetch.** `FUTURE.md` § Net.fetch defers it on purpose (permission UX). Non-engine apps that fetch repo assets or tiles. | 7 non-engine (amp, atlas, flick, glyphs, help, internals, surf) | service | cheap mechanically; the deferred part is the permission design | S | new (deferred on record) |
| **C4** | **Tree** (nodes/expanded/value, rename, dnd, multi-select, toggles). | 7 | control | cheap (closed node values) | M | new |
| **S8** | **Format services.** Archive read/extract (`js/archive*`), PDF (`vendor/pdfjs` via PdfPages), image encode/export, markdown → HTML, ISO. | 6 | service | cheap for markdown and PDF (widgets exist); medium for archive/image via `callBin` | M | new |
| **S5** | **YoreLink collaboration for a made app.** `joinSession`, invites (`<app>:join?s=…`), `ShareStatus`, host/peer roles over the program's document. F19 is the IDE's own session. | 6 | service | expensive | L | new (F19 is IDE-only) |
| **C10** | **Domain document capabilities:** RichTextEditor, Sheet, Slide, VectorCanvas + Artboard + ToolPalette, HistoryPanel/ShareStatus. | 5 | control | cheap to *mount*; expensive to expose their command surfaces as values | L | new |
| **C7** | **Virtualized lists / IconGrid** (`VirtualList`, `IconGrid`, `contentVisibility` hydration). ListBox is not virtual. | 4 | control | cheap | S | new |
| **C9** | **CodeEditor** (completion scope, diagnostics, search, bookmarks, breakpoints). | 4 | control | medium (large value surface) | M | new |
| **C13** | **Console** widget as a control (output entries, prompt, history). The IDE's Output pane and droplets' console are not on a form. | 4 | control | cheap | S | new |
| **S9** | **VFS depth.** Version history (`listVersions`…), mounts/eject, Neighbors shares, Quick Look, `readURL` object URLs, xattrs. `VFS` has read/write/list/stat/mkdir/trash only. | 5 | service | cheap (pass-through) | S | new |
| **S7** | **Disc packages.** `ensureDisc`/`ensureApp` and a `packages` manifest field for a made app. | 5 non-engine | packaging | cheap | S | new |
| **S10** | **Clipboard beyond text** (images, files). `Clipboard.read/write` are strings. | 4 | service | cheap via `callBin` | S | new |
| **C11** | **Media players** (Audio/Video/MediaPlayer) as controls. | 3 | control | cheap | S | new |
| **C12** | **CardTable** as a control (piles, drag rules, animations, snapshot). | 2 | control | cheap | S | new |
| **C14** | **LcdDevice / AssistantCharacter.** | 2 | control | cheap but niche | S | new |
| **P2** | **Property-read round trips.** Every getter is a host call (`prelude.ts:118-130`); a 1000-cell grid is 1000 messages per refresh. Needs a snapshot/batch read (`form.values()`), or push-style bound values (F16's bindings are the right seam). | any app with >~1k live values (usage, glyphs, internals, spin) | performance | medium | M | partly F16 |
| **P3** | **Engine-class compute.** wasm engines, SAB/Atomics bridges, OffscreenCanvas/WebGL workers, AudioWorklet synthesis, getUserMedia, WASI kernel, in-browser LLM. The Wren VM is a scripting language in a worker; these are hosts. | 18 | performance / packaging | not applicable | — | impossible in principle |

Not gaps (already covered, listed so nobody re-derives them): dialogs and
file/colour/font pickers (M1.4, M1.5), timers (M1.6), key/mouse event objects
with `preventDefault` (M1.7), menus incl. popups (F6), drag and drop incl.
VFS file drops (F17), run-time controls and closures (F11), printing (F13),
data binding over VFS tables/CSV/Sheet/JSON (F16), a visible document
preview (F16), libraries via `import` (F12), UserControls (F15), per-form
names (M2), window switches (M3b), `App.tell`/`Bus`/`Win` for driving *other*
apps, `VFS` + `FolderAction`, `JSON`, `Clipboard` (text).

## Inherently poor fit

Separated as asked: *impossible in principle* versus *impossible today but
only a very large seam away*.

**Impossible in principle (18).** The app **is** a host for something the Wren
VM cannot be: a vendored wasm engine on a worker + `SharedArrayBuffer` bridge
(classicube, doom, dosbox, executor, flash, linux, machines, retro, scummvm,
tama, tic80, tuxracer, wasm4, wine), a WASI kernel with a byte-duplex terminal
(terminal), a WebGL renderer on a transferred canvas (teapot), a webcam +
segmenter pipeline (cam), an in-browser LLM with TTS (butler). A Wrench
project could wrap each one only by driving the existing app through
`App.tell`, which is the same app with a form in front of it. Their chrome
(Machines' manager, Wine's hub, Executor's tabs) would be feasible once C1–C5
exist, but the chrome is not the app.

**Poor fit, not impossible (5).**

- **wrench** — self-hosting the IDE in its own runtime would need every
  widget it uses (DesignSurface, PropertyGrid, DockLayout, CodeEditor,
  DocumentTabs) exposed as controls and a VM-in-VM for Run/debug. Nothing
  forbids it; nothing recommends it.
- **scribe** — the same VM-in-VM: its value is the compile-check worker, the
  debugger engine and the scripting dictionary, all host-side.
- **filer** — `category: "shell"`; it is the desktop. Its behaviour is the
  registry, VFS mounts, Quick Look, version history, Neighbors. Exposing all
  of that (S9 in full, plus icon grids and desktop-icon DnD) is exposing the
  shell.
- **installer** — a passive view driven by `packages/install.ts`'s state
  machine (`installerUI()` controller). The wizard *could* be a form, but the
  install orchestration would still be host-side; there is no app left.
- **internals** — reads process records, bus traffic, audio analysers and
  network state that exist only as host objects. Diagnostics of the host from
  inside a guest VM is the wrong direction.

Everything else in the table is a real gap, not a category error — including
the settings panels (one `Prefs` service away), the social apps (S2/S3), and
the document editors (L7 + C10 + S5).

## Leverage order

Ordered by apps unblocked per unit of work, respecting the rules: every item
is a generic capability in a shared layer, expressed as closed values, over an
API that already exists.

1. **L1 done properly, with the full dynamic-app contract (L2, L3, L4, L5, L8,
   S7 passthrough).** F10 as written generalizes droplets and stops at
   `show/hide/isVisible/openFile/onQuit`. Extending `registerDynamicApp`'s
   manifest to the same fields static manifests carry (`scheme`, `opens`/
   `openExts`/`openMimes`/`creates`, `verbs`, `packages`, `hideOnClose`,
   `singleton` vs new-window) and giving the run its own app id (run windows
   mount as `app: "wrench"`, `runtime.ts:512-517`) is one change to one
   registry function. Unblocks registration for all 88 and the lifecycle
   needs of ~40 windowed apps. **Do this inside F10**; retrofitting fields
   later means every made app is re-made.
2. **Chrome controls C1 + C2 + C3** (Toolbar/StatusBar, SplitView/Sidebar,
   Tabs). Three cheap exposures of existing widgets touch ~40 windowed apps and
   are prerequisites for every list/detail app. Ship each with the first sample
   that needs it (a two-pane file browser sample covers all three).
3. **C6/P1 drawing v2 + display-paced `Frame`, then L6 visual kinds on top.**
   The scene-per-frame shape removes the per-op round trip and the O(n²) append
   in one move, exposes the whole `CanvasPrimitive` vocabulary, and is the
   surface a wallpaper/saver/game kind draws into. Together: 30 apps, the
   entire `game`/`wallpaper`/`saver` population among them. Prove it on one
   windowed toy game as a sample before adding the kind.
4. **C4 + C5 + C7** (Tree, DataTable, virtual lists). Mid-cost, unblocks the
   remaining browsers and managers (help, viewer, mail, usage, glyphs, omnia,
   settings-yorenet, spin, archiver, wire).
5. **S3 identity, then S2 YoreNet, then S1 fetch.** Identity is a cheap read
   API that seven of the network apps also need; YoreNet is the one expensive
   service on this list and unlocks the whole `internet` category (beacon,
   buzz, chirp, chopper, mail, calendar, wire, surf, settings-yorenet). Fetch
   needs its deferred permission design first (`js/wren/FUTURE.md`).
6. **L7 document lifecycle + C10 + S5** for the desk/studio editors (page,
   sheet, slide, text, brush, burst). Expensive and narrow; L7 comes first
   because a text editor over `CodeEditor` (C9) with drafts and recents is a
   convincing sample on its own.
7. **S6 prefs + S4 audio + S8 formats.** Each is a small value-API over an
   existing module and finishes the settings, music and viewer apps.

After steps 1–4, the honest count is about 45 of the 62 blocked apps
feasible; after 5–7, all 62. The 18 engine-class apps stay where they are.

### Where to record decisions

This document ranks; it does not schedule. When a gap is picked up, add its
phase to `2026-09-19-wrench-roadmap.md` § Modernization order (file-overlap
table included) and mark the parity checklist row it affects. Nothing here
changes M1–M3's order; steps 1–3 can run after M2 without touching the files
M1/M2 rewrite except `prelude.ts` (each new control adds one generated class).
