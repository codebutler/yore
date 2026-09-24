# Wrench — the Coverage track

**Status:** plan, awaiting Eric's review. Nothing is built by this document.
**Date:** 2026-09-23
**Branch of record:** `wrench-integration` at `760d768cc` — M2 + M3b
(#1111), the code-editor/language-service work (#1106, which contains
#1107), #1108 and #1109 all merged on 2026-09-24 while this plan was being
written; the re-verification below was re-run against that commit.
**Supersedes for scheduling:** the gap analysis
[2026-09-23-wrench-app-coverage-gaps.md](./2026-09-23-wrench-app-coverage-gaps.md)
(which ranks but does not schedule) and bindings phase 4 in
[2026-09-23-wren-bindings-generation.md](./2026-09-23-wren-bindings-generation.md).

> **For agentic workers:** this is a track plan. Each C-phase gets its own
> executable plan (`docs/superpowers/plans/<date>-wrench-<phase>.md`, written
> with `superpowers:writing-plans`) when it is launched; the orchestrator
> schedules phases from § Schedule and the per-phase file lists.

Principles in force (Eric's decisions, restated so every phase is checked
against them): no VB6 nostalgia; no invisible form controls (non-visual
services are code APIs); no backwards compatibility (no migrations, shims or
aliases — replaced APIs are deleted and samples, help and tests rewritten);
use an existing system API before inventing one; no app-specific branches in
shared layers, apps stay DOM-free; expensive compute runs in a worker; every
code surface is the shared `CodeEditor`; the toolbar rule
(`.claude/rules/gui-apps.md`); every binding is a typed descriptor (a new
control is a descriptor + `build`, a new service is a descriptor + `.host.ts`
— never hand-written Wren or a hand dispatch table).

## 0. What changed since the gap analysis

The gap analysis was written against `wrench-modernize-plan` (#1085). Since
then M1 (#1096), bindings phases 0–2, F6/F11/F17, F10 Make App (#1092), the
toolbar work (#1101/#1104), the code-editor and language-service work
(#1106/#1107), M2 + M3b (#1111) and #1108/#1109 have landed on
`wrench-integration`. Every gap was re-checked against `760d768cc`:

| Gap | Then | Now | Evidence |
|---|---|---|---|
| **L1** Make App | blocked (88) | **closed** | #1092 merged: `js/scripting/droplets.ts` `registerAs` registers a `.wrench` droplet as `kind: "app"` under `droplet:<stem>`; `js/wrench-runtime/made-app.ts` maps show/hide/openFile/onQuit onto one run in `mode: "app"`. Samples are not pre-installed (F10 decision). |
| **L2** URL scheme | blocked (23) | open, resized | `registerDynamicApp` (`js/app-registry.ts:496-515`) accepts no `scheme`, and the made-app id `droplet:<stem>` contains a colon so the registry's implicit scheme claim can never match (`droplet-manifest.ts` says so on purpose). Needs an explicit `scheme` field and an `openUrl` on the made-app module — the dispatcher (`js/url-schemes.ts:111-136`) already calls `mod.openUrl`. |
| **L3** file-type ownership | blocked (25) | open | no `opens`/`openExts`/`openMimes`/`secondaryOpens`/`creates` on the dynamic manifest; the static `AppManifest` (`app-registry.ts:204-242`) has all of them, so it is a pass-through. |
| **L4** scripting verbs | blocked (14) | open | no `verbs`/`scripting`/`events` on the dynamic manifest; F10 decisions record "No scripting verbs yet". `createAppDispatcher` + `js/scripting/dictionary.ts` (`jsMethod`, `scriptClass`) are the dispatcher. |
| **L5** tray / background | blocked (13) | open | no `hideOnClose`/`trayIds` on the dynamic manifest; `taskbar/tray.ts` `add/update/remove/flashActivity` has no stdlib service. |
| **L6** visual kinds | blocked (20) | open | `registerDynamicApp` takes a `kind` string but the module shape is windowed-only; `registerLayer` (`js/canvas-grid.ts:160`) already takes `CanvasPrimitive`s through `GridDrawState.add`, so the layer kind and drawing v2 share one vocabulary. |
| **L7** document windows | blocked (9) | open | `runtime.ts:611` mounts every form with `mountToolkitWindow({ app: info.app, … })`; no `mountToolkitInstanceWindow`, no `document:` cfg. |
| **L8** N windows of a form | blocked (8) | open | `Form` is `construct: false`, one instance per class registered by the boot source; M2 (#1111) keeps that shape. |
| **C1** Toolbar/StatusBar | blocked (35) | open | coverage report: `Toolbar`, `ToolButton`, `StatusBar`, `Spacer`, `ToolbarSeparator` bound by no control. #1104 gave the toolkit the menu caret, overflow and shortcut hints, so a Wrench Toolbar control inherits them. |
| **C2** SplitView/Sidebar | blocked (20) | open | unbound. |
| **C3** Tabs/Segmented | blocked (15) | open | unbound. |
| **C4** Tree · **C5** DataTable · **C7** virtual lists/IconGrid · **C8** HtmlView/WebView · **C9** CodeEditor · **C11** media · **C12** CardTable · **C13** Console · **C14** LcdDevice | blocked | open | all unbound. #1106 (with #1107) grew `CodeEditor`'s value surface and added `js/wren/language/` (one resolver for hover, completion, Go to Definition) — a Wrench `CodeEditor` control gets those for free. |
| **C6/P1** drawing v2 | blocked (30) | open, unchanged | `controls/drawing.ts` is still an op list (`drawCall` appends; PictureBox commits `canvas.scene(drawingScene(drawing))` when calls pause), one host call per graphics call, no frame event. `Canvas.onWorkerFrameDue` exists in the toolkit and is unbound. |
| **C10** domain documents | blocked (5) | open | unbound; #1109's `Sheet`/`RichTextEditor` contract changes are in. |
| **S1–S10** services | blocked | open | `STDLIB_SERVICES` = VFS, Clipboard, Dialog, Timer, TimerHandle, Date, Font (descriptors) + hand-written `App`/`Bus`/`Win`/`Time`/`JSON`/`Runtime`/`FolderAction` `.wren`. No identity, network, audio, prefs, notify, formats. |
| **P2** property round trips | open | open | every getter is one host call (`prelude.ts`); no batch read. Closed by F16's bindings (below), not by a C-phase. |
| **P3** engine-class | impossible | impossible | unchanged. |

Baseline for the progress report: **17 of 116 toolkit widgets (15 %) are
reachable from Wren** (`bun scripts/report-wren-binding-coverage.mjs`), 7
descriptor services, 21 control types, **2 apps feasible now** (clock,
reversi; calc needs L4/L8), 63 blocked, 23 poor fit.

Two counts: `now` — the app can already be written as a project; `after` —
the phase that closes its last gap. The per-app table in the gap analysis is
still the ledger; § 4 turns it into a script.

## 1. Goal and scope

**Goal.** Every pc app that can sensibly be a Wrench project becomes buildable
as one: an author with Wrench and the public Wren API — descriptors only, no
host code — can write a project that does what the app does, and Make App
turns it into a Start-menu app with the same system integrations (file
types, URL scheme, verbs, tray, documents).

**"Covered" means:** every gap ID on the app's row in the gap analysis is
closed, as checked by the automated report (§ 4.3), where a gap is closed
when its detector passes (a control constructs the widget, a service is in
`STDLIB_SERVICES`, the made-app manifest carries the field). Coverage is a
property of the platform, not a promise that anyone rewrote the app.

**Acceptance test — "rebuild the real app".** For the reference apps (§ 4.1,
one per phase) it IS the acceptance test: the phase ships a committed sample
under `js/apps/wrench/samples/` that reproduces the named behaviours of the
real app, runs from the IDE and via Make App, and passes the samples test +
browser smoke. It is not a replacement: the F10 decision stands (samples stay
in New From Template; nothing is pre-installed), and the real app keeps its
place in the registry. For every other app, coverage is the report, not a
rebuild.

### 1.1 The three buckets

| Bucket | Count | Apps | Why |
|---|---|---|---|
| **Impossible in principle** | 18 | classicube, doom, dosbox, executor, flash, linux, machines, retro, scummvm, tama, tic80, tuxracer, wasm4, wine (wasm engines over worker + SAB bridges); terminal (WASI kernel + byte-duplex terminal); teapot (WebGL on a transferred canvas); cam (getUserMedia + segmenter); butler (in-browser LLM) | The app **is** a host for something a Wren VM cannot be. A project could only wrap the existing app through `App.tell`, which is that app with a form in front of it. Their *chrome* (Machines' manager, Wine's hub) is reachable after C1/C5, but the chrome is not the app. |
| **Out of scope by design** | 5 | wrench, scribe (VM-in-VM: the IDE, the compile checker, the debugger engine and the dictionary are host-side); filer (`category: "shell"` — it is the desktop: registry, mounts, Quick Look, versions, Neighbors); installer (a passive view over `packages/install.ts`'s state machine — no app is left once the orchestration stays host-side); internals (reads host-only process/bus/audio/network records — diagnosing the host from inside a guest is the wrong direction) | Nothing forbids them; nothing recommends them. Not counted as coverage targets. |
| **In scope** | 65 | everything else: 2 feasible now (clock, reversi) + 63 blocked | Each is a real gap, closed by a C-phase below. |

The 88 registered apps were recounted from `js/apps/*/manifest.ts` at
`760d768cc`: 70 `app`, 8 `wallpaper`, 6 `game`, 4 `saver` — the gap
analysis's numbers hold.

### 1.2 What a made app can and cannot be after this track

Can: a windowed app of any window shape (singleton, new-window-per-launch,
one-window-per-file), a document editor with the shared drafts/recents/
history chrome, a tray-resident background app, a URL-scheme target, an
`App.tell` target, a wallpaper, a screensaver, a game, a YoreNet peer, a
YoreLink host or peer, an audio/MIDI/TTS user, a disc-package consumer.

Cannot, and will not: host a wasm engine, run WebGL, open a camera, run a
worklet-class synthesizer, mount its own VFS backend, or read another app's
internals. Those stay TypeScript apps.

## 2. Phases

Ten C-phases (C0, C1, C3–C10 — the gap analysis's C2 is folded into C1) plus the three rewritten F-phases (§ 3). Each phase entry
has the same eight parts: gaps · design · what the author writes · files ·
apps · size · depends on · parallelism. Sizes: **S** one PR, **M** two or
three PRs, **L** four or more. "Apps: needs N / unlocks M" — N apps have a gap
in this phase; M apps have this phase as their last gap (computed by the
closure script in § 4.3 from the gap analysis table; the cumulative column is
in § 6).

**Merge points shared by every phase.** A new control or service appends one
line to each of: `js/wrench-runtime/controls/registry.ts` (`CONTROL_TYPES`)
or `js/wren/stdlib/services.ts` (`STDLIB_SERVICES`) + `js/wren/stdlib.ts`;
`docs/wren/SIGNATURES.md` (regenerated, `bun scripts/build-wren-signatures.mjs`);
`js/wren/reference.ts` (`DESKTOP_CLASSES`); and, for a service, a new
`docs/wren/desktop/<name>.md` with executed examples plus an
`implement(Desc, …)` in the Help examples' fake desktop
(`js/apps/help/wren-examples.test.ts`). These are **append-only one-liners**:
two phases touching them in parallel merge trivially, and the "parallel
group" column in § 6 treats them as non-conflicting. Everything else listed
under "Files" is real overlap.

**The recipe every phase reuses** (`.claude/rules/wren.md` § Bindings): a
control is `defineClass` beside its `build` through `control()`
(`controls/types.ts`), registered in `CONTROL_TYPES`, with its Properties
rows, Events rows, completion, Help page, SIGNATURES line and round trip
(`controls/descriptors.test.ts`) all derived. A service is `defineService`
in `js/wren/stdlib/<name>.ts` + `implement()` in `<name>.host.ts`. No phase
hand-writes Wren or a dispatch switch.

### C0 — the made-app contract

**Gaps:** L2 URL scheme · L3 file-type ownership · L4 scripting verbs · L5
tray/background · L8 instance windows · S7 disc packages (passthrough).

**Design.** A project carries an **app manifest** — a typed, literal block in
`ProjectInfo` (`js/wrench-runtime/project-model.ts`) edited in Project
Properties ▸ App and stamped onto the made-app record by Make App, so the
registry offers the app's file types, scheme and verbs **without loading the
runtime** (exactly how static manifests are registry-loaded literals):

```ts
// project-model.ts
export interface AppManifest {
  readonly scheme?: string;                 // "notes"  → notes:new
  readonly opens?: readonly string[];       // VFS record types
  readonly openExts?: readonly string[];
  readonly creates?: readonly { label: string; type: string; defaultName: string }[];
  readonly verbs?: Record<string, VerbDecl>; // the dictionary's own vocabulary
  readonly events?: Record<string, EventDecl>; // topics the app emits (validated payloads)
  readonly packages?: readonly string[];    // ensureApp on first launch
  readonly launch: "raise" | "new-window";  // second launch: raise, or a new Main
  readonly closeToTray: boolean;            // hideOnClose + the app keeps running
}
```

`registerDynamicApp` gains the same optional fields the static `AppManifest`
already has (`scheme`, `opens`, `openExts`, `creates`, `verbs`, `events`,
`packages`, `hideOnClose`, `trayIds`) — a pass-through, since every reader (`url-schemes`,
`file-handlers`, the "New" submenu, `appPackages`, the dictionary) reads
`APPS[id]`. `droplets.ts` `registerAs` copies the stamped block onto the row.
The made-app module (`made-app.ts`) gains `openUrl(url, parsed)` and a
`scripting` thunk that resolves verbs to the running program.

**The Wren side is `Program`** (already a service): it gains the events a
made app receives and the disc call.

| Member | What |
|---|---|
| `Program.onOpen { \|e\| … }` | a file opened with the app (double-click, Open With, a drop): `e.path`, `e.paths` |
| `Program.onUrl { \|e\| … }` | a `<scheme>:rest` dispatch: `e.url`, `e.rest`, `e.params` (Map) |
| `Program.onLaunch { \|e\| … }` | the app launched while running (`launch: "raise"` raises instead; the event is for `new-window` projects) |
| `Program.disc(id)` | `ensureDisc` → the mount path (rejects with the cancel error) |
| `Program.end()` | exists; quits the app (for `closeToTray` apps this is the only way out) |

**Verbs** are dispatched to a method of the same name on the **startup
object** (the running main form): `App.tell("droplet:Notes", "addNote", {…})`
→ `Forms.Main.addNote(args)` with `args` a Map and the return value
JSON-serialised — the same `jsMethod`-on-instance rule the dictionary uses
for TypeScript apps. The verb table (name, description, args, returns) is
typed in Project Properties ▸ Scripting with the dictionary's `TypeSpec`
vocabulary and lands in the manifest. Made apps get a synthesized script
class (`Notes.addNote(…)`) in every other Wren surface for free — the
dictionary already does that from `APPS`.

**Events on made apps.** The manifest's `events` block declares the topics
the app emits (name → payload shape, the same vocabulary as verbs; bindings
phase 5's `defineEvent` is the mechanism), and the program raises them with
`Bus.emit("<topic>", payload)` — the stdlib `Bus` already exists; what is
new is that a made app's topics are *declared*, so they validate, appear in
the dictionary for other scripts (`Stickies.onNoteCreated`) and in Help,
and `isEmittableByScript` derives from the set instead of an allowlist.

**Tray** is a code API, not a control (no invisible controls): a stdlib
service owned by the calling VM's app id.

```wren
Tray.show(Tray.icon("note", "Notes — 3 open"))
Tray.onClick { |e| Forms.Main.show() }
Tray.onMenu { |e| e.items = [Menu.item("New Note") { … }, Menu.item("Quit") { Program.end() }] }
Tray.flash()
Tray.hide()
```

Host: `taskbar/tray.ts` `add/update/remove/flashActivity`; `maybeQuit`
already keeps the record alive while a tray icon exists, and `closeToTray`
maps to `hideOnClose: true` on every form mount, so × hides.

**Instance windows (L8).** Forms become constructible: `construct: true` on
the user's subclass through the boot source (M2's per-form boot class), so
`Detail.new()` makes a fresh instance and `Forms.Detail` stays the default
one. A form may carry a **key** — `Note.instance(path)` returns the running
instance with that key or constructs one (`Note.new(path)` when the class
declares `construct new(path)`) — which is `instanceKey` semantics in the
runtime: one window per key, a second `show` raises. `launch: "new-window"`
constructs a new startup form per launch (calc's uncached mount).

**What the author writes** — Stickies, the reference app (§ 4.1):

```wren
// Project Properties ▸ App: scheme "stickies", opens ["note"], creates
// [{ label: "Sticky Note", type: "note", defaultName: "Note.txt" }],
// launch: "new-window", closeToTray: true.
class Main is Form {
  construct new() {}
  Form_Load(e) {
    Tray.show(Tray.icon("sticky", "Stickies"))
    Tray.onMenu { |e| e.items = [Menu.item("New Note") { Note.new(VFS.create("/Home/Documents/Notes", "note")).show() }] }
    Program.onOpen { |e| for (p in e.paths) Note.instance(p).show() }
    Program.onUrl { |e| if (e.rest == "new") Note.new(VFS.create("/Home/Documents/Notes", "note")).show() }
    Program.onLaunch { |e| Note.new(VFS.create("/Home/Documents/Notes", "note")).show() }
  }
  // verb "newNote" (Project Properties ▸ Scripting) → App.tell(...) lands here
  newNote(args) { Note.new(VFS.create("/Home/Documents/Notes", "note", args["text"])).show() }
}

class Note is Form {
  construct new(path) { _path = path; this.key = path; body.text = VFS.read(path) }
  body_Change(e) { VFS.write(_path, body.text) }
}
```

**Files.** `js/app-registry.ts` (`registerDynamicApp` fields), `js/scripting/
droplets.ts` + `droplet-manifest.ts` (stamp + row), `js/wrench-runtime/
made-app.ts` (`openUrl`, verbs, tray-quit), `project-model.ts` (`AppManifest`),
`runtime.ts` (instance keys, `hideOnClose`, `launch`), `prelude.ts` (form
constructors, `instance`), `model/form.ts` (`key`, `instance`), `model/
library.ts` (`Program` events + `disc`), `js/wren/stdlib/tray.ts` + `tray.host.ts`,
`js/apps/wrench/project-properties-view.ts` (App + Scripting pages),
`make-app-view.ts`, samples (`stickies.wrench` new; `hello`/`address-book`
unchanged), `help.md`, `docs/wren/desktop/tray.md` + `program.md`.

**Apps:** needs 32 / unlocks 7 in the § 6 order (amp, atlas, calc, cards, stickies, tasks, tips). **Size: M.**
**Depends on:** nothing (M2, which rewrote `prelude.ts`, `form-model.ts`,
`project-model.ts` and `runtime.ts`, merged as #1111). **Parallel with:**
C1, C3, C6, C9, C10 (no file overlap). Not with C4 or C8 (both extend the
manifest and `made-app.ts`).

### C1 — chrome controls

**Gaps:** C1 Toolbar/StatusBar · C2 SplitView/Sidebar · C3 Tabs/Segmented.

**Design — which toolkit widgets become controls.** A control is something
the user sees on a running form and that a Wren program configures with
values. Decided list:

| Control (new) | Toolkit widget | Shape |
|---|---|---|
| `Toolbar` | `Toolbar` | a container docked to the form's top edge (Anchor left+right+top, fixed 32px), holding `ToolButton`s and `Separator`s. Overflow, the menu caret and shortcut hints come from #1104 for free. |
| `ToolButton` | `ToolButton` | `icon`, `text` (optional label), `tooltip`, `shortcut` (hint text only; the key stays in `Form_KeyDown`), `menu` (a `Menu` value from F6 → the caret), `pressed`, `Click` |
| `Separator` | `ToolbarSeparator` / `Spacer` | `kind: "line" \| "space"` inside a Toolbar or StatusBar |
| `StatusBar` | `StatusBar` | a container docked to the bottom edge (26px), `text` for the one-label case; children are `Label`s / `ToolButton`s |
| `SplitView` | `SplitView` | a container with two panes (each a `Column`), `orientation`, `position` (px, persisted under the form+control name), `collapsible: "none" \| "first" \| "second"`, `firstVisible`/`secondVisible`, `Resize` |
| `Sidebar` | `Sidebar` | a rail of `items` (text, icon, badge), `value`, `Change` — the Mail/Beacon/Omnia rail |
| `Tabs` | `TabbedPane` | a container whose children are `TabPage`s (`text`, `icon`, `badge`); `value`, `Change`; pages are containers |
| `Segmented` | `Segmented` | `items`, `value`, `Change` — filter tabs |
| `SearchField` | `SearchField` | `text`, `placeholder`, `Search` (Enter), `Change`, `Escape` |
| `Panel` | `Panel` | titled bordered container, `text`, `headerBand` |
| `Notice` | `Notice` | `text`, `tone: "info" \| "error" \| "warning"` |
| `Badge` | `Badge` | `text`, `tone` |

`ProgressBar`, `HSlider` and `VSlider` already exist as controls (over
`Progress` and `Slider`); the brief's Progress/Slider rows are closed.

Containers use F8's machinery: `Toolbar`/`StatusBar`/`SplitView` panes/
`TabPage`s are `container: true` design items; the DesignSurface's flow
mode lays out a Toolbar's children (`flow: { direction: "row" }`) so a
designer drags tool buttons into it in order.

**Not controls** (and why): `Box`/`Span`/`Para`/`Heading`/`Bold`/`Article`/
`CodeBlock`/`InlineCode`/`Link`/the `Table` family/`Grid`/`FormRow`/
`FieldLabel`/`Fieldset`/`Legend` — markup primitives for TypeScript views; a
form is Label + Row/Column + GroupBox. `IconButton`/`GhostButton`/
`LabeledToolButton`/`NavGroup`/`StatusToggle`/`ViewToggle` — faces of
`ToolButton` (`style: "icon" \| "labeled" \| "ghost"`), not separate
controls. `ListRow`/`ListDetail`/`StatTile`/`SectionHeader`/`Dot`/
`Throbber`/`EmptyState` — composition recipes (SplitView + ListView, Label
+ Progress). `Surface`/`Overlay`/`Popover` — menus and dialogs cover them.
`DocumentTabs` — its consumer class (Terminal) is out of scope; a
document-per-tab app in Wrench is N `Note.instance` windows. System-owned
(`DesktopIconLabel`, `SelectionMarquee`, `PreviewStamp`,
`ScreensaverBackdrop`), IDE-class (`DesignSurface`, `PropertyGrid`,
`DockLayout`, `DockPanelFrame`, `ToolPalette`, `Artboard`,
`WindowFramePreview`, `HistoryPanel`, `ShareStatus`, `PrintHost`) and
engine surfaces (`EngineSurface`, `Wasm4Console`, `FlashConsole`,
`CameraSource`, `TerminalSurface`) are never controls.

The toolbar rule applies to made apps as it does to every app: Undo/Redo/
clipboard/Print/Options/Help rows go in the form's titlebar menu (F6's
`Menu` on the form) or a right-click menu, never on a `Toolbar`.
`js/apps/toolbar-rule.test.ts` is extended to scan sample projects'
ToolButton tooltips.

**What the author writes** — Cards (contacts, § 4.1):

```wren
class Main is Form {
  Form_Load(e) {
    // toolbar: [New] [Delete] | [Search field]
    newButton.onClick { |e| addCard("New Contact") }
    search.onSearch { |e| people.items = store.matching(search.text) }
    split.position = 200                     // persisted per form+control name
    people.onChange { |e| showCard(people.value) }
    tabs.value = "details"
    status.text = "%(people.items.count) contacts"
  }
  addContact(args) { addCard(args["name"]) }  // verb (C0)
}
```

**Files.** `js/wrench-runtime/controls/{toolbar,toolbutton,separator,
statusbar,splitview,sidebar,tabs,segmented,searchfield,panel,notice,badge}.ts`
(new), `controls/registry.ts`, `controls/types.ts` (container flow
options), `js/wrench-runtime/layout.ts` (edge docking for Toolbar/StatusBar),
`js/apps/wrench/props.ts` only if a new row kind is needed (none expected),
`js/apps/toolbar-rule.test.ts`, samples (`cards.wrench` new;
`address-book.wrench` rewritten onto SplitView + Toolbar), `help.md`.

**Apps:** needs 22 / unlocks 0 on its own in the § 6 order (cards and tasks also need C0's verbs and tray; every rail/toolbar app needs it). **Size: M.** **Depends on:**
nothing (M2 does not touch `controls/`). **Parallel with:** C0, C3, C6, C7,
C9, C10. Not with C5 (same `registry.ts` region is fine; `types.ts` container
options overlap).

### C3 — drawing v2 and frame pacing

**Gaps:** C6/P1 drawing surface + throughput.

**The measured constraint (PoC, this branch).**
`scripts/poc/wrench-scene-bench.poc.mjs` sends one scene of N line
primitives per frame from a worker VM, in three encodings, and times the
frame (VM build + serialise + host call + host parse), median of 30:

| Encoding | N=500 | N=2000 | Per primitive |
|---|---|---|---|
| List of Maps via `Host.callJSON` (what `t.list(t.value)` emits) | 122 ms | 841 ms | ~240–420 µs |
| flat List of numbers/strings via `Host.callJSON` | 165 ms | 1 947 ms | ~330–970 µs |
| Wren string builder via `Host.call` (no JSON) | 17 ms | 115 ms | ~33–57 µs |
| host-side parse of any of the above | 0.2–1.0 ms | | |

And `scripts/bench-wren.mjs`: one worker host call ≈ **0.09 ms** round trip
(postMessage + asyncify), so "one call per primitive" is 180 ms for 2 000.

The conclusion is not a budget number but a design rule: **a per-frame scene
cannot be built as Wren values and serialised by Wren.** Pure-Wren
`JSON.stringify` is the whole cost; the host parse is noise. Even the best
Wren-side encoding (a string builder) caps a frame at ~300 primitives with
the VM doing nothing else. That rules out the gap analysis's sketch
("`defineClass("Canvas")` whose batched scene is one `t.list(t.record)`
method").

**Design.** The scene is accumulated **host-side, inside the VM's worker**,
by synchronous worker-local host methods, and flushed to the page once per
frame as one transferable buffer:

- `js/wren/` gains **worker-local methods**: a `createVM({ localMethods })`
  table that the VM worker itself answers, synchronously, without the
  asyncify suspend or a message to the page. The C shim already has the
  non-suspending twin (`host_call_sync` in `vendor/wren/wren_host.c`, used
  while a debugger stop is nested); a `Host.callLocal(name, arg)` foreign
  routes to it. Pure, DOM-free, no page state — exactly the kind of method
  the worker may own (`docs/wren-workers.md`: the worker never imports the
  DOM/VFS/registry graph).
- `js/wrench-runtime/scene-builder.ts` (pure, bun-tested, runs in the VM
  worker): `Draw.*` calls append packed primitives to a growable
  `Float32Array` + a string table; `flush()` returns `{ buffer, strings }`
  (transferred) and the page's `scene-decoder.ts` turns it into
  `CanvasPrimitive[]` for `canvas.scene(...)`. One decoder, one encoder, one
  round-trip test over every primitive kind.
- The **whole `CanvasPrimitive` vocabulary** is exposed, nothing more:
  line, rectangle, circle, ellipse, sector, text (family/weight/align/
  baseline), path (move/line/quadratic/cubic/arc/close), image, pixels,
  group (transform/clip/opacity), fills (colour, linear/radial/conic
  gradient), shadow, dither. A colour is a `Color` value or a theme token
  (`Color.theme("fg", 0.5)`), so a made app flips with the theme.
- **`Canvas` control** (new) replaces PictureBox's drawing. `PictureBox`
  keeps its picture and container roles; `cls/line/box/circle/pset/print/
  refresh`, `currentX/Y`, `autoRedraw` and `Paint` are **deleted** (no
  compatibility; the analog-clock sample is rewritten). `Canvas` props:
  `pixelated`, `background`, `animate` (bool: Frame events on), `captured`
  (pointer capture, read-only), `locked` (pointer lock request). Methods:
  `draw { |d| … }` (runs the block with a `Draw` accumulator and commits the
  scene once), `pixels(bytes, x, y, w, h)` (a `t.bytes` member over
  `callBin` for per-pixel effects — mandelbrot), `capture()`/`release()`,
  `image(path)` (an image handle cached host-side by VFS path). Events:
  `Frame(e)` (`e.dt`, `e.now`, `e.width`, `e.height`), the shared
  `MouseMove/Down/Up/Wheel` with `x/y`, `KeyDown/Up`.
- **Frame pacing.** `animate = true` subscribes the control host to the
  page's frame clock (`requestAnimationFrame` on the main thread; the toolkit
  `Canvas.onWorkerFrameDue` is the same signal when the surface is
  display-paced). Each tick, the host **draws the last scene it has** and
  cues the VM with one `Frame` event; the VM's handler ends with `draw`,
  whose flush arrives before the next tick. So a frame is: one event
  message page→worker, N local calls inside the worker, one transferable
  worker→page. **One frame of latency by construction**; the main thread
  never waits on the worker (a `Frame` is skipped, not queued, while the
  previous one is still being handled — the event loop's coalescing rule,
  logged under `yore.wrench.frameDebug`). Under the compositor the scene
  commit is the toolkit's retained `canvas.scene()`, so the renderer's own
  dirty tracking applies; there is no polling repaint.
- **The local foreign takes numeric slots, not a string.** The bench's
  string-builder row (~35–65 µs per primitive) is mostly Wren-side number
  formatting; a `Host.callLocal(name, arg)` that took a string argument
  would pay that again. `Draw.line(x1, y1, x2, y2, color, width)` is a
  foreign with one `wrenGetSlotDouble` per numeric parameter and a string
  table index for colours, so nothing is formatted in Wren. This is the
  requirement the budget rests on.
- **Budget** (a hypothesis until the phase's first task measures it, since
  the local-method foreign does not exist yet): `Draw.*` ≤ 5 µs per call in
  the worker (a plain EM_JS call reading slots; no asyncify) → 2 000
  primitives ≈ 10 ms of VM time per frame, 60 fps with headroom; page side ≤ 2 ms per frame for
  decode + `scene()` at 2 000 primitives (the PoC measured 1 ms for parse
  alone). If the local call measures above 20 µs, the budget drops to ~500
  primitives per frame and `Draw.pixels` is the documented route for
  per-pixel effects — reported in the phase PR, not hidden.
- **Not in this phase:** rasterising in a worker. `renderCanvasScene` lives
  only in `sdk/platform/renderer/dom-renderer.ts`; there is no worker
  rasteriser for scene values, and building one is a renderer change that
  no measurement yet calls for. The VM (the simulation) already runs off
  the main thread, which is what `workers.md` asks. Recorded as an open
  question (§ 5).

**What the author writes** — Asteroids (windowed, § 4.1):

```wren
class Main is Form {
  Form_Load(e) { canvas.animate = true }
  canvas_Frame(e) {
    _world.step(e.dt)
    canvas.draw { |d|
      d.rect(0, 0, e.width, e.height, Color.black)
      for (a in _world.asteroids) d.path(a.outline, null, Color.white, 1)
      d.group(Draw.transform(_ship.x, _ship.y, _ship.angle)) { |g|
        g.path([[10, 0], [-6, 6], [-6, -6]], Color.white, null, 0)
      }
      d.text(8, 8, "Score %(_score)", Color.theme("fg"), 14, "mono")
    }
  }
  canvas_KeyDown(e) { if (e.key == Keys.left) _ship.turn(-1) }
}
```

**Files.** `vendor/wren/wren_host.c` (`fn_call_local` over `host_call_sync`;
pc source, rebuilt with `vendor/wren/build.sh`), `js/wren/{index,types,
vm-worker,worker-backend}.ts` (`localMethods`), `js/wrench-runtime/
scene-builder.ts` + `scene-decoder.ts` (+ tests), `controls/canvas.ts` (new),
`controls/picturebox.ts` + `drawing.ts` (drawing deleted; `drawing.ts`
becomes the `Draw` value descriptors), `model/draw.ts` (the `Draw` service
+ primitive values), `control-host.ts` (frame clock + coalescing),
`run-view.ts`, samples (`asteroids.wrench` new; `analog-clock.wrench`
rewritten), `help.md`, `docs/wren-workers.md` (local methods section).

**Apps:** needs 27 / unlocks 1 (pinball) — the count is small because 20
more of the 27 also need C4, which builds on this. **Size: L.** **Depends
on:** nothing (M2 does not touch these files; `controls/picturebox.ts` and
`drawing.ts` are 4-line diffs on the M2 branch — trivial to rebase).
**Parallel with:** C0, C1, C6, C7, C9, C10. Not with C4 (C4 consumes the
scene builder and the `Draw` descriptors) or C5 (shared `control-host.ts`).

### C4 — visual kinds: wallpaper, screensaver, game

**Gaps:** L6.

**Design.** A project has a **kind**: `app` (forms) or `layer`. A layer
project has no form; its startup object is `class Main is Layer`, one class
per project, and Project Properties ▸ App picks which layer it is —
`wallpaper`, `saver` or `game` — which becomes the registry `kind` on Make
App. The three kinds are one runtime shape with three registrations, exactly
as `js/lib/toy-shell.ts` already treats them:

| Kind | Registered as | Input | Stops when |
|---|---|---|---|
| wallpaper | `kind: "wallpaper"` → the wallpaper picker | none (pointer optional: `Main.pointer = true` opts in) | another wallpaper is picked |
| saver | `kind: "saver"` → the saver pool + Settings preview + Lock | none; any input ends it (the orchestrator's rule) | the orchestrator says so |
| game | `kind: "game"` (category `wallpaper`) → Start ▸ Games | keys through `keyboard.ts` `pushHandler`, pointer through the grid canvas | Escape, or `Program.end()` |

`Layer` is a descriptor (`model/layer.ts`, `listeners: "vm"`) whose one
surface is the desktop grid canvas: the run registers a `registerLayer(fn)`
draw callback that **paints the last flushed scene** through
`GridDrawState.add(...primitives)` (the same `CanvasPrimitive`s — the grid
already takes them) and raises `Frame(e)` per tick with `e.dt`, `e.now`,
`e.width`, `e.height`, `e.cell` (the 10px grid), `e.obstacles` (window
rects from `desktop-obstacles.ts`, so a layer respects windows like Snow
and Conway do). Drawing is C3's `Draw` accumulator; `Layer.draw { |d| … }`.
Keys: `KeyDown/KeyUp` (game only; `Escape` ends the run before the handler
sees it). Pointer: `MouseMove/Down/Up` in desktop coordinates when
`pointer = true`. `Layer.theme` exposes the grid theme colours. Saver mode
(`enterSaverMode`) is the orchestrator's; a layer does not know which
registration it is running under except through `Program.kind`.

The IDE: a layer project has no designer tab — the Design tab shows a
`Canvas`-sized preview of the layer running windowed (the toy shell's
`makeWindowedHost` is the model: same code, a window instead of the
desktop), so Run in the IDE never takes over the desktop; Make App is where
it becomes the real thing. Made layers use `registerDynamicApp` with the
kind and a `start/stop/isActive` module (`layer-run.ts`) — the second module
shape `registerDynamicApp` accepts, mirrored from static visual apps.

**What the author writes** — Conway (wallpaper) and Starfield (saver), § 4.1:

```wren
class Main is Layer {
  construct new() { _cells = null }
  Frame(e) {
    if (_cells == null || _cells.cols != e.cols) _cells = Life.new(e.cols, e.rows)
    _cells.mark(e.obstacles, e.cell)          // windows are permanently alive
    if (e.now - _last > 110) { _cells.step(); _last = e.now }
    this.draw { |d|
      for (c in _cells.alive) d.rect(c.x * e.cell, c.y * e.cell, e.cell, e.cell, Color.theme("accent", 0.5))
    }
  }
  KeyDown(e) { if (e.key == Keys.space) _paused = !_paused }   // game/wallpaper only
}
```

**Files.** `js/wrench-runtime/layer-run.ts` (new: registerLayer + frame
loop + obstacles + keys + the three registrations), `model/layer.ts` (new),
`model/index.ts`, `project-model.ts` (`kind`, layer startup object),
`made-app.ts` (a `start/stop/isActive` module for layers), `js/scripting/
droplets.ts` (`kind` from the stamp), `js/app-registry.ts`
(`registerDynamicApp` visual-module shape), `js/apps/wrench/{view,index,
new-project,new-project-view,project-properties-view}.ts` (layer projects:
no designer, windowed preview, templates), samples (`conway.wrench`,
`starfield.wrench`, `snake.wrench` new), `help.md`.

**Apps:** needs 20 / unlocks 20 (all 8 wallpapers, 4 savers, 6 games, plus
asteroids and tetris, whose wallpaper twins ride their scheme — every
`game`/`wallpaper`/`saver` registration in pc). **Size: M.** **Depends on:** C3 (the accumulator and
`Draw`), C0 (the manifest and `registerDynamicApp` fields — same files).
**Parallel with:** C5, C6, C7, C9, C10.

### C5 — data and content controls

**Gaps:** C4 Tree · C5 DataTable · C7 virtual lists/IconGrid · C8 HtmlView/
WebView · C9 CodeEditor · C11 media players · C12 CardTable · C13 Console ·
C14 LcdDevice/AssistantCharacter.

Two PRs by shape (C5a rows-and-trees, C5b content surfaces); one phase
because they share `control-host.ts`'s value-marshalling additions (row
records, node trees) and the same reference app.

**Design — C5a.**

| Control | Widget | Values in / events out |
|---|---|---|
| `Tree` | `Tree` | `nodes` (a List of `TreeNode` values: `id`, `text`, `icon`, `children`, `toggles`, `muted`, `renamable`), `value`/`values` (multi-select opt-in), `expanded`; `Select`, `Activate` (double-click/Enter), `Rename` (a request), `Toggle`, `Move` (dnd), `Reorder` (sortable), `Context` (right-click → the app opens a `Menu.popup`) |
| `Table` | `DataTable` | `columns` (List of `Column` values: `id`, `text`, `width`, `align`, `sortable`), `rows` (List of Maps keyed by column id), `sort`, `value` (selected row id), persisted column state under form+name; `RowClick`, `RowActivate`, `RowContext`, `SortChange` |
| `ListView` | `VirtualList` + `ListRow` | a virtualised list of `items` (text, detail, icon, badge) with `value`; `Change`, `Activate`, `Context` — the mail-list / omnia-results shape ListBox is not (ListBox stays the small `SelectList`) |
| `IconGrid` | `IconGrid` + `IconGridLabel` | `items` (icon or image path + label), `value`/`values`, marquee, `Change`, `Activate`, `Context` |

Rows and nodes are **values, pushed whole**: `table.rows = …` replaces the
list; the host reconciles by id (the toolkit's `each()` identity rule) so a
re-push of unchanged rows keeps their DOM. Reads are by id
(`table.row(id)`), never a per-cell getter — this is what keeps P2 out of
these controls (the bulk read seam is F16's bindings).

**Design — C5b.**

| Control | Widget | Notes |
|---|---|---|
| `HtmlView` | `HtmlDocument` | `html` (a string the program renders itself — `Markdown.toHtml` from C6 is the usual source), `css`; `Link(e)` (href) — help's article pane, omnia's reader |
| `WebView` | `WebView` | `url` (yore:// and same-origin only — its Gecko/engine mode is P3), `Navigate(e)`, `Message(e)` (`postMessage` both ways as JSON) — surf's `yore://` pane, spin's preview |
| `CodeEditor` | `CodeEditor` | `text`, `language`, `lineNumbers`, `readOnly`, `diagnostics` (List of values), `completions` (a scope value), `foldRanges`, `bookmarks`, `selection`; `Change`, `SelectionChange`, `Save` (mod+S). The shared language service (`js/wren/language/`, #1106) answers hover/completion when `language == "wren"`. Every code field in a made app is this control — never a `TextBox` (Eric's rule) |
| `Console` | `Console` | `append(text, kind)`, `clear()`, `prompt` (bool), `history`; `Submit(e)`, `LinkActivate(e)` |
| `MediaPlayer` | `MediaPlayer`/`AudioPlayer`/`VideoPlayer` | `path`, `playing`, `position`, `duration`, `volume`, `video` (bool); `Loaded`, `Time`, `Ended` |
| `CardTable` | `CardTable` | `piles`, `canDrag`/`canDrop` predicates as Wren blocks, `place/moveCards/flip/dealAnimate`, `snapshot`; `Move`, `Tap`, `DoubleTap`, `PileTap` — solitaire/hearts |
| `Lcd` | `LcdDevice` | `scene` (C3's `Draw`), buttons `A/B/C` → `Action(e)` — egg |
| `Character` | `AssistantCharacter` | `gesture`, `sleeping`, `speaking`, `say(text)` — cheap; butler itself stays P3 |

**What the author writes** — Usage (§ 4.1: VFS scan + treemap + table):

```wren
class Main is Form {
  Form_Load(e) {
    table.columns = [Column.new("name", "Name", 240), Column.new("size", "Size", 90).align("right").sortable()]
    scan("/Home")
    table.onRowActivate { |e| scan(e.row["path"]) }
    table.onSortChange { |e| table.rows = _sorted(e.column, e.direction) }
    canvas.animate = false
  }
  scan(path) {
    _tree = Usage.scan(path)                              // pure Wren over VFS.list
    table.rows = _tree.children.map { |n| {"id": n.path, "name": n.name, "size": n.bytes, "path": n.path} }.toList
    canvas.draw { |d| for (r in Treemap.layout(_tree, canvas.width, canvas.height)) d.rect(r.x, r.y, r.w, r.h, r.color, Color.theme("fg", 0.3), 1) }
    status.text = "%(Bytes.format(_tree.bytes)) in %(path)"
  }
}
```

**Files.** `js/wrench-runtime/controls/{tree,table,listview,icongrid}.ts`
(C5a) and `{htmlview,webview,codeeditor,console,mediaplayer,cardtable,lcd,
character}.ts` (C5b), `model/values.ts` (TreeNode, Column, Row, Diagnostic,
CompletionScope values), `controls/registry.ts`, `control-host.ts` (record/
node marshalling, id reconciliation), `js/apps/wrench/props.ts` only if a
`nodes`/`rows` design-time editor is wanted (recommended: none — data comes
from code), samples (`usage.wrench` new; `help-lite` not a sample),
`help.md`.

**Apps:** needs 20 / unlocks 9 in the § 6 order (archiver, egg, flick,
hearts, help, omnia, settings-network, solitaire, viewer); mail, wire, spin
and settings-yorenet also need C7/C8. **Size: L** (two PRs). **Depends on:** C1 (container
options in `controls/types.ts`); the language service (#1106/#1107) and the
`Sheet`/`RichTextEditor` contracts (#1109) it builds on are merged.
**Parallel with:** C0, C4, C6, C7, C9, C10.

### C6 — services I: identity, fetch, formats, storage, notifications, clipboard

**Gaps:** S1 fetch · S3 identity · S8 formats · S9 VFS depth · S10 clipboard
formats · plus per-app storage and notifications (used by most apps; not
numbered in the gap analysis because `App`/`Bus` were assumed to cover them —
they do not).

**Design.** Six stdlib services, each `defineService` + `.host.ts` over the
existing `js/` module, no new mechanism:

| Service | Members | Host module |
|---|---|---|
| `Identity` | `pubkey`, `screenName`, `profile` (read); `setScreenName`, `setProfile`; `sign(bytes)` → bytes and `verify(pubkey, bytes, sig)` over `callBin` (BIP-340, the Nostr keypair) | `js/identity.ts` |
| `Net` | `fetch(url)` → `Response` value (`status`, `text`, `json`, `bytes`) — **same-origin and the pc-controlled package host only** in this phase (repo assets, tiles, disc pointers); any other origin raises `PermissionError` | `fetch` behind `js/scripting/permissions.ts` |
| `Markdown` | `toHtml(text)`, `toText(text)` | the Help/Omnia renderer, hoisted to `js/markdown.ts` if it is not already shared |
| `Archive` | `list(path)`, `read(path, entry)` → bytes, `extract(path, entry, dest)`, `create(paths, dest)` | `js/archive*` |
| `Image` | `info(path)`, `encode(pixels, w, h, format)` → bytes, `decode(bytes)` → pixels, `resize(...)` | the canvas pixel helpers under `sdk/platform/canvas.ts`, wrapped host-side (never a context handout) |
| `Storage` | `get(key)`, `set(key, value)`, `remove(key)`, `keys()` — per-app, JSON values, persisted (`js/app-state.js` keyed by the app id) | `js/app-state.js` |
| `Notify` | `show(title, body, options)` (actions, icon), `progress(id, fraction, text)` | `js/notify.ts` |
| `Clipboard` (extend) | `readImage()`/`writeImage(bytes)`, `readFiles()`/`writeFiles(paths)`, `has(format)` | `sdk/platform/clipboard.ts` |
| `VFS` (extend) | `versions(path)`, `readVersion(path, id)`, `restoreVersion(path, id)`, `mounts()`, `eject(path)`, `readURL(path)` (an object URL for `Image`/`MediaPlayer` paths), `xattr(path, key)`/`setXattr` | `js/vfs/index.ts` |

**Fetch permission (the deferred design in `js/wren/FUTURE.md`).** Decided
here as: same-origin + the package host (`pc-previews.<sub>.workers.dev`)
need no prompt — that is what every in-scope app fetches (glyph manifests,
atlas tiles, disc pointers). Any other origin is an error in this phase;
a per-app "may reach `<origin>`" grant with a one-time prompt is § 5's
open question #4, not built until a sample needs it.

**What the author writes** — Glyphs (§ 4.1: manifest fetch + icon grid +
search + sidebar):

```wren
class Main is Form {
  Form_Load(e) {
    var sets = JSON.parse(Net.fetch("img/icons/manifest.json").text)
    sets.value = sets.keys.toList
    sets.onChange { |e| showSet(e.value) }
    search.onChange { |e| grid.items = _all.where { |g| g.name.contains(search.text) }.toList }
    grid.onChange { |e| status.text = "%(e.value)  —  %(Storage.get("recent").count) recent" }
    grid.onActivate { |e| Clipboard.write("<span class=\"px-icon px-%(e.value)\"></span>"); Notify.show("Copied", e.value) }
  }
}
```

**Files.** `js/wren/stdlib/{identity,net,markdown,archive,image,storage,
notify}.ts` + `.host.ts` (new), `clipboard.ts`/`clipboard.host.ts` and
`vfs.ts`/`vfs.host.ts` (extended), `services.ts`, `stdlib.ts`,
`js/scripting/permissions.ts` (fetch origins), `js/wren/FUTURE.md` (the
Net.fetch deferral is resolved), `js/markdown.ts` (hoist if needed), `docs/wren/desktop/{identity,net,markdown,archive,image,storage,
notify}.md`, `js/apps/help/wren-examples.test.ts` (fake desktop), samples
(`glyphs.wrench` new), Scribe droplets gain these for free.

**Apps:** needs 22 / unlocks 0 on its own in the § 6 order (its six
browsers — archiver, atlas, flick, help, omnia, viewer — close with C0 and
C5). **Size: M.** **Depends on:** nothing. **Parallel with:** every
control phase (C1, C3, C4, C5) and C0, C9, C10 — the stdlib tree and the
Wrench tree do not overlap.

### C7 — services II: YoreNet

**Gaps:** S2 YoreNet fabric.

**Design.** The fabric only, as values, with the safety rules the
TypeScript apps follow: `ensureOnline()` is the one way online (never a
per-app probe), rooms are Trystero rooms through the central proxy (TURN
comes from `js/network/index.ts`, never from a program), presence is the
shared `installPresenceProtocol`, and leaving a room is automatic when the
run ends (the runtime sweeps every room a VM joined, like timers).

| Service / class | Members |
|---|---|
| `Net` (extend C6's) | `online()` → connects with the system toast if needed; `isOnline`, `state`, `peers`; `onState { \|e\| … }` |
| `Room` (class) | `Room.join(name)` → handle; `send(action, payload, peer?)`, `on(action) { \|e\| e.peer, e.payload }`, `peers`, `onJoin`/`onLeave`, `leave()`; payloads are JSON values; bytes ride `callBin` (`sendBytes`) |
| `Presence` | `roster` (List of `Peer` values: pubkey, screenName, status, rooms), `status=`, `awayMessage=`, `onChange`, `publishRoom(name)` (the "room list" Doom uses) |
| `Nostr` | `publish(kind, content, tags)`, `subscribe(filter) { \|e\| … }`, `relays`; `upload(bytes)` → a Blossom URL — `js/nostr/` is already the hoisted service |
| `Post` (YorePost) | `send(envelope)`, `onReceived { \|e\| … }` — `js/mail/api.ts` + `net.ts` |

Not exposed: raw Trystero, TURN config, relay URLs (read-only through
`Nostr.relays`), the proxy-peer machinery.

**What the author writes** — Wire (§ 4.1: transfers over a room):

```wren
class Main is Form {
  Form_Load(e) {
    Net.online()
    _room = Room.join("yore-wire")
    _room.on("offer") { |e| offers.rows = offers.rows + [{"id": e.payload["id"], "from": Presence.peer(e.peer).screenName, "name": e.payload["name"], "size": e.payload["size"]}] }
    _room.on("chunk") { |e| _incoming[e.payload["id"]].append(e.bytes) }
    sendButton.onClick { |e| for (p in Dialog.openFiles()) offer(p) }
    Tray.show(Tray.icon("wire", "YoreWire"))
  }
  offer(path) { _room.send("offer", {"id": Identity.pubkey + Time.now, "name": VFS.name(path), "size": VFS.stat(path)["size"]}) }
}
```

**Files.** `js/wren/stdlib/{net,room,presence,nostr,post}.ts` + `.host.ts`
(`net.ts` extends C6's), `services.ts`, `stdlib.ts`, `js/wrench-runtime/
runtime.ts` (room sweep on end — one hook next to the timer sweep),
`docs/wren/desktop/{room,presence,nostr,post}.md`, `wren-examples.test.ts`,
samples (`wire.wrench` new — verified on a PR preview deploy, since relays
do not exist in the sandbox; the samples test covers it with a recording
host).

**Apps:** needs 10 / unlocks 9 (beacon, buzz, calendar, chirp, chopper,
mail, settings-yorenet, spin, surf). **Size: L** (the one expensive service on the list). **Depends on:**
C6 (`Identity`, `Net.fetch` share `net.ts`), C1/C5 for the reference app's
UI. **Parallel with:** C0, C3, C4, C8, C9, C10.

### C8 — document apps and domain editors

**Gaps:** L7 document-window lifecycle · C10 domain document capabilities ·
S5 YoreLink collaboration for a made app.

**Design — L7.** The app manifest (C0) gains a `document` block, the
project-level twin of `DocumentCfg` (`js/document-window.ts`):

```ts
readonly document?: { type: string; ext: string; label: string; icon: string; draft: string };
```

With it, the **startup form is a document window**: `made-app.ts` mounts
it through `mountToolkitInstanceWindow({ instanceKey: inode, document, … })`
instead of `mountToolkitWindow`, so drafts, recents, promotion, the
titlebar document menu (Undo/Redo/History/Revert/Print…), rename-follow and
the close prompt are the shared chrome — nothing is re-implemented. The
form's `Document` value is the seam: `this.document.path`, `.edited`,
`.markEdited()`, `.onOpen { |e| … }` (the file's contents on first show and
on Revert — the program loads its own format), `.onSave { |e| … }` (the
program returns the bytes/text to write), `.history` (a `History` value:
`record(label)`, `commit(label)`, `undo/redo` — installed as `win._history`
so the document menu drives it), `.share()` (S5, below). `Program.onOpen`
(C0) routes a second file to a second instance (`instanceKey`), the same
way Text does. A document app declares `launch: "new-window"` implicitly.

**Design — C10, as controls.** The domain widgets are mounted as controls
with their **existing closed value contracts**, not a new command
vocabulary: `RichText` (`RichTextEditor`: `html`, `selection`, `format(cmd)`,
`FormatState` value, `Input`, `LinkClick`), `Sheet` (`Sheet`: `document`
value in/out, `CellCommit`, `SelectionChange`), `Slide` (`Slide` player:
`document`, `mode`, `PlayLink`), `Vector` (`VectorCanvas`: `nodes`,
`tool`, `VectorPointer`), `PixelEditor` (`CanvasPixelEditor` through C3's
`Canvas.pixels`), `Artboard` as the host for the last two. Each is one
descriptor + `build`; the phase does **not** try to expose every method of
these editors — the contract the TypeScript app uses is the contract the
control exposes, and a gap found by a sample is added then.

**Design — S5.** `this.document.share()` starts a YoreLink session over the
program's document value the same way Text's `share.ts` does: `joinSession`
with the program's model as the Y.Doc payload (`Document.model` — a Map the
program keeps current; the runtime diffs it with `model-diff.ts`), the
invite minted by `buildJoinUrl({ scheme: <app scheme> })` and dispatched
through C0's `Program.onUrl` (`<scheme>:join?s=…`), the `ShareStatus` chip
in the shared document chrome, peers read-only until a verified host is
present. The program sees `document.onRemoteChange { |e| … }` and
`document.peers`. Not exposed: Y.Doc, awareness, the transport.

**What the author writes** — Text (§ 4.1: plain-text editor with drafts,
recents, TTS read-aloud, collab):

```wren
// Project Properties ▸ App ▸ Document: type "text", ext "txt", label "Text Document", draft "".
class Main is Form {
  Form_Load(e) {
    editor.language = "plain"
    this.document.onOpen { |e| editor.text = e.text }
    this.document.onSave { |e| e.text = editor.text }
    editor.onChange { |e| this.document.markEdited() }
    this.document.history = editor.history          // CodeMirror's own steps, labeled
    speak.onClick { |e| Speech.say(editor.selectedText.count > 0 ? editor.selectedText : editor.text) }
    this.document.onRemoteChange { |e| editor.text = e.model["text"] }
  }
  // titlebar menu gains Share… through the document chrome; nothing to write.
}
```

**Files.** `js/wrench-runtime/made-app.ts` (instance mount), `runtime.ts`
(document windows, `_history`/`_revert` install, share), `project-model.ts`
(`document` block), `model/document.ts` (new: `Document`, `History` values),
`model/form.ts` (`document` prop), `controls/{richtext,sheet,slide,vector,
pixeleditor,artboard}.ts` (new), `share.ts` hoisted from `js/apps/text/
share.ts` to `js/yorelink/program-share.ts` if the two can be one, `js/apps/
wrench/project-properties-view.ts` (Document page), samples (`text.wrench`
new), `help.md`, `.claude/rules/document-windows.md` (made apps section).

**Apps:** needs 7 / unlocks 7 (brush, burst, page, sheet, slide, text,
wire). **Size: L.** **Depends on:** C0 (manifest, `Program.onUrl`, instance
windows — same files), C5b (`CodeEditor` control). Text's `index.ts`/
`view.ts` after #1106 are the reference for the sample. **Parallel with:**
C6, C7, C9, C10.
Not with C4 (both extend `made-app.ts` and `project-model.ts`).

### C9 — audio, MIDI and speech

**Gaps:** S4.

**Design.** Values over `sdk/platform/audio.ts`'s mechanisms and the
existing engines; no worklet authoring from Wren (P3):

| Service | Members | Host |
|---|---|---|
| `Audio` | `tone(freq, ms, options)` (the DAC tone bus), `play(path)`/`play(bytes)` → `Sound` handle (`stop`, `volume=`, `loop=`, `onEnded`), `stream(sampleRate, channels)` → `PcmStream` handle (`write(bytes)`, `latency`) for programs that synthesise in Wren (chiptune-class; measured against the frame budget), `volume`/`muted` (read, system), `analyser()` → `FrequencyData`/`WaveData` snapshots (visualisers) | `createDacToneBus`, `createPcmPlayer`, `createPcmStream`, `readFrequencyData`/`readWaveData`, `js/audio.ts` |
| `Midi` | `play(path)`/`play(bytes)` → handle (`stop`, `pause`, `position`, `onEnded`), `noteOn(ch, note, vel)`/`noteOff`, `program(ch, n)` | `js/midi-fluidsynth.js` (one backend per VM, like Tetris/Amp), `midi-playback.js` |
| `Speech` | `say(text, options)` → handle (`stop`, `onProgress`, `waveform`), `voices`, `voice=`, `rate=` | `js/tts/index.ts` (`createVoice`, `preferredEngine`) |

Buffers ride `callBin`; a `Sound`/`Midi`/`Speech` handle is `defineClass`
with `Refs_` identity, swept when the run ends (audio must stop in
`onQuit` — the runtime's sweep is the guarantee).

**What the author writes** — Groove (§ 4.1: step sequencer):

```wren
class Main is Form {
  Form_Load(e) {
    _kit = ["kick", "snare", "hat"].map { |n| Audio.load("/System/Sounds/%(n).wav") }.toList
    Timer.every(60000 / tempo.value / 4) { step() }
    canvas.animate = true
  }
  step() {
    for (r in 0...3) if (_pattern[r][_pos]) _kit[r].play()
    _pos = (_pos + 1) % 16
  }
  canvas_Frame(e) { canvas.draw { |d| for (b in Audio.analyser().bars(32)) d.rect(b.x, e.height - b.h, 8, b.h, Color.theme("accent")) } }
}
```

**Files.** `js/wren/stdlib/{audio,midi,speech}.ts` + `.host.ts`,
`services.ts`, `stdlib.ts`, `js/wrench-runtime/runtime.ts` (audio sweep
hook), `docs/wren/desktop/{audio,midi,speech}.md`, `wren-examples.test.ts`,
samples (`groove.wrench` new), `help.md`.

**Apps:** needs 8 / unlocks 2 in the § 6 order (glider, groove; amp, egg,
chopper, tetris and text close with C0/C5/C7/C4/C8). **Size: M.** **Depends on:** nothing (C3 for the reference sample's
visualiser only). **Parallel with:** everything except C7 (both add a sweep
hook in `runtime.ts` — one-line, sequence them).

### C10 — services III: system preferences

**Gaps:** S6.

**Design.** One `System` service with typed sub-objects, each a thin
`implement` over the module the TypeScript settings panel calls today —
so a settings panel rebuilt in Wrench is a form over the same seam, and
nothing in the panels' logic moves into shared layers:

| Sub-object | Members | Host |
|---|---|---|
| `System.appearance` | `accent`, `effects`, `snap`, `theme` (read/write), `onChange` | the display panel's store |
| `System.screensaver` | `savers` (List, from the registry), `current`, `idleMinutes`, `lock`, `preview(id)`, `activate(id)`, `lockNow()` | `js/screensaver-orchestrator.ts` |
| `System.speech` | `voices`, `defaultVoice=`, `rate=` | `js/tts/index.ts` (shared with C9's `Speech`) |
| `System.yorenet` | `relays`, `nostrRelays`, `autoConnect`, `peers` (the tree of Neighbors) | `js/network/`, `js/nostr/relays.ts` |
| `System.security` | `Identity` (C6) + `regenerate()`, `export()`/`import(bytes)` behind a confirm sheet | `js/identity.ts` |
| `System.sync` | `status`, `configure(opts)` | the sync panel's store |
| `System.packages` | `list()` (catalog + status), `install(id)`, `remove(id)`, `update(id)` | `js/packages/install.ts` + the Add/Remove panel's store |
| `System.network` | the virtual TCP/IP panel's seam (`interfaces`, `leases`, `ports`) | `js/vnet/` |

Where a panel's write API is a closure inside the panel's `store.ts`, the
phase hoists it to a `js/settings/<name>.ts` service first (the "shared
code is hoisted" rule) and points both the panel and the descriptor at it.

**What the author writes** — Settings ▸ Screensaver (§ 4.1):

```wren
class Main is Form {
  Form_Load(e) {
    savers.items = System.screensaver.savers.map { |s| s.label }.toList
    savers.value = System.screensaver.current
    savers.onChange { |e| System.screensaver.current = e.value; preview.draw { |d| d.image(System.screensaver.thumbnail(e.value), 0, 0) } }
    previewButton.onClick { |e| System.screensaver.preview(savers.value) }
    idle.value = System.screensaver.idleMinutes
    idle.onChange { |e| System.screensaver.idleMinutes = idle.value }
  }
}
```

**Files.** `js/wren/stdlib/system.ts` + `system.host.ts` (+ one
`system-<sub>.ts` per sub-object if the file grows past ~300 lines),
`js/settings/*.ts` (hoisted seams, one per panel that lacks one),
`services.ts`, `stdlib.ts`, `docs/wren/desktop/system.md`,
`wren-examples.test.ts`, samples (`settings-screensaver.wrench` new).

**Apps:** needs 8 / unlocks 6 (display, packages, screensaver, security,
speech, sync; network needs C5's Table, yorenet needs C7). **Size: M.**
**Depends on:** C6 (`Identity`). **Parallel with:** every other phase (only
the stdlib tree and `js/settings/`).

## 3. F12 / F15 / F16 placement

The three rewritten F-phases are part of this track's order because each
one is a prerequisite for a class of app, not IDE polish:

- **F12 — libraries (`import "<path>.wrench" for …`)** — after **C3**, before
  **F15/F16**. It needs Wren's `loadModuleFn` in `vendor/wren/wren_host.c`
  (pc source) and a bridge change in `js/wren/`; C3 touches the same C file
  (`fn_call_local`), so F12 follows it rather than racing it. Any C-API gap
  goes fork-first to `codebutler/wren`. It unblocks no app by itself but is
  what makes a rebuilt app *maintainable*: Cards' contact store, Usage's
  treemap layout and Text's format helpers are libraries, not copies in each
  form. It also touches `prelude.ts` (module assembly) — sequence after C0.
- **F15 — UserControls + Make Component from selection** — after **C1** and
  **F12**. A UserControl is always visual; packs in
  `/Home/Library/Wrench/Controls/` are libraries discovered automatically.
  The chrome controls are what a component is made of (a search-and-filter
  bar, a transport strip); without C1 there is nothing worth componentising.
  Files: `js/apps/wrench/{view,store,form-model}.ts`, `project-model.ts`,
  `controls/registry.ts` (packs), `code-model.ts`.
- **F16 — reactive data binding + Document view** — after **C5a**. The
  `Table` value (CSV / Sheet document / JSON / net-web kv / a List of Maps)
  and `bindItems`/`bind("text", table, "selected.email")` are the **P2
  answer**: a bound control receives pushes, so a 1 000-row grid is one
  push, not 1 000 getters. Its consumers are C5a's `Table`/`ListView`/`Tree`
  and the C1 chrome (`Sidebar.items`), so it cannot land before them. The
  Document view control (any VFS document through the Quick Look
  renderers, `path` property, double-click opens the app) lands here too.
  Files: `model/table.ts` + `model/binding.ts` (new), `prelude.ts`,
  `control-host.ts` (push path), `controls/documentview.ts`, samples
  (`address-book.wrench` rewritten onto bindings).

Order relative to the C-phases: C1 → C3 → F12 → (C0, C5a) → F15 and F16 in
parallel → C4/C8 unaffected. F12/F15/F16 keep their existing design text in
the Wrench plan; this section only places them.

## 4. Acceptance strategy

### 4.1 Reference apps — one per phase, eight in all

Each is a committed sample under `js/apps/wrench/samples/`, listed in
`sample-catalog.ts`, run by `samples.test.ts` and driven in a real browser by
`scripts/e2e/wrench-samples-smoke.mjs`. "Proves" names the behaviours the
sample must reproduce from the real app (the acceptance list the phase PR
checks off with screenshots against the real app running beside it).

| Phase | Reference app | Proves |
|---|---|---|
| C0 | **Stickies** | one window per note file (`Note.instance(path)`), `stickies:new` scheme, `opens: ["note"]` + a "New ▸ Sticky Note" entry, close-to-tray with a tray menu, `newNote` verb reachable from Scribe (`Stickies.newNote(...)`), re-make in place |
| C1 | **Cards** | Toolbar (New/Delete/search) + StatusBar + SplitView master/detail (persisted position) + Tabs (Details/Notes) + `addContact` verb; toolbar-rule test passes on the sample |
| C3 | **Asteroids** (windowed) | 60 fps at the measured budget (frame-clock watch shows no stall; `yore.wrench.frameDebug` reports skipped frames = 0 at rest), paths + text + groups, keyboard through `KeyDown`, `Draw.pixels` exercised by a second, tiny `mandelbrot` snippet in help |
| C4 | **Conway** (wallpaper) + **Starfield** (saver) | obstacles from window rects, Escape/any-input stop, appears in the wallpaper picker and the saver pool + Settings preview + Lock; **Snake** as the game kind (Start ▸ Games, keys) — three registrations, one runtime |
| C5 | **Usage** | VFS scan in Wren, `Table` with sort/persisted columns/row activate, treemap on `Canvas`, SplitView, status bar; `CodeEditor` control proven by Text (C8) |
| C6 | **Glyphs** | `Net.fetch` of the icon manifest, `IconGrid` with 1 000+ tiles (virtualised — scroll stays smooth), `SearchField`, `Sidebar`, `Storage` recents, `Clipboard`/`Notify` |
| C7 | **Wire** | `Net.online`, a `Room` with offers/chunks (`sendBytes`), `Presence` roster, tray; verified on a PR preview deploy with two browsers |
| C8 | **Text** | document window: drafts, recents, titlebar menu (Undo/Redo/History/Revert/Print), rename-follow, close prompt; `CodeEditor` body; `Speech.say` (C9); Share… with a second browser as peer |

C9 and C10 share a sample each with a smaller app: **Groove** (C9: step
sequencer over `Audio` + a `Frame` visualiser) and **Settings ▸ Screensaver**
(C10: the pool, preview, lock). They are listed as secondary so the count
stays at eight primaries.

### 4.2 Per-phase tests

Every phase ships all four, in the phase PR:

1. **Round trip** — `controls/descriptors.test.ts` (controls) /
   `js/wren/bindings/roundtrip.test.ts` (services) iterate every registered
   descriptor: each prop set/get through the real VM against a recording
   impl, each method called with a sample of each param type, each event
   fired from the host and seen by a Wren handler. New descriptors are
   covered by registering them; a phase adds fixtures only for value types
   the generator cannot sample (`t.bytes` scenes, `TreeNode` trees).
2. **Samples** — `samples.test.ts` boots the phase's sample on
   `startTestRun` (the in-memory host) and asserts the sample's promise
   (rows sorted, a scene of N primitives flushed, the tray icon added,
   `Program.onUrl` routed). Pure, under `bun test`.
3. **Browser smoke** — `scripts/e2e/wrench-samples-smoke.mjs` gains one
   scenario per sample: open in the IDE, F5, drive with real input, assert
   the visible result; then Make App and launch from Start. Screenshots of
   the sample beside the real app go in the PR (R2 links).
4. **Gates** — the four CI gates plus the bindings gates: SIGNATURES.md
   check, descriptor lint, the compile-budget test (100 ms worker boot /
   6 000 bootstrap lines — C1+C5 add ~20 classes; re-measure and raise
   deliberately if hit), `wren-ref.test.ts` (every member documented with an
   executed example).

Frame-paced phases (C3, C4, C9's visualiser) additionally record a
`yoreFrameClock.dump()` from the smoke run: zero stalls with
`longestTask ≈ gap` (our code) is the acceptance line; a browser-throttle
stall (`longestTask = 0`) is noted, not blamed.

### 4.3 The coverage report — the gap analysis, re-run automatically

`scripts/report-wren-binding-coverage.mjs` already answers "which widgets
and services can Wren reach" (17/116 today). This track extends it into
**`scripts/report-wrench-app-coverage.mjs`** (bun, informational, printed by
the rebuild-catalogs job and on demand):

- **A checked-in ledger**, `docs/wrench/app-coverage.json`: the gap
  analysis's per-app table as data — `{ app, kind, bucket: "in-scope" |
  "impossible" | "out-of-scope", gaps: ["L2", "C1", …] }` — plus a `gaps`
  table: `{ id, phase, detector }`. The ledger is reviewed like SIGNATURES.md
  (a PR that closes a gap edits the `phase`/status line; the closure test
  fails if a detector passes for a gap still marked open, or fails for one
  marked closed).
- **One detector per gap**, all mechanical: a control binds widget X (the
  existing checker-backed widget scan); `STDLIB_SERVICES` contains Y (or a
  member with a given name); `registerDynamicApp`'s manifest type has field
  Z (the TS 6 checker reads the parameter type); a sample under
  `samples/` exercises kind K; the `Draw` descriptor exists. P3 has no
  detector (never closes).
- **Output**: per phase — apps that need it, apps it unlocks now, closed/
  open gaps; overall — "N of 65 in-scope apps covered (M %)", the eight
  reference apps' sample status, and the widget/service totals from the
  existing report. The Markdown lands in the PR description of each phase
  and replaces the hand-kept table in the gap analysis.
- The closure rule is the one used for § 6: an app is covered when every
  gap on its row is closed.

## 5. Risks and open questions for Eric

1. **Drawing v2 needs a C-shim change (worker-local synchronous host
   methods with numeric slots).** The PoC proves the Wren-side encoding
   cannot carry a scene; the accumulator design depends on a slot-reading
   `fn_call_local` over the existing `host_call_sync`, which nobody has
   measured, and it only pays off if the foreign reads numbers from slots
   rather than a string Wren formatted. Proposed: C3's first task is
   that measurement (a second PoC in the same file); the budget in C3 is
   revised from the number, and the phase reports it. Alternative if the
   local call is slow too: retained scene handles with batched transform
   updates. **Decide:** accept the C-shim route?
2. **Layer projects have no designer.** A wallpaper/saver/game is code plus
   a windowed preview. That is the honest shape (nothing to place), but it
   is the first Wrench project kind without a Design tab. **Decide:** fine,
   or should a layer project still show a form-shaped preview surface with
   size/grid properties in the Properties window?
3. **Verbs dispatch to the startup form's instance.** Simple and mirrors the
   dictionary's `jsMethod` rule, but a verb then needs the main form
   running (the registry launches the app first, so it is). Alternative: a
   separate `Verbs` class in a module. **Decide:** startup-form methods
   (recommended) or a dedicated class?
4. **`Net.fetch` beyond same-origin + the package host.** C6 stops there.
   A per-app origin grant with a one-time prompt (recorded on the made
   app's record, shown in Add/Remove) is the natural next step; no
   in-scope app needs it today (surf's foreign browsing is the Gecko
   engine, P3). **Decide:** design it in C6 anyway, or wait for a sample?
5. **Start now?** Every branch this plan waited on has merged (#1106,
   #1108, #1109, #1111), so wave 1 (C1, C3, C6, C9) and C0 have no external
   dependency left. **Decide:** launch wave 1 plus C0 as five agents at
   once, or hold C0 until C1/C3 have proved the descriptor recipe at scale?
6. **Widget list decisions (C1/C5)** — the "not controls" list is a
   judgement call. The two most arguable: `DocumentTabs` (excluded; N
   instance windows instead) and `Link` (excluded; a Label with a `Click`).
   **Decide:** any to pull back in?
7. **Coverage report gating.** Informational (recommended, matching the
   bindings plan's answer to the same question) or a ceiling ("a toolkit
   widget PR must add a descriptor or a `wren: false` mark")?

Risks not needing a decision: the same serialisation wall applies to
anything that produces per-frame bytes in Wren — `Draw.pixels` and C9's
`Audio.stream` are for buffers a program computes rarely (a fractal, a
chiptune pattern), not per frame, and their Help pages say so; the
compile-budget gate will be hit by C5
(~20 classes) and needs a deliberate raise; `Refs_` sweeping per run must
cover rooms, sounds and tray icons (C7/C9/C0 each add one hook next to the
timer sweep — same file, sequence them); the layer kind's Escape handling
must run before the program's `KeyDown` or a game can swallow the exit key.

## 6. Schedule

Leverage-ordered: apps unlocked per unit of work, with the parallel groups
an orchestrator can run in separate worktrees at once. "Unlocks" is the
number of apps whose **last** gap closes with that phase *in this order*
(computed by the closure script over the gap analysis table; the
cumulative column is the coverage count the report will print). "Needs" is
the number of in-scope apps with a gap in the phase.

| Wave | Phase | Parallel group | Depends on | Size | Needs | Unlocks | Cumulative (of 65) |
|---|---|---|---|---|---|---|---|
| 1 | **C1** chrome controls | A | — | M | 22 | 0 | 2 |
| 1 | **C3** drawing v2 + Frame | A | — (C-shim PoC first) | L | 27 | 1 (pinball) | 3 |
| 1 | **C6** services I | A | — | M | 22 | 0 | 3 |
| 1 | **C9** audio/MIDI/speech | A | — | M | 8 | 2 (glider, groove) | 5 |
| 2 | **C0** made-app contract | B | — (M2 merged) | M | 32 | 7 (amp, atlas, calc, cards, stickies, tasks, tips) | 12 |
| 2 | **C10** system prefs | B | C6 | M | 8 | 6 (six settings panels) | 18 |
| 2 | **F12** libraries | B | C3 (C shim), C0 (prelude) | M | — | 0 | 18 |
| 2 | **C5** data + content controls | B | C1 | L | 20 | 9 (archiver, egg, flick, hearts, help, omnia, settings-network, solitaire, viewer) | 27 |
| 3 | **C7** YoreNet | C | C6 (+C1/C5 for the sample) | L | 10 | 9 (beacon, buzz, calendar, chirp, chopper, mail, settings-yorenet, spin, surf) | 36 |
| 3 | **C4** visual kinds | C | C3, C0 | M | 20 | 20 (every wallpaper, saver and game) | 56 |
| 3 | **F15** UserControls | C | C1, F12 | M | — | 0 | 56 |
| 3 | **F16** bindings + Document view | C | C5a | M | 2 | 2 (glyphs, usage) | 58 |
| 4 | **C8** documents + domain editors | D | C0, C5b | L | 7 | 7 (brush, burst, page, sheet, slide, text, wire) | 65 |

C0 has no dependency left either and may join group A (see § 5 #5). Group
A runs four agents at once (no file overlap: `controls/` new files
vs. `scene-builder`/`canvas` vs. the stdlib tree vs. the stdlib tree —
C6 and C9 add different service files; both append to `services.ts`).
Group B: C0 and C5 overlap only in `registry.ts` one-liners; C10 and F12
touch neither. Group C: C7 (stdlib), C4 (`layer-run`, made-app), F15
(designer), F16 (model/bindings) are disjoint except `prelude.ts`, which
F12, F16 and C0 all edit — F16 waits for F12 to merge. Group D is C8 alone.

Total: 13 phases, roughly 30 PRs, each shipped with its sample and the
four tests in § 4.2. After wave 2 the count is 27 of 65 and every chrome
and data control exists; after wave 3, 58 of 65 with all 18 visual apps;
wave 4 closes the document editors. The 23 apps in the other two buckets
stay where they are, by design.

### Where this is recorded

- The gap analysis's status block points here; its per-app table becomes
  `docs/wrench/app-coverage.json` in C1's PR (the first phase to close a
  gap), and the report replaces the hand table from then on.
- The roadmap's § Modernization order gains a "Coverage track" entry with
  one row per C-phase in its files-touched table (done in this PR).
- Each phase, when launched, gets its executable plan under
  `docs/superpowers/plans/` and a decisions entry in the Wrench plan's log,
  as every F-phase has.
