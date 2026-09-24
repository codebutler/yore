# Wrench — the Coverage track

**Status:** plan, awaiting Eric's review. Nothing is built by this document.
**Date:** 2026-09-23
**Branch of record:** `wrench-integration` at `cd6770f1e` (#1104) plus the
open PRs #1106–#1109 and the local `wrench-m2-per-form-names` branch (M2 +
M3b; not on origin yet).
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
toolbar work (#1101/#1104) and the code-editor work have landed on
`wrench-integration`. Every gap was re-checked against `cd6770f1e`:

| Gap | Then | Now | Evidence |
|---|---|---|---|
| **L1** Make App | blocked (88) | **closed** | #1092 merged: `js/scripting/droplets.ts` `registerAs` registers a `.wrench` droplet as `kind: "app"` under `droplet:<stem>`; `js/wrench-runtime/made-app.ts` maps show/hide/openFile/onQuit onto one run in `mode: "app"`. Samples are not pre-installed (F10 decision). |
| **L2** URL scheme | blocked (23) | open, resized | `registerDynamicApp` (`js/app-registry.ts:496-515`) accepts no `scheme`, and the made-app id `droplet:<stem>` contains a colon so the registry's implicit scheme claim can never match (`droplet-manifest.ts` says so on purpose). Needs an explicit `scheme` field and an `openUrl` on the made-app module — the dispatcher (`js/url-schemes.ts:111-136`) already calls `mod.openUrl`. |
| **L3** file-type ownership | blocked (25) | open | no `opens`/`openExts`/`openMimes`/`secondaryOpens`/`creates` on the dynamic manifest; the static `AppManifest` (`app-registry.ts:204-242`) has all of them, so it is a pass-through. |
| **L4** scripting verbs | blocked (14) | open | no `verbs`/`scripting`/`events` on the dynamic manifest; F10 decisions record "No scripting verbs yet". `createAppDispatcher` + `js/scripting/dictionary.ts` (`jsMethod`, `scriptClass`) are the dispatcher. |
| **L5** tray / background | blocked (13) | open | no `hideOnClose`/`trayIds` on the dynamic manifest; `taskbar/tray.ts` `add/update/remove/flashActivity` has no stdlib service. |
| **L6** visual kinds | blocked (20) | open | `registerDynamicApp` takes a `kind` string but the module shape is windowed-only; `registerLayer` (`js/canvas-grid.ts:160`) already takes `CanvasPrimitive`s through `GridDrawState.add`, so the layer kind and drawing v2 share one vocabulary. |
| **L7** document windows | blocked (9) | open | `runtime.ts:601` mounts every form with `mountToolkitWindow({ app: info.app, … })`; no `mountToolkitInstanceWindow`, no `document:` cfg. |
| **L8** N windows of a form | blocked (8) | open | `Form` is `construct: false`, one instance per class registered by the boot source; M2 (local branch) keeps that shape. |
| **C1** Toolbar/StatusBar | blocked (35) | open | coverage report: `Toolbar`, `ToolButton`, `StatusBar`, `Spacer`, `ToolbarSeparator` bound by no control. #1104 gave the toolkit the menu caret, overflow and shortcut hints, so a Wrench Toolbar control inherits them. |
| **C2** SplitView/Sidebar | blocked (20) | open | unbound. |
| **C3** Tabs/Segmented | blocked (15) | open | unbound. |
| **C4** Tree · **C5** DataTable · **C7** virtual lists/IconGrid · **C8** HtmlView/WebView · **C9** CodeEditor · **C11** media · **C12** CardTable · **C13** Console · **C14** LcdDevice | blocked | open | all unbound. #1106/#1107 grow `CodeEditor`'s value surface and add `js/wren/language/` (one resolver for hover, completion, Go to Definition) — a Wrench `CodeEditor` control gets those for free once #1107 merges. |
| **C6/P1** drawing v2 | blocked (30) | open, unchanged | `controls/drawing.ts` is still an op list (`drawCall` appends; PictureBox commits `canvas.scene(drawingScene(drawing))` when calls pause), one host call per graphics call, no frame event. `Canvas.onWorkerFrameDue` exists in the toolkit and is unbound. |
| **C10** domain documents | blocked (5) | open | unbound; #1109 changes `Sheet`/`RichTextEditor` contracts (wait for it). |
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
`cd6770f1e`: 70 `app`, 8 `wallpaper`, 6 `game`, 4 `saver` — the gap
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

Eleven C-phases plus the three rewritten F-phases (§ 3). Each phase entry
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
`js/apps/help/wren-ref.ts` (`DESKTOP_CLASSES`); and, for a service, a new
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
  readonly packages?: readonly string[];    // ensureApp on first launch
  readonly launch: "raise" | "new-window";  // second launch: raise, or a new Main
  readonly closeToTray: boolean;            // hideOnClose + the app keeps running
}
```

`registerDynamicApp` gains the same optional fields the static `AppManifest`
already has (`scheme`, `opens`, `openExts`, `creates`, `verbs`, `packages`,
`hideOnClose`, `trayIds`) — a pass-through, since every reader (`url-schemes`,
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

**Apps:** needs 32 / unlocks 3 (calc, stickies, tips). **Size: M.**
**Depends on:** M2 merged (it rewrites `prelude.ts`, `form-model.ts`,
`project-model.ts`, `runtime.ts` — the local `wrench-m2-per-form-names`
branch). **Parallel with:** C1, C3, C6, C9, C10 (no file overlap). Not
with C4 or C8 (both extend the manifest and `made-app.ts`).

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

**Apps:** needs 22 / unlocks 2 (cards, tasks). **Size: M.** **Depends on:**
nothing (M2 does not touch `controls/`). **Parallel with:** C0, C3, C6, C7,
C9, C10. Not with C5 (same `registry.ts` region is fine; `types.ts` container
options overlap).

## 3. F12 / F15 / F16 placement

_(filled in below)_

## 4. Acceptance strategy

_(filled in below)_

## 5. Risks and open questions for Eric

_(filled in below)_

## 6. Schedule

_(filled in below)_
