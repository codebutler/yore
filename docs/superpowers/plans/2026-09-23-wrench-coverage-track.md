# Wrench — the Coverage track

**Status:** plan, revised 2026-09-24 around the bindings generator;
awaiting Eric's review of the few open questions in § 5.2. Nothing is built
by this document.
**Date:** 2026-09-23, revised 2026-09-24
**Branch of record:** `wrench-integration` at `760d768cc` — M2 + M3b
(#1111), the code-editor/language-service work (#1106/#1107), #1108 and
#1109 merged on 2026-09-24.
**Companion:** the generator that this track is now built around is
designed in [2026-09-23-wren-bindings-generation.md](./2026-09-23-wren-bindings-generation.md)
(§ 4–§ 9, revised the same day). This file schedules; that one specifies.
**Supersedes for scheduling:** the gap analysis
[2026-09-23-wrench-app-coverage-gaps.md](./2026-09-23-wrench-app-coverage-gaps.md)
(ranks, does not schedule) and the previous revision of this plan
(`754e7535f`: ten hand-descriptor C-phases in four parallel waves).

> **For agentic workers:** this is a track plan. Each G-phase gets its own
> executable plan (`docs/superpowers/plans/<date>-wrench-<phase>.md`, written
> with `superpowers:writing-plans`) when it is launched; phases run **one at
> a time, in § 6's order** (Decision 5).

**Principles in force** (Eric's decisions, restated so every phase is
checked against them): no VB6 nostalgia; no invisible form controls
(non-visual services are code APIs); **no backwards compatibility — not
for samples, Help examples or Scribe droplets: the generated API is the
API** (rule 1); use an existing system API before inventing one; no
app-specific branches in shared layers, apps stay DOM-free; expensive
compute runs in a worker; every code surface is the shared `CodeEditor`;
the toolbar rule (`.claude/rules/gui-apps.md`); and the three rules of the
bindings directive (bindings plan § 0): **every Wren binding is generated
from the TypeScript source; JSDoc `@wren-*` tags resolve every ambiguity,
never a side table; zero hand-written per-API binding code** — the only
hand-written code is the generator and runtime infrastructure specific to
no single API, and a case that cannot be generated is an open question for
Eric, not an escape hatch.

## 0. What changed

### 0.1 Since the gap analysis (unchanged from the 2026-09-23 revision)

Every gap was re-checked against `760d768cc`; the table in `754e7535f` § 0
holds: **L1** Make App is closed (#1092); L2–L8, C1–C14, S1–S10 are open;
P2 is closed by generated pushes (values pushed whole); P3 (engine-class
apps) stays impossible. Baseline: **17 of 116 toolkit widgets (15 %)
reachable from Wren**, 7 descriptor services, 21 control types, 2 apps
feasible now (clock, reversi), 63 blocked, 23 poor fit. The three buckets
of § 1.1 are unchanged.

### 0.2 Since the 2026-09-23 revision: the generator

That revision's C-phases were "hand-write a descriptor + `build` for each
widget, a descriptor + `.host.ts` for each service". Eric's directive
(2026-09-24) reverses the mechanism: bindings are generated from the
TypeScript source, so **a widget becomes a control by being documented and
tagged, and a service becomes a Wren class by being tagged**. Every phase
below is therefore one of three kinds, named in its header:

- **generator capability** — a new mapping the generator learns (slots,
  worker-local methods, `Signal` constructor parameters);
- **annotation pass** — JSDoc + `@wren-*` tags on existing source, plus the
  regenerated output;
- **runtime/platform work** — what no generator produces: the in-worker
  drawing surface (G4), made-app registration plumbing, the generic widget
  host, layer hosting, document-window mounting, and TypeScript system APIs
  that should exist for TypeScript apps anyway (timers, YoreNet rooms).

Sizes shrank accordingly (§ 6): 13 phases / ~30 PRs became 11 phases /
~19 PRs, and every per-widget or per-service cost after G1 is JSDoc.

The generator's feasibility is measured, not assumed: the proof of concept
(bindings plan § 10, `scripts/poc/wren-gen.poc.ts`) classifies `Slider`
from its source, drives it through one generic host on the real worker VM
(set, read back, a native drag firing the generated event into a Wren
block), generates a tagged service module with its adapter, and emits all
115 toolkit widgets in 1 995 lines that boot in 38 ms — inside the budget
even before the per-program lazy rule.

### 0.3 2026-10-01: Chopper removed

Chopper (`apps/chopper/`) was deleted from the desktop by Eric's decision.
It was in scope, so the in-scope count is now **64** (the ledger
`docs/wrench/app-coverage.json` no longer lists it). The mentions of
Chopper below (G4 slice 12d, G6b, G6c and the schedule table) are history:
that work landed before the removal, and the per-phase counts were not
recomputed.

## 1. Goal and scope

**Goal.** Every pc app that can sensibly be a Wrench project becomes
buildable as one: an author with Wrench and the public Wren API — generated
bindings only, no host code — can write a project that does what the app
does, and Make App turns it into a Start-menu app with the same system
integrations (file types, URL scheme, verbs, tray, documents).

**"Covered" means:** every gap ID on the app's row in the gap analysis is
closed, as checked by the automated report (§ 4.3), where a gap is closed
when its detector passes (a widget is `@wren-control` and generated, a
service module is `@wren-service` and generated, the made-app manifest
carries the field). Coverage is a property of the platform, not a promise
that anyone rewrote the app.

**Acceptance test — "rebuild the real app".** For the reference apps
(§ 4.1, one per phase) it IS the acceptance test: the phase ships a
committed sample under `apps/wrench/samples/` that reproduces the named
behaviours of the real app, runs from the IDE and via Make App, and passes
the samples test + browser smoke. It is not a replacement: samples stay in
New From Template (F10), and the real app keeps its place in the registry.

### 1.1 The three buckets

| Bucket | Count | Apps | Why |
|---|---|---|---|
| **Impossible in principle** | 18 | classicube, doom, dosbox, executor, flash, linux, machines, retro, scummvm, tama, tic80, tuxracer, wasm4, wine (wasm engines over worker + SAB bridges); terminal (WASI kernel + byte-duplex terminal); teapot (WebGL on a transferred canvas); cam (getUserMedia + segmenter); butler (in-browser LLM) | The app **is** a host for something a Wren VM cannot be. Their engine widgets are `@wren-hidden`. |
| **Out of scope by design** | 5 | wrench, scribe (VM-in-VM); filer (`category: "shell"`); installer (a passive view over a host state machine); internals (reads host-only records) | Nothing forbids them; nothing recommends them. Not counted. |
| **In scope** | 64 | everything else: 2 feasible now (clock, reversi) + 62 blocked (65 and 63 until Chopper was removed, § 0.3) | Each is a real gap, closed by a phase below. |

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

Eleven phases, G0–G8 with G6 in four sub-phases, run **sequentially** in
§ 6's order. Each entry has: kind · gaps · design · what the author writes ·
files · apps · size. Sizes: **S** one PR, **M** two or three PRs, **L** four
or more. "Apps: needs N / unlocks M" is computed by the closure script over
the gap-analysis table in § 6's order.

**The recipe every phase reuses** (bindings plan § 5): a widget becomes a
control with `@wren-control` + JSDoc on its class and members, then
`bun run build:wren-bindings`; a service becomes a Wren class with
`@wren-service <Name>` on its module + JSDoc on its exports, then the same
command. The generated output (one file per class) is committed in the
same PR; CI's `--check` proves it current, and the post-merge workflow
repairs merge-order drift (bindings plan § 5.9). **No phase writes a
descriptor, a `build`, a `.host.ts` or a Wren class.** A phase that finds
something the generator cannot express files it under § 5.2, with the
reason, and ships without it.

### G0 — the generator, and the services it proves

**Kind:** generator capability (the whole core) + annotation pass +
runtime work (one TypeScript API to author).

**Gaps:** S8 (part: `Storage`, `Notify`), S9 VFS depth (the whole `vfs/index.ts`
surface, not a hand subset), S10 clipboard, plus the retirement of every
hand-written stdlib binding.

**Design.** Bindings plan § 5.1–§ 5.4, § 5.6–§ 5.9 in full: `sdk/wren/gen/`,
`scripts/build-wren-bindings.mjs` with `--check`, `--explain <Class>` and
`--undocumented`, the `@wren-*` tag reader, the TypeScript→`t.*` map, the
service mapper and typed adapter emitter, the committed
`sdk/wren/generated/` tree (one file per class), the typecheck gate, and the
post-merge `regenerate-wren-bindings.yml` (Option C). Tagged and documented
in this phase: `Clipboard` (`sdk/platform/clipboard.ts`), `VFS`
(`sdk/system/files.ts` — all of it: versions, mounts, xattrs, `readURL`,
`openWrite` as a handle class), `Time` (`sdk/std/time.ts`), `Dialog`
(`sdk/system/dialog.ts` + `sdk/system/dialog/internal/file-picker.ts`), `Identity` (`sdk/system/identity.ts`),
`Storage` (`sdk/system/prefs/app-state.ts` — today it exports one `storage` object, not
functions; the phase gives it a function surface, `get`/`set`/`remove`/
`keys` keyed by app id, which is what § 5.6 generates), `Notify`
(`sdk/system/notify.ts`), `App`/`Win`
(`sdk/system/apps.ts` + `js/scripting/app-dispatch.ts`), `Bus` (`sdk/system/bus.ts`),
and `Timer`/`TimerHandle` over the **new `sdk/std/timers.ts`** (the TypeScript
API that `timer.host.ts`'s `setInterval` glue should have been). `Date`
and `Font` move: date parts onto `sdk/std/time.ts`; `Font` is generated from
the print model's type in G1.

**What the author writes** — a Scribe droplet after G0 (names are the
generated ones; the old hand names are gone):

```wren
var text = VFS.read("/Home/Documents/notes.txt")
Clipboard.write(text)
Notify.show("Copied", "%(text.count) characters")
Timer.after(2000) { Dialog.alert("Done") }
```

**Files.** `js/wren/gen/*` (new), `scripts/build-wren-bindings.mjs` (new),
`js/wren/generated/**` (new, committed), `sdk/std/timers.ts` (new), JSDoc + tags
on the ten modules above, `sdk/wren/stdlib.ts` (bootstrap assembly only),
`sdk/wren/reference.ts` (`DESKTOP_CLASSES` derived from the generated set),
`apps/help/wren-examples.test.ts` (stub host over generated
descriptors), `sdk/wren/bindings/bindings.test.ts` (droplet golden set
deleted), `scripts/typecheck.mjs`, `package.json`,
`.github/workflows/regenerate-wren-bindings.yml` (new),
`.claude/rules/ci-workflows.md`, `.claude/rules/wren.md` (§ Bindings
rewritten), Scribe's droplet samples + Help's Wren pages. **Deleted:**
`sdk/wren/stdlib/{vfs,clipboard,dialog,timer,date,font}.ts` + `.host.ts`,
`stdlib/{app,bus,time}.wren`, `stdlib/services.ts`, `docs/wren/desktop/*.md`.

**Apps:** needs 13 / unlocks 0 (its consumers close at G3 and G6a). **Size: L**
(three PRs: the generator + Clipboard/Time/VFS; Dialog/Identity/Storage/
Notify/Timer; App/Win/Bus + the deletions and the workflow).

### G1 — every toolkit widget generated, fluent UI from Wren, Wrench regenerated

**Kind:** generator capability + runtime work + annotation pass over the
whole toolkit.

**Rescoped 2026-09-25** (rulings recorded in the executable plan,
[2026-09-25-wrench-g1.md](./2026-09-25-wrench-g1.md) § 0): by the end of G1
**every** toolkit widget is a generated Wren class exposing its whole
public TypeScript API — layout and paint included, so Wren builds UI with
the same fluent chains TypeScript does (`Box.new().flow("column").gap(6).children([…])`,
`Window.new()…show()`). This absorbs G2's widget annotation pass. What is
not generated yet sits in a temporary deferral list the final slice
deletes (not tags). Signals are a VM-side Wren module mirroring
`sdk/std/signal.ts`; `bindX(signal)` and `each(signal) {|item| … }` are one
generic emission rule. Every Wrench control binds a toolkit widget (Shape,
Line, PictureBox drawing, FileList and DirList become toolkit widgets).

**Slices** (one PR each; details in the executable plan § 2):

| # | Slice | Ships |
|---|---|---|
| G1.1 | widgets generate; code builds UI | widget classification, constructible handles, `extends`, fluent members, events, deferral list; `Widget` core + ~20 basic widgets; `customDialog` from Wren |
| G1.2 | Signals, `bind*`, `each`, `Window.new()…show()` | `std/signal` + parity test; the generic emission rule; code-built windows; the 200-row measurement |
| G1.3a | placement as toolkit API | `Widget.move`/geometry/z-order/`tag`/`enabled` (replacing `disabled`), toolkit `&` access keys; Wrench places each control's own widget |
| G1.3b | the missing widgets | Shape, Line, PictureBox drawing, FileList, DirList as toolkit widgets with TS consumers; `SelectList` reshaped |
| G1.3c | Wrench regenerated | `@wren-control`/`@wren-category`, probe → designer metadata, `Form` in `gui/form`; hand descriptors and `build`s deleted; every sample rewritten; pixel parity |
| G1.4 | Todo (Code); extraction audit | the Todo (Code) example; the app-UI extraction audit |
| G1.5 | style refinements as values | `hover(Style)` & co., ~290 call sites migrated |
| G1.6… | the rest of the toolkit, by family | JSDoc + generation, sync callbacks reshaped to values |
| G1.final | deferral list deleted | + the blog post |

**What the author writes** — Bill Splitter's line-item form after G1.3:

```wren
class Main is Form {
  Form_Load(e) { people.items = ["Ada", "Grace"]; tip.value = 18 }
  tip_Input(e) { total.text = Money.format(_bill * (1 + e.value / 100)) }
  add_Click(e) { people.items = people.items + [name.value]; name.value = "" }
}
```

— and a window built in code after G1.2:

```wren
import "gui/toolkit" for Window, Box, Text, Button, Input
import "std/signal" for Signal

var todos = Signal.new([])
var left = Signal.computed { todos.value.count { |t| !t["done"] } }
Window.new().title("Todo").children([
  Box.new().flow("column").gap(6).padding(8)
    .each(todos) { |todo| Box.new().flow("row").children([Text.new(todo["text"])]) },
  Text.new().bindText(Signal.computed { "%(left.value) left" })
]).show()
```

**Apps:** needs 0 / unlocks the G2 gaps' widget half (their coverage now
closes at G3/G6 on the services). **Size: L** (seven or more PRs).

### G2 — chrome, data and content widgets

> **2026-09-25:** the widget half of this phase (JSDoc, generation, the
> sync-callback value shapes) moved into G1 (G1.6…). What stays here is
> the designer side: `@wren-control`, `@wren-container`, `@wren-slot` on
> these widgets and the controls they become.
>
> **2026-09-26:** `@wren-control` is opt-out now (G1.5, the G1 plan): every
> public widget that can be placed is a Toolbox control, and system-owned
> widgets move under `internal/` instead of taking `@wren-hidden`. So the
> annotation pass below mostly becomes designer defaults (size, key
> props) and Toolbox glyphs for each widget, plus `@wren-container` /
> `@wren-slot` where a widget holds others. The hide list below is read
> as "move under `internal/`" for the system-owned ones; the IDE-class and
> engine widgets are controls, a host-supplied part getting a default (the
> system's engine) so they can be dropped; the rare genuine exception is
> listed by the gate with its reason.

**Kind:** annotation pass + generator capability (`@wren-slot`, containers
and flow, `Signal` constructor parameters, generic erasure, value classes
for `TreeNode`/`DataTableColumn`/`ConsoleEntry`).

**Gaps:** C1 Toolbar/StatusBar · C2 SplitView/Sidebar · C3 Tabs/Segmented ·
C4 Tree · C5 DataTable · C7 virtual lists/IconGrid · C8 HtmlView/WebView ·
C9 CodeEditor · C11 media · C12 CardTable (pending § 5.2 #1) · C13 Console ·
C14 LcdDevice/AssistantCharacter.

**Design.** `@wren-control` + JSDoc on: `Toolbar` (`@wren-container flow`),
`ToolButton`, `ToolbarSeparator`, `Spacer`, `StatusBar` (container),
`SplitView` (`@wren-slot a`/`b`), `Sidebar`, `Tabs`/`TabbedPane` (the
`Signal` parameter → `current`; pages are slots), `Segmented`, `SearchField`,
`Panel`, `Notice`, `Badge`, `Tree`, `DataTable`, `VirtualList`+`ListRow`,
`IconGrid`+`IconGridLabel`, `HtmlView`/`HtmlDocument`, `WebView` (yore://
and same-origin), `CodeEditor` (the language service answers `language ==
"wren"` for free), `Console`, `MediaPlayer`/`AudioPlayer`/`VideoPlayer`,
`LcdDevice`, `AssistantCharacter`, **`DocumentTabs` and `Link`** (Decision
6). `@wren-hidden` on the system-owned, IDE-class and engine widgets (the
list in bindings plan § 8 G2). Members with synchronous-return callbacks
(`rowClass`, `configureRow`, `canDrag`/`canDrop`) are left out pending
§ 5.2 #1; the widgets still generate without them. The toolbar rule applies
to made apps (`apps/toolbar-rule.test.ts` scans sample projects).

**What the author writes** — Cards (contacts, § 4.1):

```wren
class Main is Form {
  Form_Load(e) {
    newButton.onClick { |e| addCard("New Contact") }
    search.onSearch { |e| people.items = store.matching(search.value) }
    split.position = 200
    people.onChange { |e| showCard(people.value) }
    tabs.current = "details"
    status.text = "%(people.items.count) contacts"
  }
}
```

**Files.** JSDoc + tags on ~30 files under `sdk/gui/widgets/`,
`sdk/wren/gen/{classify,widgets}.ts` (the four capabilities),
`sdk/wren/runtime/layout.ts` (edge docking for flow containers),
`apps/toolbar-rule.test.ts`, `js/wren/generated/**` (regenerated),
samples (`cards.wrench`, `usage.wrench` new; `address-book.wrench`
rewritten onto SplitView + Toolbar), `help.md`.

**Apps:** needs 27 / unlocks 2 (hearts, solitaire; every rail/toolbar/
table app also needs G3's verbs and tray, or G6a's fetch). **Size: M** (two PRs: chrome + the
generator capabilities; data + content). The generator's undocumented
report sizes the JSDoc: roughly 120 members.

### G3 — the made-app contract

**Kind:** runtime/platform work + annotation pass (`Tray`, `Program`).

**Gaps:** L2 URL scheme · L3 file-type ownership · L4 scripting verbs · L5
tray/background · L8 instance windows · S7 disc packages (passthrough).

**Design.** A project carries an **app manifest** — a typed literal block in
`ProjectInfo` (`sdk/wren/runtime/project-model.ts`) edited in Project
Properties ▸ App and stamped onto the made-app record by Make App, so the
registry offers the app's file types, scheme and verbs without loading the
runtime:

```ts
export interface AppManifest {
  readonly scheme?: string;
  readonly opens?: readonly string[];
  readonly openExts?: readonly string[];
  readonly creates?: readonly { label: string; type: string; defaultName: string }[];
  readonly verbs?: Record<string, VerbDecl>;
  readonly events?: Record<string, EventDecl>;
  readonly packages?: readonly string[];
  readonly launch: "raise" | "new-window";
  readonly closeToTray: boolean;
}
```

`registerDynamicApp` gains the same optional fields the static `AppManifest`
has — a pass-through, since every reader reads `APPS[id]`. The made-app
module gains `openUrl` and a `scripting` thunk.

**Verbs live in a dedicated `Verbs` class in a module** (Decision 3), not on
the startup form: `App.tell("droplet:Notes", "addNote", {…})` →
`Verbs.addNote(args)` (static methods, `args` a Map, the return value
JSON-serialised). The verb table is typed in Project Properties ▸ Scripting
with the dictionary's `TypeSpec` vocabulary; a declared verb with no
`Verbs` method is a compile-checker warning. Made apps get a synthesized
script class in every other Wren surface from `APPS`, as TypeScript apps do.

**Events on made apps**: the manifest's `events` block declares the topics
the app emits; the program raises them with `Bus.emit`; declared topics
validate, appear in the dictionary and Help, and `isEmittableByScript`
derives from the set.

**`Program`** (a `@wren-service` module in G1) gains `onOpen`, `onUrl`,
`onLaunch` (typed events on the runtime's program class) and `disc(id)`
(`ensureDisc` → mount path). **`Tray`** is `@wren-service Tray` on
`shell/taskbar/tray.ts` — `add(spec)`/`update`/`remove`/`flashActivity` with
`TrayIconSpec` as a generated value class and the click/context samples as
events (the `onClick`/`onContext` fields of the spec become `Tray.onClick`/
`Tray.onContext` through the callback rule) — scoped by the runtime to the
calling VM's app id; `closeToTray` maps to `hideOnClose` on every form mount.

**Instance windows (L8).** Forms become constructible (`construct: true` on
the user's subclass through the boot class): `Detail.new()` makes a fresh
instance, `Forms.Detail` stays the default one. A form may carry a **key**
(`Note.instance(path)` returns the running instance with that key or
constructs one) — `instanceKey` semantics in the runtime. `launch:
"new-window"` constructs a new startup form per launch.

**What the author writes** — Stickies (§ 4.1):

```wren
class Verbs {
  static newNote(args) { Note.new(VFS.create("/Home/Documents/Notes", "note", args["text"])).show() }
}
class Main is Form {
  Form_Load(e) {
    Tray.add(TrayIconSpec.new({"id": "stickies", "icon": "sticky", "title": "Stickies"}))
    Tray.onContext { |e| e.items = [Menu.item("New Note") { Verbs.newNote({}) }] }
    Program.onOpen { |e| for (p in e.paths) Note.instance(p).show() }
    Program.onUrl { |e| if (e.rest == "new") Verbs.newNote({}) }
  }
}
class Note is Form {
  construct new(path) { _path = path; this.key = path; body.value = VFS.read(path) }
  body_Input(e) { VFS.write(_path, body.value) }
}
```

**Files.** `sdk/system/apps.ts`, `js/scripting/{droplets,droplet-manifest}.ts`,
`js/wrench-runtime/{made-app,project-model,runtime,prelude,program}.ts`,
`form-runtime.ts` (`key`, `instance`), `shell/taskbar/tray.ts` (tag + JSDoc),
`apps/wrench/{project-properties-view,make-app-view}.ts`, `code-model.ts`
(the `Verbs` check), `js/wren/generated/**`, samples (`stickies.wrench`
new), `help.md`.

**Apps:** needs 32 / unlocks 5 in § 6's order (calc, cards, stickies,
tasks, tips; the browsers wait for G6a's fetch, usage for G4's canvas).
**Size: M.**

### G4 — drawing v2 and frame pacing

**Kind:** runtime/platform work (an in-worker drawing surface, a worker-placed
binding call path, the frame clock) + generator capability (a module whose
generated host adapter runs in the program's VM worker).

**Gaps:** C6/P1 drawing surface + throughput.

**Decision (Eric, 2026-09-26 — supersedes § 5.1 Decision 1): an in-worker
drawing surface.** The toolkit `Canvas` widget hands its surface to the
program's **Wren VM worker** through the existing worker-canvas seam
(`Canvas.transferToWorker` → `postCanvasToWorker`; `transfer.displayPaced`,
`workerFrameCommitted()`, `onWorkerFrameDue()` — `.claude/rules/workers.md`).
The worker lazily loads the vendored CanvasKit and the program draws through
a **`Painter`**
**immediate-mode, directly on the surface**: no per-call round trip to the page, no
scene serialised by Wren, no second rasteriser on the main thread. The
desktop renderer only presents the pixels, so the full vocabulary works the
same whichever renderer shows the window.

Why: the measured constraint below rules out building a per-frame scene as
Wren values, and the accumulator/retained-handle routes of the previous
revision both still funnelled every primitive through a closed page-side
vocabulary. A transferred surface removes the page from the per-primitive
path entirely, and Skia's drawing model — familiar, complete, already
vendored — becomes reachable as-is.

**The measured constraint** (PoC `scripts/poc/wrench-scene-bench.poc.mjs`):
a per-frame scene cannot be built as Wren values and serialised by Wren — a
List of Maps costs 122 ms at N=500 and 841 ms at N=2000, a Wren string
builder 17/115 ms, and the host parse is noise (0.2–1 ms); one worker host
call is ~0.09 ms round trip. So a drawing call must reach CanvasKit without
building a Map and without JSON on the Wren side.

**The API — Skia's drawing model under Yore names** (`sdk/gui/drawing.ts`,
public, `@wren-service`; Wren `import "gui/drawing" for …`). It mirrors
Skia closely and is never called "Skia": no `Sk` prefixes, one public API in
TypeScript and Wren, bindings generated from the TypeScript (no bespoke
wrappers).

**Names (Eric, 2026-09-26).** The toolkit `Canvas` widget IS the Wrench
`Canvas` control (dropped from the Toolbox; G1.5 makes every public widget a
control, so no widget stays TypeScript-only). The drawing context is
**`Painter`** — the classic desktop precedent (QPainter on a widget) —
reached as `e.painter` in `<name>_Paint(e)`. `PictureBox` stays the picture
display; its pen methods become sugar over a `Painter`.

- **`Painter`** (the drawing context, a system-made handle — `e.painter`):
  `clear(color)`, `drawRect`, `drawRRect`, `drawCircle`, `drawOval`,
  `drawLine`, `drawArc`, `drawPoints`, `drawPath`, `drawText`,
  `drawImage`/`drawImageRect`, `drawPaint`, **`drawQuad`** (below);
  `save`/`restore`/`saveLayer(paint?, bounds?)`, `translate`/`rotate`/
  `scale`/`skew`/`concat(matrix)`, `clipRect`/`clipRRect`/`clipPath`;
  `width`/`height`/`density`. Coordinates are CSS pixels; the surface is
  device-scaled underneath (`density` is the backing ratio).
- **`Paint`** — a value: `color` (a `Color`), `style` fill/stroke,
  `strokeWidth`, `cap`, `join`, `miter`, `antialias`, `alpha`, `blendMode`,
  `shader`, `pathEffect`, `imageFilter`, `maskFilter`. Fluent builders
  are **immutable** (Eric, 2026-09-26): each call returns a new value
  (`Paint.new().stroke(1).color(Color.accent).alpha(0.35)`; `p.color(x)`
  leaves `p` alone), so a value's encoded form and CanvasKit object are
  cached per value.
- **`Path`** — a value, built incrementally in the VM and frozen on its
  first draw (a later verb is an error that says to `copy()` it):
  `moveTo`/`lineTo`/`quadTo`/`cubicTo`/`conicTo`/`arcTo`/`arc`/`addRect`/
  `addRoundRect`/`addOval`/`addCircle`/`close`, `fillRule`, and the path ops
  (union/intersect/difference/xor → a new, frozen path). As built it is a
  VM-thread HANDLE (built in place in the worker, one call per verb, freed
  by its `LocalRef_`), not a value.
- **Shaders:** `Gradient.linear`/`radial`/`sweep`/`twoPointConical` (stops
  are `Color`s), image shaders. **Path effects:** `Dash`, `Corner`.
  **Filters:** `Blur` (usable as a paint's mask or image filter, e.g.
  `Blur.new(4)`), `Shadow` (drop shadow), colour filters where cheap.
  **`BlendMode`** is the full Porter-Duff + separable/non-separable enum.
- **`drawQuad(bounds, radius, fill, border)`** — borrowed from GPUI's
  `paint_quad`: one call for a rounded rectangle with a fill (a `Color` or a
  shader) and an optional border (width + `Color`). `radius` is one number or
  per-corner radii (top-left, top-right, bottom-right, bottom-left). Most
  UI-ish drawing is exactly this, so it is one call and one CanvasKit
  `drawDRRect`/`drawRRect` pair, not a Paint dance.
- **Values, not lifetimes.** `Paint`, `Path`, shaders, effects and filters
  are plain values in Wren and TypeScript. The binding creates the CanvasKit
  objects behind them and frees them itself (a content-keyed cache in the
  worker, evicted by use and cleared on theme change); a script never calls
  `delete()`.
- **Colours are `Color` values** (theme tokens, `#rrggbb`, `{ light, dark }`
  pairs) and are **resolved in the worker at draw time** against an
  environment snapshot (resolved token hexes, light/dark, the user's accent)
  the page posts at init and again on every appearance change. A token is
  never frozen: after an appearance change the worker drops its resolved
  paints and the control re-runs **Paint** (not Update), so a program
  redraws in the new accent without advancing its state.

**The target sample** (the API shape Eric approved; it becomes a shipped
sample — an oscilloscope-style toy):

```wren
import "gui/drawing" for Paint, Path, Gradient, Blur
import "std/color" for Color

class Main is Form {
  Form_Load(e) { scope.animate = true }
  scope_Update(e) { _t = (_t || 0) + e.elapsed }
  scope_Paint(e) {
    var c = e.painter
    c.clear(Color.window)
    var grid = Paint.new().stroke(1).color(Color.accent).alpha(0.35)
    for (x in 0...c.width / 20) c.drawLine(x * 20, 0, x * 20, c.height, grid)
    var glow = Paint.new().stroke(3)
      .shader(Gradient.sweep(c.width / 2, c.height / 2, [Color.accent, Color.share, Color.accent]))
      .maskFilter(Blur.new(4))
    var trace = Path.new().moveTo(0, c.height / 2)
    for (x in 0..c.width) trace.lineTo(x, c.height / 2 + (x / 17 + _t * 3).sin * 40)
    c.drawPath(trace, glow)
    c.save()
    c.translate(c.width / 2, c.height / 2)
    c.rotate(_t * 90)
    c.drawCircle(0, 0, 6, Paint.new().color(Color.danger))
    c.restore()
  }
}
```

**Update / Paint split** (borrowed from GPUI's canvas). The `Canvas` control
raises an optional **`<name>_Update(e)`** (`onUpdate` for a canvas built in
code) before **`<name>_Paint(e)`** each frame — Paint is raised once the
program's thread has finished Update, so one frame is in flight — with `e.elapsed` (seconds
since the last Update) and `e.now`. State changes live in Update; Paint
stays pure, so the host may re-run Paint any time without advancing the
program — on theme/accent change, after the window is presented again,
after a resize — and a program that only defines Paint works exactly as
before (Paint is then the whole frame). Paint gets a fresh frame: the
surface is cleared to transparent before it runs (the control's background
shows through unless the program clears to a colour).

**The call path — a worker-placed module (generic mechanism).**

1. **A module-level placement tag** (`@wren-thread vm` on the file's
   JSDoc — not `@wren-local`, which already means "answered in the VM")
   marks a `@wren-service` module whose generated host adapter runs **in
   the VM's own thread** (the program's worker), not on the page:
   `sdk/wren/generated/local.ts` lists them, `vm-worker.ts` binds them
   (`sdk/wren/bindings/local.ts`), and the page's `GENERATED_BINDINGS`
   leaves them out. A VM-thread class may not have events, and its members
   get no caller context (nothing in that thread can call the VM back).
2. **A synchronous, typed-slot foreign call** in `vendor/wren/wren_host.c`
   (pc source, rebuilt by `vendor/wren/build.sh`): `LocalHost_.local(wire,
   a, …)` bound generically for arities 1–16 (Wren's parameter limit). The
   C side reads each slot by type (num → a `double` array, String →
   pointer + length, bool, null) and makes ONE synchronous `EM_JS` call; no
   asyncify suspend, no JSON, no Map. The first slot is the member's wire
   name (`"gui/drawing.Painter.drawCircle"`) — measured at ~0.1 µs over a
   numeric id, and it removes any table the two sides would have to agree
   on. A worker-placed method's generated Wren body is
   `LocalHost_.local("<wire>", wire_, x, y, radius, paint.wire_)`.
   Objects such a module makes are held by a `LocalRef_` (a foreign class
   whose finalizer releases them): scripts never free anything.
   The worker placement is per module, so `gui/drawing` (Painter and its
   values) runs in the worker while the `Canvas` widget itself stays a
   page-side handle. `std/color` and `std/font` are VM-thread too: they are
   pure, and a Paint handler reads `Color.accent` every frame.
3. **Values cross as wire strings cached on the Wren object.** A value of a
   worker-placed module carries its encoded form, computed once (values are
   immutable; a fluent builder yields a new value), and the worker memoises
   wire → revived value → CanvasKit object in a bounded cache. So a paint
   built once and reused costs a pointer and a hash lookup per draw.
4. **The surface** is claimed by the control host on the page
   (`transferToWorker` at the backing size = CSS box × dpr) and posted to the
   VM worker with the CanvasKit loader/wasm as ABSOLUTE URLs (the VM worker
   is a Blob-shim module worker with no usable base URL — the v86-worker
   precedent in workers.md). The worker loads the UMD `canvaskit.cjs` by
   fetch + evaluation (a module worker cannot `import()` it), once per
   worker, on the first canvas. Resizes re-post the size; the worker resizes
   the OffscreenCanvas and remakes the CanvasKit surface.

**Frame pacing** (workers.md, exactly):

- **Display-paced** (`transfer.displayPaced`, the html-in-canvas compositor
  is on): `animate = true` subscribes the control to `onWorkerFrameDue`; each
  frame callback fires Update then Paint in the VM through the runtime's
  existing block/event queue, which already **skips rather than queues** a
  tick while the previous one is still running (`deliverBlock`'s
  `blocks.has(id)`). The worker flushes the surface before the handler
  returns, and the page calls `workerFrameCommitted()` when the dispatch
  resolves — the commit follows the pixels, never the queueing. No frame
  callback arrives while the window is unpresented (minimized, occluded,
  another desktop), so nothing draws; the owed callback on re-presentation
  re-runs Paint.
- **Self-paced** (`displayPaced: false` — the default in a browser without
  `CanvasDrawElement`): the browser presents the worker's canvas itself, so
  no commits are posted. Unlike Teapot, the clock is the **page's**
  `requestAnimationFrame`, because Wren handlers are dispatched from the page
  (the runtime owns form state, modal loops and error reporting); a stalled
  main thread therefore stalls a Wren animation, and the PR says so. The
  clock pauses on `Window.suspended`.
- Non-animated canvases paint on first layout, resize, `refresh()` and
  appearance change only.
- `localStorage["yore.wrench.frameDebug"]="1"` traces ticks, skips, commits
  and per-frame VM time (`[wrench-frame]`).

**PictureBox's pen API becomes sugar over the same Canvas.** `line`, `box`,
`fillBox`, `circle`, `fillCircle`, `point`, `drawText`, `penColor`/
`penWidth`/`textSize`/`penX`/`penY` stay, and draw through a `Painter` on
the same kind of transferred surface in the worker; PictureBox stays the
picture display (no `animate`/`Update` of its own — animation is the
`Canvas` control's). Analog Clock and the other PictureBox samples keep
working. Acceptance is a perceptual comparison against a reference render
from the pre-G4 revision, not byte identity: the old path rasterised
`canvas.scene(...)` primitives in the DOM renderer, CanvasKit antialiases
differently, and the PR shows both.

**Measured (slice 1, 2026-09-26; Chromium via agent-browser on an M-series
Mac, SwiftShader, dpr 1):** `drawCircle` with a reused paint ~3 µs a call
end to end (Wren call + Ensure + slot marshal + CanvasKit); a fresh
`Paint.new().color(Color.accent)` per call ~8 µs (150 µs while `std/color`
was still a page round trip). The bare foreign: 0.08 µs (4 numbers), 0.19 µs
(+ a 60-byte string). In bun (JSC) with a no-op surface: 5.5 µs / 16.6 µs.
The previous revision's scene routes at N=2000 in the same PoC: ~1 s a frame
(maps) and ~1.7 s (flat). CanvasKit is ready in the worker in ~25 ms
(streaming baseline compile), a surface with its three fonts attached in
~70 ms. **Memory:** a VM worker with a painting canvas reports ~157 MB
(`measureUserAgentSpecificMemory`) against ~21 MB without — the vendored
CanvasKit declares a 128 MB initial heap. Four painting programs are then
~550 MB of reported memory; a CanvasKit build with a small initial heap
(growth is already on) is the follow-up that answers it, before the
recorded-Picture fallback would be. Both frame pacings verified: display-
paced (`--enable-features=CanvasDrawElement`) commits once per drawn frame
at 60 fps; self-paced runs at 60 fps and drops to 0 while minimized.

**Measured (G4 follow-up, 2026-09-30; `scripts/poc/canvaskit-memory.poc.mjs`,
Chrome 154, 10 cores, dpr 1, a loaded machine):** CanvasKit rebuilt with a
16 MB initial heap that grows (`vendor/canvaskit/patches/memory.patch`): a
worker with a painting canvas 149.6 MB → 37.6 MB (18.8 MB without a
canvas); 4 programs 598 → 150 MB, 8 programs 1196 → 300 MB (workers'
share of `measureUserAgentSpecificMemory`). The same patch enables the
loader's `instantiateWasm`, and the page now compiles CanvasKit once and
hands the `WebAssembly.Module` to every later drawing thread
(`sdk/platform/drawing/kit-module.ts`): the second and later programs have
CanvasKit ready in 12–25 ms against 30–56 ms compiling their own (V8 does
not reuse the compile: the dev server sends no-store, and a compile is only
~8–10 ms of it — the rest is each worker fetching 7 MB). The code-memory
effect of sharing could not be measured (the memory API does not count
code; the renderer's RSS moved by hundreds of MB between identical runs).
Drawing verified under `bun run dev` (Vite) as well as `dev-server.py`: the
sample smoke passes on both. The recorded-Picture fallback is not needed.

**Measurements (reported in the first PR, with environment):**

- CanvasKit in a VM worker: cold load (fetch + compile + init) and warm
  (second program; V8 caches compiled wasm by URL — measured, not assumed);
  whether one compiled module can be shared across workers
  (`vendor/canvaskit/SOURCE.md`: this loader exposes no `instantiateWasm`
  override, so sharing needs a `build-source.sh` patch — record the
  number that would justify it).
- Per-call cost of the slot path: `drawCircle` with a reused paint, with a
  fresh paint, and a fluent `Paint` build, at N=500/2000 per frame. The
  budget line stays: ≤ 5 µs per call ships 2 000 primitives per frame;
  above 20 µs the documented budget drops to ~500 and the PR says so.
- Memory with N = 1, 4, 8 programs holding a canvas.
- The alternatives, recorded with their numbers: the previous revision's
  C-shim accumulator (page-side rasteriser) and the **recorded-Picture**
  route (the worker records a picture, the page replays it). The
  recorded-Picture route stays only if the numbers call for it — e.g.
  many small canvases where 7 MB of CanvasKit per program worker dominates.

**Renderers.** The design is renderer-independent by construction (the
renderer only presents a transferred canvas). Today only the DOM renderer
implements `transfer-to-worker`, and the Skia desktop renderer is not
selectable in the desktop, so G4 is verified on the DOM renderer; the Skia
renderer gains the transfer when it becomes a desktop option.

**TypeScript programs (Eric, 2026-09-26).** The drawing API is real public
TypeScript — types, JSDoc, `@example ts` fences compiled by
`ts-examples.test.ts` — and its one implementation is the CanvasKit-backed
`Painter` the worker runs. G4 wires it for Wren programs. **The TypeScript
placement is a committed follow-up PR immediately after G4 (slice 4
below)**: a TypeScript app draws with the same `Painter` from the toolkit
`Canvas` (`onUpdate`/`onPaint(e.painter)`), in an app-owned worker — never
heavy drawing on the main thread; that PR settles how app code reaches the
worker.

**Slices (PRs against `wrench-integration`):**

1. **Surface + call path + minimal vocabulary + measurements.** This plan
   section; the `wren_host.c` slot foreign; the worker placement
   (generator + `vm-worker.ts`); `sdk/gui/drawing.ts` with `Painter`
   (`clear`, `drawRect`, `drawCircle`, `drawLine`, `drawText`, `save`/
   `restore`, `translate`/`rotate`/`scale`) and core `Paint`; the toolkit
   `Canvas` as a Wrench control with `animate`/`Update`/`Paint(e.painter)`
   over the transferred surface; frame pacing both ways; the benchmark
   numbers in the PR body.
2. **The full vocabulary.** `Path` + ops, `drawQuad(bounds, radius, fill,
   border)` with per-corner radii (`Bounds`, `Corners`, `Border` values;
   fill a `Color` or a `Gradient`), `drawRoundRect`/`drawOval`/`drawArc`/
   `drawPoints`/`drawPaint`, `measureText`, clips (rect, round rect, path;
   inside or outside), `saveLayer`, `skew`/`concat`, gradients (linear,
   radial, sweep, conical), `Dash`/`Corner`, `Blur`/`Shadow`, all 29 blend
   modes, the miter limit; the Oscilloscope sample above. As built: a
   union of two value classes is allowed (told apart by a field only one
   has), value classes may extend value classes (`Dash is PathEffect`), a
   value's storage and wire cache live once in `Value_`. CanvasKit 0.42 has
   no path-effect composition, so dashes and rounded corners do not
   combine. `drawImage` moves to slice 3: it needs raw bytes across
   `LocalHost_.local`, which has no binary slot yet.
3. **PictureBox's pen API over Canvas + samples + blog post.** Analog Clock
   compared against the pre-G4 render; **Sketch Pad** (mouse drawing into a
   canvas); `drawImage` (a bytes slot); a Scribe script example; Help pages.
   As built: `LocalHost_.local` carries raw bytes (the host names the byte
   slots of a wire; the C bridge copies them out of the heap), so `Bitmap`
   (an encoded image's bytes, sized from its header) is a VM-thread handle
   and `drawImage`/`drawImageRect` draw it. A PictureBox's pen drawing stays
   the retained list it was and is sent WHOLE to the program's drawing
   thread as a picture (`DrawingThread.picture`), replayed through the same
   CanvasKit backend a Painter draws with — again on a resize or a theme
   change, which resolve its colours anew. A control needs no handler of its
   own for that: the program's drawing thread is recorded on the window it
   shows (`Window.show(…, drawing)`, the runtime's form host), and a canvas
   finds it there. A program with no thread (a main-thread VM: Help's
   examples) keeps the page-side scene route. Analog Clock measured against
   the pre-G4 render: mean difference 0.75/255 over the dial, 52 of 18 380
   pixels differ by more than 64 (antialiasing on the hands' edges).
4. **TypeScript placement (committed follow-up, right after G4).** The
   toolkit `Canvas`'s `onUpdate`/`onPaint(e.painter)` for TypeScript apps,
   drawing in an app-owned worker; a TypeScript sample; the TS examples
   run, not only compile. As built: `Canvas.painterWorker(new URL("./x.ts",
   import.meta.url))` spawns the app's module worker, which registers
   `onUpdate`/`onPaint`/`onMessage` on `workerCanvas()`
   (`sdk/gui/drawing-worker.ts`); the page sends state with the returned
   `PainterWorker`'s `post` and asks for a picture with `refresh()`. The
   canvas's pacing is the Wren one: `DrawingThread.frame` asks the worker
   for each Update/Paint, and it answers `idle` (and `committed`). The shell
   installs the spawner (sdk/gui cannot start a worker); the Wren worker and
   the painter worker share one surface host (`surface-host.ts`). A backing
   the app fixed (`Canvas.backing`) keeps its pixels: the painter draws in
   them at density 1. **Clock** is the consumer: its analog face moved from
   a page-side scene, with hand-picked light/dark RGB, to its painter worker
   with theme colours. The TypeScript examples compile
   (`ts-examples.test.ts`); running them needs a browser worker, so Clock
   is the run.

**Files.** `vendor/wren/wren_host.c` (+ rebuilt `wren.mjs`/`wren.wasm`),
`sdk/wren/{vm-worker,worker-protocol,worker-client,main,types}.ts`,
`sdk/wren/gen/{tags,program,emit-ts}.ts` + `sdk/wren/bindings/*` (worker
placement, slot calls, cached value wires), `sdk/gui/drawing.ts` (public
API) + `sdk/platform/drawing/*` (the CanvasKit implementation, worker
loader), `sdk/gui/internal/widgets/{canvas,picture-box}.ts`,
`sdk/wren/runtime/{runtime,run-view,run-bridge}.ts` (surface claim, frame
clock, Update/Paint), `sdk/wren/generated/**`, `docs/wren/SIGNATURES.md`,
`scripts/poc/wrench-scene-bench.poc.mjs` (extended), samples
(`sketch-pad.wrench`, the animated toy; `analog-clock.wrench`), Scribe's
example, `apps/help`/`help.md`, `docs/wren-workers.md` (the worker-placed
modules section).

**Apps:** needs 27 / unlocks 2 (pinball, usage) — 19 more of the 27 also
need G5. **Size: M–L** (three PRs above, then the TypeScript placement PR).

### G5 — wallpapers, screensavers, games

**Kind:** runtime/platform work (registration plumbing, a new full-desktop
Canvas mount, a parity-checked migration of every existing TypeScript
wallpaper/saver/game-takeover onto it, a parity-checked migration of every
*other* remaining `Canvas.scene`/`bindScene` caller onto `onPaint`/`Painter`,
and the deletion of both the wallpaper pipeline and `scene`/`bindScene`/
`CanvasPrimitive` themselves) + a small `AppSpec`/generator surface
addition.

**Gaps:** L6.

**Status:** re-surveyed 2026-09-30 against the tree as it stands after G0–G4,
G6a–G6d, G7.1–G7.4, and the subsequent G1.6 engine batch (#1306) — currently
**43 of 65** apps covered (`bun run report:wrench-coverage`). This rewrites
the 2026-09-23 sketch, which predated the reorg (`js/wrench-runtime/` →
`sdk/wren/runtime/`) and G4's landed drawing API (`<name>_Update(e)` /
`<name>_Paint(e.painter)`, not the single `canvas_Frame(e)` event the old
sketch imagined). **Eric has answered the open design questions** (below)
and **widened the scope on 2026-10-02**: G5 now also retires
`Canvas.scene`/`bindScene`/`CanvasPrimitive` everywhere in the tree, not
only in the wallpaper layer, so exactly one drawing model ships by the
release (§ "Stage 3" below). This is still planning only — nothing in this
section is built yet. Eric put G5 last, right before the release PR; the
orchestrator will say when to start the implementation slices.

**Decisions (Eric, 2026-10-01), superseding this plan's own "recommended"
framing below with a larger scope than (A) alone:**

1. **Rendering: build the new full-desktop Canvas mount (recommendation A),
   AND migrate every existing TypeScript wallpaper, saver and
   toy-shell game-takeover onto it, retiring `registerLayer`'s shared
   primitive-scene pipeline entirely.** Not two systems side by side — Eric
   reads the migration as a cleanup opportunity, not scope creep to avoid.
   `sdk/system/wallpaper/internal/canvas-grid.ts` (`registerLayer`,
   `GridDrawState`, the shared "grid" `CanvasSceneState`) and
   `sdk/lib/toy-shell.ts`'s ad hoc `makeWallpaperHost` mount both go away by
   the end of G5, folded into the one mount every kind (Wren-authored or
   TypeScript) uses.
2. **Every migrated TypeScript layer gets before/after visual-parity
   screenshots**, per CLAUDE.md's standing rule for changes to existing UI —
   a reference build of `wrench-integration` (pre-migration) on a second
   `dev-server.py` port, screenshotted side by side with the migrated
   version, in the PR that migrates it.
3. **`AppSpec.kind: "app" | "game" | "wallpaper" | "saver"`**, `"saver"` its
   own value (not a sub-mode of `"wallpaper"`) — confirms Design question 4
   below. A "Type" row in Project Properties ▸ App (next to "Launched
   again"). The secondary Start-menu sub-category (`"game-beta"`) stays
   **deferred**, as recommended.
4. **(2026-10-02 widening) Retire `Canvas.scene`/`bindScene`/`CanvasPrimitive`
   entirely, not just the wallpaper layer's use of them.** Every remaining
   caller across the tree — not only the 18 wallpaper/saver/toy-shell apps
   above — ports onto `onPaint`/`Painter`, with the same before/after
   parity-screenshot discipline as decision 2, so exactly one drawing model
   (G4's) ships by the release. **Concurrent, separate track (not G5's
   work):** G1 is moving `scene`/`bindScene` into a TS-only module now, so
   they stop being part of the generated-for-Wren `Canvas` surface — this
   doesn't change what G5 has to port (every caller found below is
   TypeScript, none of them Wren), it just means a Wren script could never
   reach the old API in the first place. § "Scene retirement" below is the
   full survey, batching and slice list for this widened scope.

**Design (Decision 2, unchanged): no layer project kind and no code-only
project kind.** A **game** (the full-screen-takeover kind, `kind: "game"` in
the registry — not to be confused with a plain windowed game, which is
already just an ordinary Wrench project with a `Canvas` control today, no
G5 needed) is a form project with a full-viewport `Canvas`; the registry's
`kind`/`category` are Make App metadata (Project Properties ▸ App ▸
Category, stamped on the record — the app then lists under Start ▸ Games,
the wallpaper picker, or the saver pool, whichever it claims, purely by
being a matching row in the same `APPS` table every picker already scans:
`shell/desktop/wallpaper.ts` filters `APPS` by `kind==='wallpaper' ||
category==='wallpaper'`, `eligibleSaverIds()` in `sdk/system/apps.ts`
filters by `kind==='saver'`, no separate registration calls). A **wallpaper
or screensaver** is a project whose one form's content is a full-desktop
`Canvas`. In the IDE, Run always shows the form windowed like any other
form (the special full-desktop mount only happens for the *made app*); Make
App is where the category makes it the desktop thing.

**What's actually missing, precisely (re-derived from the current source,
not assumed):**

1. **`AppSpec` has no kind/category field at all.** `sdk/wren/runtime/project-model.ts`'s
   `AppSpec` (`scheme`, `opens`, `openExts`, `creates`, `packages`, `launch`,
   `closeToTray`, `verbs`, `events`, `document`) carries nothing for this;
   Project Properties' App tab (`apps/wrench/project-properties-view.ts`) has
   no row for it. This is the smallest, least ambiguous piece — resolved as
   § Design question 3 below.
2. **`sdk/wren/droplets.ts`'s `registerAs` hardcodes `kind: "app"`** — a made
   app can never become `"game"`/`"wallpaper"`/`"saver"` today, whatever
   `AppSpec` says. Needs to read the new field and, for a visual kind,
   register the *other* module shape `sdk/system/apps.ts`'s `VISUAL_KINDS`
   set expects: `{ start(), stop(), isActive() }`, not
   `{ show, hide, isVisible, openFile, onQuit }`.
3. **`sdk/wren/runtime/made-app.ts` has only the windowed instance shape**
   (`MadeAppInstance`: `show`/`hide`/`isVisible`/`openFile`/`openUrl`/
   `callVerb`/`onQuit`). It needs a sibling — a `madeVisualInstance()` (or
   equivalent) returning `{ start, stop, isActive }` that parses the project,
   builds a VM in a mode with no windows to show, and mounts the startup
   form's `Canvas` full-desktop instead of in a `mountToolkitInstanceWindow`.
4. **The `Canvas` control has no desktop-grid awareness, and no full-desktop
   mount mode, and neither is a small gap.** Confirmed by reading
   `sdk/gui/internal/widgets/canvas.ts`/`canvas-painting.ts` directly: `Canvas`
   exposes `onUpdate`/`onPaint`/`onWorkerFrameDue`/`onPointerLockChange`/
   `onPointerMove`/`onPointerLeave` and nothing about cell size or obstacle
   rects, and there is no "mount behind windows" flag or API on it anywhere —
   every existing Canvas use lives inside an ordinary window's content box.
   The existing full-desktop mount is assembled ad hoc, once, by
   `sdk/lib/toy-shell.ts`'s `makeWallpaperHost` (`.fixed().inset().w("100vw")
   .h("100vh").z(10000)` + `desktopEnvironment().mount(canvas)`) for the toy
   games' TypeScript wallpaper twins — not a Canvas API, not reusable as-is
   from a made app (which doesn't build TypeScript widgets, only a Wren
   `Canvas` control).
5. **`registerLayer`'s shared "grid" canvas is a completely different
   rendering pipeline than G4's per-`Canvas` CanvasKit-in-worker surface**
   — this was the one genuinely open architecture question; resolved as
   § Design question 1 below (migrate everything, delete this pipeline).
   `sdk/system/wallpaper/internal/canvas-grid.ts` runs ONE
   host-owned `requestAnimationFrame` loop that calls every registered
   layer's plain callback once a frame with a `GridDrawState`
   (`add(...primitives)`, `theme`, `now`, `dt`, `CELL`, `oY`, `cols`, `rows`)
   and merges everyone's `CanvasPrimitive`s into one `CanvasSceneState`
   rendered via the DOM renderer's `renderCanvasScene` — the pre-G4 scene
   route G4's own doc explicitly moved the toolkit's `Canvas` *away* from.
   `registerLayer` has no lifecycle of its own (no start/stop/isActive); that
   lives one level up, at the `kind` the app-manifest system already has (§
   3 above). Obstacles (`sdk/system/wallpaper/internal/desktop-obstacles.ts`'s
   `getObstacleRects`/`fillObstacleMask`, matching
   `.yore-window:not(.minimized)` / `#yore-taskbar` / `.yore-desktop-icon`)
   are a **pull** API a layer calls when it wants them, not something pushed
   into every frame's state automatically.
6. **T3 (the "no magic naming" ruling,
   `docs/superpowers/plans/2026-09-29-wren-type-hints.md` § 10 ruling 2) is
   already handled — no new work.** A control's events are wired explicitly
   in the project file (`handlers: { Paint: stagePaint, Update: stageUpdate
   }` on the control entry — confirmed against a real shipped sample,
   `apps/wrench/samples/bouncing-shapes.wrench`), not found by parsing a
   method name at runtime. Since `Canvas` is already an ordinary Wrench
   control (G1) with `Update`/`Paint` events, wiring a wallpaper/saver/game's
   handlers costs nothing new — the designer's existing event-wiring UI and
   the language service's existing handler typing
   (`.claude/rules/wren.md`'s `handlers(unit)`) already cover it.

**Corrected app-kind facts** (re-checked against the actual `apps/*/manifest.ts`
files, not carried forward from the 2026-09-23 doc unchecked; **the ledger
fix below is now applied in this PR**): every one of the 7 toy-shell games
that still ships a wallpaper twin (Snake, Arkanoid, Chomp, Invaders, Mines,
Walls — confirmed by `manifest.ts` exporting both `wallpaperManifest`
(`kind: "game"`) and `appManifest` (`kind: "app"`, registered under a
*second* id, `<name>-app`, in `shell/app-table.ts`) does so via this exact
mechanism — G5 targets the `wallpaperManifest`/`kind: "game"` row (and, per
Eric's migration decision above, replaces its TypeScript implementation's
mount), not the windowed twin, which needs nothing from G5 at all and is
untouched. Turing is `kind: "wallpaper"` with no windowed twin. **Asteroids
and Tetris are app-only today — no wallpaper twin exists in either
manifest.ts, each says so in a comment.** The 2026-09-23 gap analysis (and
this ledger, inheriting it) assigned both `L6` anyway; that was stale for a
plain windowed game, which is already fully buildable in Wrench (G3 + G4
alone) — **fixed in this PR**: `L6` dropped from both apps'
`docs/wrench/app-coverage.json` rows. `bun run report:wrench-coverage` now
reports **43 of 65** (up from 41 before this fix), and names exactly **18**
apps still needing `L6` — the real, corrected scope of this phase: all 8
wallpapers, all 4 savers, and the 6 toy-shell games that still have a
wallpaper twin (Snake, Arkanoid, Chomp, Invaders, Mines, Walls). The report
confirms G5 is now a clean "needs 18 / unlocks 18" — every one of the 18
becomes fully covered the moment G5 lands, no stragglers blocked on
anything else. `sdk/lib/toy-shell.ts`'s own header comment lists **9** names
(not "8" as it says) — Tetris and Asteroids do share the same
`createGame`/`ToyHost` scaffolding as the other 7, they just never had (or
lost) a wallpaper manifest, which is why they're untouched by the migration
in § "Files"/"Slices" below.

**Per-kind behaviour** (the one shared full-desktop mount, parameterized —
this table is what the runtime work in § "Files" below has to implement, for
every kind, Wren-authored or TypeScript, now that both converge on it):

| | wallpaper | saver | game |
|---|---|---|---|
| Composites | behind windows | full-screen, over everything | full-screen, over everything |
| Pointer | `pointer-events: none` unless the project opts in | n/a (dismiss-on-any-input owns input) | `auto` (the game needs it) |
| Stops on | never (until switched) | **any** input (key or pointer) | **Escape**, consumed before the program's own key handler sees it |
| Obstacles | window/taskbar/icon rects available (pull) | not meaningful (nothing else is visible) | available (pull), same as wallpaper |
| Registered via | `kind: "wallpaper"` | `kind: "saver"` | `kind: "game"` |

**What the author writes** — Conway (wallpaper), corrected to the real,
landed G4 API (Update/Paint, not the old sketch's `canvas_Frame`):

```wren
import "gui/drawing" for Paint
import "std/color" for Color
import "gui/pictures" for Canvas, CanvasUpdateEvent, CanvasPaintEvent

class Main is Form {
  Form_Load(e) { canvas.animate = true }
  canvas_Update(e) {
    if (_life == null) _life = Life.new(canvas.gridCols, canvas.gridRows)
    _life.markObstacles(canvas.obstacles)
    if (e.now - (_last || 0) > 110) { _life.step(); _last = e.now }
  }
  canvas_Paint(e) {
    var p = e.painter
    var fill = Paint.new().color(Color.accent).alpha(0.5)
    for (c in _life.alive) p.drawRect(c.x * canvas.gridCell, c.y * canvas.gridCell, canvas.gridCell, canvas.gridCell, fill)
  }
}
```

`canvas.gridCell`/`gridCols`/`gridRows`/`obstacles` above are a *sketch* of
the pull-shaped API — properties on the `Canvas` control when it's mounted
full-desktop, vs. a separate `Screen`/`Desktop`-style service call is still
an implementation-time detail, not yet real; the exact shape is for the
first slice below to settle, not a question for Eric (the mount's existence
and behaviour are decided — only its member names are open).

**Design questions — resolved (Eric, 2026-10-01).** Recorded here with the
original reasoning kept, since the "why" still matters for whoever
implements it:

1. **How does a Wren-driven wallpaper/saver/game composite, given
   `registerLayer`'s shared-scene pipeline and G4's per-Canvas
   worker-transfer pipeline are two different rendering systems?**
   **Resolved: build the new full-desktop mount (as recommendation (A)
   below described), then migrate everything onto it and delete the old
   pipeline — not (A) left standing beside the old system indefinitely, and
   not (B) (bridging Wren's drawing into `registerLayer`'s existing scene,
   the way G4 slice 3 bridges `PictureBox`'s picture into the same CanvasKit
   backend a Painter draws with — rejected: it would have coupled a
   shared/generic layer, `canvas-grid.ts`, to Wren's picture format, which
   the project's own rule against app/VM-aware shared layers forbids
   outright, worse than this plan's own original framing gave it credit
   for).
   - **The mount itself (A's mechanism, unchanged):** the made app's visual
     instance mounts the form's `Canvas` the way `makeWallpaperHost` mounts a
     TypeScript wallpaper's canvas today (fixed, full-viewport, z-ordered
     behind windows or above everything per kind), running G4's *existing*
     worker-transfer/CanvasKit path unchanged. Grid cell size and obstacle
     rects are exposed as a small **pull** API the program calls from
     Update/Paint when it wants them (mirroring `ToyHost`'s
     `getObstacleRects`/`fillObstacleMask`, already pull, not push) — not new
     fields jammed onto `CanvasUpdateEvent`, which every *ordinary windowed*
     Canvas also receives.
   - **What's now additionally in scope:** every one of the 18 apps listed
     above (8 wallpapers, 4 savers, 6 toy-shell wallpaper-twin games) has its
     TypeScript implementation ported onto this same mount — repointing its
     drawing from `registerLayer`'s `add(...primitives)`/`CanvasPrimitive`
     calls (or, for the toy-shell twins, from their already-toolkit `Canvas`
     but ad hoc `makeWallpaperHost` positioning) onto the new mount's
     `Canvas`/Painter — and, once nothing references them,
     `sdk/system/wallpaper/internal/canvas-grid.ts` (`registerLayer`,
     `GridDrawState`) and `sdk/lib/toy-shell.ts`'s `makeWallpaperHost` are
     deleted. **One real wrinkle the migration has to solve, not just the
     wallpapers:** `canvas-grid.ts`'s `draw()` *also* paints the desktop's
     own permanent blueprint-grid background (the faint grid lines visible
     with zero wallpapers active) — that isn't wallpaper content, so
     deleting the file needs a new, small home for "always draw the
     blueprint grid" first (its own minimal layer on the new mount, or
     folded into whatever already owns the desktop background), not a
     silent loss of the base desktop look.

2. **The 8 existing TypeScript wallpapers (plus the 4 savers and 6 toy-shell
   twins): migrate, or stay on `registerLayer` indefinitely?**
   **Resolved: migrate, with before/after visual-parity screenshots per
   migrated app** (a reference build of pre-migration `wrench-integration`
   on a second `dev-server.py` port, per CLAUDE.md's standing rule for
   changes to existing UI) — superseding this plan's original "stay, note it
   as a follow-up" recommendation, which Eric read as leaving avoidable
   duplicate infrastructure in place rather than as the lower-risk choice it
   was framed as.

3. **The new `AppSpec` field's name and shape.**
   **Resolved: `kind: "app" | "game" | "wallpaper" | "saver"`** on `AppSpec`
   (default `"app"`), read directly by `droplets.ts`'s `registerAs` and
   stamped onto the registered `APPS` row's own `kind` — matching the
   registry's field name exactly, so there's no translation table to keep in
   sync. The UI label in Project Properties' App tab is "Type" (a `Select`
   row next to "Launched again", the pattern `launchChoice` already uses).
   The secondary `category: "game-beta"` string some TS games also set (for
   Start-menu grouping under Games ▸ Beta) **stays deferred** to a follow-up
   polish pass, as recommended — a made game defaults to no sub-category and
   still lists under Start ▸ Games via `kind` alone.

4. **Should "Screensaver" be its own `kind` value distinct from
   "Wallpaper"?** **Resolved: yes** — `kind: "saver"` is its own value, not a
   sub-mode of `"wallpaper"`, matching the registry's existing distinct
   values and the per-kind behaviour table above.

**Files** (updated for the post-reorg tree; nothing here has been touched
yet). New/changed: `sdk/wren/runtime/project-model.ts` (`AppSpec.kind`),
`sdk/wren/droplets.ts` (`registerAs` reads it, builds the visual module shape
for a visual kind), `sdk/wren/runtime/made-app.ts` (the new
`{start,stop,isActive}` instance), `sdk/system/apps.ts` (nothing new if the
existing `VISUAL_KINDS`/module-shape contract is reused as-is — check before
assuming), `apps/wrench/project-properties-view.ts` (the new App-tab "Type"
row), a new full-desktop Canvas mount (home: likely a small public
`sdk/gui`/`sdk/system` addition, not `sdk/wren/runtime/`-local, since stage 2
needs the *same* mount reachable from ordinary TypeScript wallpapers/savers —
not just from a made app's Wren runtime), samples (`conway.wrench`,
`starfield.wrench`, `snake.wrench` — new), `help.md`. Migrated (stage 2):
`apps/{conway,crosshair,hud-grid,mandelbrot,matrix,snow,sonar,turing}/`,
`apps/{bouncing-logo,flying-toasters,pipes,starfield}/`, the wallpaper-mode
half of `apps/{snake,arkanoid,chomp,invaders,mines,walls}/` (their
`appManifest`/windowed half is untouched) — see the correction on slice 5
above: this is a drawing port, not just a mount repoint. Migrated (stage 3,
the scene retirement — full list and batching below): the windowed half of
the same 6 toy-shell twins, `apps/{asteroids,tetris}/` (toy-shell games with
no wallpaper twin), `apps/{amp,atlas,brush,burst,cam,chopper,egg,glider,
internals,machines,pinball,tama,usage}/`, `sdk/gui/internal/widgets/
{drawn,picture-box,lcd-device,design-surface}.ts`, `sdk/lib/fancytext.ts`,
`shell/taskbar/tray.ts`. Deleted (end of stage 2): `sdk/system/wallpaper/
internal/canvas-grid.ts` (and `registerLayer`/`GridDrawState` from
`sdk/system/wallpaper.ts`'s public surface), `sdk/lib/toy-shell.ts`'s
`makeWallpaperHost`. Deleted (end of stage 3, once stage 2 AND stage 3 both
show zero remaining callers): `Canvas.scene`/`bindScene` from `sdk/gui/
internal/widgets/canvas.ts`, `CanvasPrimitive` and its sibling primitive
types from `sdk/platform/renderer/types.ts`, `renderCanvasScene` from
`sdk/platform/renderer/dom-renderer.ts` if nothing else calls it.

**Apps: needs 18 / unlocks 18** for the Wrench-coverage gap `L6` (all 8
wallpapers, 4 savers, 6 toy-shell wallpaper-twin games — the corrected,
exact set; see the ledger fix above). **Stage 3's scene retirement is a
separate axis, not a coverage number** — it reaches apps the ledger doesn't
count at all (`cam`, `machines`, `tama`, `internals` are "impossible in
principle" / "out of scope by design" per § 1.1 and will never be
Wrench-buildable; `asteroids`/`tetris` have no `L6` gap after the ledger fix
in this plan). It's purely "one drawing model ships," motivated by the
release, not by closing a gap — so it's listed here as work, not as apps
unlocked. **Size: L** overall (the mount + Make App slices are a few PRs;
stage 2's migration and stage 3's broader retirement are each their own
multi-PR body of visual-parity-checked ports, batched below).

**Slices (PR-sized, against `wrench-integration`, each with a sample and,
for stages 2 and 3, before/after parity screenshots):**

**Stage 1 — the mount, the Wren-facing kinds, and Make App (no TypeScript
migration yet; this is what unblocks the 18 apps' Wren coverage and proves
the mount before anything is deleted).**

1. **The `AppSpec.kind` field + Project Properties "Type" row +
   `registerAs`/`made-app.ts` wiring + the new full-desktop Canvas mount,
   proven on the simplest case: a `kind: "game"` made app mounted
   full-viewport with no grid/obstacle awareness yet** (just `Escape` stops
   it, pointer `auto`). A trivial "moving square, bounces off the edges"
   project is enough to prove Make App → a real `kind: "game"` row → the
   runtime's `start()` mounting a full-desktop `Canvas` → `stop()` tearing it
   down. This is the load-bearing slice — stage 2 reuses this exact mount
   unchanged for every migrated app, so get its shape right here, including
   making it reachable from plain TypeScript (not just the Wren runtime),
   since stage 2 needs that.
   **Done (slice 1).** The mount is `mountDesktopLayer(content, { kind,
   onExit })` (`sdk/system/wallpaper.ts`, implemented in
   `wallpaper/internal/desktop-layer.ts`): one body-mounted box filling the
   viewport, placed per kind — a wallpaper at `background` (above the
   blueprint grid by mounting after it), a saver at `saver + 2` (saver mode
   lifts the grid to `saver + 1` and paints it black), a game in a new
   `game` band (10000, between `vignette` and `curtain`, which the toy
   wallpaper host's literal `z(10000)` already used). A game's Escape is a
   keyboard-broker handler, so it is consumed before the game sees it.
   The made app's side: `AppSpec.kind` (written only when not "app"; a
   document app must be "app"), Project Properties ▸ App ▸ Type,
   `MadeAppDecl.kind` on the record, `dropletRegistration`'s `appKind` (the
   registry `kind`, and the `category` a visual lists under: Games, the
   wallpaper picker, the saver pool), and `madeVisualInstance`
   (`{ start, stop, isActive }`, active from the first `start()` — before
   the project has loaded — so a second start and the wallpaper picker's
   500 ms poll see it). The run takes `RunInfo.desktop`: the first form
   shown goes on the layer instead of in a window, its view attached to a
   box that registers the program's drawing thread (`setWindowDrawing` now
   takes any widget), sized to the desktop through `setFormSize` (anchored
   and Fill controls follow). Escape leaves through `quitApp`. Measured on
   Bouncer (the sample): the surface attaches self-paced at 1280×800 and
   finishes a frame every 16.6 ms. The form model and test harness are
   unchanged: in Wrench the form runs in a window like any other.
2. **Obstacles + grid cell size (the pull API), wallpaper mode
   (pointer-events none, no stop-on-input), and the saver kind
   (stop-on-any-input).** Sample: **Conway** (wallpaper, Wren) — proves
   obstacles; **Starfield** (saver, Wren) — proves any-input-stop and the
   saver pool/preview/lock integration (`Settings ▸ Screensaver`, already
   generated per G6d — this slice is the registration path into it, not new
   service work).
   **Done (slice 2).** The pull API is `system/screen`'s `Screen.cell()`
   (the grid, 10) and `Screen.obstacles()` (the windows that are not
   minimized, the taskbar and the icons, as `ScreenRect` values) — the
   service a program already had for the desktop's size, so nothing is
   pushed into `CanvasUpdateEvent`. A wallpaper or saver form with no
   BackColor of its own is see-through (`RunView.attach`'s `seeThrough`),
   so the blueprint grid (and saver mode's black) shows where it draws
   nothing; a game keeps the window colour. The samples are **Life** (the
   Wren Conway, a wallpaper — a made app's name may not repeat a desktop
   app's, so not "Conway") and **Warp** (the Wren Starfield, a saver, for
   the same reason). Verified on made apps: Life lists in the desktop's
   Toys menu, draws behind the windows with the grid showing, comes back
   after a reload, and treats Calc and the icons as walls; Warp is in
   `eligibleSaverIds()`, `activateSaver` shows it over everything, and a
   mouse movement ends it through the saver runner, unchanged.
3. **Start ▸ Games integration + the wallpaper-picker/saver-pool listing
   verified for a MADE app specifically** (not just a static one — confirm
   `shell/desktop/wallpaper.ts` and `eligibleSaverIds()` really do pick up a
   `registerDynamicApp` row with no code changes, as this plan's survey
   above concludes, or fix the gap if they don't). Sample: **Snake** (game
   kind, Wren) — the CLAUDE.md reference app.
   **Done (slice 3).** The listings needed no change: a made game lists
   under Start ▸ Games, a wallpaper in the desktop's Toys menu (the
   wallpaper picker) and a saver in `eligibleSaverIds()` because the made
   app's `category` is its kind. What the game needed was the keyboard: a
   body-mounted layer is no window, so nothing in it has the focus by being
   shown (asking the kernel to focus the form before the layer is realized
   is refused, and after it the focus belongs to whatever the user clicked
   last). So a game's layer owns the keyboard through the broker instead:
   every key, down and up, goes to `onKey` (its form's KeyDown/KeyUp)
   whatever has the focus, except Escape (the layer's) and a key typed into
   a text field. The sample is **Serpent** (a made app's name may not
   repeat the desktop's Snake): it waits for the first arrow key, so a game
   never starts before anyone can steer.

**Stage 2 — migrate every existing TypeScript layer onto the same mount, in
parity-checked batches, each with before/after screenshots from a reference
`wrench-integration` build (CLAUDE.md's standing rule for changing existing
UI). Grouped by shared risk/complexity, not alphabetically:**

4. **The 4 savers** (`bouncing-logo`, `flying-toasters`, `pipes`,
   `starfield`'s own TypeScript app — distinct from the Wren sample above,
   which is a new project, not this migration): one coherent batch since
   they share the saver-specific behaviour (full-screen, stop-on-any-input)
   proven in slice 2. Smallest/lowest-risk batch to go first, since savers
   have no interaction to preserve beyond "looks the same, stops on input."
   **Done (slice 4).** Each saver is now `desktopVisual({ kind: "saver",
   worker })` (`sdk/system/wallpaper.ts`): a Fill `Canvas` on the desktop
   layer whose painter worker runs the whole saver — Update moves it, Paint
   draws it — one worker per running saver, ended with it. The four
   `index.ts` files are a few lines each; the drawing moved verbatim into
   `<name>-worker.ts`. Two Painter-shaped translations: a scene `shadow`
   glow is `imageFilter(new Shadow(0, 0, blur / 2, color))`, and Pipes
   strokes one path per colour. Bouncing Logo needed the font's ascent to
   keep its top-left placement, so the Painter gained `textAscent(font)`
   (generated for Wren too). Its old scene's "display" family was VT323
   (the scene renderer's own mapping), so the port draws VT323, not the
   desktop's "display" Font (Bitcount). The saver's black is still the
   lifted grid's (saver mode), which slice 8 must keep when the grid goes.
5. **The 6 toy-shell wallpaper-twins** (`snake`, `arkanoid`, `chomp`,
   `invaders`, `mines`, `walls` — the `wallpaperManifest`/`kind: "game"`
   half only). **Correction (2026-10-02):** these are *not* lower risk than
   the wallpapers below after all — each game's `game.ts` calls
   `host.surface.scene(primitives, …)` directly (confirmed,
   `apps/snake/game.ts`), so this batch ports the same
   `add(...primitives)`/`CanvasPrimitive` drawing to `onPaint`/`Painter` as
   every other batch here, *and* repoints `makeWallpaperHost`'s mount onto
   the new shared mount — two changes landing together, not one. Still
   ordered early because `ToyHost.surface` is one shared abstraction
   (`sdk/lib/toy-shell.ts`): porting its own implementation once benefits
   all 6 games' wallpaper mode in the same slice, and (per the widened scope
   below) the exact same port covers their windowed `-app` twins' drawing
   too, so this batch's real yield is 12 app registrations (6 wallpaper +
   6 windowed) from one `ToyHost` port, not 6. **`asteroids` and `tetris`
   ride along in this same slice for free**: they share the identical
   `ToyHost`/`game.ts` scaffolding (confirmed, `sdk/lib/toy-shell.ts`'s own
   header names all 9 toy games) but have no wallpaper twin, so porting
   `ToyHost` once also finishes their one windowed registration each — no
   separate batch needed for them.
   **Done (slice 5).** `ToyHost` paints through each game's own painter
   worker: `host.paint(frame)` posts the game's plain-JSON frame and asks
   for a Paint, and `<game>-worker.ts` draws it with the Painter
   (`drawToyFrames` and the toys' helpers in `sdk/lib/toy-shell/draw.ts`:
   `fillRgb`, `toyRect` — the old scene's rectangle, stroke offset
   included — and `toyText`/`toyTextWidth`, VT323 as the scene's "display"
   family was). The simulation, input and sound stay on the page; the frame
   is each game's own snapshot (Mines its cells as one number each, Walls
   its captured cells as row runs, Asteroids its rocks already rotated),
   not a shared drawing vocabulary. `host.surface` keeps only what survives
   slice 14 — pixel blits, `setBacking`, `clientRect` (Turing) — and the
   size comes from the canvas's own `onResize` and `measureLayout`. The
   desktop twins mount on the desktop layer as games (`pointer` override:
   the pointer stays the windows' beneath unless a game asks for it; Escape
   asks the game to quit). Walls' HUD arrows (↕/↔) are drawn as vectors:
   VT323 has neither, and the worker's font has no fallback face.
6. **4 of the 8 wallpapers** (`hud-grid`, `matrix`, `snow`, `sonar` — the
   simpler, grid-pattern-only ones with no interactive state). First batch
   whose drawing genuinely moves off `registerLayer`'s
   `add(...primitives)`/`CanvasPrimitive` calls onto the mount's
   `Canvas`/Painter.
   **Done (slice 6).** Each is `desktopVisual({ kind: "wallpaper", … })`,
   its simulation and drawing in `<name>-worker.ts`. `desktopVisual` grew
   what wallpapers need from the page: `obstacles: true` (the obstacle
   rects posted to the worker when they change, checked 10×/s), `onKey`
   (Escape stops, Space pauses — the old pushHandler keys) and
   `onStart`/`onStop` for page-only inputs (HUD Grid's pointer, working
   area and taskbar edge). Theme colours are the live accent and
   foreground tokens. Snow keeps Matter.js on the page (the page already
   loads it; a worker must not load vendor code itself) and posts the
   occupied cells each frame. Known differences: obstacle-driven reactions
   can trail a dragged window by up to 100 ms, and the old `oY` scroll
   phase is 0 (the desktop does not scroll).
7. **The remaining 4 wallpapers** (`conway`'s own TypeScript app — distinct
   from the Wren sample above — `crosshair` (interactive, cursor-following;
   the riskiest single port here), `mandelbrot`, `turing`). Last functional
   batch; `crosshair` especially needs its own careful before/after pass
   given its pointer-tracking behaviour.
   **Done (slice 7).** Conway and Crosshair are `desktopVisual({ kind:
   "wallpaper", … })` with their simulation and drawing in
   `<name>-worker.ts`; Turing is a toy-shell wallpaper through
   `makeWallpaperHost({ kind: "wallpaper" })`, now behind the windows (it
   was drawn over them at z 10000, its patterns already growing around
   them); Mandelbrot keeps its pixel blit and moves its ad-hoc `Surface`
   mount onto `mountDesktopLayer` (kind wallpaper). Crosshair's page side
   posts what only the page knows on every pointer move — the point, the
   obstacle under it (rounded like the obstacle feed, so the worker can
   tell when it moved), whether a window is being resized, the working
   area's right and bottom edges — plus clicks, leave and
   `TOPIC_BEFORE_MINIMIZE`; the worker keeps the trail, pulses, corner
   lerp and typewriter label. Port what painted: the old label was drawn
   in the scene's "mono" family (Krypton) but measured in its "ui" family
   (VT323), so the characters sit on VT323's narrower advance. Parity
   shots against integration matched at rest, hovering a window, mid-drag
   and after the drop (the label follows the dragged window as before);
   the only difference is CanvasKit's lighter Krypton.
8. **Delete the wallpaper-specific pipeline** (not `Canvas.scene`/
   `CanvasPrimitive` themselves — stage 3 still has live callers of those):
   `sdk/system/wallpaper/internal/canvas-grid.ts` (`registerLayer`,
   `GridDrawState`, the shared `CanvasSceneState`/`renderCanvasScene("grid",
   …)` path) and `sdk/lib/toy-shell.ts`'s `makeWallpaperHost`, once
   `grep`-confirmed nothing references them. **Give the desktop's permanent
   blueprint-grid background (drawn by the same file today, independent of
   any wallpaper) a new, explicit home first** — this is not wallpaper
   content and must not silently disappear when `canvas-grid.ts` goes; fold
   it into the new mount as its own always-on base layer, or wherever else
   already owns the desktop background, and screenshot the empty desktop (no
   wallpaper/saver active) before and after to prove it didn't change.
   **Done (slice 8).** `canvas-grid.ts` and `registerLayer`/`GridDrawState`
   are gone. The blueprint is the shell's own background
   (`shell/desktop/blueprint.ts`, mounted by the desktop session where the
   grid was, still `#grid`): a button-coloured Box holding one 1px Box per
   line in the accent at half the line's opacity — what the old 0.5px line
   centred half a pixel in antialiased to, at 1x and 2x alike. Boxes, not a
   VectorCanvas or a picture canvas: the native Skia desktop admits neither,
   and the picture worker would have stayed up all session for one static
   picture. The accent is a live token; a colour-scheme change (the line
   alpha differs) or a resize rebuilds the lines. Saver mode is gone too: a
   `saver` layer paints its own black (still `saver + 2`, above the runner's
   fading backdrop and the hosted screen), so the runner no longer touches
   the grid and `body.saver-active #grid` is deleted. **`makeWallpaperHost`
   stays** (Eric, 2026-10-01): since slice 5 it is the toy games' thin
   adapter over `mountDesktopLayer`, not a pipeline. Parity: the empty
   desktop is pixel-identical to slice 7 in light and dark (the clock
   aside), and Starfield is black from its first frame (250 ms in) as before.

**Stage 3 — retire `Canvas.scene`/`bindScene`/`CanvasPrimitive` everywhere
else (2026-10-02 widening, Eric).** The full survey, re-derived from source
(`grep -rln '\.scene(\|bindScene(' apps/ sdk/ shell/`), not estimated: **~22
remaining call sites** across TypeScript app views, four toolkit widget
implementations, one lib helper and the taskbar — every one of them, plus
stage 2's own wallpaper/toy-shell callers above, is what lets the type
itself be deleted at the end. Same parity-screenshot discipline as stage 2
(a reference `wrench-integration` build, before/after per app), batched by
risk — static/trivial first, continuously-animated/interactive last:

**Names after G1 engines part 3a:** the scene API is no longer a Canvas
method. It is TypeScript-only in `sdk/gui/canvas-surface.ts` — `canvasScene`,
`bindCanvasScene`, `canvasResolution`, `lcdDeviceScene`, plus the
scene-sizing reads `canvasMeasureText`/`canvasClientBox`/`canvasDpr`/
`fitCanvasBacking` — toy-shell's `surfaceOf` adapts it to the games'
`CanvasSurface.scene`, and toolkit internals call `canvasModes(canvas).scene`.
Re-list callers with `git grep -n 'canvasScene\|bindCanvasScene\|lcdDeviceScene\|canvasModes(.*)\.scene\|surface\.scene('`.
Deleting the scene path also deletes those functions and `canvasModes`'
scene members.

9. **Trivial, static or one-shot scenes — lowest risk, shrinks the caller
   count fast.** `shell/taskbar/tray.ts` (one tray-icon pixel blit),
   `sdk/gui/internal/
   widgets/drawn.ts` (`Shape`/`Line` — foundational but genuinely static, no
   `animate`), `apps/machines/backends/mock.ts` (a Playwright-only static
   test fixture, not user-facing — no parity screenshot needed beyond its
   own existing e2e scenario still passing). **Note:** `apps/turing/game.ts`
   looks like a toy-shell game that should be here but **isn't** — it
   already draws through `CanvasSurface.blitPixels` (a separate, direct
   pixel path, confirmed not implemented over `.scene()`), so it needs
   nothing from this stage. **Note:** `sdk/lib/fancytext.ts` also looked like
   a match (it calls `.scene(...)`) but **isn't** — it's `VectorCanvas.scene()`,
   an unrelated SVG-node API (`VectorCanvasState`, not `CanvasPrimitive[]`)
   on a different widget that merely shares the method name; confirmed via
   the grep this stage's survey was built from (`'\.scene(\|bindScene('`)
   being too broad. Nothing to migrate there.
10. **Static-ish displays — low/moderate risk.** `apps/egg/render.ts` (the
    LCD scene builder — already named by Eric), `sdk/gui/internal/widgets/
    lcd-device.ts` (the `LcdDevice` widget itself — also named by Eric;
    porting the widget once covers every app placing one), `apps/tama/
    view.ts` (its own fixed-backing LCD canvas, reactive off a signal, not
    through the shared `LcdDevice` widget — ported separately), `apps/
    brush/share.ts` (a narrow share-status indicator, not Brush's main
    canvas).
11. **Periodic/interactive, not continuously animated — moderate risk.**
    `apps/internals/view-performance.ts` (a sampling graph, rAF-driven but
    simple bars), `apps/usage/view.ts` (the sunburst treemap, redraws on
    scan/hover, not continuous), `apps/burst/burst-window.ts` (a secondary
    preview canvas — confirmed distinct from `VectorCanvas`'s own SVG scene,
    which this stage does not touch), `sdk/gui/internal/widgets/
    design-surface.ts` (`DesignSurface`'s own overlay — Slide's and
    Wrench's designer both sit on this widget, so its before/after pass
    needs both consumers screenshotted, not just one).
    **Done (batch 11):** Internals' meters are flat bars, so they rasterize
    (`rasterizeRects`, which now composites translucent rectangles
    correctly over clear pixels and antialiases fractional edges) and blit.
    The designer grid is one `VectorCanvas` path (a 1×1 square per dot), so
    its theme colour stays a live token. Usage's sunburst draws in its own
    `canvasPainterWorker` (one per Usage window, Clock's pattern): sectors
    are conic paths, and the scene's dither fill became a Painter shader,
    `Gradient.halftone(color, density, surface?)`. That batch also fixed
    the CanvasKit backend applying a shaded paint's alpha twice. **Burst
    was a false positive**, like fancytext: `entry.view.canvas` is a
    `VectorCanvas`.
12. **Continuously animated or real-time — highest risk, last.** `apps/
    atlas/map-canvas.ts` (pan/zoom tile rendering — **done in 12c**: the page
    keeps the datasets, projection and tile streaming and posts each draw as
    a list of steps in screen pixels, `map-frame.ts`; the map's painter
    worker replays them and places the city labels, since only it can
    measure text), `apps/amp/amp-window.ts`
    + `apps/amp/sequencer.ts` (the audio-reactive visualizer and
    per-track sequencer — four call sites, one app, do together), `apps/
    chopper/chopper-window.ts` (the real-time multiplayer battlefield **and**
    radar — two call sites, networked, the single riskiest port in this
    stage; **done in 12d**: the battlefield draws in a painter worker from a
    per-frame snapshot of the shown state, `chopperFrame`; the radar is a
    `VectorCanvas`; the game, AI and network stay on the page untouched), `apps/cam/filters.ts` (per-frame webcam filter compositing),
    `apps/glider/glider-window.ts` and `apps/pinball/pinball-window.ts`
    (continuous-animation platformer/physics playfields — toy-shell-adjacent
    in spirit but not on `ToyHost`, so each ports on its own).
    **`sdk/gui/internal/widgets/picture-box.ts` needs investigation, not an
    assumed port**: G4's own slice 3 already moved `PictureBox`'s primary
    pen-drawing path onto the same CanvasKit backend a Painter draws with
    ("sent WHOLE to the program's drawing thread as a picture... replayed
    through the same CanvasKit backend"); the `.scene()` call still in this
    file today may be the documented fallback for "a program with no
    thread (a main-thread VM: Help's examples)," which can't use the
    worker-placed Painter path at all — confirm what that call site is for
    before assuming it needs the exact same port as everything else in this
    batch; it may need a different, smaller fix (a synchronous main-thread
    drawing path), not a worker-based one.
    **Resolved:** it is the no-thread fallback (design time, and a
    main-thread VM such as Help's examples), so it moves to slice 13 with
    `Drawn`'s. **Split into four PRs** (the slice is ~3300 lines and six
    parity passes): **12a** Cam, Pinball and Glider; **12b** Amp; **12c**
    Atlas; **12d** Chopper. Every-frame pictures move to a
    `canvasPainterWorker` per app window (gui-apps.md's rule; the
    simulation stays on the page and posts each frame's moving parts).
    **12a done:** Cam's ASCII filter is a closed camera-surface op,
    `textGrid`, so `CanvasCameraSurface.scene` is gone; Pinball and Glider
    draw in painter workers (Glider's back wall is `Gradient.halftone`).
    **12b done:** Amp's visualizer draws in a painter worker that keeps the
    waveform trail (the page posts each frame's analyser reading; the bars'
    falling peaks stay on the page); the sequencer is static rectangles, so
    a `VectorCanvas` (a path per track).
13. **Give design time a drawing thread, before the delete.** Batch 9 ported
    `Shape`/`Line` (`sdk/gui/internal/widgets/drawn.ts`) to PictureBox's own
    dual-route pattern: a `PictureCommand[]` picture in a program's drawing
    thread when one exists, falling back to a `CanvasPrimitive[]` scene when
    it doesn't — confirmed as exactly Wrench's and Slide's **design-time
    preview**, since `setWindowDrawing` is only ever called from `hostForm`/
    `Window.show` (i.e. only once a program is actually RUNNING; see
    `sdk/gui/internal/window-drawing.ts`). `PictureBox`'s pen-drawing has the
    identical fallback for the same reason (slice 12's note above). Slice 14
    cannot delete `scene`/`bindScene`/`CanvasPrimitive` while this fallback is
    still their last real caller. Before that slice: give the **design
    surface itself** a drawing thread — one shared painter worker for the
    designer (not one per Shape/Line/PictureBox instance; the same "single
    shared system painter worker hosting many small canvases" idea batch 9
    considered for tray/mock, scaled to one-per-design-surface-window instead
    of one-per-widget), registered via `setWindowDrawing` on the design
    window the same way `hostForm` registers the run window's. Once that
    lands, `Drawn`/`PictureBox`'s `scene` branch has no remaining caller and
    can be deleted in the SAME PR as this slice (not left for 14) — confirm
    with `hasThread()` returning true at design time before removing it, and
    re-run both the design-time and run-time visual-parity checks batch 9
    used (Wrench's `tic-tac-toe.wrench` sample, Slide's author view).
    **Done:** one page-wide picture worker (`picture-worker.ts` +
    `gui/internal/picture-thread.ts`, documented in `.claude/rules/workers.md`)
    draws every picture canvas with no program thread; `Drawn`/`PictureBox`
    lost their scene route (`shapeScene`/`lineScene`/`drawingScene` deleted).
    Verifying it found that picture-only surfaces must be software ones: one
    WebGL context per Line ran into the browser's live-context cap, which
    drops the oldest silently (the run window was already losing
    tic-tac-toe's first grid line). Slide's author view has no
    Shape/Line/PictureBox, so it is untouched.
14. **Delete `scene`/`bindScene`/`CanvasPrimitive`**, once slices 4–13 (every
    wallpaper/saver/toy-shell app in stage 2 AND every remaining caller in
    stage 3) are confirmed by `grep` to be the last ones — `Canvas.scene`/
    `bindScene` from `sdk/gui/internal/widgets/canvas.ts`,
    `CanvasPrimitive` and its sibling primitive types from `sdk/platform/
    renderer/types.ts`, `renderCanvasScene` from `sdk/platform/renderer/
    dom-renderer.ts` if nothing else calls it. This is the slice that makes
    "one drawing model ships" true, not aspirational. Coordinate with G1's
    concurrent move of `scene`/`bindScene` into a TS-only module (so they
    stop generating for Wren) — that move should already have landed by the
    time this slice runs, since it's on a separate, earlier track; if it
    hasn't, this slice's deletion subsumes it.
    **Done (slice 14).** The scene mode is gone end to end: `canvasScene`,
    `bindCanvasScene`, `lcdDeviceScene`, `canvasResolution`,
    `canvasMeasureText`, `canvasClientBox`, `canvasDpr` and
    `fitCanvasBacking` (sdk/gui/canvas-surface.ts); the Canvas's `scene`
    mode, its `measure-text`/`client-box`/`fit-backing` actions and the
    `scene` surface profile; `CanvasPrimitive`, `CanvasSceneState`, the
    gradient/dither/shadow scene values and `CanvasDither`
    (renderer types, toolkit re-exports, `sdk/gui/internal/dither.ts`); the
    DOM renderer's scene drawing (`drawCanvas`, `renderCanvasScene`, the
    dither patterns, `measureCanvasText`) and the platform `CanvasSurface`
    facade; and main's Skia scene path (`skia-canvas-scene.ts`, the
    painter's scene raster, `SkiaText.measureCanvas`/`drawCanvas`, the
    admission of `scene` canvases). A painting Canvas's density is now its
    environment's `geometry.read().scale`; Teapot sizes from
    `measureLayout()` and the same scale (956×758 backing at 2x, as before).
    Verifying it found an integration bug from slice 5 — every desktop toy
    game blue-screened on start, because the DOM renderer emitted a canvas's
    first resize inside the toolkit's flush — fixed separately (#1378) and
    carried here.

### G6 — services II (four sub-phases, in this order)

**Kind:** annotation pass, plus the TypeScript APIs that do not exist yet
(runtime work, named per sub-phase).

**G6a — identity, fetch, formats.** Gaps S1, S3, S8. *As built:*
`sdk/system/identity.ts` gains `sign(message)` → a hex BIP-340 signature and
`verify(pubkey, message, signature)`; signing is **permission-gated** — a
caller that supplies its `Program` (every Wren program does) is asked once,
Always / Once / Never, through the same saved-decision store as app control
(`sign:<program>` keys, sdk/system/scripting/internal/permissions.ts), while
the desktop's own TypeScript passes no program and is not asked (Beacon and
Chirp moved to it; `identity/internal/user-signature.ts` is deleted).
**`sdk/net/http.ts`** is the fetch service — `Http.fetch(url, options)` /
`Http.upload(url, bytes, options)` → an `HttpResponse` handle (`status`,
`ok`, `url`, `header(name)`, `text()`, `json()`, `bytes()`), named by the
basename rule rather than the `Net.fetch` this plan first wrote; **parity
with TypeScript apps, Decision 4**: anything the browser allows; CORS and
the page's cross-origin isolation still apply; no per-app prompt; a request
still running when the program ends is cancelled; the `sdk/wren/FUTURE.md`
deferral is closed. The generator learned String-keyed maps
(`Record<string, T>` of one scalar → `t.map(of)`) for request headers.
Formats: `sdk/lib/markdown.ts` is tagged (`Markdown.toHtml`, `page`,
`pageDocument`, `escapeHtml`, `isHtmlPath`), and Archiver's engine is
hoisted to **`sdk/lib/archive.ts`** (`Archive.open(bytes)` → an
`ArchiveReader`: `entries()`, `read(path)`, `resourceFork(path)`,
`isEncrypted()`, `unlock(password)`, `close()`), Archiver its TypeScript
consumer. Image encoding waits: `sdk/system/images.ts`'s `ScaledImage`
carries a Blob inside a value, which the wire cannot. Reference sample:
`glyph-finder.wrench` (Http.fetch of the icon catalogue, search, copy);
the Glyphs rebuild itself waits on G1's `IconGrid`/`SearchField`/`Sidebar`.
**Size: S** (one PR).

**G6b — YoreNet.** Gap S2. *As built so far (Eric's split, three PRs):*
(1) **`sdk/net/rooms.ts`** — `Rooms.join(name, { app, password })` → a
`Room` (`peerId`, `peers()`, `joined`, `channel(name)`, `onJoin`/`onLeave`,
`leave`) whose named channels (`RoomChannel`: `send(data, to?)`,
`onMessage`) are Trystero actions, so a shipped app keeps its wire protocol
when it moves onto it; `to: room.peerId` is the SELF loopback; the room is
left when the program ends. Beacon is its first TypeScript consumer;
`chat-room.wrench` the sample (two test runs on one in-memory hub,
`sdk/wren/runtime/test-rooms.ts`, talk to each other). Channels carry JSON
values only: a bytes path (Wire's chunk transfer) is a follow-up. (2a) `yorenet.ts` + `presence.ts` tagged: each split into a public face over
its `internal/` implementation, the generator learning bus properties (a
Wren property plus an `on<Name>Change` event, § 5.6 of the bindings plan),
presence started and stopped by the chat service rather than by Buzz, and
`getTrystero`/`SELF` left to the apps not yet on Rooms through the public,
non-service `yorenet/trystero.ts`. (2b) Rooms gains byte channels
(`room.byteChannel(name)`: bytes plus a `meta` value per message, which the
generator carries as a Wren byte String — bytes inside a value or a block's
arguments now cross the JSON wire, one character per byte) and
`channel.announce(value)` → `Announcement` (the presence dance: a hello to
each peer as it comes in, retries, a heartbeat; `update` replaces the
value); Doom, Chopper and Wire move onto Rooms, Buzz's lobby speaks peer ids
(`selfPeerId()` is its loopback), and `trystero.ts` is deleted. (3a)
`sdk/net/socket.ts` is Wren's `Socket` (`connect`/`connectUdp` →
`Connection`, `listen` → `Listener`, `listenUdp` → `UdpListener`; early bytes
wait for the first `onData`, a late `onClose` hears a past close; the stack
loads on the first connect) with Wine and ssh on it, and `sdk/system/mail.ts`
is Wren's `Mail` (named by the basename rule, not the `Post` of the original
text): `list`/`read`/`markRead`, `saveDraft`, `send` (signed inside,
permission-gated per program as `mail:<program>`), `connect`, `peers`,
`watch` → `MailWatch`; Mail and Calendar moved onto it; sample
`note-to-self.wrench`. (3b) `sdk/system/nostr.ts` is Wren's `Nostr`:
module functions over the internal NDK handle (`account`, `publish`,
`query`, `subscribe` → `NostrSubscription`, DMs hoisted from Chirp into
`nostr/internal/dm.ts`, Blossom `blossomUpload`/`deleteUpload`/`uploads`,
relays, NIP-05/NIP-21/npub and media helpers), `createdAt` and named tag
filters at the boundary, and one `nostr:<program>` gate on everything that
signs; Chirp and Settings ▸ YoreNet moved onto it and all 15 ledger rows are
gone; sample `hashtag-wall.wrench` (its posts show in Chirp and Chirp's on
the wall). (3b′) Buzz's chat rooms: the room coordinator (history,
backfill, topic, ops/kick, private rooms, curated rooms, proxy ingest)
hoisted into `sdk/net/chat/` with the service owning chat history, Buzz's
wire protocol and stored history kept; then the Wren face: `sdk/net/chat.ts` is Wren's `Chat` (`join` → a `ChatRoom` handle — members, topic, ops, `history`, `send`/`echo`/`setTopic`/`kick`/`leave`, `onMessage`/`onJoin`/`onLeave`/`onTopic`/… — gated once per program as `chat:<program>`), the lobby moved to `sdk/net/chat/lobby.ts`, and Buzz's room windows and its scripts' `chat.*` host calls use the same handle; sample `buzz-lounge.wrench` (its lines show in Buzz and Buzz's in the form). (3c) `sdk/net/yorelink.ts` is Wren's
`YoreLink` (`@wren-service YoreLink`): `host({ name })` / `join(invite)` →
a `Session` handle (`role`, `invite`, `name`, `state`, `hostName`,
`canEdit`, `members()`, `waitForHost()`, `onStatusChange`,
`onMembersChange`, `leave`) whose `map`/`list`/`text(name)` are shared
values of plain JSON (`SharedMap`, `SharedList`, `SharedText`, each with
`onChange` carrying `local`), gated once per program as `yorelink:<program>`.
A Session is a Y.Doc over the same transport as the document route, which
moved to the public TypeScript-only `sdk/net/yorelink/doc.ts`
(`joinSession`, still what Text, Burst and `internal/yorelink-doc.ts` bind
their own Y.Docs with), so it keeps the host/server model: a peer's write
before the host is verified throws. The invite is `yorelink:join?s=…&k=…`,
which no app opens on a click yet (the URL dispatcher says "No app handles
yorelink:"). Tests link Y.Docs in memory under the real Session
(`internal/session-link.ts`, `sdk/wren/runtime/test-session.ts`); sample
`two-player-tic-tac-toe.wrench`. G7's document share builds on this
Session, not a second path. *The original text:* The runtime work is a **typed room API that
does not exist today**: `js/network/rooms.ts` (`joinRoom(name)` → a `Room`
class with `send`/`on`/`peers`/`onJoin`/`onLeave`/`leave`, bytes over
`callBin`, TURN from the central proxy, presence through
`installPresenceProtocol`, rooms swept when the VM ends), plus
`@wren-service` on `sdk/system/yorenet.ts` (`Net.online`/`state`/`peers`),
`js/buddies/presence.ts` (`Presence`), `js/nostr/` (`Nostr`) and
`sdk/system/mail.ts` + `net.ts` (`Post`). Not exposed: raw Trystero, TURN
config, relay URLs (read-only through `Nostr.relays`). Reference: Wire
(§ 4.1), verified on a PR preview deploy. **Size: M** (two PRs: the room
API with a TypeScript consumer; the tags + sample).

**G6c — audio, MIDI, speech.** Gap S4. *As built:* no new module — the
program-facing sound is `sdk/system/audio.ts` itself (`Audio`, beside the
volume/mute/beep it already had): `now()` (the audio clock), `tone(options)`
(a synthesized note or `"noise"` hit with a pitch glide and decay, scheduled
`at` a time on that clock — what a step sequencer needs), `play(bytes)` → a
`Sound` handle (`stop`, `playing`, `duration`, `onEnded`), `stream(rate,
channels)` → a `SoundStream` (`write(samples)`), `spectrum()` /
`waveform()` snapshots of the master analysers, and `synth()` → a General
MIDI `Synth` over the FluidSynth backend (`noteOn`/`noteOff`/`program`/
`allNotesOff`, `playSong(bytes, { loop })`, `stopSong`, `position`,
`onSongEnded`). The Web Audio nodes stay in `sdk/platform/audio.ts`
(`playSystemTone` grew `at` and noise; `playEncodedSound` is new) and
`fluid-synth.ts` (note/program calls). `sdk/system/speech.ts` became
generable: a `Voice` class (`voice`/`rate` properties, `speak`, `stop`,
`progress`, `waveform`, `onPrepare`/`onStart`/`onEnd` events) from
`createVoice()`, `say(text, { voice, rate })`, `voices()`/`voiceGroups()`,
`DEFAULT_VOICE`, the preferred voice and rate, `splitIntoChunks`; Butler,
Text, Settings ▸ Speech and the alert announcer moved to it and four
`internal/` ledger edges are gone. Every handle stops when its program ends
(the caller's signal). Reference sample: `beat-box.wrench` — a 4 × 8 drum
machine on `Audio.tone` scheduled ahead on `Audio.now`, pads made with
`Button.new()`, a `PictureBox` spectrum scope. Tetris could move off its
ledgered FluidSynth import onto `Audio.synth` next. **Size: S–M** (one PR).

**G6d — system preferences.** Gap S6. Where a settings panel's write API is
a closure inside its `store.ts`, hoist it to `js/settings/<name>.ts` first
(the "shared code is hoisted" rule; a TypeScript consumer — the panel —
in the same PR), then tag each: `System.appearance`, `.screensaver`
(`sdk/system/screensaver.ts`), `.speech`, `.yorenet`, `.security`,
`.sync`, `.packages` (`sdk/system/packages.ts`), `.network` (`js/vnet/`).
Reference: Settings ▸ Screensaver. **Size: M.** Settings ▸ Security lists
and revokes every per-program grant G6 added — `sign:`, `mail:`, `nostr:`,
`nostr-account:`, `nostr-dms:`, `nostr-settings:`, `chat:`, `yorelink:` —
and settles whether a program known only by title may share another's grant.
*As built (G6d, four stacked PRs):* (G6d-1) `sdk/system/appearance.ts`
(`Appearance`: accent, effects, close effect, snap-to-grid,
`effectsAvailable`; Cyber FX follows its setting over a bus topic, so the
panel no longer imports `shell/`), `sdk/system/screensaver.ts`
(`Screensaver`: `getConfig`, `setIdleTimeout`, `setSaverEnabled`,
`savers`, preview/activate/lock, `active` as a bus property; the policy
moved to `screensaver/internal/policy.ts` and takes the shell's runner at
boot, deleting its upward ledger edge) and Speech's Talking Alerts; four
public-imports rows and one layer row gone; sample `desk-setup.wrench`.
Cosmetic settings are free; network, package and sync-pairing writes ask
once per program; a program sees and gives up only its own grants. (G6d-2) `sdk/system/security.ts` is Wren's `Security`: `grants()` and
`revoke(action)` over the calling program's own saved answers. Every
per-program prompt is one `PROGRAM_ACTIONS` entry (`checkProgramMay(program,
action)`; identity's signing gate folded into it), a program with no file
is asked every run instead of sharing a title-only grant, and Settings ▸
Security gained "Programs Acting as You". Sample: Note to Self's Forget
Permission. (G6d-3) `sdk/system/packages.ts` is Wren's `Packages` (`packages()`,
`install`, `remove`, and the apps' `ensureDisc`/`ensurePackage`/
`ensureApp`, gated `packages:`); the installer moved to
`packages/internal/install.ts`, the panel's store to
`packages/internal/manage.ts` (five ledger rows gone), `CancelError` and
`ensurePackageBlob` to TypeScript-only `packages/cancel.ts` and
`packages/blob.ts`. `sdk/system/sync.ts` is Wren's `Sync` (`shares()` with
no secrets; `createShare`/`joinShare`/`invite`/`leaveShare` gated `sync:`;
`setSharePaused`, `pathState`); the records moved to
`sync/internal/shares.ts`, the path watch to `sync/watch.ts`. Sample
`shelf.wrench`. (G6d-4) `sdk/system/network.ts` is Wren's `Network` (the TCP/IP
settings as a record of changes, on/off, the Internet uplink; gated
`network:`; vnet's `applyWanPrefs` replaces the panel's own save-and-cycle)
and `sdk/system/sharing.ts` Wren's `Sharing` (computer name, file sharing,
shared folders, web and shell serving — the neighbors record's bus
properties under Wren names; the YoreNet panel's sharing store hoisted in,
two ledger rows gone). Sample `front-porch.wrench`. The Network panel's
form helpers stay ledgered (`vnet/internal/config.ts`, providers, DNS).

**Apps (G6 together):** needs 39 / unlocks 28 — G6a 7 (archiver, atlas,
flick, glyphs, help, omnia, viewer), G6b 7 (beacon, buzz, calendar, chirp,
mail, spin, surf), G6c 6 (amp, chopper, egg, glider, groove, tetris), G6d 8
(the settings panels). Files are the stdlib `generated/` tree plus the
modules named; nothing under `js/wrench-runtime/`.

### G7 — document apps and domain editors

**Kind:** runtime/platform work (document-window mounting for made apps,
share) + annotation pass (`RichTextEditor`, `Sheet`, `Slide`,
`VectorCanvas`, `Artboard`, `sdk/system/documents.ts`).

**Gaps:** L7 document-window lifecycle · C10 domain documents · S5 YoreLink
for a made app.

**Design.** The app manifest (G3) gains a `document` block (the project-level
twin of `DocumentCfg`); with it the startup form mounts through
`mountToolkitInstanceWindow({ instanceKey: inode, document, … })`, so
drafts, recents, promotion, the titlebar document menu, rename-follow and
the close prompt are the shared chrome. **`Document` is generated** from
`@wren-service Document` on `sdk/system/documents.ts` (`markDocumentEdited`,
`restoreDrafts`, `createDraft`, the history seam) plus the runtime's
document class (`path`, `edited`, `onOpen`, `onSave`, `history`, `share`,
`onRemoteChange`, `peers`). The domain widgets are `@wren-control` with
their existing closed value contracts — `RichTextEditor` (`html`,
`format(cmd)`, `FormatState`), `Sheet` (`document` in/out), `Slide`
(player), `VectorCanvas`, `Artboard` as host — nothing beyond what the
TypeScript apps use. Share: `document.share()` runs `joinSession` over the
program's model (a Map diffed with `model-diff.ts`), invite via
`buildJoinUrl({ scheme })` dispatched through `Program.onUrl`, the
`ShareStatus` chip in the shared chrome, peers read-only until a verified
host is present.

**What the author writes** — Text (§ 4.1): unchanged from the previous
revision's sketch (`this.document.onOpen { |e| editor.text = e.text }`,
`onSave`, `editor.onChange { |e| this.document.markEdited() }`,
`Speech.say(...)`, `onRemoteChange`).

**Files.** `js/wrench-runtime/{made-app,runtime,project-model,document-runtime}.ts`,
`sdk/system/documents.ts` (tag + JSDoc), `sdk/gui/widgets/{rich-text-editor,
sheet,slide,vector-canvas,artboard}.ts` (JSDoc + tags), `js/yorelink/
program-share.ts` (hoisted from Text's `share.ts` if the two can be one),
`apps/wrench/project-properties-view.ts` (Document page),
`js/wren/generated/**`, samples (`text.wrench` new), `help.md`,
`.claude/rules/document-windows.md`.

**Apps:** needs 7 / unlocks 7 (brush, burst, page, sheet, slide, text,
wire). **Size: M.**

#### G7 slice plan (2026-09-30)

A survey of the seven apps and the seams (read against `wrench-integration`
at 92af4f7d6) changed three things in the design above.

- **Wire is not a document app.** It is YoreNet file sharing: a tray
  singleton on `sdk/net/rooms.ts`, with no file type and no YoreLink. Its
  gaps are rooms (G6b-2) and tray (G3). It leaves G7's unlock list, which
  is 6 apps.
- **The runtime owns the document; Wren sees a value.** `DocumentCfg`
  (`open`, `extraMenuItems`, `exporter.formats`, `draftBody`),
  `WindowHistory` and `WindowRevert` are records of *synchronous*
  callbacks, and `createHistory` needs `snapshot()`/`restore()` answered
  at once. A program's VM runs in a worker and cannot answer any of them
  in time (§ 5.2 #1). So none of those are generated. The runtime builds
  the `DocumentCfg` for a document form itself, and holds the document's
  content as a value it can snapshot: a string, or a JSON Map/List. The
  program reads and writes that value through a generated `Document`
  handle. What the § G7 sketch calls `onOpen`/`onSave` becomes one value
  plus change events: nothing is left for the program to answer.
- **Share is the G6b-3c Session, not `joinSession`.** `document.share()`
  hosts a YoreLink `Session` (#1252) and binds the document value to
  `session.text("document")` (a string) or `session.map("document")`
  (JSON, diffed by key with `model-diff.ts`). The invite is the app's own
  scheme (`<scheme>:join?s=…&k=…`) and arrives through `Program.onUrl`, as
  in the TypeScript apps.

**The shape a made document app has.** The app block (G3) gains
`document`:

```yaml
app:
  scheme: jot
  opens: [jot]
  document:
    form: f_jot          # the form that is one document's window (its id)
    label: Jotter        # /Home/Library/Jotter/Drafts, /Home/Documents/Jotter
    type: jot            # the VFS record type (the file it makes)
    icon: note
    content: text        # text | json
    share: true          # the document menu's YoreLink… row
    exports: [md, html]  # the document menu's Export ▸ rows
```

Each open file is one copy of the document form (G3.3 copies, keyed by
path). The copy mounts with `instanceKey: <inode>` and the runtime-built
`DocumentCfg`, so drafts, recents, promotion, the titlebar document menu,
rename-follow, dirty state and the close prompt are the shared chrome. The
form's own menus become the cfg's `extraMenuItems`. The program writes:

```wren
import "gui/form" for Form

class Jot is Form {
  Form_Load() {
    body.value = document.value
    document.onChange {|e|
      if (!e.local) body.value = e.value
    }
  }
  body_Change() { document.set(body.value, "Typing") }
}
```

`document` is `Window.document`, a system-made handle (private
constructor) in `sdk/gui/internal/document.ts`, made and attached by the
runtime (`sdk/wren/runtime/document-runtime.ts`). Its Wren class is
`Document` (`gui/document`); in TypeScript it is `WindowDocument`, because
the toolkit's API gate keeps the DOM's name out. It has:
- `path`, `name`, `isDraft`, `edited`, `value`;
- `set(value, label)`: record one named history step, mark the document
  edited and save it, debounced, through `writeById(…, { window })`;
- `markEdited()`, `save()`, `share()` (G7.3);
- `onChange {|e| e.value, e.local }`, `onPathChange`.

(As first planned, a static `Document.of(form)`: the generator does not
make a handle class's statics, and `this.document` reads better.)

TypeScript apps may adopt it later. The six TS apps are not rewritten in
G7.

**Slices** (one PR each, in this order):

| # | Slice | Needs | Sample | Waits on |
|---|---|---|---|---|
| G7.1 | **Document spine.** The `document` block in the project model and Project Properties ▸ App ▸ Document; the runtime mounts document-form copies with `instanceKey` and a built `DocumentCfg`. `open` becomes an open intent. Drafts are restored on cold launch, or one is created. `followById` retitles the window, and closes it if the file is gone. Saves go through `writeById(…, {window})`. `DocumentCfg`'s close action is composed with the run's (`onRunWindowClose`: close-to-tray, `Form_QueryUnload`). Today one `setCloseAction` slot would drop one of them. The `Document` handle (value, `set`, `edited`, `onChange`, `onPathChange`) is generated. | `documents.ts` `@wren-service` + `Document`; `runtime.ts` form mounting; `project-model.ts`; `made-app.ts` cold launch | **Jotter**: a plain-text document app with its own type, drafts, Save…/rename, recents | T3 (#1254/#1258) merged: same runtime/prelude/project-model files. No G2. `CodeEditor` if #1260 is in, else `TextArea`. |
| G7.2 | **History, revert, export.** A runtime-owned `createHistory` over the document value: `set(value, label)` is the step, restore puts the value back and fires `onChange` (local false). The document menu's Undo/Redo, History panel and Revert to ▸ follow for free (`setWindowHistory`/`setWindowRevert`; `apply` reloads the value without a step). **Export:** a class `Exports` whose static `<format>(value)` answers text or bytes. It is called like a verb (G3.4's `verbResult` path), so the exporter's `build` can wait for it. | `sdk/lib/history.ts` (runtime side only); `runtime.ts` | Jotter: Undo/Redo, History, Export ▸ Markdown / HTML | G7.1 |
| G7.3 | **Share.** `document.share()` and the document menu's YoreLink… row (when `share: true`). The document value is bound to a Session value; the host notes participants (`noteDocumentParticipants`) and `makeShareInfo` shows the invite. A join URL (`<scheme>:join`) opens a **peer window**: a copy of the document form with no `DocumentCfg`, read-only until a verified host is present. History is disabled while shared. **`ShareStatus`** is generated as a control, so a form can show the chip in its status bar. | `sdk/net/yorelink.ts` Session (#1252), `yorelink/share.ts`, `invite.ts`; `ShareStatus` out of `g1-deferred` | Jotter shared between two desktops | #1252 merged |
| G7.4 | **Rich text.** A `RichTextEditor` body, with `html()` as the document value and `format(cmd)`/`formatState` driving a Toolbar. The engine hooks stay deferred (`onPaste`, `onLinkClick`, `onCustomLinkPolicy`, #1260). | `RichTextEditor` generated (#1260) | **Memo**: a Page-like letter with a B/I/U/list toolbar, export to HTML | #1260 merged; Toolbar controls are already generated |
| G7.5 | **Sheet.** `Sheet` and its document values are generated: cells in, commits/selection/resize events out. The formula engine stays the program's, in Wren. `content: json`, shared by cell through `session.map`. | `Sheet` + `SheetDocument` values (JSDoc, tags, designer defaults) | **Ledger**: a budget with a SUM row computed in Wren | **G2**: the `Sheet` designer tags and defaults, and #1253's rename, touch the same widget files |
| G7.6 | **Pixels.** `Artboard` (a container: its surface is a slot) and `Canvas.pixelEditor()` → `CanvasPixelEditor` (`fill`, `stampLine`, `floodFill`, `readPixels`/`writePixels`, `snapshot`). The document value is JSON strokes; a PNG export answers bytes. | `Artboard`, `Canvas` pixel members out of `g1-deferred` | **Sketchbook**: Brush-like, a pencil and a fill, export PNG | **G2**: `@wren-slot`/container for `Artboard.surface` |
| G7.7 | **Vector.** `VectorCanvas` with its scene values and its pointer/text events, `exportSvg`/`exportPng`. No `DockLayout`: it is for IDE-class apps only (gui-apps.md). | `VectorCanvas` + scene value vocabulary | **Poster**: shapes and text on an artboard, export SVG | G2 (same files); G7.6's Artboard |
| G7.8 | **Slide (player).** The `Slide` widget: document in, play and present, `exportPdf`, navigation events. Authoring (`DesignSurface`, `SlideObjectView`, `SlidePaintLayer`) is *not* in G7 (see the open question). | `Slide` + its document values | **Flashcards**: a stack played and presented from a JSON document | G2 (same files) |

G7.1–G7.3 reach the § 4.1 reference: Text's drafts, recents, titlebar
menu, rename-follow, close prompt, history, export and share, on
`CodeEditor` once #1260 is in. `Speech.say` is already generated (G6c).

**What depends on G2.** G7.1–G7.3 do not: they are runtime and
`sdk/system` work, plus `ShareStatus`, which is a status-bar chip.
G7.4 needs the G1.6 content slice (#1260), not G2. G7.5–G7.8 generate
domain widgets whose files G2 (designer tags, `@wren-slot`) and #1253
(`background`/`foreground`) are rewriting, and `Artboard` needs G2's slot
capability. They start after G2.

**As built (G7.5, Ledger).** Nothing new in the runtime: G1 made `Sheet`
and its values, and G7.1–G7.3's `content: json` document carries the rest.
Ledger's value is a flat Map of what was typed per cell (`"B2": "1200"`)
plus `widths`, so G7.3's sharing (one session key per top-level key) shares
it cell by cell with no Sheet-specific code. The formula engine is a Wren
module (`Formulas`: + - * /, ranges, SUM/AVERAGE/MIN/MAX, `#ERR`,
`#CYCLE`); `Exports.csv` answers Export ▸ CSV. Two things found: the
contract's `cols` is keyed by column *letter* (its doc said number; fixed),
and a placed `Sheet` is read-only until its Editable row is set (the
designer default is False). **For G2:** a Sheet dropped from the Toolbox
should probably start Editable.

**As built (G7.7, Poster).** No runtime change. Poster's value is the
poster (`size`, background) and one key per shape (`"s3"`: kind, box,
colour, `z`), so G7.3 shares it shape by shape. A `Scene` module builds the
`VectorCanvasState` (artwork, a dashed selection overlay, an open text
field); dragging only changes the scene and letting go is one Undo step;
hit-testing asks `measureNode` (the stored box before the first draw). No
`Artboard` (G7.6): the canvas is placed at the poster's size. **SVG goes out
through the form, not `Exports`:** `exportSvg` needs a mounted canvas, and
`Exports.<format>(value)` is a static with no window, so the form's own menu
row "Save as SVG…" (a document-menu extra row) writes `canvas.exportSvg()`.
A window-aware export would let the document menu's Export ▸ SVG do it.

**As built (G7.6, Sketchbook).** The slice's `Canvas.pixelEditor()` is not
Wren's: since 2026-10-01 every Wren Canvas is a Painter canvas
(`sdk/gui/canvas-surface.ts`), so Sketchbook draws its JSON strokes in
`onPaint` and its Fill fills the paper (no flood fill without pixel reads).
The value is the page (`size`, `paper`) and one key per stroke (`"k4"`), so
G7.3 shares it stroke by stroke. The page is an `Artboard` (G2's slot: the
Canvas sits in its `surface`); a handle drag previews the size and the
release is one Undo step. **Export** is Export ▸ SVG, written in Wren
(`Pages.svg`): there is no PNG, because a Painter canvas reads no pixels back
and `Exports` answers text. **Found:** a setter slot's box (`Artboard.surface`)
used `grow()`, which sizes nothing in a block box, so a control placed there
had no size and took no clicks; a setter slot now fills its box and a
constructor slot (a SplitView's pane) keeps `grow()`.

**As built (G7.8, Flashcards).** The player only, as decided: a deck
(one key per card, `"c3": {q, a, n}`, so G7.3 shares it card by card) is
edited with plain controls, and a `Slide` plays a stack made from it
(`Deck.stack`: a question card with a "Show answer" button, then its answer
with "Next card"). In the window (`mode = "present"`) and full screen
(`startPresentation`), every button reports `onPlayLink` with its object
id and the program decides where to go (`activeCard` /
`navigatePresentation`); `onPlayStop` ends a presentation. Save as PDF… (a
document-menu row from the form's menu) writes `exportPdf`'s bytes with
`Files.writeBlob`. No authoring surface (`SlideObjectView`,
`SlidePaintLayer`): after the release.

**Deliberately not in G7.**
- `DocumentTabs` (a tabbed multi-document window) is G2 Decision 6: a
  made document app is one window per document here.
- `HistoryPanel` stays system-owned: the chrome shows it.
- `CodeEditor.collaboration` (the y-codemirror binding Text uses) stays
  deferred. A shared Jotter syncs its value by text diff, as Page does.

**Open question (Eric).**
1. **Slide authoring in a made app.** G7.8 generates the `Slide` player
   only. `DesignSurface` with `SlideObjectView` and `SlidePaintLayer` is
   the authoring surface Slide and Wrench's own designer are built on.
   Opening it to made apps is an IDE-class capability, closer to F15
   (UserControls) than to a document app.
   *Recommendation:* the player in G7; authoring surfaces later, with
   F15, where "a made app that designs things" can be designed once.

### G8 — the coverage report and the ledger (informational)

**Kind:** tooling. `scripts/report-wren-binding-coverage.mjs` grows into
`report-wrench-app-coverage.mjs` with the checked-in ledger
`docs/wrench/app-coverage.json` (§ 4.3). **Informational only, never a
gate (Decision 7).** Lands with G2 (the first phase that closes gaps in
bulk) rather than as its own phase; listed here so the detectors are named.

## 3. F12 / F15 / F16 placement

- **F12 — libraries (`import "<path>.wrench" for …`)** — after **G4**
  (both touch `vendor/wren/wren_host.c`; G4's `__Host.local` slot foreign lands first)
  and after G3 (`prelude.ts` module assembly). Fork-first for any C-API gap.
- **F15 — UserControls + Make Component** — after **G2** and **F12**: the
  chrome controls are what a component is made of.
  Slice plan: [2026-09-30-wrench-f15.md](./2026-09-30-wrench-f15.md). Only
  F15.6 (container UserControls, a slot) waits on G2; F15.1–F15.5 start
  after F12.
- **F16 — reactive data binding + Document view** — after **G2**: the
  `Table` value and `bind(...)` are the P2 answer over generated pushes;
  its consumers (`DataTable`, `VirtualList`, `Tree`, `Sidebar.items`) exist
  after G2.

F12/F15/F16 keep their design text in the Wrench plan; this section only
places them, and they slot into § 6's single sequence.

## 4. Acceptance strategy

### 4.1 Reference apps — one per phase

| Phase | Reference app | Proves |
|---|---|---|
| G0 | **Scribe droplets + Help examples** (rewritten) | every generated stdlib class runs on the real VM through generated adapters; no hand descriptor remains; `SIGNATURES.md` regenerates; the post-merge workflow pushes a `chore:` commit on a deliberately stale push |
| G1 | **Bill Splitter** (rewritten) + every existing sample | the 21 control types regenerate from their widgets with no `build`; the designer's Toolbox, Properties rows and defaults come from `generated/designer/*`; pixel parity of the running samples against the pre-G1 revision (a worktree on a second port) |
| G2 | **Cards** + **Usage** | Toolbar/StatusBar/SplitView (persisted position)/Tabs/SearchField; `Tree`, `DataTable` with sort + persisted columns + row activate, treemap on `Canvas`; toolbar-rule test passes on the samples |
| G3 | **Stickies** | one window per note file, `stickies:new`, `opens: ["note"]` + New ▸ Sticky Note, close-to-tray with a tray menu, `Verbs.newNote` reachable from Scribe, re-make in place |
| G4 | **Sketch Pad** + an animated toy (oscilloscope / bouncing shapes) + a Scribe drawing script | in-worker CanvasKit drawing on a transferred surface; Update/Paint split at 60 fps on frame callbacks (frame-clock watch shows no stall; skipped frames = 0 at rest); paths, gradients, blur, `drawQuad`; a theme/accent change repaints without advancing state; Analog Clock matches its pre-G4 render (perceptual). Asteroids moves to G5's games |
| G5 | **Conway** (wallpaper) + **Starfield** (saver) + **Snake** (game) | obstacles from window rects, any-input stop, wallpaper picker + saver pool + Settings preview + Lock, Start ▸ Games — three registrations, one form-with-Canvas project shape |
| G6a | **Glyphs** | `Http.fetch` of the icon manifest, `IconGrid` with 1 000+ tiles, `SearchField`, `Sidebar`, `Storage` recents, `Clipboard`/`Notify` |
| G6b | **Wire** | `Net.online`, a `Room` with offers/chunks, `Presence` roster, tray; two browsers on a PR preview deploy |
| G6c | **Groove** | step sequencer over `Audio` + a `Frame` visualiser |
| G6d | **Settings ▸ Screensaver** | the pool, preview, lock |
| G7 | **Text** | drafts, recents, titlebar menu, rename-follow, close prompt, `CodeEditor` body, `Speech.say`, Share… with a second browser as peer |

### 4.2 Per-phase tests

Every phase ships all four, in the phase PR:

1. **Round trip** — `sdk/wren/bindings/roundtrip.test.ts` iterates every
   generated descriptor: each prop set/get through the real VM against a
   recording impl, each method with a sample of each param type, each
   event fired from the host and seen by a Wren handler. Generated
   descriptors are covered by being generated; a phase adds fixtures only
   for value types the generator cannot sample.
2. **Samples** — `samples.test.ts` boots the phase's sample on
   `startTestRun` and asserts its promise.
3. **Browser smoke** — `scripts/e2e/wrench-samples-smoke.mjs` gains one
   scenario per sample; screenshots beside the real app go in the PR (R2
   links).
4. **Gates** — the four CI gates, the bindings gates (`build:wren-bindings
   --check`, descriptor lint, the compile-budget test at 100 ms worker boot
   / 6 000 bootstrap lines per **program**, `@example` execution), and the
   generator's own errors (undocumented member, unplaceable member, leaked
   native type, sync-return callback, unknown tag).

Frame-paced phases (G4, G5, G6c) additionally record a
`yoreFrameClock.dump()` from the smoke run: zero stalls with
`longestTask ≈ gap` is the acceptance line.

### 4.3 The coverage report — informational (Decision 7)

`scripts/report-wren-binding-coverage.mjs` already answers "which widgets
and services can Wren reach"; after G0 it reads the generated tree, and
lists (a) toolkit widgets that are neither `@wren-control` nor
`@wren-hidden`, (b) tagged modules with undocumented exports, (c) the
per-app closure over the checked-in ledger `docs/wrench/app-coverage.json`
(`{ app, kind, bucket, gaps }` + `{ id, phase, detector }`, reviewed like
`SIGNATURES.md`). Detectors are mechanical: a widget is generated with
`@wren-control`; a module is generated as service Y; `registerDynamicApp`'s
manifest type has field Z (the TypeScript 6 checker reads it); a sample
exercises kind K. Output per phase (needs / unlocks / open gaps) and
overall ("N of 65 in-scope apps covered"); printed by the rebuild-catalogs
job and on demand. **Never a gate**: a toolkit widget PR is not required to
tag its widget, and an untagged widget is a report line, not a failure.

## 5. Decisions and open questions

### 5.1 Decisions (Eric, 2026-09-24)

1. **Drawing v2.** ~~Measure both the C-shim route (worker-local
   numeric-slot host calls) and retained scene handles in G4's first task;
   decide from the numbers.~~ **Superseded 2026-09-26 (Eric):** an in-worker
   drawing surface — the toolkit `Canvas` (a Wrench control) transfers its
   surface to the program's VM worker, which draws immediate-mode with
   CanvasKit through a `Painter` (a Skia-shaped API under Yore names), plus GPUI's `drawQuad` and the
   Update/Paint split. The old routes are measured only as recorded
   alternatives (G4).
2. **Games, wallpapers, screensavers.** Games are ordinary form projects
   with a `Canvas` control in the normal designer; the registry game
   category is Make App metadata. Wallpapers and screensavers are a project
   with one form whose content is a full-desktop `Canvas`; Make App as
   "Wallpaper" or "Screensaver" runs that canvas behind or over the desktop.
   There is no code-only project kind and no `Layer` class (G5).
3. **Scripting verbs** live in a dedicated `Verbs` class in a module, not on
   the startup form (G3).
4. **`Http.fetch` (first written `Net.fetch`) has parity with TypeScript apps**: anything the browser
   allows (CORS and cross-origin isolation still apply), no per-app
   permission prompt (G6a).
5. **One phase at a time**, launched sequentially, ordered by leverage with
   the generator first (§ 6). No parallel waves.
6. **`DocumentTabs` and `Link` are controls** (G2).
7. **The coverage report is informational only**, never a gate (§ 4.3).
8. **Bindings are generated in each PR and re-checked after merge**
   (Option C, bindings plan § 5.9): the author commits the generated
   output (one file per class); `bun run typecheck` fails a stale or
   erroring PR; a post-merge workflow on `main` and `wrench-integration`
   regenerates and pushes a `chore:` commit only when needed (G0).

Plus the three rules of the directive (§ Principles): no backwards
compatibility including droplet signatures; JSDoc tags resolve every
ambiguity; no bespoke per-API code.

### 5.2 Open questions (few, all in the bindings plan § 9)

1. Synchronous callbacks (`rowClass`, `canDrag`…): leave those members out
   (recommended), change the toolkit API to a value shape per widget, or
   hide the widget.
2. `Signal` constructor parameters as generator-owned properties: confirm.
3. Designer tags (`@wren-control`) living as JSDoc on `sdk/gui` widget
   classes: confirm.
4. Deleting `docs/wren/desktop/*.md` in favour of JSDoc + `@example`:
   confirm.
5. `@wren-type` versus tightening `unknown` signatures: confirm the mix.

## 6. Schedule — one sequence, by leverage, generator first

| # | Phase | Kind | Depends on | Size | Needs | Unlocks | Cumulative (of 65) |
|---|---|---|---|---|---|---|---|
| 1 | **G0** generator + stdlib services | generator + annotation + `sdk/std/timers.ts` | — | L | 13 | 0 | 2 |
| 2 | **G1** widgets, generic host, Wrench regenerated | generator + runtime + annotation | G0 | L | — | 0 | 2 |
| 3 | **G2** chrome, data, content widgets (+ G8 report) | annotation + 4 generator capabilities | G1 | M | 27 | 2 (hearts, solitaire) | 4 |
| 4 | **G3** made-app contract | runtime + annotation | G1 | M | 32 | 5 (calc, cards, stickies, tasks, tips) | 9 |
| 5 | **G4** drawing v2 + Frame | runtime + worker-placed modules | G1 | M | 27 | 2 (pinball, usage) | 11 |
| 6 | **G5** wallpapers, savers, games | runtime | G3, G4 | S–M | 20 | 19 (every wallpaper, saver and game; asteroids, snake…) | 30 |
| 7 | **F12** libraries | — | G3, G4 | M | — | 0 | 30 |
| 8 | **G6a** identity, fetch, formats | annotation + `sdk/net/http.ts` | G0 | S | 13 | 7 (archiver, atlas, flick, glyphs, help, omnia, viewer) | 37 |
| 9 | **G6b** YoreNet | `js/network/rooms.ts` + annotation | G6a | M | 10 | 7 (beacon, buzz, calendar, chirp, mail, spin, surf) | 44 |
| 10 | **G6c** audio, MIDI, speech | annotation + thin TS homes | G0 | S–M | 8 | 6 (amp, chopper, egg, glider, groove, tetris) | 50 |
| 11 | **G6d** system preferences | hoisted seams + annotation | G6a | M | 8 | 8 (the eight settings panels) | 58 |
| 12 | **F16** bindings + Document view | — | G2 | M | — | 0 | 58 |
| 13 | **F15** UserControls | — | G2, F12 | M | — | 0 | 58 |
| 14 | **G7** documents + domain editors | runtime + annotation | G3, G2 | M | 7 | 7 (brush, burst, page, sheet, slide, text; wire needs only rooms + tray — § G7 slice plan) | 65 |

Computed by the closure rule over the gap analysis's per-app table with
this gap→phase map: L2/L3/L4/L5/L8/S7 → G3; L6 → G5; L7/C10/S5 → G7;
C1–C5, C7–C9, C11–C14 → G2; C6/P1 → G4; S1/S8 → G6a; S2 → G6b;
S3/S9/S10 → G0; S4 → G6c; S6 → G6d; P2 closed by generated pushes; P3
never. Baseline 2 (clock, reversi) + 63 unlocked = 65. Because fetch
(G6a) now comes after the contract and the visual kinds, the six browsers
and glyphs land at G6a rather than at the contract step; nothing is
counted twice.

Sizes total roughly **19 PRs** across 14 steps (11 G-steps + 3 F-steps),
against the previous revision's 30. The saving is structural: after G1 a
widget costs its JSDoc and a tag, a service costs a tag and its JSDoc, and
nothing costs a descriptor, a `build` or a host file. "Unlocks" counts an
app whose **last** gap closes at that step in this order; most chrome/data
apps land at G3 (verbs, tray) or G6a (fetch), not at G2 itself.

### Where this is recorded

- The gap analysis's status block points here; its per-app table becomes
  `docs/wrench/app-coverage.json` in G2's PR.
- The roadmap's § Modernization order entry 8 and its files table describe
  the C-phases of the previous revision; they are updated to the G-phases
  when G0 is launched (the file rows change with the generator).
- The Wrench plan's decisions log has the 2026-09-24 entry (the directive,
  the seven decisions, Option C).
- Each phase, when launched, gets its executable plan under
  `docs/superpowers/plans/` and a decisions entry in the Wrench plan's log.
