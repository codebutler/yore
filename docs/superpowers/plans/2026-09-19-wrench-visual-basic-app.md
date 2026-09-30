# Wrench — a Visual Basic–style form designer and runtime

**Status:** draft, awaiting review
**Date:** 2026-09-19
**Origin:** new app; no existing issue (searched `visual basic`, `form designer`, `RAD`, `hypercard` — nothing open or closed)
**Depends on:** [DockLayout D0](./2026-09-19-dock-layout.md) and **DocumentTabs T0** (same doc) — both land first (decision, Eric, 2026-09-19); Wrench never builds its IDE on nested SplitViews.
**Sequencing:** [wrench-roadmap.md](./2026-09-19-wrench-roadmap.md) — shared infrastructure lands first, each piece proven on an existing app (Scribe, Burst, Terminal, Slide…); the phases below start after that and mostly assemble.
**Parity checklist:** [wrench-vb6-parity.md](./2026-09-19-wrench-vb6-parity.md) — every VB6 / AvaloniaVisualBasic6 feature mapped to a phase. Phases below are the summary; that file is the scope of record.
**Modernization (decided 2026-09-23):** VB6 is copied only where its design is still the best one. See [§ Modernization](#modernization-m-phases-decided-2026-09-23) (M1 runtime API, M2 per-form names, M3 designer), which supersedes conflicting text below.
**Name (decided 2026-09-19):** **Wrench** — label `Wrench`, id `wrench`, `js/apps/wrench/`, category `studio`. Documents are type `wrench`, extension `.wrench`.

## Outcome

Open Wrench, drag a Button and a TextBox from the Toolbox onto a dotted form,
set `Caption` in the Properties pane, double-click the button. The `Form1
[Code]` tab opens in Full Module view with the caret inside a freshly inserted
handler, and you type one line:

```wren
class Form1 is Form {
  construct new() {
    super()
  }
  Command1_Click() {
    Text1.text = "Hello, " + Dialog.prompt("Name?")
  }
}
```

Press Run (F5). The form opens as a real Yore window, built from real toolkit
widgets, and the button works. Stop closes it. Save writes one `.wrench` document
under `/Home/Documents/Wrench/`; double-clicking it in Filer reopens the
designer. A later phase adds **Make App**: the saved form becomes a launchable
entry in the Start menu.

## The important architectural correction

The obvious build is a "design canvas" that draws fake controls, plus a
separate runtime that builds real ones. That is two renderers that drift.
VB6 did not do that, and neither does this plan:

- **One control factory, two modes.** `buildControl(spec, mode)` returns the
  same toolkit widget (`Button`, `Input`, `Checkbox`, …) in design and in run.
  Design mode places those widgets under a transparent capture layer that owns
  every pointer gesture; run mode places them in a plain window and wires
  events to Wren. WYSIWYG is exact by construction, in both themes.
- **The designer surface is a toolkit widget, not app code.** An app cannot
  hand-roll it: `SelectionMarquee` is system-owned, resize-handle chrome has
  no widget, and `check-toolkit-purity` bans `new Widget(tag)` / `.rootCss()`
  in `js/apps/**`. So the plan adds `DesignSurface` and `PropertyGrid` to
  `sdk/gui`, each landing **with an existing app as its first consumer**
  (roadmap Track I) before Wrench uses it. **I8** is `PropertyGrid` and, in
  that same PR, replaces Burst's hand-rolled `panels.ts`. **I14** is
  `DesignSurface` and, in that same PR, moves Slide's select / move / resize /
  create off the renderer-owned handles. Those migrations are the proving
  consumers required by the roadmap's first-consumer rule.

**Rejected alternative — a real BASIC dialect.** A TypeScript BASIC
interpreter in a Worker would be authentic and would escape Wren's
main-thread execution. It is also a language subsystem (parser, coercion
rules, string/math library, error semantics, its own UI bridge) larger than
the designer itself, and it would be the OS's second scripting language with
none of the existing `App`/`Dialog`/`VFS`/`Bus` stdlib or cross-app verbs.
Decision (Eric, 2026-09-19): Wren. The runtime keeps one narrow interface
between "an event fired" and "run the handler" (§ Runtime), so a second
front-end stays possible without being designed for now.

## Locked product decisions

- **Language: Wren, stored as one real Wren text per form** (decided
  2026-09-19). The user sees and edits `class Form1 is Form { construct new() { super() } … }`; handlers
  are instance methods named `<Control>_<Event>`; helpers are ordinary methods
  called bare (`greet(n)`); form-level state is Wren fields (`_count`). What
  the user sees is what runs — no generated wrapper, exact error lines.
- **Full Module view is the default** (VB6's default), with procedure
  separators; Procedure View is a toggle and an Options setting. Both are
  views over the same text.
- **Single-window IDE with dockable panels.** Toolbox, Properties, and Output
  are `DockLayout` panels around a fixed center; the center is a
  `DocumentTabs` well with `Form1 [Design]` and `Form1 [Code]` tabs (VS-style,
  replacing a Designer/Code toggle; multi-form later is just more tabs). The
  window is still one document = one `.wrench` file. The user can
  re-dock, tab, close, and reopen them (View menu), and the arrangement
  persists. Floating palettes and auto-hide arrive with DockLayout D1/D2, not
  as Wrench work.
- **The document is the project, in one file.** v1 holds one form; F7 grows
  it to `forms[]` + `modules[]` in the same record, so multi-form never
  collides with the one-window-per-inode document machinery (a project of
  loose files would).
- **Pixels, 10px snap grid** (the desktop's cell size; VB's dotted grid). No
  twips.
- **Theme-first colors.** `BackColor`/`ForeColor` default to "theme" so a form
  flips with dark mode; explicit values are an opt-in per control.
- **Control and form names must match `/^[A-Z][A-Za-z0-9_]*$/`, and
  `validateName` rejects reserved identifiers.** The shape rule is load-bearing:
  inside a Wren method a lowercase bare identifier is a getter send to `this`,
  while a capitalized one resolves as a module variable — which is how `Text1`
  reaches the control object. VB's default names already comply. Shape and
  uniqueness are not sufficient. `createVM({ stdlib: true })` interprets the
  stdlib into that same module (`js/wren/stdlib.ts`), reserving every class
  that module defines: `Host`, `JSON`, `JSONStringifier`, `JSONParser`,
  `JSONScanner`, `Token`, `Helper`, `Error`, `ArgumentError`, `Ensure`,
  `Runtime`, `VFS`, `Dialog`, `Clipboard`, `Time`, `App`, `Win`, `Bus`,
  `BusDispatch_`, `FolderAction`, and `FolderActionHandle_`. Wren's own core
  classes are reserved too: `System`, `List`, `Map`, `Object`, `Fiber`,
  `Num`, `String`, `Bool`, `Null`, `Range`, `Sequence`, `Class`, and `Fn`.
  The generated
  prelude reserves `Form`, `Control`, `FormObject`, `Me`, `MsgBox`, and
  `InputBox`, plus the form class name (`form.name`; `Form1` on a new
  project). A control named `Dialog` would emit `var Dialog = Control.new(...)`
  and redeclare the stdlib class; a control or form named `Form1` collides
  with the user's class at compile time. `validateName` rejects that whole
  set — stdlib, prelude, the form class, and every other control name in the
  project — in addition to the regex.
  **Superseded by M2** (2026-09-23): control names become lowercase-first and
  per form (`button1`, reached as `this.button1` / `Forms.Main.button1`);
  form names stay capitalized.
- **Run interprets on a worker, one worker per VM** (roadmap **W1**). F4 does
  not ship a main-thread Run. Arbitrary Wren can loop, and `js/wren/index.ts`
  today serializes interprets across every VM, so a UI-thread handler — or one
  blocked in `MsgBox.show` — would freeze the desktop and every other Wren VM
  (Scribe's REPL, droplets, Slide buttons). That conflicts with the worker
  rule for work that can block the main thread. The code tab can land with
  I1; Run stays gated on W1. W3's watchdog rides on W2 after that.
- **Renaming a control renames its handlers** (overridden for F4, 2026-09-22 —
  was "does not rewrite code", VB6's behavior). Every `Old_<Event>` method
  declaration on the form's class becomes `New_<Event>`; other references to
  the old name are left for the live diagnostics to mark. Renaming the form
  renames its class line.

## No non-goals

Decision (Eric, 2026-09-19): everything previously listed here is in the
plan, unless a later decision marks that row dropped. Each remaining item
is scheduled below and detailed in the parity checklist.

| Was a non-goal | Now |
|---|---|
| Debugger (Break, Step, breakpoints, Locals, Call Stack) | **F18**, on Track **W2** (forked Wren VM with a debug hook) |
| Wren off the main thread; loop watchdog | Track **W1** (gates F4 Run; one worker per VM), **W3** |
| MDI child windows | dropped (Eric, 2026-09-22) — forms are ordinary desktop windows |
| Multiple projects in a group; References / Components / Add-Ins | **F12** |
| Control arrays | **F11** — replaced (shared handlers, groups, controls made in code), not ported |
| Print | **F13** |
| Data binding, OLE container | **F16** |
| ActiveX → UserControls + control packs | **F15** |
| Drag and drop (`Draggable`/`AllowDrop`, data-carrying drags, Filer file drops) | **F17** — the modern shape, not VB6's `DragMode`/`Drag` (2026-09-23). Appearance, RightToLeft, help files, ScaleMode/twips, and `Link*` dropped 2026-09-23 |
| Collaboration (YoreLink) | **F19** |
| Slide handles / Burst panels onto the new widgets | roadmap **I8** (Burst), **I14** (Slide) |

A real BASIC dialect stays rejected (decided 2026-09-19): Wren only.

Three VB6 properties have no referent on any modern platform — `Palette`,
`PaletteMode` (256-color hardware palettes) and `NegotiatePosition` (OLE
in-place menu merging). They are **omitted** from Properties and the object
model.

**No dead UI** still holds: a menu item, toolbar button, or Options checkbox
appears in the phase that makes it work, not before.

## Document model

One userFS record per project: `type: "wrench"`, `creator: "wrench"`, display
name `Untitled.wrench`, body = **pure JSON** (decided 2026-09-19; code is a
string field). *Superseded 2026-09-24: version 7 is YAML — one document,
code as `|` blocks, only non-default values; `js/wrench-runtime/project-yaml.ts`
is the canonical writer. The original JSON sketch follows.*

```jsonc
{
  "version": 1,
  "form": {
    "name": "Form1",              // identifier; exposed to code as `Me`
    "caption": "Form1",
    "width": 480, "height": 320,  // client area, px
    "resizable": true,
    "backColor": null              // null = theme
  },
  "controls": [
    { "id": "c_9f2", "type": "button", "name": "Command1",
      "x": 40, "y": 60, "width": 100, "height": 30,
      "tabIndex": 0,
      "props": { "caption": "Command1", "enabled": true, "visible": true } }
  ],
  "code": "class Form1 is Form {\n  construct new() {\n    super()\n  }\n}\n"
}
```

- `id` is stable identity (selection, `each()` retention, undo); `name` is the
  user-facing, code-facing identifier. Array order is z-order.
- `js/apps/wrench/form-model.ts` — pure, bun-tested: `parseForm` (validate +
  migrate by `version` — **superseded 2026-09-23: no migration; M1.0**, reject
  unknown control types with a readable error),
  `serializeForm` (stable key order so version-history diffs are clean),
  `nextName(type, controls)` (`Command1`, `Command2`, …), `validateName`
  (regex plus the reserved-name set in § Locked product decisions),
  `renameControl`, and the immutable edit operations the view dispatches
  (`addControl`, `moveControls`, `resizeControl`, `setProp`, `deleteControls`,
  `reorder`, `setFormProp`, `setCode`). Stores reconcile in place so unchanged
  controls keep object identity (the `each()` rule).

## Control registry

`js/apps/wrench/controls/` — one module per control plus `registry.ts`. Each
entry is data plus one factory; nothing else in the app switches on type.

```ts
interface ControlType {
  type: string;                      // "button"
  label: string; icon: string;       // Toolbox row
  namePrefix: string;                // "Command"
  defaultSize: { width: number; height: number };
  minSize: { width: number; height: number };
  props: PropSpec[];                 // drives PropertyGrid AND the Wren object
  events: EventSpec[];               // first entry = default (double-click) event
  visual: boolean;                   // false → Timer: design-time tile only
  build(mode: "design" | "run"): ControlInstance;
}
interface ControlInstance {
  widget: Widget;
  set(prop: string, value: PropValue): void;
  get(prop: string): PropValue;      // live value at run time (Text1.text)
  on(event: string, fire: (args: PropValue[]) => void): void;
  dispose(): void;
}
```

Wrench type names are plain (override 2 and F3's decisions).

| Phase | Wrench type (id · default names) | Toolkit widget | Default event |
|---|---|---|---|
| F1 | Label (`label` · `Label1`) | `Label` | `Click` |
| F1 | Button (`button` · `Button1`) | `Button` | `Click` |
| F3 | TextBox (`textbox` · `Text1`; + MultiLine) | `Input` / `TextArea` | `Change` |
| F3 | GroupBox (`groupbox` · `Group1`) | `Fieldset` + `Legend` (visual only) | — |
| F3 | CheckBox (`checkbox` · `Check1`) | `Checkbox` | `Click` |
| F3 | RadioButton (`radio` · `Radio1`) | `Radio` (one group per form in v1) | `Click` |
| F3 | ComboBox (`combobox` · `Combo1`) | `Select` | `Change` |
| F3 | ListBox (`listbox` · `List1`) | `SelectList` | `Click` |
| F3 | HSlider (`hslider` · `HSlider1`) | `Slider` | `Change` |
| F3 (I13) | VSlider (`vslider` · `VSlider1`) | `Slider().vertical()` (min at the bottom — see Decisions log) | `Change` |
| F3 | Image (`image` · `Image1`) | `Image` (VFS path via `pickPath`) | `Click` |
| F3 | ProgressBar (`progressbar` · `Progress1`) | `Progress` | — |
| F5 | Timer | none; design tile is `Icon` in a `Box` | `Timer` |

Common props on every visual control: `name`, `left`/`top`/`width`/`height`
(aliases of the geometry fields), `enabled`, `visible`, `tabIndex`, `toolTip`
(→ `tooltip()`), `tag`, `foreColor`, `backColor`, and the Font (`fontName`,
`fontSize`, `fontBold`, `fontItalic`, `fontUnderline` — one Font row in
Properties).
If a control needs a widget behavior the toolkit lacks, add it to the widget
with Wrench as the caller; never reach around it.

## Toolkit additions

Both are DOM-free public signatures (`check-public-toolkit-api`), named in
`.claude/rules/gui-apps.md`'s widget list in the same change
(`check-widget-docs`), composed inside `sdk/gui` from existing retained
primitives (`absolute()/left()/top()/w()/h()/z()`, `onPointerStream({capture:
true})`, `cursor()`, `SelectionMarquee`). No new renderer contract is
expected. **If composition turns out to need one, stop and write it up per
`.claude/rules/platform-layering.md` — do not widen a signature to get past it.**

### `DesignSurface` (`sdk/gui/widgets/design-surface.ts`) — lands in roadmap I14, on Slide

A fixed-size artboard of absolutely placed children under a capture layer.

```ts
interface DesignItem { id: string; x: number; y: number; width: number; height: number;
                       minWidth?: number; minHeight?: number; resizable?: boolean }
type DesignTool = { kind: "pointer" } | { kind: "create"; token: string };
type DesignChange =
  | { type: "create"; token: string; x: number; y: number; width: number; height: number } // rubber-banded rect
  | { type: "move";   ids: string[]; dx: number; dy: number }
  | { type: "resize"; id: string; x; y; width; height };
  // F3: the form's own size belongs to the host's Artboard, not DesignSurface.

new DesignSurface()
  .bindSize(sig) .grid(10) .showGrid(true)
  .bindItems(sig, (item) => Widget)      // content factory; retained by item identity
  .bindSelection(sig /* string[] */) .bindTool(sig)
  .onChange(fn) .onActivate(fn /* double-click id | null */)
  .onContextMenu(fn /* RightClickSample + id | null */)
  .onGesture(fn /* "begin" | "end" — the undo bracket */)
```

- The widget never mutates its items. It previews a drag visually and emits
  one `DesignChange` at gesture end; the app commits to its model (the
  `CardTable` "emit, don't self-mutate" contract; change shapes borrowed from
  `SlideObjectChange`).
- Behaviors: click / shift-click / marquee select; multi-move; eight handles
  on a single selection; rubber-band create with click-without-drag falling
  back to `defaultSize` (supplied by the app via the create token → the app
  answers the `create` change); snap to grid with `alt` to bypass; min-size
  clamp; surface-edge clamp. The form itself is resized by the host's
  `Artboard` handles (F3 — DesignSurface's own grip was removed).
- Children are inert in design mode because the capture layer sits above them
  (`z`), not because each control is disabled — `enabled: false` must still
  *look* disabled at design time.
- A capture layer stops pointers, not Tab. `DesignSurface` must also take its
  item content out of the focus order. `Widget.tabIndex()` exists but there is
  no subtree-wide `inert`/non-focusable modifier today, so that is a
  `DesignSurface` responsibility (a toolkit addition if needed), never app code.
- `sdk/gui/design-surface-geom.ts` — pure, bun-tested: `snap`, `hitHandle`,
  `applyResize(handle, rect, dx, dy, min, bounds)`, `marqueeHits`, `clampMove`,
  `nudge`, and the alignment set (`alignLeft/Right/Top/Bottom/Center*`,
  `sameWidth/Height`, `distributeH/V`).
- Keyboard nudging/delete is the *app's* keymap (`cx.bindKeys`) calling the
  geom helpers — the widget owns pointers only.

### `PropertyGrid` (`sdk/gui/widgets/property-grid.ts`) — lands in roadmap I8, on Burst

Two-column name/value grid over a typed spec.

```ts
interface PropMeta {
  key: string;
  label: string;
  description: string;    // the description pane
}
type PropSpec =
  | (PropMeta & { kind: "text" | "multiline" })
  | (PropMeta & { kind: "number"; min?: number; max?: number; step?: number })
  | (PropMeta & { kind: "boolean" })
  | (PropMeta & { kind: "enum"; options: { value: string; label: string }[] })
  | (PropMeta & { kind: "color"; allowTheme: boolean })      // ColorPicker popover (F3)
  | (PropMeta & { kind: "font" })                            // family/size/bold/italic/underline dialog (F3)
  | (PropMeta & { kind: "list" })                            // string[]; multiline popover (F3)
  | (PropMeta & { kind: "path"; pick: () => Promise<string | null> })
  | (PropMeta & { kind: "readonly" });
type PropValue = string | number | boolean | null;

new PropertyGrid()
  .bindSpecs(sig) .bindValues(sig /* Record<string, PropValue | MIXED> */)
  .groups(["Appearance", "Behavior", "Position"])   // optional SectionHeader bands
  .onEdit(fn /* { key, value, phase: "preview" | "commit" } */)
```

- Gesture contract copied from `js/apps/burst/panels.ts`
  (`beginEdit`/`preview`/`endEdit`/`commit`), collapsed into the `phase` field:
  dragging a number or a color previews; blur/Enter commits one undo step.
- Multi-selection shows the intersection of specs; differing values render as
  `MIXED` (blank) and an edit applies to all.
- Every spec also carries a `description`; Wrench shows one flat
  alphabetical list (`(Name)` first) and a description pane under a
  splitter, and keeps the same property selected when the object changes.
  (The Alphabetic/Categorized toggle was removed 2026-09-22 — Decisions log.)
- Editors are existing widgets (`Input`, `Checkbox`, `Select`) plus a new
  `ColorPicker` popover (swatch grid, Theme-token tab, hex field) shared with
  the Color Palette panel.
- Do not copy `panels.ts`'s header comment about `.hostEl()` — it is stale.

## IDE layout

```
┌ Toolbar (icons): Undo Redo │ Delete │ Toolbox Properties │ Run Stop… ┐
├──────────┬──────────────────────────────────────┬───────────────────────┤
│ Toolbox  │ [Form1 [Design]] [Form1 [Code]]      │ Object Select         │
│ (ListRow │ Design tab: DesignSurface in scrollY │ PropertyGrid          │
│  + Icon) │ Code tab: [Object ▾][Proc ▾] editor  │                       │
│          ├──────────────────────────────────────┤                       │
│          │ Output (System.print / errors)       │                       │
├──────────┴──────────────────────────────────────┴───────────────────────┤
│ StatusBar: Button1 — 40, 60 × 100 × 30                     ● Running    │
└─────────────────────────────────────────────────────────────────────────┘
```

- The diagram is the **default layout** of a `DockLayout({ persistKey:
  "wrench.dock" })`: panels `toolbox` (left, closable — VB6 behavior, reopen from View), `properties`
  (right; the Object `Select` is its header content), `output` (bottom, hidden
  until first Run). Center = `DocumentTabs`: `[Design]` (not closable) and
  `[Code]` (opened by double-clicking a control, F7, or View ▸ Code; closable;
  shows the dirty dot while its procedure has unsaved edits). Tab list lives in
  `store.ts`, not in the persisted dock layout. The View rows from
  `dock.viewMenuItems()` ride in the titlebar document menu (`extraMenuItems`),
  as Burst's do. Run/Stop swap a run-mode layout via DockLayout D1's named
  modes (`modes:` / `setMode()`; `bindLayout` was removed by #1026).
- **No menubar** (override, 2026-09-22 — Decisions log). The titlebar document
  menu is the IDE's only menu; every other command is a direct `ToolButton`
  with an SVG icon and a tooltip. F6's menus are the *user's form's*
  menus — and they are titlebar menus too, not menubars (F6 decisions).
- Toolbox: pointer + one `ListRow` per registry entry. Click arms the create
  tool (sticky with a double-click, VB-style); `Escape` returns to pointer.
- Code tab header: **Object** and **Procedure** `Select`s — the signature VB
  affordance. Choosing a pair jumps to the handler or inserts its stub.
- Double-click a control (or the form) in the designer → switch to Code at the
  default event's handler.
- Actions (one table drives toolbar, keymap, scripting): `run` (F5), `stop`
  (shift+F5), `view-code` (F7), `view-designer` (shift+F7) — both activate a `DocumentTabs` tab, `delete`,
  `select-all`, `copy`/`cut`/`paste`/`duplicate`, `bring-front`/`send-back`,
  `nudge-*`, `align-*`, `undo`/`redo`. Plain-key bindings already yield to
  text inputs per the `cx.bindKeys` contract.
- Every toolbar glyph is an SVG `px-` icon, one meaning per icon. New sprites
  (pointer tool, each control, run/stop if absent, align set) go in
  `img/icons/yore/` + `css/icons.css`, then `python3
  scripts/build-icon-manifest.py`.

## Code model

One Wren text per form (and, from F7, per code-only module). Rejected drafts,
kept for the record: (1) static methods on a user-visible class located by
regex; (2) per-handler bodies keyed by control id with a generated wrapper —
it cost the full-module view, made search/replace across procedures
impossible, and solved a fragility that a real tokenizer solves better.

`js/apps/wrench/code-model.ts` — pure, bun-tested:

- **`outline(source)`** — a small Wren tokenizer (strings with `%( )`
  interpolation, line/nested block comments, braces) returning classes and
  their members `{ name, kind: method|getter|setter|static|constructor, params,
  startLine, endLine, bodyRange }`. Tolerant of half-typed code: it never
  throws, and unbalanced input yields a best-effort outline. Not a regex.
- `handlersFor(outline, formName, controls)` → which `<Control>_<Event>`
  methods exist: the Procedure dropdown's bold entries **and** the runtime's
  dispatch table. The form's own events are the VB `Form` object, so they
  are `Form_Load` / `Form_Unload` — not `<form.name>_Load`. A stub named
  `Form1_Load` is `(General)` and never fires. Methods matching no live
  control/event are `(General)`.
- `ensureHandler(source, formName, control, event, params)` → new source +
  caret position; idempotent; re-creates the class shell if it was deleted.
  The shell always includes `construct new() { super() }` (Wren does not
  inherit constructors; see Runtime).
- `renameFormClass(source, old, new)` — the one rename that must follow,
  a guarded edit of the `class` line only.
- `sliceProcedure` / `spliceProcedure` — Procedure View: the editor is bound
  to one member's range and edits splice back into the full text.
- Add Procedure dialog inserts a method / getter / setter / static through the
  same `ensure…` path.
- Procedure separators in Full Module view are editor decorations computed
  from the outline (a `CodeEditor.separators(lines)` closed-value setter).

## Editor

The `CodeEditor` capabilities are shared infrastructure, landed on Scribe
before Wrench exists (roadmap Track I):

- **I1a — in progress ([PR #1001](https://github.com/codebutler/pc/pull/1001) is open).** The row is not done until that PR merges. I1b stays a follow-up of I1a.
  CodeMirror re-vendored with `@codemirror/search`, `/autocomplete`, `/lint`.
  Every `CodeEditor` gets bracket auto-close and a find/replace panel in OS
  chrome (`mod+f`; `.openSearch()`/`.findNext()`/`.findPrevious()` for menus).
  Line numbers are opt-in: `.lineNumbers()`.
- **I1b — completion + diagnostics**, closed-value setters:

  ```ts
  interface CompletionMember { name: string; kind: "property" | "method" | "event"; detail?: string }
  interface CompletionSymbol { name: string; kind: "object" | "class" | "function"; detail?: string;
                               members: CompletionMember[] }
  codeEditor.completions({ symbols: CompletionSymbol[] })
  codeEditor.diagnostics([{ line, message, severity }])   // 1-based lines; renderer converts + clamps
  ```

  The renderer completes `symbols` on a bare word and `members` after
  `<Name>.`. Data, not a callback: the public signature stays DOM-free and no
  Wren parsing moves into the renderer.
- **I2 — compile-without-run syntax check** (spike).
- **Wrench's part (F4/F5):** build the completion scope in `store.ts` from the
  control registry's `PropSpec[]` + methods (one source for PropertyGrid,
  prelude, and completion) plus `Me`, the Wren stdlib classes, and
  `MsgBox.show`/`InputBox.show`; set diagnostics from Run's compile/runtime errors;
  procedure separators via a `CodeEditor.separators(lines)` setter; bookmarks.
- Still deferred: signature help, local-variable completion.

## Runtime

`js/apps/wrench/runtime.ts` (orchestration), `run-view.ts` (the run window's
widgets), `run-bridge.ts` (pure coercion, list methods and error attribution)
and `prelude.ts` (pure Wren source generation, bun-tested as strings AND
executed on the real VM under `bun test`). *As landed in F4.*

1. **Run** snapshots the current model (unsaved edits included), then mounts a
   second window with `mountToolkitWindow({ app: "wrench", label:
   form.caption, contentWidth: form.width, contentHeight: form.height,
   noResize: !form.resizable, … })`. The body-sized mount (I10) is the whole
   sizing story: no frame arithmetic. Verified: the run window's body measures
   exactly `form.width × form.height`. `buildRunView` calls the same
   `controlType(type).build("run", props)` the designer uses, placed with
   `absolute()` in z-order; run-time `Visible` hides the host box.
2. **VM:** one worker-hosted `createVM({ thread: "worker", stdlib: true,
   library: prelude })` per run (W1), so a runaway loop never freezes the
   desktop and End terminates it. The prelude is **library** source (a new
   `createVM` option): it compiles with the stdlib bootstrap, so its frames
   are library frames and never take the blame for a user line
   (`js/wren/source-lines.ts`). It declares `WrenchHost_` over
   `Host.callJSON("wrench.get" | "wrench.set" | "wrench.call", …)`, a
   `Control` base, **one class per control type under its plain name**
   (`Button`, `TextBox`, …) whose getters/setters come from that type's
   `PropSpec[]` (the Font row as its five stored props), `Form`, `MsgBox` and
   `InputBox` (static `show`: Wren has no free functions, so `MsgBox("hi")`
   does not compile), `var Me = null`, and one variable per control:

   ```wren
   var Button1 = Button.new_("c_9f2", "Button1")
   var Text1   = TextBox.new_("c_a01", "Text1")
   ```

   The same specs feed `completionSymbols` (the editor's `Text1.` list). List
   controls add `addItem/removeItem/clear/listCount`; `Me.close()`,
   `Me.caption=`, `Me.width=`/`height=` (the run window follows). Setters
   coerce per spec kind and a bad value is a Wren runtime error at the user's
   line. `MsgBox.show`/`InputBox.show` and the stdlib's `Dialog.*`, reached
   from a run, are **sheets on the run window**; `Time.sleep` rides
   `getProc("wrench")` timers.
3. **Compile:** interpret the form's text exactly as stored. A compile error
   ends the run before any window exists; the FIRST error is reported and
   marked (Wren's cascade after it is noise), and the caret lands on it.
   **Constructors are not inherited in Wren**, so `Form1.new()` fails when the
   class declares none. Instead of writing constructor boilerplate into every
   form, the runtime's boot source declares a one-line subclass AFTER the
   user's text: `class Form1__Run_ is Form1 { construct new() {} }` (with
   `super()` when the user wrote `construct new()`), then
   `Me = Form1__Run_.new()`. The stored text stays exactly what the user
   wrote, with real line numbers.
   **Dispatch — the one narrow seam:** `fire(object, event)`. No
   `<Object>_<Event>` in `handlersFor` → the VM is never touched. Otherwise
   one interpret of `Me.Button1_Click()` joins a promise chain: a handler
   parked in `MsgBox.show` or `Time.sleep` is never re-entered and later
   events wait their turn (verified: three quick clicks on a sleeping handler
   print start/end pairs in order). Its own `(script)` frame never takes the
   blame for an error. F4 events carry no arguments.
4. **Lifecycle events:** `Form_Load` after mount, `Form_Unload` when the run
   window closes while the VM is idle (bounded to 2 s; a busy VM ends at once
   — waiting on a parked handler could be forever). `Me.close()` queues
   Unload behind the running handler. The names are the `Form` object, never
   `Form1_Load`.
5. **Timers** (every `Time.sleep`) go through `getProc("wrench")` and the run
   registers a teardown there, so `killApp` / `maybeQuit` sweep a run even if
   End never runs.
6. **Errors:** an Output line with the real source line (click → the editor
   there) and a gutter mark, then the **End / Continue / Show Code** sheet on
   the run window. Continue keeps running; Show Code ends the run (the code is
   read-only while it runs) and puts the caret on the line.
7. **End** = dispose the VM (rejections from the interrupted interpret are the
   run ending, never an unhandled error) + timers + widgets + window.
   Restart = End, then Start. Closing the designer window ends its run; only
   one run per designer window (a second Start raises it).
8. Design-window state is untouched by a run, and read-only during it: the
   store refuses every edit, the designer and Toolbox are inert, the code
   editor is read-only, and a notice says so.

## App lifecycle

Copy `js/apps/text/index.ts`'s spine exactly (`.claude/rules/gui-apps.md` §
"Porting a file-backed document editor"; `.claude/rules/document-windows.md`):

- `index.ts`: DOM-free; constructs the model and passes it into the view;
  `wrenchDocumentCfg` (`type: "wrench"`, `appLabel: "Wrench"`, `fileIcon`,
  `draftBody` = a blank `Form1`, `extraMenuItems`: Run, Make App);
  `create()` → `{ show, hide, isVisible, openFile, onQuit }`; cold launch
  `restoreDrafts` then `createDraft` only if zero restored;
  `mountToolkitInstanceWindow({ app: "wrench", instanceKey: inode, document,
  isolated: true, width: 960, height: 620, minWidth: 640, minHeight: 420 })`;
  the mutable-holder `viewOpts(() => entryRef)` pattern; typed window-instance
  registry, no frame expandos.
- `markDocumentEdited` on the first local mutation (designer change, property
  edit, or a `CodeEditor` user event). Debounced save serializes through
  `serializeForm`.
- `win._history` from `js/undo-history.ts` snapshots over the *model* (one
  step per `DesignSurface` gesture / `PropertyGrid` commit); the code editor
  keeps CodeMirror's own undo, and focus decides which one `undo` drives.
  `win._revert.apply` reloads through `parseForm`, then re-baselines history.
- `followById` for rename/move; `onGone` hides the window and stops any run.
- Manifest: `label: "Wrench"`, `kind: "app"`, `category: "studio"`, `icon`,
  `fileIcon`, `opens: ["wrench"]`, `openExts: ["wrench"]`, `creates: [{ label:
  "Wrench Project", type: "wrench", defaultName: "Untitled.wrench", … }]`, `help`, lazy
  `module`. Register in `js/app-registry.ts` `APPS`.
- `store.ts` holds everything reviewable without a widget: model signals,
  selection (a computed filtered against live ids — derive, don't prune),
  clipboard payloads, save/load, run state. `view.ts` is widgets + wiring only.

## File layout

```
sdk/gui/widgets/design-surface.ts      sdk/gui/design-surface-geom.ts (+ .test.ts)
sdk/gui/widgets/property-grid.ts       (+ exports in sdk/gui/toolkit.ts)
js/apps/wrench/
  manifest.ts  index.ts  view.ts  store.ts  help.md
  form-model.ts (+ .test.ts)   code-model.ts (+ .test.ts)
  prelude.ts (+ .test.ts)      runtime.ts     run-view.ts
  controls/registry.ts  controls/<type>.ts …
img/icons/yore/*.svg   css/icons.css
blog/2026-MM-DD-<slug>.md   (one per session, same PR as that session's code)
```

Leaf modules under test import nothing that touches `indexedDB`/DOM at load.

## Phases — each independently shippable, one PR each

> The toolkit pieces named in these phases (`PropertyGrid`, `ColorPicker`,
> `CodeEditor` completion/diagnostics, `Console`, `DocumentTabs`, `DockLayout`,
> body-sized windows, the dictionary builder) land **earlier**, in roadmap
> Track I, on existing apps — `DesignSurface` included (I14, on Slide).

**F1 — Designer skeleton** (after DockLayout D0)**.** IDE shell on `DockLayout` with an icon toolbar and no menubar (**overridden 2026-09-22** — the plan first said a `MenuButton` menubar; see Decisions log); `DesignSurface` + geom tests; Wrench manifest,
registration, icons, document spine, `form-model`; Toolbox with Label and
CommandButton; place / select / move / resize / delete; form resize; save,
reopen, drafts, rename-follow. Properties pane is a read-only name + geometry
readout in the status bar. *Ships: a designer that round-trips files.*

**F2 — Properties.** `PropertyGrid` widget (alphabetical list,
description pane, sticky property, type-to-edit from the designer); Object selector; per-control and
form specs; multi-select editing; name validation; model-level undo/redo;
`_revert`. *Ships: forms that look the way you set them.*

**F3 — Control set + Format.** `ColorPicker` popover (Palette + Theme tabs + hex — closes the `<input type="color">` gap), `font`/`list`/`path` editors, Color Palette panel, Options dialog, Format menu (align, same size, size to grid, spacing, center in form, lock controls), sticky tool. The ten F3 controls, each: registry module, icon,
design + run build, prop specs. Copy/cut/paste/duplicate, z-order, keyboard
nudge, align/size/distribute toolbar, right-click menu (`openContextMenu`).

**F4 — Code + Run.** Code tab with Object/Procedure dropdowns, Full Module
(default) and Procedure views, Add Procedure; `code-model` (outline tokenizer);
double-click-to-handler; `prelude` + `runtime` + `run-view`; Run/End/Restart.
Run uses the W1 worker backend (one worker per VM) and stays gated until W1
has landed; there is no main-thread Run. Also: design-time lockout; Output
pane; `Form_Load`/`Form_Unload`; runtime error dialog (End / Continue / Show
Code). *Ships: the Outcome above.*

**F5 — Object model depth + editor.** *(M1 replaces several of its APIs:
CommonDialog and Timer become code calls, `MsgBox`/`InputBox` fold into
`Dialog`, `Keys`/`Modifiers`/`Mouse` give way to one event object; M3 removes
the Object Browser.)* Wrench's completion scope and
diagnostics wiring (the `CodeEditor` capabilities themselves land in roadmap
I1a/I1b on Scribe; the syntax check in I2), bookmarks, Insert File; Timer, CommonDialog; key/mouse/focus events; `default`/
`cancel` buttons, `&` access keys; list methods, `setFocus`, `move`, `zOrder`;
tab-order overlay; `MsgBox.show` with buttons/icons/results (plain Wren values), `InputBox.show`,
`Program` (landed under that name: `App` is the stdlib's), `Screen`, and the
plain-named `Keys`/`Modifiers`/`Mouse`/`Color`/`Align` classes (see F5
decisions); **Immediate window** (print sink + REPL into
the run VM), **Watches**, **Object Browser** (hoists Scribe's dictionary
builder to `js/scripting/`); samples gallery.

**F6 — Menus.** `menus[]` on the form (a flat list with `parent` ids, like
controls); a Menu Editor panel (`Tree` + `PropertyGrid`); the form's menu is
its **titlebar menu** — pc has no menubars (Eric, 2026-09-23) — drawn by the
designer's `WindowFramePreview` as the title chevron and opened there, and
by the run window's own titlebar; `Name_Click(event)` / a shared Handler /
an `onClick` closure, each given an `Event` whose `sender` is the item;
`popup(menu or list, x, y)`; shortcuts. See F6 decisions.

**F7 — Projects.** `forms[]` + `modules[]` in the one document; Project
Explorer panel; Add/Remove Form and Module; startup object (form or
`Main.run()`); Project Properties; `Show([modal])`/`Hide`/`Close` across
forms; Form Layout panel; one `DocumentTabs` tab pair per form + one per
module. Format migration `version: 2 → 3` (frame chrome already took version 2).
*Superseded 2026-09-23: no format migration (M1.0); the loader reads only the
current format.*

**F8 — Containers + graphics.** Real parenting in the model and in
`DesignSurface` (nested surfaces; draw-into, drag-into/out-of; children follow
move/visible/enabled; OptionButtons group per container); PictureBox (container
+ closed drawing scene + `Paint`); Shape; Line; VFS-backed FileList/DirList.
The vertical `Slider` orientation it needs landed with VSlider (I13).
**Layout containers (added 2026-09-22):** `Row` and `Column` controls — working
names, not VB6's, rename freely — whose children *flow* instead of sitting at
x/y. Container props: spacing, padding, main/cross alignment. Per-child size
policy: fixed / fill / grow (weight). Designer: dragging into a box shows an
insertion line and inserts at that index; dragging within reorders; a flowed
child's X/Y are disabled and its W/H apply only under `fixed`. Nesting: boxes in
boxes and in GroupBox/PictureBox (needs this phase's real parenting). Run time
maps onto the toolkit's existing row/column `Box` layout — no new layout
engine. `DesignSurface` gains a generic *flow mode* for editing inside a box
(own commit, Slide unaffected). **Anchors** for absolutely placed children
(pin to any of the form's four edges) so resizable forms behave without boxes.
A `Grid` container can follow on the same pattern later.

**F9 — removed** (2026-09-22; see the Decisions log).

**F10 — Make App.** **Generalize droplets** (decided 2026-09-19): extend
`js/scripting/droplets.ts` so a droplet is a Wren script *or* a Wrench
project — one registration path (`registerDynamicApp`), one lifecycle
mapping, one Start-menu/Filer story. A made app launches straight into run
mode with no IDE. Wrench's runtime (`prelude`, `run-view`, control registry)
moves to a shared `js/wrench-runtime/` so the droplet host can import it
without a cross-app import. The samples are **not** pre-installed as apps
(2026-09-23, Eric): Make App is for the user's own projects; the samples stay
in Wrench's New From Template gallery.

**F11 — Shared handlers, groups and controls made in code** (replaces VB6
control arrays — see the F11 decisions). Any controls, of any types, share a
handler picked in the Properties window's Events rows; it gets one `Event`
(`e.sender` …). A `Group` property makes `this.group("digits")` a List.
`Button.new()` / `this.add(b)` / `b.remove()` and `b.onClick {|e| … }` make
and wire controls at run time.

**F12 — Libraries and extensions** (rewritten 2026-09-23). The VB6 dialogs
go; each gets a direct modern shape.
- **Projects import other projects as libraries.** There are no
  `projects[]` groups. A library is an ordinary `.wrench` project, and its
  modules and UserControls (F15) are imported with Wren's own
  `import "<path>.wrench" for Contacts, AddressCard` (VFS path, relative to
  the importing project allowed). The import lines in the code *are* the
  references: they drive the compile, completion, Help links and the Toolbox.
  **Dependency:** F7 recorded that the VM shim compiles everything into one
  module, `main`, with no module loader. F12 needs Wren's `loadModuleFn`
  implemented in pc's bridge (`vendor/wren/wren_host.c`, which is pc source)
  to resolve a `.wrench` path. It also needs any C-API gap fixed
  fork-first in `codebutler/wren`, per `.claude/rules/wren.md`. Line
  attribution per imported file follows `locateLine`'s per-file map.
- **No References dialog.** The per-app scripting classes (`Text`, `Mail`, …)
  stay in scope everywhere, as today, and libraries are `import` lines.
- **No Components dialog.** Toolbox packs are discovered automatically:
  UserControls in `/Home/Library/Wrench/Controls/` and those exported by any
  imported library appear in the Toolbox under their pack's name.
- **No Add-In Manager.** The IDE publishes its `wrench.*` scripting verbs
  (open project, add control, set property, insert code, run) on the
  system's existing scripting mechanism (`App.tell` verbs). An "add-in" is
  any droplet, Scribe script or folder action that calls them, installed and
  started the way those already are.

**F13 — Print.** Toolkit "print a widget subtree" capability on
`sdk/platform/print.ts` (roadmap I15, proven on an existing app first);
File ▸ Print / Print Setup; `PrintForm`; `Printer` object. **Follow-up
(M1.13):** `Printer` takes a `PrintDocument` value built in Wren
(`Printer.print(doc)`) instead of the `print`/`newPage`/`endDoc`/`killDoc`
stream; `printForm()` stays.

**F14 — removed** (2026-09-22; see the Decisions log).

**F15 — UserControls** (kept; rewritten 2026-09-23). A UserControl
designer on `DesignSurface` exposes properties, events and methods. Packs
live in `/Home/Library/Wrench/Controls/` and are discovered automatically
(no Components dialog, F12). New: **Make Component from selection.** You
select controls in the designer and choose "Make Component…". The controls
move into a new UserControl, along with the handler code that refers only to
them, which becomes the component's class. You pick which of their
properties the component exposes. The selection is replaced by one instance
of the component, as one undo step. A UserControl is always visual (no
invisible controls). **Slice plan and decisions (2026-09-30):**
[2026-09-30-wrench-f15.md](./2026-09-30-wrench-f15.md) — a UserControl is
a form whose surface is embedded instead of windowed; the command becomes
Make UserControl; the component tray moves to F16.

**F16 — Data binding and document view** (rewritten 2026-09-23; code and
bindings, no Data control).
- **Reactive data binding** replaces VB6's Data control, its record cursor
  (MoveFirst/Next/…, AddNew/Update/Delete, `Reposition`/`Validate`) and
  `DataSource`/`DataField`. A `Table` value opens a VFS table source (CSV, a
  Sheet document, a JSON array, net-web kv) or wraps Wren data (a List of
  Maps). It exposes its rows, reports changes, and has `save()`. Controls
  bind to it in code: `names.bindItems(people, "name")` keeps a list's items
  and selection in step with the rows, and
  `emailText.bind("text", names, "selected.email")` is a two-way field
  binding that follows the list's selection (master/detail with no cursor).
  Validation is a `validate` block on the binding. Bindings are Wren values,
  created and disposed with the form.
- **Document view** control (replaces the OLE container): a visible
  control that shows any VFS document through the Quick Look preview
  renderers (`path` property). Double-clicking it opens the document in its
  app. OLE *Automation* already exists as `App.tell` verbs.

**F17 — Drag and drop (trimmed 2026-09-23; modern shape, not VB6's).** Only what
the system already has an API for, in today's shape rather than VB6's:
`Draggable` and `AllowDrop` properties (AllowDrop on the form too). Every
handler receives one `DragEvent` — `sender`, `data`, `x`/`y`, `state`,
`accept()`/`preventDefault()`, `paths` — the event-object shape the M-phase
runtime modernization gives every event. A drag carries **data**: the
dragged control, unless `DragStart(e)` sets `e.data`. The target (innermost
AllowDrop control under the pointer, else the form) gets `DragOver(e)` with
`e.state` enter/over/leave and takes the drop with `e.accept()`; then
`Drop(e)`; `DragEnd(e)` tells the source `dropped`/`target`. Filer's files
arrive through the same `Drop(e)` as `e.paths`. Events fire for user
actions only. Built on the kernel's pointer events (see the Decisions log
for why not its captured `drag`) and its `file-drop` event, which now
carries the drop point. **Not built** (VB6 shapes a modern API does
better): `DragMode`, `DragIcon`, the `Drag` method,
`DragDrop(Source, X, Y)`. **Dropped** (no system API): Flat/3D
`Appearance`, `RightToLeft`, `HelpFile`/`HelpContextID`/What's This,
ScaleMode/twips, `Link*` DDE.

**F18 — Debugger.** Needs Track W2. Debug menu, gutter breakpoints, stepping,
Locals, Call Stack, Quick Watch, data tips; Break (Ctrl+Break) and the runtime
error dialog's **Debug** button become real.

**F19 — Collaboration.** YoreLink session over the project model (Y.Doc) with
`y-codemirror` for code; peers read-only until a verified host is present;
same `ShareStatus` spine as Text.

**Still deferred (small, unscheduled):** editable ComboBox style, Quick Info /
Parameter Info. (Go to Definition and hover docs move into M3.)

## Edit and Continue (added 2026-09-22)

VB6-style hot code editing, possible because the Wren VM is our fork
(`codebutler/wren`).

- **Fork API (generic, embedder-agnostic):** replace a live class's method
  bodies with those of a freshly compiled class. Wrench recompiles the edited
  form class into the *same* module under a temporary name (so it sees the same
  control/module variables), then transplants its method closures into the live
  class. Instance fields and runtime state are untouched.
- **Mode 1: edit while running.** Change a handler; the next event runs the new
  body. Needs only the swap API + the dispatcher. Lands right after F4.
- **Mode 2: edit in break mode.** Paused at a breakpoint (W2's debug hook),
  edit, Continue; the frame on the stack finishes its old body, later calls use
  the new one. Lands with F18.
- **Restart-required edits:** adding/removing instance fields, renaming the
  form class, or changing a method's arity show "This edit requires a restart"
  with End + Run (VB6's "requires the project to reset"). A compile error swaps
  nothing: the line is marked and the program keeps running the old code.

## Modernization (M-phases, decided 2026-09-23)

**Governing principle:** copy VB6 only where its design is still the best one.
Where a clearly better modern shape exists, build that instead. This section
supersedes any conflicting text above (Locked decisions, Runtime, the F-phase
paragraphs, and the F3–F18 decisions below). The parity checklist marks every
affected row as kept, replaced or dropped.

**Rule: no invisible form controls.** Non-visual services are code APIs. A
control is something the user sees on the running form; a timer, a file
dialog or a data source is a Wren call. Timer and CommonDialog leave the
Toolbox (M1.5, M1.6), and the component machinery goes with them (M1.6). No
planned phase may add a new invisible control, and F16's data binding is code,
not a Data control.

**Order:** M1 → M2 → M3, starting after F6, F11 and F17 land (they are already
building their new APIs in the target shape: an event object with its sender,
`this`, `text`, user-input-only events). The roadmap has the file list per
phase for scheduling.

**No backwards compatibility (Eric, 2026-09-23).** Wrench is a new product
with no installed base to protect. The M-phases do not auto-migrate saved projects, do not rewrite user
code, and add no compatibility shims or deprecated aliases. An old API is
deleted in the phase that replaces it. The committed samples, `help.md`, the
Help ▸ Wren reference pages and the tests are rewritten to the new API in the
same PR. M1.0 deletes the project-format migration code that already exists.

### M1 — runtime language API

Files: see the roadmap. Mostly `prelude.ts`, `object-model.ts`, `runtime.ts`,
`run-bridge.ts`, `controls/*.ts`, the stdlib's `dialog.wren` and `time.wren`,
`code-model.ts` (the handler diagnostic), and `form-model.ts`/`project-model.ts`
(M1.0, and each stored shape M1 changes).

**M1.0 — One project format; delete the upgrade paths.**
- *Now:* the loader upgrades four generations of files. `parseProject`
  (`project-model.ts:319-348`) turns a version 1/2 single-form body into a
  project and runs `adoptIntoFrames` over version 3 forms (the F8 GroupBox
  adoption, `form-model.ts:371` onward). `parseForm` (`form-model.ts:969-1038`)
  upgrades version 1 in place (the missing `resizable` → a BorderStyle, and so
  on). `serializeFormV2` (`form-model.ts:901-905`) exists only so tests can
  write old files. `FORM_VERSION` (`form-model.ts:25-28`, still 2) and
  `PROJECT_VERSION` (`project-model.ts:37`, 4) carry that history. Seven
  samples (Hello, Tip Calculator, Stopwatch, Reaction Test, Countdown, Print
  Demo and Address Book) are deliberately kept at versions 2 and 3 as
  "an old file still opens" fixtures (F7/F8 decisions).
- *New:* the loader accepts exactly the current shape. The version 1/2
  single-form path, `adoptIntoFrames`, the version 1 upgrades,
  `serializeFormV2`, `FORM_VERSION` (a single-form body is no longer a
  format) and every migration test in `form-model.test.ts` /
  `project-model.test.ts` are deleted. The old samples are re-saved in the
  current format (Tip Calculator is deleted instead: Bill Splitter replaces
  it). Optional fields that exist only so older files load
  (`form.locked`, Outline's `locked`/`hidden`, a missing `startPosition` or
  `anchor`) get their plain defaults from the current shape. They are no
  longer described as compatibility.
- *`version`: keep it, only to reject.* The body keeps one integer,
  `version`. The parser compares it to the current constant and, on any
  mismatch, fails with "This project was made by a different version of
  Wrench and can't be opened." It never branches on it and never upgrades.
  It is worth keeping for that one message: without it, a draft saved before
  a shape change fails deep inside field validation with an error about some
  property, which reads like corruption. A phase that changes the stored
  shape changes the constant, and that is the only bookkeeping.

**M1.1 — Closures beside handler stubs; unknown handlers diagnosed.**
- *Now:* a handler is found only by name: `handlersFor`
  (`code-model.ts:510-527`) matches `<Control>_<Event>` methods on the form's
  class. A method whose control does not exist silently becomes a (General)
  procedure (`generalMembers`, `:529`) and never fires. A typo'd or renamed
  handler just stops working.
- *New:* designer-generated stubs stay exactly as they are: double-clicking
  a control still writes `Button1_Click()`. F11 adds closure wiring and shared
  handlers that receive the sender. M1 makes closure wiring uniform: every
  event has an `on<Event>` method taking a block, and the block gets the
  event object (M1.7):

  ```wren
  Form_Load() {
    for (b in [Digit1, Digit2, Digit3]) {
      b.onClick { |e| Display.text = Display.text + e.sender.text }
    }
  }
  ```

  Both routes can coexist on one control (the stub runs first). The block is
  held VM-side in a Map keyed by control and event, and the host fires it by
  key, following F11's precedent: the host never holds a `Fn`.
- *Diagnostic:* the live check warns (warning, not error: it might be a
  deliberate helper) on a method named `<X>_<Event>` where `<Event>` is an
  event name some control type has and `X` is neither a control on this form
  nor `Form`. The message is "No control named X on Form1; this method never
  runs". It also catches `Form1_Load`, the F4-documented trap, with "the
  form's events are Form_Load".

**M1.2 — Events fire for user input only.**
- *Now:* setting a property from code raises its event inside the
  assignment (F5 decision): `firesOnSet` (`controls/types.ts:68-74`, `:120`),
  per type in `textbox.ts:56`, `checkbox.ts:36`, `radio.ts:43`,
  `listbox.ts:40`, `combobox.ts:35`, `hslider.ts:57`, `vslider.ts:29`,
  `label.ts:43` and `filelists.ts:86,197`. The host answers `wrench.set` with
  a handler name (`runtime.ts:752-755`), and the prelude raises it in place
  (`prelude.ts:257-265`, `raiseIn_`). Filling a form from code fires every
  Change handler, which is VB6's most common source of re-entrancy bugs.
- *New:* `Change`, `Click` and the rest fire only when the user caused them.
  `Text1.text = "x"` sets the text and nothing runs. Code that wants the
  handler's effect calls it: `Text1_Change()`. `firesOnSet`, `SetEvent`,
  the `raise` answer from `wrench.set`, and its prelude branch are all
  deleted. `WrenchHost_.set` becomes a plain host call.

**M1.3 — Modal forms return a result.**
- *Now:* `show(true)` runs the modal loop in the calling handler
  (`prelude.ts:354-360`, `loop_` at `:281-294`; `FORM_METHODS`,
  `object-model.ts:128-133`) and returns nothing. Address Book passes its
  answer back through the Card form's `_ok` field and a `contact` getter read
  after `show(true)`, which amounts to a global.
- *New:* `show()` is always modeless. `showDialog()` is modal and returns
  the value the dialog passes to `close(result)`, or null when the user
  closes the window with × or Escape. `hide()` no longer ends a dialog.

  ```wren
  // Book
  AddButton_Click() {
    var contact = Forms.Card.showDialog({"name": "", "phone": "", "email": ""})
    if (contact == null) return
    Contacts.add(contact)
  }
  // Card
  Form_Load(contact) { NameText.text = contact["name"] … }
  OkButton_Click() { close({"name": NameText.text.trim(), …}) }
  CancelButton_Click() { close() }
  ```

  `close(result)` unloads the dialog, as `close()` does today. Each
  `showDialog(arg)` therefore loads it fresh and passes `arg` to
  `Form_Load(arg)`: a dialog receives its input by value and returns its
  output by value. A `Form_Load()` with no parameter still works, since
  handlers match by name at any arity.

**M1.4 — One dialog API: the stdlib's `Dialog`.**
- *Now:* two APIs. Wrench's `MsgBox`/`InputBox` (`prelude.ts:170-200`;
  `object-model.ts:267,316`; hosts at `runtime.ts:997-1030`) use string
  constants for buttons, icons and results. The stdlib `Dialog`
  (`js/wren/stdlib/dialog.wren:9-36`; hosts in `js/wren/stdlib.ts:287-297`,
  overridden by Wrench as run-window sheets at `runtime.ts:1094-1105`) has
  only `alert`/`confirm`/`prompt`.
- *New:* only `Dialog`, extended (additively) in the shared stdlib. Wren has
  no named arguments, so options go in a Map:

  ```wren
  Dialog.alert("Saved.")                                     // unchanged
  if (Dialog.confirm("Delete %(name)?")) …                   // unchanged
  var name = Dialog.prompt("Your name?", {"title": "Hello", "default": "Ann"})  // null on Cancel
  // prompt(message, x) branches on `x is Map` (Wren overloads by arity only),
  // so the old prompt(message, defaultString) keeps working for Scribe
  var answer = Dialog.show("Save changes to Notes?", {
    "title": "Notes",
    "buttons": ["Save", "Don't Save", "Cancel"],   // first = default (Enter)
    "icon": "warning"                              // info | warning | error | question
  })
  if (answer == "Save") save()                     // the label; null on Escape/×
  ```

  The result is the button's label (no constants to import). The existing
  arities keep working, so Scribe, droplets and Slide are unaffected.
  Everything Scribe can call gains the new forms.
- *Shared-code note:* `dialog.wren` is consumed by Scribe, droplets, Slide
  and Help's executed Wren examples (`js/apps/help/wren-examples.test.ts`).
  Those examples must stay green, and the Help reference for `Dialog` gains
  the new members.

**M1.5 — No CommonDialog control; `Dialog` returns values.**
- *Now:* an invisible component (`controls/common-dialog.ts`, 99 lines) with
  `showOpen`/`showSave`/`showColor`/`showFont` that write their result into
  the control's properties (`runtime.ts:823-830`, `891-956`).
- *New:* stdlib calls that return the value:

  ```wren
  var path = Dialog.openFile({"filter": "image", "folder": "/Home/Pictures"})  // or Dialog.openFile()
  var dest = Dialog.saveFile({"name": "Untitled.txt"})
  var color = Dialog.pickColor("#336699")   // "#rrggbb" or null
  var font = Dialog.pickFont(Label1.font)   // a Font (M1.15) or null
  ```

  The file dialogs are the desktop's `pickPath`, the colour dialog is
  `ColorPickerPanel` in a sheet, and the font dialog is F5's font sheet.
  These are shared stdlib additions, so Scribe gets them too. Inside a Wrench
  run they are sheets on the dispatching form's window (M1.8).

**M1.6 — `Timer.every` / `Timer.after`; the Timer control is removed.**
- *Now:* an invisible component (`controls/timer.ts`) drawn as a 32×32
  design tile. The runtime owns its clock (`scheduleTimer`,
  `runtime.ts:957-973`; re-armed at `:751` and `:1411`), and the tick raises
  `Timer1_Timer`.
- *New:* `Timer` is a library class (it was the control's prelude class
  name, so the name is already reserved):

  ```wren
  _tick = Timer.every(1000) { Clock.refresh() }   // a TimerHandle
  Timer.after(500) { Status.text = "" }
  _tick.interval = 250     // re-arms from now
  _tick.enabled = false    // pauses; true resumes
  _tick.cancel()           // gone for good
  ```

  `every(ms)` requires `ms > 0`. The block lives VM-side (a Map from handle id
  to `Fn`), and the host schedules on the app's process record exactly as
  `scheduleTimer` does now. End, the run window's ×, and `killApp` still
  sweep every timer, and ticks still coalesce while one is queued. A timer
  belongs to the form whose event created it (the host knows the dispatching
  form, M1.8) and is cancelled when that form unloads. One created outside
  any event (`Main.run()`) lives until End.
- *Removed with it:* the component machinery, which has no other user once
  CommonDialog is gone: `controls/component.ts` (`COMPONENT_PROPS`,
  `COMPONENT_SIZE`, `componentInstance`, the tile), `ControlType.visual`
  (`controls/types.ts:128-130`) and every check on it (`object-model.ts:106,620`,
  `run-view.ts:228`, `runtime.ts:1332,1361`, `props.ts:210`, `store.ts:465`),
  plus the fixed-size tile rendering in the designer and in Print's Form Image.
  Every remaining control type is visual. Stopwatch, Countdown, Reaction Test
  and Analog Clock are rewritten on `Timer.every`.

**M1.7 — One event object for key and mouse events.**
- *Now:* VB6's positional arguments (`controls/types.ts:256-304`;
  `FORM_EVENTS`, `object-model.ts:~156-200`): `KeyDown(keyCode, shift)`,
  `KeyPress(key)`, `MouseDown(button, shift, x, y)`, with `shift`/`button` as
  bitmasks (`run-bridge.ts:150-190`) and the `Keys`/`Modifiers`/`Mouse`
  constant classes (`object-model.ts:503-530`, `prelude.ts:414`). A handler
  cannot cancel a key (F5 log: "a gap until someone needs it").
- *New:* every event handler and `on<Event>` block may take one argument, an
  event object:

  ```wren
  Text1_KeyDown(e) {
    if (e.key == "Enter" && !e.shift) {
      e.preventDefault()          // no newline
      send()
    }
  }
  Light_MouseDown(e) { react("%(e.button) click at %(e.x), %(e.y)") }
  ```

  Key events have `key` (the DOM `KeyboardEvent.key` string: `"a"`, `"A"`,
  `"Enter"`, `"ArrowUp"`, and `" "` for Space), `ctrl`, `shift`, `alt`,
  `meta` and `repeat`. Mouse events have `button` (`"left"`, `"right"` or
  `"middle"`), `buttons` (a List of the ones held, for MouseMove), `x`, `y`
  and the four modifiers. Every event has `sender` (from F11) and
  `preventDefault()`. `KeyPress` merges into `KeyDown` (`e.key` is the
  character for a printing key), and `KeyUp` stays.
- *How `preventDefault()` can work with a worker VM:* the handler runs after
  the DOM event has returned, so the browser default cannot be cancelled
  afterwards. The runtime therefore **holds** a key on any control that has
  a KeyDown handler or `onKeyDown` block: it consumes the keystroke
  (`{ type: "consume" }`), dispatches the event, and when the handler
  returns without `preventDefault()` it **re-applies the default itself**
  through the control's semantic commands (TextBox inserts the character or
  runs the editing key, Button activates, and so on). Keys on controls with
  no handler are never held, so plain typing pays nothing. Keys that arrive
  while one is held queue behind it in order. Mouse defaults (focus on
  press) are applied immediately; `preventDefault()` on a mouse event only
  stops the control's own click. If re-application turns out not to cover
  some key on some control (IME composition, for one), that key is never
  held, and the Help page lists it as a gap.
- *Removed:* `Keys`, `Modifiers` and `Mouse`. Nothing else uses them once
  the event object exists. `Color` and `Align` stay: they name values
  rather than decode bitmasks.

**M1.8 — `this`, not `Me`.**
- *Now:* `var Me = null` (`prelude.ts:403`) is set around every dispatch
  (`raiseIn_`, `:272-280`). It is also how `MsgBox`/`InputBox` pick the run
  window to sheet onto (`:180`, `:194`) and how `show(true)` picks its owner
  (`:358`). Inside a form's methods `Me` and `this` are the same object.
- *New:* form code uses `this` (or bare getters: `width`, not `Me.width`).
  Module code receives the form explicitly: `Contacts.fill(form)` or
  `Main.run()` → `Forms.Main.show()`. The **host** tracks the dispatching
  form (it already has the form id at `dispatch_`, at each modal-loop event,
  in `Form_Load` inside `show`, and in each closure or timer fire). It uses
  that form for dialog sheets, `showDialog` ownership and timer ownership, so
  nothing Wren-side needs `Me`.

**M1.9 — `text` everywhere; no `caption`.**
- *Now:* Button, Label, CheckBox, RadioButton and GroupBox have `caption`
  (`captionSpec`, `controls/types.ts:308-315`; uses at `button.ts:27`,
  `label.ts:26`, `checkbox.ts:25`, `radio.ts:29`, `groupbox.ts:29`). The
  form does too (`props.ts:52-57`, `object-model.ts:113`). TextBox and
  ComboBox have `text`.
- *New:* one property, `text`, on every control that shows text, and on the
  form (its title). The Properties row is labelled `Text`, and type-to-edit
  lands on it.

**M1.10 — Lists are sequences; nothing selected is `null`.**
- *Now:* `addItem`/`removeItem`/`clear`/`item`/`listCount`
  (`LIST_METHODS`, `controls/types.ts:344-357`; `listCall`,
  `run-bridge.ts:50-100`; `runtime.ts:834-848`), a newline-joined `list`,
  and `listIndex` with −1 for none (`LIST_SPECS`, `:381-395`). FileList has
  its own `listCount`/`item`.
- *New:* `items` is a live sequence proxy (`WrenchItems_`, a `Sequence`
  subclass). It supports `add`, `insert(i, x)`, `removeAt`, `clear`, `count`,
  `[i]`, `[i]=`, `indexOf`, `for`, and every `Sequence` method (`map`,
  `where`, `join`, `toList`). A core Wren `List` cannot be observed, which is
  why this is a proxy. Each mutation is one host call, and the control
  re-renders. `items = [...]` accepts any sequence. `selectedIndex` and
  `selected` (the item) are `null` when nothing is selected, and setting
  either to `null` clears the selection.

  ```wren
  Names.items = Contacts.all.map { |c| c["name"] }
  var i = Names.selectedIndex
  if (i == null) return
  ```

  Items stay strings (the rendered label). Keeping data per row is F16's
  binding.

**M1.11 — `refresh()`, `zOrder()` and `move()`.**
- *Now:* `VISUAL_METHODS` (`controls/types.ts:359-379`, handled at
  `runtime.ts:799-822`) gives every control `refresh()`, a no-op (it already
  repaints) except on PictureBox, where it runs Paint. It also gives every
  control `zOrder(0|1)` and `move(l, t[, w, h])`.
- *New:* `refresh()` leaves `VISUAL_METHODS` and stays on **PictureBox
  only**, where it means "run Paint now". `zOrder` becomes `bringToFront()`
  / `sendToBack()`. **`move()` stays.** It is the one call that sets the
  rect in a single step: one relayout, and one new resting place for anchors
  (F8). Four property sets do four of each, with intermediate anchor
  recomputes. WinForms' `SetBounds` keeps the same idea.

**M1.12 — One date value instead of `Now`.**
- *Now:* `Now.year` … `Now.second` are seven separate host calls
  (`prelude.ts:202-218`, host `runtime.ts:1066`). Analog Clock reads
  `Now.hour`, `Now.minute` and `Now.second` in a row, and a read that
  straddles a second or minute boundary draws a torn time.
- *New:* a stdlib `Date` value class (`js/wren/stdlib/time.wren`, beside
  `Time.now`'s epoch milliseconds). The whole clock is read in one host call:

  ```wren
  var t = Date.now()             // local time
  Hands.draw(t.hour, t.minute, t.second)
  // fields: year month day weekday hour minute second millisecond epoch
  Date.fromEpoch(Time.now)       // same shape from milliseconds
  ```

  `Date` is a stdlib name, so it becomes reserved everywhere, and Scribe and
  droplets gain it.

**M1.13 — Printer takes a document value.**
- *Now:* a stateful stream (`prelude.ts:220-235`, host `runtime.ts:1032`,
  reducer `print-model.ts`): `Printer.print(text)`, `newPage()`, `endDoc()`,
  `killDoc()`, `page`, and five font keys that affect later lines. An
  unfinished document is dropped when the program ends.
- *New:* build a value in Wren with no host calls, then print it with one
  call:

  ```wren
  var doc = PrintDocument.new()
  doc.font = Font.new("serif", 18).withBold(true)
  doc.line("Invoice")
  doc.font = Font.new("serif", 12)
  for (row in rows) doc.line(row)
  doc.pageBreak()
  doc.line("Page two")
  Printer.print(doc, {"orientation": "landscape"})   // options optional; Print Setup's page otherwise
  ```

  `doc.pageCount` is the value that `page` used to track. `print-model.ts`
  keeps its reducer, now fed one closed value. `printForm()` stays.

**M1.14 — `tag` holds any Wren value at run time.**
- *Now:* a text property (`controls/types.ts:228-233`), coerced to a String
  on set (`run-bridge.ts:39`, the default branch).
- *New:* the prelude's `Control` keeps `tag` in a Wren field, seeded from
  the design-time text on first read. `Button1.tag = {"row": 2, "col": 3}`
  stores the map itself, with no host round-trip. The Properties row stays
  text (the initial value).

**M1.15 — A `Font` value.** Decision: **do it.** It is clean, because the
stored form does not change: the file keeps F3's five keys, and PropertyGrid
already edits them as one value. `Dialog.pickFont` (M1.5) and
`PrintDocument` (M1.13) need a font value anyway.
- *Now:* five flat Wren properties, `fontName`, `fontSize`, `fontBold`,
  `fontItalic` and `fontUnderline` (`FONT_KEYS`, `controls/types.ts:158-164`).
- *New:* an immutable `Font` in the shared stdlib (`Dialog.pickFont`
  returns one, so it cannot live in Wrench's prelude): `name`, `size`, `bold`, `italic`, `underline`,
  plus `withSize`/`withBold`/…). `control.font` returns one, and
  `control.font =` sets all five keys in one host call:

  ```wren
  Title.font = Title.font.withSize(24).withBold(true)
  ```

  Immutability follows .NET's `Font` and avoids the trap of
  `x.font.bold = true` silently changing a copy.

**M1 as built (2026-09-23) — decisions and gaps the spec above did not settle.**
- *Stdlib APIs are binding descriptors* (plan
  `2026-09-23-wren-bindings-generation.md`, phase 0 #1094): `Dialog`, `Timer` +
  `TimerHandle` and `Date` live in `js/wren/stdlib/<name>.ts` with hosts in
  `<name>.host.ts`; Wrench's `Printer` in `js/wrench-runtime/model/printer.ts`.
  The DSL grew three things for them: value `statics` (`Date.now()`),
  `BindContext.callbacks` (an embedder delivers a block's call itself — a
  Wrench tick must run in the dispatch queue or inside a dialog's loop), and
  `createVM({ hosts })` (an embedder's implementations replace the stdlib's in
  ONE host table; two tables would hand out colliding handle ids).
- *Phase-0 gap:* a value descriptor has no constructor or methods, so `Font`
  (`font.wren`) and `PrintDocument` (the prelude) are hand-written Wren over
  typing-only descriptors (`fromMap_`/`toMap_`). They convert when phase 1
  adds value constructors. The `Event` / `KeyEvent` / `MouseEvent` /
  `DragEvent` family stays prelude Wren until the controls convert (phase 2).
- *`Dialog` keeps every signature droplets used:* `alert(message, title)` and
  `prompt(message, default)` still bind — the second argument is now
  `options`, and a String is still the title / the starting text.
  `openFile` filters by VFS record `kinds` (the picker filters on record
  type, not extensions).
- *Timer ownership* is the form whose code is running when the timer is made
  (the host's `current`). A timer made in another form's `Form_Load` belongs
  to the form whose handler loaded it. It stops when that form unloads; every
  timer stops at End. A tick that comes while the last is still queued is
  dropped. A tick while a dialog waits runs inside the dialog's loop.
- *Held keys:* a control's KeyDown handler runs before the key's default,
  which is replayed unless `preventDefault()` was called. Navigation keys
  (arrows, Home/End, Page Up/Down) and IME composition are not held: they
  keep their native behaviour, and their KeyDown cannot prevent it. Enter/
  Escape press the Default/Cancel button without moving the focus
  (`press()`); an access key still focuses its button.
- *Menus* run the item's named handler, then its closure — the same order as
  controls (the spec's "closure wins" was dropped for consistency).
- *`showDialog`* refuses a form that is already loaded, and `hide()` on a
  dialog is an error: a dialog ends with `close(result)`.
- *Immediate and Watches* run at the program's top level: `this` means
  nothing there; forms are `Forms.<Name>`.
- *Project format 5:* the stored shape changed (text/items, no Timer or
  CommonDialog), so pre-M1 files are refused, not migrated.
- *Tip Calculator → Bill Splitter:* a `Bill` module in whole cents with
  largest-remainder splits; `bill-splitter.test.ts` checks 500 random bills.

### M2 — per-form control names

*Built (branch `wrench-m2-per-form-names`): as below, menu items included
(they are the form's too: `fileOpen`, `fileOpen_Click`). Details in the
bindings plan §12.*

- *Now:* names are project-wide (F7 decision). Every control is a module
  variable, `var Button1 = Button.new_(…)` (`prelude.ts:415-420`). Names must
  match `NAME_RE = /^[A-Z][A-Za-z0-9_]*$/` (`form-model.ts:40`) and differ
  from every control on every form (`project-model.ts:130-132`). Two forms
  cannot both have `Button1`.
- *New:* control names belong to their form. Code reaches a control as
  `button1` (implicitly `this.button1`) inside the form, and as
  `Forms.Main.button1` from anywhere else:

  ```wren
  class Main is Form {
    button1_Click() {
      status.text = "Saved"            // this form's control
      Forms.Log.entries.items.add("saved")  // another form's
    }
  }
  ```

- *Mechanism:* controls become **getters on the form's boot subclass**
  (`bootClassSource`, `prelude.ts:451-473`), not module variables. Wren
  compiles a lowercase bare name inside a method to a send on `this`, which
  resolves on the `Main__Run_` instance at run time. The user's `class Main
  is Form` line is not rewritten, and `Forms.Main` already returns that
  instance, so `Forms.Main.button1` needs nothing new. Edit and Continue
  already re-swaps the boot class. Closures (M1.1), timers (M1.6) and
  handlers are unaffected.
- *Naming rule:* **control names are lowercase-first**,
  `/^[a-z][A-Za-z0-9_]*$/`: `button1`, `text1`, `nameText`. A capitalised
  name would compile as a module variable, so it cannot be a member. Form
  names stay capitalised, because they are classes (`Forms.Main`). This
  supersedes the naming bullet under Locked product decisions. Handler stubs
  are `<name>_<Event>`: `button1_Click`. The form's own stay `Form_Load` and
  so on (`Form` is not a control name).
- *Reserved set per form:* the `Form` base's members (`show`, `text`,
  `width`, `close`, …), the user's own members on that class, and the other
  controls on that form. Module classes and stdlib names no longer collide
  with a control name. `nextName` (`form-model.ts:166`) counts per form, and
  the Properties/Explorer refusal "… is already a control on Form2" goes
  away. `completionSymbols` (`prelude.ts:548-635`) becomes per form: the
  form's controls under `this`, and each form's controls under
  `Forms.<Name>.`.
- *F19 (collaboration, #1084)* validates control names per form. Two peers
  may add `button1` to different forms. On one form, the concurrent-add
  rename rule applies per form. The shared Y.Doc schema's uniqueness check
  moves from project to form.
- *F7 naming decisions* ("Names are project-wide", and the upside that
  `Text1` reaches its control from any form) are superseded.
- *F11's* run-time `Button.new()` + `form.add(b)` names the control on
  that form, and its `group` lists are per form.

### M3 — designer

*M3b built on the M2 branch: enum labels, the five window switches,
Center / Remember position (saved in the window system's geometry store
under the project's inode or the made app's id, plus the form id), and
`sliceProcedure`/`spliceProcedure` deleted. The roll-up button follows the
titlebar (no switch).*

- **Enum labels without VB's numbers.** `"2 - Sizable"` becomes `"Sizable"`
  in `props.ts:79-83,119-121`, `controls/types.ts:337-339`,
  `controls/flowboxes.ts:66-67`, `controls/picturebox.ts:57-58` and
  `controls/shapes.ts:75-80,89-90,101-102`. The stored values are already
  words.
- **Window switches replace BorderStyle/ControlBox/MinButton/MaxButton.**
  *Now:* `FormSpec` fields (`form-model.ts:76-86`), Properties rows
  (`props.ts:72-104`), mapped to the toolkit look in
  `form-chrome.ts:13-35` (ControlBox off hides every button; a fixed frame
  never shows Maximize). *New:* five booleans, each doing exactly what it
  says. They are `resizable`, `titlebar`, `closable`, `minimizable` and
  `maximizable`. `maximizable` is a read-only row while `resizable` is off,
  and every switch but `titlebar` is read-only while `titlebar` is off. `form-chrome.ts`
  maps them onto `WindowFrameLook`. *Dropped:* the Fixed Dialog / Tool
  Window looks as named choices. Their compact utility titlebar has no
  switch; add one later only if a real form needs it.
- **StartUpPosition: Center or Remember position.** *Now:*
  Manual/Center Screen/Windows Default (`props.ts:112-122`) plus Left/Top
  rows (`:123-138`) set by dragging in Form Layout. *New:* `center`
  (default) or `remember`. `remember` opens centred the first time, then
  wherever the user last left that form's window. The position is persisted
  per project and form through the window system's geometry persistence,
  which already wins over `contentWidth`/`contentHeight`, keyed by the
  project's inode and the form's id; a made app (F10) keys by its app id.
  Left/Top design rows go with Form Layout; code can still move a shown
  window.
- **Remove the Form Layout panel** (`view.ts:1459-1523`, toolbar
  `:1671-1673`, `WRENCH_DEFAULT_LAYOUT` `:255`, `placeForm` in the store).
  With only Center/Remember there is nothing to place.
- **Remove the Color Palette panel** (`view.ts:1575`, toolbar `:1668-1670`,
  layout `:226,254`). The Properties colour editor is the same
  `ColorPickerPanel` one click away, and an always-on second copy earned
  nothing. A persisted layout that names either panel reconciles without it,
  as DockLayout already does for unknown ids.
- **Remove Procedure View.** It covers the mode buttons and buffer in
  `code-view.ts` (`:129`, `:199`, `:252`, `:286`, `:337-383`),
  `sliceProcedure`/`spliceProcedure` (`code-model.ts:699-723`) and the
  Options "default to Full Module" setting. Replace it with:
  - **code folding.** The vendored CodeMirror bundle has no fold support
    (`vendor/codemirror/codemirror.mjs` exports no `foldGutter`/`foldKeymap`),
    so this is a toolkit addition. Re-vendor with `@codemirror/language`'s
    folding (the I1a pattern), and add `CodeEditor.foldRanges([{ from, to }])`
    as a closed value (1-based lines, like `diagnostics`). Wrench feeds it
    from `outline()`'s member ranges, and Scribe can adopt it the same way.
  - **the Outline panel in code mode.** When a Code tab is in front, the
    Outline lists that file's classes and members from `outline(source)`,
    and a click puts the caret on the member. The Object/Procedure dropdowns
    stay.
- **F10/F11 step keys alongside VB's F8 keys.** `debugKey`
  (`store.ts:336-356`) adds F10 Step Over, F11 Step Into and Shift+F11 Step
  Out (VS / VS Code). VB's F8 set stays. F11 is the browser's full-screen key
  and F10/F11 are macOS system keys (Show Desktop), so these are extras:
  nothing may depend on them arriving, and the toolbar tooltips name the F8
  keys.
- **Object Browser: remove it** (`object-browser.ts`, dock panel
  `view.ts:1568`, toolbar `:1678-1680`, action `:341`). Its four libraries
  are all covered elsewhere:
  - **Wrench and Wren:** completion lists every member with its `info` line
    (F5).
  - **Browsing without typing:** Help ▸ Wren (#1077) ships generated
    references for Wren core, the desktop stdlib and Wrench, with executed
    examples, an index and search.
  - **Apps (scripting verbs):** the same Help references, and completion
    after `App.`.
  - **This project:** the Outline panel (both modes).

  M3 adds the two pieces still missing. **Hover docs** at design time reuse
  the break-mode data-tip channel (`CodeEditor.dataTips`, `onHoverExpression`
  → `dataTip`), answered from the object model's descriptions with an "Open
  in Help" link. **Go to Definition** (F12 key and a right-click row) jumps
  to a member of the user's own code through `outline()`. When both land,
  the Object Browser is deleted in the same PR.
- **Scheduling split.** **M3a** can run in parallel with M1: panels, Procedure
  View's view half, keys, Object Browser, the toolkit folding addition, and
  hover and definition. It touches only `view.ts`, `code-view.ts`,
  `store.ts`, `object-browser.ts`, `options-view.ts`/`settings.ts`, the
  `CodeEditor` widget and renderer, and `vendor/codemirror/`. **M3b** folds
  into M1 or runs after M2 (M2 edits the same model files): enum labels, window switches,
  StartUpPosition, and deleting `sliceProcedure`/`spliceProcedure`. These
  touch `props.ts`, `form-model.ts`/`project-model.ts`, `form-chrome.ts`,
  `controls/*.ts` and `code-model.ts`, all of which M1 also edits.

### Bill Splitter sample (ships with M1; replaces Tip Calculator)

Tip Calculator was a two-field demo. Bill Splitter keeps tip calculation as
one feature of a program someone would actually use after a dinner out. It
is written only in the modernized API and ships in M1's PR. That PR deletes
`samples/tip-calculator.wrench`, its `sample-catalog.ts` entry, its
`samples.test.ts` case, its smoke step and its `help.md` mention. It needs
F11 (run-time controls), which lands before M1.

**What it does**
- **Line items with who had what.** Each item has a name and a price and is
  assigned to the people who had it. An item assigned to everyone, or to
  nobody, is **shared**: split evenly across everyone at the table.
- **Uneven splits per item.** An item splits **evenly** among its people, **by
  shares** (a 2:1 bottle of wine), or by **fixed amounts** that must add up
  to the price. The dialog shows the difference until they do, and OK stays
  disabled.
- **Tax** is entered as a percent or as the amount printed on the receipt.
- **Tip** comes from a preset (15, 18, 20 or 22 %) or a custom percent,
  applied to the **pre-tax** or **post-tax** amount.
- **Per-person totals that sum exactly to the bill.** Money is integer cents
  throughout. The bill's tax and tip are each rounded once, as a receipt
  does. Each amount (every item, the tax and the tip) is allocated to people
  in proportion (items by their split, tax and tip by each person's pre-tax
  subtotal) with the **largest-remainder method**: floor every share to
  cents, then give the leftover cents one at a time to the largest
  fractional remainders (ties go in table order). The per-person totals
  therefore always add up to the bill total to the cent.
- **Add and remove people.** Removing someone who is on items asks first
  (`Dialog.show` with Remove / Cancel, listing the items). Their items then
  fall back to the remaining people on each item, or become shared when
  nobody is left.
- **Copy Summary** puts a plain-text breakdown (items, tax, tip and each
  person's total) on the clipboard (`Clipboard.write`).
- **Save and Open** write and read a bill as JSON through
  `Dialog.saveFile` / `Dialog.openFile` and `VFS`. **New** starts over after
  a confirm when the bill has changes.

**Layout: layout containers only, so it resizes cleanly.** The form is
`resizable`. A Column fills it (anchored to all four edges) and holds:
- a top Row: the bill's name TextBox (Grow), then New, Open, Save and Copy
  Summary.
- a middle Row (Fill) with three Columns:
  - **People**: a ListBox (Fill), with Add and Remove below.
  - **Items**: a ListBox (Fill, Grow weight 2) showing
    `Pizza · $24.00 · Ann, Bo`, with Add, Edit and Remove below.
  - **Totals**: a ListBox (Fill) with one line per person.
- a bottom Row: Tax (a TextBox and a %/$ pair of RadioButtons in a GroupBox),
  Tip (a ComboBox of presets plus Custom, and a custom % TextBox enabled only
  for Custom), a Pre-tax / Post-tax GroupBox, and a Grow Label with
  Subtotal · Tax · Tip · **Total** in a bold `Font`.

**Forms and modules**
- `Main`: the bill window above.
- `ItemDialog`: opened with `Forms.ItemDialog.showDialog({"item": item,
  "people": people})`. It returns the edited item through `close(item)`, or
  null. Its Form_Load builds one run-time `CheckBox.new()` per person into a
  Column, and in Shares/Amounts mode a `TextBox.new()` beside each (F11's
  `form.add`). They are wired with closures (`box.onClick { |e| update() }`),
  so there are no per-person handler stubs. Enter in the Price box moves to
  the people list (`e.preventDefault()`, M1.7).
- `Bill` module: the pure model, with no control references. It holds
  people, items, tax, tip, the money parsing and formatting, `totals()` (the
  allocation above), `summary()`, and `toJson()` / `fromJson()`.

**Exercises:** `showDialog`/`close(result)`, `Dialog.show`/`prompt`/
`openFile`/`saveFile`, `items` sequences and `selectedIndex == null`,
`text`, closures and run-time controls, the event object, events that fire
for user input only (recomputing never loops through Change), the `Font`
value, `Clipboard` and `VFS`, and Row/Column + anchors.

**Acceptance**
- **bun fixture** (`samples.test.ts`, the real VM): it compiles, and `Bill`
  is exercised directly.
  - A known three-person bill gives exact totals: $85.40 of items, one
    shared appetizer, one 2:1 bottle, 8.875 % tax, 18 % post-tax tip.
  - Totals equal the bill total for 500 generated bills (random people,
    items, splits and rounding cases).
  - Fixed amounts that do not add up are refused.
  - `fromJson(toJson(b))` round-trips.
- **Browser smoke:** add three people and the known items, set the tax and
  tip, and read the Totals list. Copy, then compare the clipboard with the
  expected summary. Save, New, Open, and see the same totals. Drag the
  window grip and measure that the three lists grew and the bottom row
  stayed at the bottom.

### What stays — VB6 got these right (recorded 2026-09-23)

- The WYSIWYG designer, with **one control factory for design and run**.
- The **property grid**.
- **Double-click to create a handler stub**, and the **Object and Procedure
  dropdowns** for discovering events.
- **Load / Unload / Resize** lifecycle events.
- **Blocking dialog calls** on the worker (`Dialog.*` and `showDialog`
  return a value; no callbacks).
- The **Immediate window**, **Watches**, and **Edit and Continue**.
- **Default / Cancel buttons**, **`&` access keys**, and the **Tab Order
  view**.
- **Pixels** (no twips, no scale modes).
- **Anchors** plus **Row/Column** layout.
- **Session-only breakpoints**.

## Samples

Every sample is a committed `.wrench` project **and** an acceptance fixture:
`bun test` loads and compiles each one (prelude + form code through the W0
harness), and a browser smoke runs each and asserts its visible result, so a
regression breaks a sample loudly. Each phase's PR ships the samples its
features unlock; F5's New From Template gallery lists them.

| Phase | Samples | Exercises |
|---|---|---|
| F4 | Hello (Tip Calculator was replaced by Bill Splitter, M1) | Label/TextBox/Button, `MsgBox`, property get/set |
| F5 | Stopwatch, Reaction Test, Countdown | Timer, key/mouse events, `InputBox` |
| F7 | Address Book | list form + detail form, `show`/`hide`, VFS persistence |
| F8 | Analog Clock, Tic-Tac-Toe, a resizable form using Row/Column + anchors | PictureBox drawing, Shape, Line, layout containers |
| F11 | Minesweeper | controls made in code, closures, a shared handler, a Group |
| M1 | **Bill Splitter** (§ Modernization) | the modernized API end to end: `showDialog` results, `Dialog.*`, `items`, closures and run-time controls, the event object, layout containers, `Clipboard`/`VFS` |
| any | File Renamer, Quick Note | Wren stdlib into VFS and other apps |

M1 rewrites every sample above to the modernized API in its own PR (no
compatibility: `MsgBox`, `InputBox`, the Timer control and friends are gone),
so the Exercises column names the F-phase feature, not today's spelling.

**Shipping (changed 2026-09-23, Eric):** the samples are not pre-installed as
apps — not in the Start menu, not on the Desktop. They stay in Wrench's New
From Template gallery (`sample-catalog.ts`). Any of them can be made into a
Start-menu app with Make App like any project; F10's verification makes one
that way rather than shipping it.

## Acceptance matrix

| Area | Check | How |
|---|---|---|
| Geometry | snap, clamp, 8-handle resize, min size, marquee, align | `bun test` geom |
| Model | parse/serialize round-trip, other versions rejected (no migration, M1.0), naming, identity retention | `bun test` |
| Code | tokenizer over strings/interpolation/nested comments/half-typed input; outline ranges; idempotent `ensureHandler`; deleted-class recovery; slice/splice round-trip | `bun test` |
| Prelude | generated Wren per spec set (`Form` base, control objects) | `bun test` (strings; executed once W0 lands) |
| Designer | every Toolbox control places, moves, resizes, deletes; multi-select; keyboard nudge; focus in a property field does not nudge | agent-browser |
| Fidelity | design render vs run render of the same form, light + dark | agent-browser pixel diff, eyeballed |
| Run | handlers fire; property get/set both ways; `MsgBox.show` blocks and queues later clicks; Timer ticks and stops on Stop, on window close, and on `killApp`; an untouched draft's `Form1.new()` runs | agent-browser |
| Editor | `Text1.` lists that control's members; bare word lists controls + stdlib; renamed control updates the list; Scribe completes `App.` | agent-browser |
| Errors | compile error blocks Run; runtime error lands in Output with correct line | agent-browser |
| Documents | draft restore, promote on save, dirty-close prompt, rename follow, version-history diff is line-clean | agent-browser |
| Hygiene | zero `pageerror`; no leaked windows/VMs after 20 Run/Stop cycles (`appWindows("wrench")`, VM count) | agent-browser `eval` |
| HiDPI | handles hit-test and snap correctly at `--force-device-scale-factor=2` | agent-browser |

The Wren wasm VM is not exercised under `bun test` today (`js/wren/*.test.ts`
cover dispatch/bridge/REPL logic, not the VM), so runtime behavior is
browser-verified; do not claim it from unit tests.

## Mechanical verification

```sh
bun run lint && bun run format:check && bun run typecheck && bun test
python3 dev-server.py 8000
bunx agent-browser --args "--no-sandbox" open \
  "http://localhost:8000/?user=Eric&saver=0&welcome=0"
# then: openApp("wrench") via import("/js/app-registry.ts"); snapshot -i; drive; screenshot
scripts/screenshot-upload.sh "$TMPDIR"/wrench-*.png
```

Gates that will bite: `check-toolkit-purity` (no `new Widget(tag)`/`.rootCss()`
in the app), `check-widget-docs` (both widgets named in `gui-apps.md`),
`check-public-toolkit-api` (DOM-free signatures), `check-app-nodom`,
`check-icon-contract`, `check-ts-import-extensions`. Do not commit
`blog/feed.xml` or `js/apps/help/sdk-index.json`.

## Definition of done (per phase)

- Four gates green locally.
- The phase's acceptance rows checked in a real browser; every expected UI
  element enumerated and ticked off a screenshot that was actually read.
- Screenshots uploaded to R2, linked (not embedded) in the PR body, and sent
  in-session.
- `help.md` current; new toolkit widgets documented in `gui-apps.md`.
- Blog post for the session in the same PR.
- Known gaps stated plainly in the PR body rather than papered over.

## Decisions log (2026-09-19)

Name **Wrench** · code = one Wren text per form, Full Module default · type
`wrench` / `.wrench`, pure JSON · Make App generalizes droplets · dock-group
tabs on top · Toolbox is a closable dock panel (Burst's tool palette is a dock
panel (2026-09-22, Eric); Brush and Slide keep fixed palettes unless they gain
other panels) · `DesignSurface` is proven on **Slide first** · no BASIC dialect ·
no-referent VB6 properties omitted · `codebutler/wren`
fork approved · multi-file tabbed windows dropped · first step: roadmap **I1**.

### Overrides (Eric, 2026-09-22, after F1 / #1035)

These supersede the plan text above where they conflict.

1. **No menubar.** The File/Edit/View/Help `MenuButton` menubar F1 shipped is
   replaced by a `Toolbar` of `ToolButton`s (SVG icon + tooltip, no
   dropdowns). The window titlebar's document menu (from the `document:`
   config) is Wrench's only menu: document verbs (New/Open/Save As/Revert/…)
   live there, and document-level extras go in via `extraMenuItems` (the View
   rows + Reset Layout, as in Burst). Undo/Redo, Delete, the Toolbox and
   Properties toggles, Help — and later Run/Stop — are direct toolbar
   buttons. No `MenuButton` "because VB6". Landed in F2 (#1035's follow-up).
2. **`CommandButton` is renamed `Button`** — module `controls/button.ts`,
   Toolbox label, icon, default names `Button1`, `Button2`, …. The stored type
   id was already `"button"`; `parseForm` migrates the spelled-out
   `CommandButton`/`commandButton`/`command-button` names. (That alias
   table was deleted on 2026-09-22: no saved Wrench file ever stored
   anything but `"button"`, and `.frm` import is gone.)
3. **The form canvas frame and the Toolbox are not restyled in F2.** The
   form-inside-the-window with its resize grip should look and behave like
   Brush's canvas, and tool palettes should be consistent across Brush,
   Slide, Burst and Wrench. Shared toolkit widgets for both are being
   extracted from Brush/Burst/Slide; Wrench adopts them in the next phase.

### F3 decisions (2026-09-22, Wrench F3 — the plan was silent or overridden)

- **Type names** are plain, not VB6's: TextBox, GroupBox (Frame), CheckBox,
  RadioButton (OptionButton), ComboBox, ListBox, HSlider (HScrollBar), Image,
  ProgressBar. Default instance names stay VB-flavoured where they read
  naturally (`Text1`, `Check1`, `List1`, `Combo1`, `Image1`) and follow the
  plain type where VB's would mislead (`Radio1`, `Group1`, `HSlider1`,
  `Progress1`). Type ids are lowercase single words (`textbox`, `radio`,
  `groupbox`, …).
- **VSlider (VScrollBar) was not built in F3.** The toolkit `Slider` had no
  vertical orientation, and adding one is a renderer contract change (a
  `ControlState` orientation, the DOM range's custom track/thumb CSS, the
  Skia painter's geometry and pointer-fraction math, intrinsic layout) — more
  than the small shared-widget addition F3 allows. Rotating a horizontal
  Slider was rejected. It is the tenth control and lands with the toolkit
  change (F8 already needs it). **Closed by I13** (below).
- **Format is a toolbar**, not a menu (override 1): a second `Toolbar` under
  the main one, plus a Format submenu in the document menu and the designer's
  right-click menu. All three iterate one `FORMAT_COMMANDS` table
  (`format.ts`). View ▸ Format Toolbar hides it (persisted,
  `yore.wrench.formatToolbar`).
- **Format anchors on the first-picked control** (DesignSurface's geometry
  helpers use the first item; VB6 uses the last-clicked). Spacing
  increase/decrease steps by the grid size. Align/Size to Grid use the grid
  size even when snap is off.
- **Lock Controls is saved with the project** (`form.locked`, optional in
  version 1 — older files load unlocked) and is an undo step. Locked items
  stay selectable and editable in Properties; the mouse, arrow keys and
  Format do not move them. The form itself stays resizable.
- **Clipboard**: one app-wide in-memory clipboard (in `create()`'s closure),
  not the system clipboard — paste works across Wrench windows, not across
  browser tabs. A pasted control keeps a free name, else takes its type's
  next ordinal; a paste landing exactly on an existing same-type control
  cascades one grid step down-right. Duplicate = copy + paste in one step.
  Copies keep their Caption (as VB6 does).
- **Z-order** keys are VB6's: Ctrl/⌘-J Bring to Front, Ctrl/⌘-K Send to
  Back. Z-order never touches TabIndex.
- **Nudge**: arrows move by the grid (1 px when snap is off), Ctrl/⌘ 1 px,
  Shift resizes from the bottom-right; one undo step per key press.
- **Sticky tool is a double-click** on a Toolbox icon (Eric's instruction;
  VB6 used Ctrl-click), shown with a solid border (`ToolPalette.onLock` /
  `locked`). Escape or the Pointer ends it.
- **Font**: one Font row over five stored props (VB6 shows one row; code in
  F4 will see `fontName` etc.). The face list is the toolkit's semantic
  families (there is no arbitrary font-family), labelled by the face each
  renders; `""` is the window's own face. The grid value is one JSON string
  so a font change is a single edit.
- **List** props are one newline-joined string; ListIndex −1 selects none;
  Sorted sorts the display (ListIndex counts in sorted order).
- **Picture** is a VFS path resolved lazily through `readURL`; an empty Image
  shows a dashed outline at design time only. A missing file shows nothing.
- **RadioButton**: setting Value = True clears every other RadioButton on
  the form (one set per form until F8's containers).
- **TextBox**: Text is multiline-edited in Properties; type-to-edit lands on
  Text (never Name). ComboBox is the Dropdown List style only.
- **Color Palette** panel starts closed (VB6's does) and opens under
  Properties; ForeColor/BackColor target toggle; a pick goes through the
  Properties edit funnel (preview / one-step commit / cancel restores). With
  nothing selected it sets the form's BackColor.
- **Options** holds only what works today (grid size 2–50, show grid, snap to
  grid, Reset Layout); IDE-wide, persisted as `yore.wrench.options`. The
  Editor page arrives with F4.
- **Form frame and Toolbox** adopt #1043's `Artboard` and `ToolPalette`
  (override 3). DesignSurface's own surface grip is deleted; the form's size
  commits through `store.resizeForm` as one undo step.

### 2026-09-22 — VB6 .frm/.frx import and export dropped entirely (Eric)

- No `.frm`/`.frx` import or export and no `.vbp`. The F9 phase is removed
  (the other phases keep their numbers). `form-model.ts`'s VB6 class-name
  alias table (`migrateControlType`) is deleted with it; no saved Wrench file
  ever stored a type other than the registry ids.
- **Wren only.** Wrench's code language is Wren, with no VB-language
  compatibility of any kind: no VB syntax, no VB code import or translation,
  no VB-compat shims. Struck with it: the `Vb` string/math/constant module,
  `Vb.*` MsgBox button/result constants, and `DoEvents`. `MsgBox` and
  `InputBox` stay, as plain Wren classes (`MsgBox.show(text)`).

### 2026-09-22 — Properties is one alphabetical list (Eric)

- The Alphabetic / Categorized toggle is removed: its buttons were large for
  what they did. Properties shows one flat alphabetical list, `(Name)` pinned
  first (VB6's default view); the description strip stays. The categorized
  mode went with it — PropertyGrid's `collapsible` sections (no other
  consumer) and every spec's `category` metadata (nothing else read it).

### F4 decisions (2026-09-22, Wrench F4 — the plan was silent or overridden)

- **Control renames rename handlers** (the brief overrode "renaming does not
  rewrite code"). Declarations only: `Old_Event` methods on the form's class
  become `New_Event`; calls and `Old.text` references stay, and the live
  check marks them. The form's `(Name)` is editable and renames its class.
  Undo/redo of a rename carries the handlers back, around the live code.
- **Code is outside the model's undo.** The code editor keeps CodeMirror's
  history; a model undo restores form and controls around the LIVE code.
  Toolbar/menu Undo follows the active tab (Code tab → the editor's undo),
  keys follow focus. A handler stub or a rename is not a model step.
- **No constructor boilerplate.** Wren does not inherit constructors; the
  runtime instantiates the user's form through a boot subclass declared after
  their text (§ Runtime 3), so new forms stay `class Form1 is Form {}`.
- **`MsgBox.show` / `InputBox.show`**, not `MsgBox(...)` (Wren cannot call a
  class). `InputBox.show` returns `null` on Cancel (parity doc). Both, and the
  stdlib's `Dialog.*` from a run, are sheets on the run window. A sheet makes
  the run window modal, so clicks cannot even reach it while a MsgBox is up;
  serialization is proven with a sleeping handler instead.
- **Runtime error sheet**: Continue keeps the run; **Show Code ends the run**
  (code is read-only while running, so staying in break mode would not let
  you fix anything until F18's debugger) and jumps to the line.
- **Compile errors**: the first is reported and marked, not Wren's cascade.
- **End never waits**: it disposes the worker even with a handler parked in a
  dialog or looping. Closing the run window runs `Form_Unload` only if the VM
  is idle (2 s cap).
- **Output** is a closed-by-default dock panel under the document well that
  the first Start opens (no DockLayout run mode: the arrangement the user
  edits in is the one they run in; named modes stay available for F5).
- **Title suffix** (`[run]`) is not added: the document title is the file
  label that document-window machinery owns. The status bar reads
  Design/Starting…/Running and a notice spans the IDE while running.
- **Dropdown marks**: a handled event carries a check icon (Select options
  have no bold; icons, never glyph characters).
- **Line numbers** show in both views; Procedure View numbers from 1 (the
  editor has no line offset), while diagnostics are shifted into it.
- **Reserved names** (`RESERVED_NAMES`): every control type's class name,
  the prelude's classes, `Me`, Wren core and stdlib classes. Classes the
  scripting system synthesizes per app (`Text`, `Mail`, …) are not in the
  list; a control named like one fails at Start with "Could not start the
  Wren VM" (F5 should reject it at rename time).
- **Timer is F5**, as planned; F4 proves timer hygiene with `Time.sleep`
  loops in `Form_Load` (swept by End, the run window's ×, and `killApp`).
- **Samples** (Samples plan): `js/apps/wrench/samples/*.wrench`, each a bun
  fixture (`samples.test.ts`, real VM) and a browser smoke
  (`scripts/e2e/wrench-samples-smoke.mjs`, agent-browser).
- **Slider LargeChange** is `Slider.pageStep`; on the DOM renderer a
  declared page step runs PageUp/PageDown through the shared key policy (a
  native range has no page size). **Enabled = false** no longer loses to an
  inline opacity of 1: controls with a native disabled look set no opacity.

### F5 decisions (2026-09-22, Wrench F5 — the plan was silent or overridden)

- **One object model, as data.** `object-model.ts` describes every class
  (controls from the registry's Prop/Event/MethodSpecs, `Form`, the library
  classes); the prelude, completion (with a line of help per member) and the
  Object Browser all read it.
- **Plain-named library classes, not `Vb`/`Key`:** `MsgBox`, `InputBox`,
  `Program`, `Screen`, `Keys` (`Keys.enter`, `Keys.a`, `Keys.digit0`,
  `Keys.f1`…), `Modifiers` (`shift` 1, `ctrl` 2, `alt` 4), `Mouse` (`left`
  1, `right` 2, `middle` 4), `Color` (`red`… as `"#rrggbb"`, `rgb(r, g, b)`,
  `theme` = null), `Align`. All reserved names.
- **`Program`, not `App`:** `App` is the stdlib's cross-app scripting class
  and cannot be redeclared. `Program.title`/`path`/`end()`/`beep()`;
  `Screen.width`/`height`.
- **MsgBox results are plain strings.** `MsgBox.show(prompt, title,
  buttons, icon)`; the button sets and results are statics on `MsgBox`
  whose values are strings (`MsgBox.yesNo == "yesNo"`, returns
  `MsgBox.yes == "yes"`). Escape/close returns the set's cancel answer (No
  for Yes/No, Abort for Abort/Retry/Ignore). Icons are SVG glyphs beside the
  text (a composed dialog body; the system dialog has no icon slot).
- **`InputBox.show(prompt, title, default)`** (VB6's order). F4's two-argument
  form meant `(prompt, initial)`; no sample or saved project used it.
- **Events with arguments** use VB6's meaning with plain names:
  `KeyDown/KeyUp(keyCode, shift)` (keyCode = the key's number),
  `KeyPress(key)` (the character as a string; Enter is `"\n"`),
  `MouseDown/Up/Move(button, shift, x, y)`, `GotFocus`/`LostFocus`. Handlers
  match by NAME at any arity: the first N arguments are passed, null past the
  event's own. A handler cannot cancel a key (Wren has no by-reference
  arguments) — a gap until someone needs it.
- **Setting a property from code raises its event (VB6, per property):**
  TextBox `text` → Change, CheckBox `value` → Click, RadioButton `value =
  true` → Click, ListBox/ComboBox `listIndex` → Click, slider `value` →
  Change, Label `caption` → Change (Label gained Change and DblClick). Only
  when the value actually changes. It runs **inside the assignment**, as in
  VB6: the host answers the setter with the handler's name and the boot
  class's generated `raise_` calls it synchronously (the event queue is not
  involved, so no reordering and no re-entrancy through the queue).
- **The form hears every key** (VB6's KeyPreview, always on): `Form_KeyDown`
  etc. fire for any key in the run window, after the focused control's.
  `Form_Click`/`Form_Mouse*` fire only on the form's background.
- **Focus:** the first control in Tab order that can take the focus gets it
  after `Form_Load`. Disabling or hiding the focused control moves the focus
  to the next one — or to the form itself, so keys still reach
  `Form_KeyDown`. `setFocus` on a control that cannot take the focus (a
  Label) is a run-time error, as in VB6.
- **Default / Cancel** are exclusive booleans on Button (setting one clears
  the others, like RadioButton Value). Enter clicks the Default button
  unless a Button has the focus (it clicks itself) or the caret is in a
  multi-line TextBox; Escape clicks Cancel. The designer does not draw a
  heavier border on the Default button (gap).
- **Access keys:** `&` underlines the next letter on Buttons and Labels
  (spans; `&&` is a literal `&`). Alt+letter clicks a Button/CheckBox/
  RadioButton; a Label's key focuses the next control in Tab order (new
  Label property **UseMnemonic**, default on). CheckBox and RadioButton
  captions hide the `&` but cannot underline (the toolkit check control
  takes plain text); a GroupBox's key does nothing until F8's containers.
- **Timer** is a component: fixed 32×32 tile at design time (not
  resizable), nothing at run time. One pending timeout per Timer on the
  app's process record, re-armed per tick; setting `interval`/`enabled`
  re-arms from now. Ticks (and MouseMove) **coalesce** while queued.
- **CommonDialog** is a component: `showOpen`/`showSave` (the file picker;
  `filter` = comma-separated VFS kinds like `image`), `showColor`
  (ColorPickerPanel in a sheet), `showFont` (face/size/styles). Results go
  into its properties and are returned; Cancel returns null.
- **Immediate vs Output:** `System.print` and the Immediate REPL go to the
  **Immediate** window; **Output** keeps the run log and errors (an error
  brings Output forward). The REPL runs only while the program runs, between
  events, through `js/wren/repl.ts` (a bare expression prints its value).
- **Watches shipped** without the debugger: each expression is re-read after
  every event (and Immediate line) once the queue settles, in a `Fiber` so a
  failing one shows `<error>` without stopping the others. A pass requested
  while one runs folds into the next.
- **Object Browser** is a dock panel (Tree of libraries → classes, a
  SelectList of members over a description strip, both SplitViews):
  libraries are this project (Me + each control by name), Wrench, Wren
  (the stdlib's parsed source) and Apps (scripting verbs). Double-click types
  `Class.member` (or the handler name) into the code.
- **F2 is not bound.** VB6's F2 Object Browser collides with the desktop's
  system-wide Run… shortcut; the Object Browser is a toolbar button and a
  View row.
- **Bookmarks** live in the editor, follow edits, and draw as a tinted line
  with an accent bar (no gutter glyph: the vendored CodeMirror exports no
  gutter API, and a re-vendor was not worth it for one marker). Toolbar
  buttons only; no keys (F2 is the desktop's).
- **Tab Order view** is a designer mode (toolbar button): an overlay on the
  DesignSurface numbers every control; clicking controls in turn gives them
  0, 1, 2… (each click one undo step); Escape leaves it. TabIndex set in
  Properties now renumbers the rest (VB6). At run time hosts are added in
  Tab order and paint in z-order via z-index.
- **Reserved names** include every prelude class and the scripting system's
  per-app classes (`Text`, `Mail`, `Wrench`…), passed to the store from the
  registry, so renaming a control `Mail` is refused in Properties instead of
  failing at Start.
- **Samples gallery:** title menu ▸ New From Template… (a sheet listing the
  committed samples with a description) opens one as a new draft. F5 adds
  Stopwatch, Reaction Test and Countdown.
- **Dock layout:** the bottom group (Output, Immediate, Watches, Object
  Browser) starts closed and opens at 200 px; F4's `[3, 1]` was read as
  pixels (a center split's non-center sizes are px), which is why Output
  opened at its minimum. DockLayout now reopens any member of a fully closed
  tab group where the group was, with its mates as tabs.
- **Wren gotcha, documented not worked around:** a handler called from code
  needs `this.`/`Me.` (`this.StartButton_Click()`); a capitalised bare name
  is a module variable in Wren.

2026-09-22: layout containers (`Row`/`Column`, working names) + anchors join
F8 · a Samples section: every sample is an acceptance fixture; four ship as
Make App apps after F10 (superseded 2026-09-23: samples are not pre-installed
as apps; see F10 decisions).
2026-09-22: Edit and Continue: a fork method-swap API; edit-while-running
after F4, break-mode editing with F18.

### Outline panel decisions (2026-09-22)

- **Order is the stack, bottom first, topmost last** — the model's array
  order, so a row's index is its z-position and a drag is `placeInStack`
  (the op `bringToFront`/`sendToBack` now share). VB6 had no outline to copy.
- **Lock and eye are per control, design-time only** (`ControlSpec.locked` /
  `hidden`, written only when true, so older projects are byte-identical).
  F3's Lock Controls stays form-wide and is the form row's lock; a control is
  locked when either is set. Hidden ≠ the run-time `Visible` property:
  `DesignItem.hidden` keeps it off the surface (no draw, hit, marquee or
  gesture) while the Outline can still select it for Properties. Select All
  skips hidden controls; a paste drops both flags.
- **Nesting** comes from `outlineTree(controls, parentOf)`; F8 passes its
  parent accessor. Today every control is a child of the form row.
- **Single-select**: the toolkit `Tree` has no multi-select; a designer
  multi-selection highlights no row.
- **Keys**: the Outline owns its plain keys (arrows walk, F2 renames, Delete
  deletes the selected control); undo/redo chords still reach the designer.

### Edit and Continue, mode 1 decisions (2026-09-22 — the plan was silent or overridden)

- **Both triggers.** A typing pause (800 ms, longer than the live check's
  350 ms) applies silently whenever it can; a compile error is left to the
  live marks and a restart-required edit is noted once in Output, never a
  sheet under your typing. The toolbar's **Apply Code Changes** (zap icon,
  enabled only while the editor's text differs from what runs) applies at
  once, reports a compile error in Output at its line, and asks "This edit
  requires restarting the program: Restart / Keep Editing". It brings Output
  in front of F5's Immediate window.
- **Added methods apply; removed ones need a restart.** A new handler or
  procedure is added to the live class (and the boot class's `raise_` table
  is re-swapped, so a property-raised event reaches it). A removed method,
  and therefore any change of arity, is `METHOD_REMOVED` → restart: keeping
  the old body callable would run code the editor no longer shows.
- **Fields match by name, in first-use order**, not by count (the fork now
  records field names). Static fields keep their values across a swap.
- **Only the form's class is live.** Any token change outside it (comments
  and blank lines do not count) needs a restart; so does renaming the class.
- **Show Code no longer ends the run** (F4 ended it because the code was
  read-only while running).
- **Designer edits stay locked** while running (VB6 too): the store accepts
  a commit that changes only the code.
- **Glue interprets are library code.** Boot, event dispatch, Form_Unload,
  Immediate lines and Watches run with `{ library: true }` so the form's text
  stays the source user lines are attributed to under W2's per-interpret
  line ranges (they otherwise lost every handler's error line).
- **Watchdog (W3)** is on for every run: "… is not responding" on the run
  window after ~5 s; End aborts only the handler ("// Ended (not
  responding) in Button1_Click") and the form keeps running. An apply queued
  behind a spinning handler waits for it.

### F13 decisions (2026-09-22, Wrench F13 Print — the plan was silent or overridden)

- **No menubar, so no File menu:** **Print…** and **Print Setup…** are rows
  of the titlebar document menu; Print… is also a toolbar button (the
  `printer` icon) and Ctrl/⌘+P, which works from the Code tab too and never
  reaches the browser's own print of the whole desktop.
- **Print… prints Form Image, Code and Form As Text** (checkboxes; Form Image
  + Code by default, remembered for the session), each section on a new
  page, as ONE print job (two back-to-back `window.print()` calls would be
  two dialogs). VB6's **Range** (Current Module / Project) waits for F7's
  multi-form projects and **Print Quality** has no browser meaning — both
  omitted rather than shown dead.
- **Form Image is rebuilt from the model**, not a capture of the designer:
  the same `WindowFramePreview` frame and `build("design", props)` controls,
  without grid dots, selection handles or overlays. Components print as their
  design tiles (VB6's image of the form did too).
- **Code prints what is typed**, not only what reached the model; monospace
  (`CodeBlock().codeFont().preWrap()`), wrapping at the page edge.
- **Form As Text** is a plain listing (`Form Form1 … Label Heading … End`):
  geometry and every prop that differs from `defaultProps` — not VB6's
  `.frm` syntax (VB6 formats stay dropped).
- **Print Setup** is IDE-wide and stored with the Options
  (`yore.wrench.options.page`: orientation + margin, the toolkit's closed
  `PrintOptions`). Paper size stays the browser dialog's. Print…, PrintForm
  and the Printer all start from it.
- **`Me.printForm()` prints the client area only** (no frame, as VB6), as it
  looks at that moment. It prints a wrapper round the form box: a printed
  root flows to its content, and the form's children are all absolutely
  placed, so printing the form box itself would collapse it.
- **`Printer`** is a static library class (reserved name) over one
  `wrench.printer` host call; the document is a closed value (pages of lines,
  each carrying its font) reduced host-side in `print-model.ts`, rendered by
  `print-view.ts` into a `PrintHost` and printed on `endDoc()`. Members:
  `print(text)` / `print()`, `newPage()`, `endDoc()`, `killDoc()`, `page`,
  the five Font keys (F3's font model — `fontName` is one of the Font
  editor's families), `orientation`, `margin`. `print` is always one line —
  no VB `;`/`,` column suppression, and no `currentX/Y` or drawing methods.
  A trailing blank page (`newPage()` then `endDoc()`) is not sent;
  `endDoc()` with nothing printed does nothing. An unfinished document is
  **not** printed when the program ends (VB6 sent it): the run window that
  would print it is closing, so Output says it was dropped.
- **Toolkit:** `PrintHost` (print-only content: a 0×0 clipped inert box
  whose content prints at page width) and `Widget.pageBreakBefore()`; the
  shared print sheet now also hides the printed path's `::before/::after`
  (a window body's bottom rule landed at the foot of page 1 of every print).
- **Printout colour is the light theme palette** (I15's rule), so text is
  the theme's dark foreground on white rather than pure black.
- **Sample:** Print Demo (`printForm` + a two-page `Printer` document), a bun
  fixture and in the browser smoke, which sets `yore.print.hold` so no print
  dialog ever opens under automation.

### F7 decisions (2026-09-23, Wrench F7 Projects — the plan was silent or overridden)

- **File format 3:** `{ version: 3, project: { name, description, startup },
  forms: [{ id, form, controls, code }], modules: [{ id, name, code }] }`
  (`project-model.ts`). A form entry is form-model's record plus a stable id.
  *(Superseded 2026-09-23 by M1.0: the upgrade paths and old-version samples
  below are deleted.)* Version 1 and 2 files load as a one-form project whose form is the startup
  object, and save back as version 3. The F4/F5 samples stay version 2 on
  purpose: they are the "an old file still opens" fixtures.
- **Names are project-wide.** The VM's C shim compiles every interpret into
  the one module `main` (no module loader), so a control is one module
  variable for the whole program. Two forms cannot both own `Button1` (VB6
  allows it); a new control takes the next free ordinal across the project,
  and Properties / the Explorer refuse a clash with "… is already a control
  on Form2 in this project". The upside: `Text1` reaches its control from
  any form's code or module, without a `Form2.` prefix.
- **`Forms.<Name>`**, not `Form2.show()`: Wren statics are not inherited and
  a user's class cannot be extended, so a generated `class Forms` has one
  static getter per form returning its one instance (VB6's default
  instance). `Forms` and `WrenchForms_` are reserved names.
- **One compile per project:** every module, then every form, as one text
  (`projectSource`), so any file can name a class another declares; line
  numbers map back per file (`locateLine`). The live compile check checks
  that same text and splits its marks per file.
- **VB6's lifecycle runs in Wren** (the prelude's `Form`): `show()` loads
  (host builds the controls; `Form_Load` runs in place) and opens a window;
  `hide()` drops the window and keeps the controls; `close()` runs
  `Form_Unload` in place and unloads; `load()`; `visible`. Touching an
  unloaded form's control or property loads it first, `Form_Load` included.
  The program ends when no form is loaded after a step.
- **Modal `show(true)` blocks, as VB6's does:** a message loop inside the
  calling handler parks on a host call (`wrench.modalWait`, like MsgBox) and
  dispatches every event the host routes to it while the queue is blocked
  behind that handler; it returns when the form is hidden or unloaded. No
  re-entrant interpret. The modal window is a **sheet** on the form whose
  code asked (the dialog mechanism); every other form is inert meanwhile.
  An error inside a modal form's handler unwinds the waiting caller too.
- **`Me` is the form whose event is running** (set around every dispatch,
  Form_Load inside show, and each modal-loop event). `this` stays the class
  you are in; code that runs outside an event (`Main.run()`) sees `Me` null.
- **Startup object:** a form id, or `Main.run()` (a module declaring `class
  Main` with `static run()`; Project Properties offers it only then).
  Removing the startup form moves it to the first form left.
- **A project keeps at least one form** (the panels always have one to
  show); Remove asks first and is not an undo step — neither is Add. Undo
  stays per form (each form keeps its own store and history).
- **Stores:** one `WrenchStore` per form, unchanged, inside a project store
  (`project-store.ts`) that owns the modules, the project info, the open
  tabs and the active form; the panels bind a forwarding "follow store", so
  switching forms rebuilds nothing.
- **Tabs:** every tab (Design or Code, any form or module) is closable; the
  Explorer reopens them; an empty well says so.
- **Project Explorer:** a `Tree` with the toolkit's new `onActivate`
  (double-click / Enter opens; F2 renames). No folder toggle — the Forms and
  Modules folders are always there (Modules only when there is one). It
  stays usable while running (code is live), but Add / Remove / Rename and
  Project Properties are disabled then.
- **Project Properties:** Name (Program.title; blank = file name),
  Description (shown nowhere else yet — it rides in the file for F10), and
  Startup Object. The project **icon** is left to F10 (Make App), where it
  first means something: no dead UI.
- **Form Layout:** the shared `DesignSurface` at a fixed scale (~220px wide
  picture of the desktop), forms at their client size (the frame is not
  drawn). Drag = `placeForm` → StartUpPosition Manual + Left/Top, one undo
  step on that form. New form props **StartUpPosition** (Manual / Center
  Screen / Windows Default; files without one open centred, as F4 ran them),
  **Left**, **Top** (setting either makes it Manual). Windows Default can
  only be guessed, so it draws dimmed. CenterOwner is not offered (a modal
  form is a sheet on its owner already).
- **Hide drops the window** and a later show mounts a new one around the
  same live controls (content re-parented, not rebuilt), at the frame
  position it was hidden at. That is what lets one form be shown modeless
  and later modal (a sheet).
- **Edit and Continue per form class:** each edited form swaps on its own,
  compiled in a fresh range of lines past the project's text so its error
  lines can never be mistaken for another file's; a form whose handler set
  changed re-swaps its own boot class's `raise_`. Module edits need a
  restart (a module may declare any classes and top-level variables).
- **Print Range** (F13's gap): Current Module (the form in front, or the
  module whose Code tab is in front) or Project (every form, then every
  module's code).
- **Sample:** Address Book — Book (list), Card (modal detail form), module
  Contacts (JSON in `/Home/Documents/Address Book.json` through the stdlib's
  `VFS`); a bun fixture over the in-memory harness (`test-run.ts`, which now
  models forms, the modal loop and VFS) and in the browser smoke.

### F18 decisions (2026-09-23, Wrench F18 Debugger + Edit and Continue mode 2 — the plan was silent or overridden)

- **No Debug menu** (the no-menubar override): Break, Step Into, Step Over,
  Step Out, Toggle Breakpoint and Quick Watch are toolbar buttons after
  Apply Code Changes; Start becomes **Continue** in break mode; every
  command (with Run To Cursor, Set Next Statement, Clear All Breakpoints) is
  in a **Debug** submenu of the titlebar document menu. VB6's keys: F5, F8,
  Shift+F8, Ctrl+Shift+F8, Ctrl+F8, F9, Ctrl+F9, Ctrl+Shift+F9, Shift+F9,
  Ctrl+Break — they work with the code editor focused.
- **Breakpoints are per file and per session**, held by the project window
  (they survive End, Restart and closing a Code tab), **not saved** in the
  `.wrench` file: VB6 kept them per session, and saving them would turn
  every F9 into a document edit (dirty flag, undo step, save) of a file that
  did not change. They follow edits (CodeEditor maps them; Procedure View
  included) and are pushed to the running program at once. Pushed to the
  file's original lines AND every Edit and Continue swap window, so a call
  already running in a replaced body still stops.
- **Every run is debuggable**: events, Form_Load/Unload, the boot and the
  startup object run with the line hook armed (+60–90% on call- and
  loop-heavy code, W2's measurement). Immediate lines and Watches between
  events are not debugged (a watch must not stop the program). F10's made
  apps must not arm it.
- **Runtime errors stop at the failing line** (fork error hook,
  `stopOnErrors`): the sheet is **End / Debug / Continue**. Debug is break
  mode at the line with the stack intact; Continue lets the error end the
  handler and the program keeps running (F4's Continue); Debug replaces
  Show Code. An error with none of the project's own code on the stack (only
  the prelude's) cannot stop anywhere useful and keeps F4's End / Continue /
  Show Code sheet. Set Next Statement from an error stop discards the error.
- **Break with nothing running** says so in Output ("the program is waiting
  for an event") instead of a VB6-style idle break mode.
- **Locals and Call Stack** are dock panels in the bottom group, closed by
  default, opened the first time the program stops and never forced to the
  front after that. Library frames collapse to `[Library code]`. Locals:
  the frame's variables (`this` is the form), then Globals (the project's own
  top-level variables — control variables live in the prelude and are not
  listed). Lists, maps and objects expand lazily; open nodes stay open
  across steps.
- **Evaluation is honest**: data tips, Quick Watch, Watches and Immediate
  lines in break mode run in the selected frame, and anything they call
  really runs (a property getter asks the form; `list.removeAt(0)` removes).
  Help says so; Quick Watch prints it. Runaway evaluation stops after ~16M
  steps. Values are still shown without `toString`.
- **Quick Watch's default button is Add Watch** (Enter), as VB6's; Close is
  Escape; Evaluate re-reads after editing the expression.
- **Edit and Continue in break mode** applies the same triggers as mode 1
  (typing pause, Apply Code Changes) on the stopped thread. The stopped call
  finishes its old body; later calls run the new one; **Set Next Statement
  onto an edited line moves the call onto the new body** (codebutler/wren#6),
  so edit-the-line-and-run-it-again works.
- **Fork APIs** (codebutler/wren#5, #6): `wrenSetErrorHook`,
  `wrenSetFrameLine`, `wrenEvaluateInFrame`, `wrenInterpretInHook`,
  `wrenGetInstanceField(Count)`, `wrenGetMapEntry`; plus two GC fixes found
  under stress (`wrenEnsureSlots` clears new slots; first tokens lexed after
  the compiler is rooted). The wasm was re-pinned twice (#5, then #6 once the
  break-mode edit gap showed up in verification).
- **DockLayout** (shared toolkit fix): each render runs in its own reactive
  scope — tab strips of kept frames had stopped following their active tab.

### F8 decisions (2026-09-23, Wrench F8 — the plan was silent or overridden)

Shipped as two stacked PRs: (a) parenting + PictureBox/Shape/Line/FileList/
DirList + Analog Clock and Tic-Tac-Toe; (b) Row/Column + anchors + the
resizable demo.

- **File format 4:** `ControlSpec.parent` (a container control's id on the
  same form), written only when set; x/y are then relative to that
  container's top-left (VB6's Left/Top inside a Frame). A parent that is not
  a container, is missing, or makes a cycle is dropped at parse. *(Adoption
  below superseded 2026-09-23 by M1.0.)* **Version
  1–3 files adopt** the controls drawn over a GroupBox: a control lies in
  the topmost container beneath it in z-order that wholly holds it (F3's
  GroupBox was drawn over, never into). No shipped sample had a GroupBox, so
  the F4/F5 (v2) and F7 (v3) samples still open unchanged.
- **Containers are GroupBox and PictureBox** (`ControlType.container`).
- **One flat DesignSurface, nested wrappers.** A nested DesignSurface per
  container was rejected: the outer capture layer sits above every item, so
  an inner surface would never receive a pointer. Items carry `parent` and
  `container`; a child's wrapper sits in its container's wrapper (drawn
  above it, clipped, moving and hiding with it). Hits are innermost; a
  create over a container, and a move dropped on one, carry `parent` with
  the geometry in the new container's frame. A move that stays put omits
  `parent`, so Slide receives exactly the old change shapes.
- **Marquee** sweeps only the form's own controls; a control inside a
  container is selected by clicking it (VB6 needed Ctrl-drag for that).
- **Z-order is per container:** `placeInStack`/Bring to Front/Send to Back
  reorder among siblings; the array stays the one z-order record. A control
  dropped into a container lands on top of its children.
- **Paste** with one container selected goes inside it (VB6); otherwise the
  form. Duplicate stays in the original's container. Copy/Cut/Delete take a
  container's contents.
- **Format** commands are enabled only when the selection shares one
  container (aligning across two frames compares two coordinate systems);
  Center in Form centres in that container; nudges clamp to it.
- **TabIndex stays form-wide** (VB6). Tab moves through the DOM, which now
  nests hosts inside their containers, so a container's children are visited
  together, in TabIndex order among themselves.
- **Run time:** a disabled container makes its contents inert (VB6: the
  children do not grey out, they just stop responding); hiding hides them
  (they sit in its host); the focus skips controls in a hidden/disabled
  container. Input bubbles out through containers once: the innermost host
  claims it, so a GroupBox never hears its children's keys or presses.
- **RadioButton sets are per container** (`PropSpec.exclusive: "container"`;
  Button Default/Cancel stay per form, `exclusive: true`). A RadioButton
  dropped or pasted into a set that already has a choice lets go of its own.
- **PictureBox:** a closed drawing reducer (`controls/drawing.ts`) over
  the toolkit Canvas: `cls`, `line` (4/5 args), `box`, `fillBox`, `circle`
  (3/4), `fillCircle`, `pset` (2/3), `print` (moves CurrentY down a line),
  CurrentX/CurrentY, DrawWidth, Picture (an Image behind the drawing),
  BorderStyle. **Paint** runs when the box is first laid out, on resize,
  and on `refresh()`; it coalesces like Timer. What is drawn persists
  (VB6's AutoRedraw on). **Double-buffered:** each graphics call is its own
  host call from the worker, and committing per call showed a clock face
  cleared and rebuilt line by line every second; the scene commits 16 ms
  after the calls pause, or every 100 ms during a long loop.
- **`ControlInstance.call`** is the generic seam for a type's own methods
  (a PictureBox's `line`, a FileList's `item`); the runtime routes
  `refresh()` through it. Lists keep the runtime's `listCall`.
- **Shape:** six shapes; FillStyle is Transparent/Solid only — VB6's six
  hatch styles have no closed canvas primitive and are a gap. **Line** is a
  control with a rectangle plus **Direction** (horizontal, vertical, either
  diagonal), not free X1/Y1/X2/Y2: it is placed and sized like any control.
  Neither has events (VB6's have none either).
- **FileList/DirList** over the VFS (lazy import, so the registry stays
  headless-importable). No DriveList: drives are mounts, and DirList's
  root row is `/`. FileList: Path, Pattern (`;`-separated wildcards,
  case-insensitive), ListIndex, FileName (setting it selects that file),
  `listCount`, `item(i)`, Click/DblClick/PathChange. DirList: Path,
  Change (on double-click into a folder), Click.
- **`Now`** (library class, reserved name): `Now.year/month/day/weekday/
  hour/minute/second`, the local date and time. The stdlib's `Time.now` is
  epoch milliseconds with no time zone, so a clock could not show local
  time without it.
- **Toolbox order** is VB6's: PictureBox first; DirList, FileList, Shape,
  Line after Timer.
- **Two shared fixes found by F8's browser checks** (each its own commit):
  the DOM renderer routed a click from the nearest press owner, so a
  CheckBox/RadioButton inside any Box with `onClick` (every run form, since
  F5's Form_Click) never toggled — run-time check controls had been dead
  since F5; and canvas scenes resolved theme colours only when they
  painted, so a light/dark flip left Shapes and Lines in the old theme.
- **Samples:** Analog Clock (Paint + Timer + `Now`) and Tic-Tac-Toe (Lines
  and nine Labels inside a PictureBox board, a Shape that turns red on a
  win) — version-4 files, bun fixtures, and in the browser smoke.
- **Row / Column (PR b):** the working names stay (`Row1`, `Column1`).
  Box props: Spacing, Padding, Justify (Start/Center/End/Space Between),
  Align (Start/Center/End/Stretch), BorderStyle (none by default; the
  designer outlines it dashed). Each child's **Sizing**: Fixed (its Width in
  a Row, Height in a Column), Fill (grow 1 and stretch across), Grow (a
  Weight share; its cross size stays). Align = Stretch stretches every
  child across. Sizing/Weight are ordinary props on the child (so a control
  moved out of a box keeps them harmlessly), not Wren properties: no code
  sets them. Order in the box is z-order among its siblings.
- **Properties for a flowed control:** Left/Top are read-only rows (the
  grid's `readonly` kind, with the reason in the description), and so are
  whichever of Width/Height its Sizing ignores; Sizing and Weight appear.
  Every other visual control gets **Anchor** (a dropdown of all 16 edge
  combinations, stored as `"top left"`-style words; missing = Top, Left, so
  older files are unchanged).
- **Anchors are WinForms', not VB6's** (VB6 had none): an edge keeps its
  distance; both edges stretch (never below the type's minimum); neither
  keeps its place relative to the middle. **In the designer** resizing the
  form (Artboard drag, or Width/Height in Properties) and resizing a
  GroupBox/PictureBox move the anchored controls and write the result —
  the Artboard drag previews it live and the commit is one undo step.
  Children of a container that a Row sizes (a Fill GroupBox) are anchored
  to its stored size in the designer (a gap), and to its real size at run
  time.
- **Run time:** the form box follows its window's client area (the window
  was already resizable for BorderStyle Sizable, but its controls sat still);
  anchors recompute from each control's resting place and its container's
  size then, so repeated drags never drift. Code moving a control makes that
  its new resting place. A GroupBox/PictureBox whose size changes (anchored,
  or grown by a Row) re-anchors its own children.
- **`Form_Resize`** (new form event, VB6's): runs when the form first
  shows, whenever its window is resized, and when code sets Width/Height;
  it coalesces like Timer. `Me.width`/`Me.height` read the live size.
- **DesignSurface flow mode** is generic (its own commit): `flow` on a
  container, `flex` on a child, measured rects for hits/outlines, `index`
  on a create/move into a flow (an insertion line + a dashed ghost while
  dragging), `positions` on a move out of one. Slide was byte-compared
  against `wrench-integration`: its author view and a shape draw + move are
  pixel-identical.
- **Sample:** Resizable Notes (a Row toolbar with a Grow word count, a Fill
  ListBox in a Column anchored top-bottom-right, notes anchored to all four
  edges, Form_Resize reporting the size) — a bun fixture and in the browser
  smoke, which drags the real window grip.

### F19 decisions (2026-09-23, Wrench F19 Collaboration — the plan was silent or overridden)

- **Moved ahead of F10–F17** (Eric). Same YoreLink spine as Text and Slide:
  host/peer over `yorelink-doc.ts`, `wrench:join?s=…&k=…` invites through
  `openUrl`, the `ShareStatus` chip + `makeShareInfo` sheet, a transient
  fileless peer window that is read only until the host is verified
  (`collab-gate.ts`, hoisted from Slide to `js/yorelink/` so both apps share
  it). **YoreLink…/Stop YoreLink** is a title-menu row (no menubar).
- **One Y.Doc for the whole project** (`collab-model.ts`): `info`,
  `formOrder`/`forms` (each form: `spec`, `controls`, `order`, `code`
  Y.Text), `moduleOrder`/`modules` (`name`, `code` Y.Text). **No field is
  listed**: every field the file carries is its own map key, a nested object
  one key per entry (`props:caption`). So F11's `group` and per-event handler
  names sync with no change here; the file parser (which every read goes
  through) decides what they mean.
- **Merge semantics.** Different fields merge; the same field is
  last-writer-wins (Yjs's order, the same on every peer); code merges by
  character. The store writes code as whole-token splices, so a rename
  rewrites whole identifiers and nothing between them.
- **Conflict rules** (two in-process Y.Docs in `collab-sync.test.ts`):
  concurrent renames of one control/form/module → one name wins and the
  LOSING peer (the only one that knows its own name) removes its half of
  the concatenated handler/class names (`OK_ClickCancel_Click` →
  `Cancel_Click`); a container deleted while another peer adds to it →
  the delete wins, the newcomer is placed where it was on screen by the
  peer that still had the container; two new controls taking one name →
  the host renames all but the lowest id (caption follows while it still
  equals the name; handlers are left, as nothing says whose they are);
  concurrent typing in one handler → both kept. Not repaired: three-way
  concurrent renames, and two forms/modules removed so none is left (the
  peers keep their copy until the host adds one).
- **Only commits sync.** Designer gestures and Properties previews stay
  local (`EditInfo.preview`); a preview in flight survives a remote code
  edit and is dropped by a remote change to the form or its controls.
- **Undo is per peer, per form**: a `Y.UndoManager` over the form's types
  tracking only this peer's designer steps (`ORIGIN_EDIT`), so undoing a
  rename takes its handler renames back with it and never touches another
  peer's work. Code tabs undo through y-codemirror's manager (this peer's
  typing only). Both are wrapped by `yorelink/y-history.ts` in the labeled
  History-panel contract; the store's `history` is ONE object whose engine
  switches (snapshot solo, Y in a session), so the panel follows the swap.
  Revert/Restore is off while sharing.
- **Named steps adopted** (#1081's Wrench adoption, done here): every
  `record` site is labeled ("Add Button1", "Move 3 controls", "Caption →
  OK", "Rename Button1 → OK", "Align Lefts"…); the window history follows
  the tab in front (Code tab → its editor's steps, designer → the active
  form's); a History dock panel tabbed with Properties (closed by default)
  plus a clock toolbar button; Revert/Restore goes through a new
  `restore()` that takes the loaded project as the recorded step instead of
  `load()` clearing it.
- **Run during a session:** each peer runs its own current copy, with its
  own breakpoints (session state, never synced). Another peer's code edit
  does not reach a running program by itself; Edit and Continue applies
  only this peer's edits (Apply Code Changes takes the rest).
- **Procedure View is off while shared**: y-codemirror binds the whole
  module text.
- **Verification boundary:** everything above is proven by the two-Y.Doc
  tests; the browser proved host start, invite, chip, sheet, labeled
  History, one real two-peer join (controls and code both ways). Remote
  carets, per-peer code undo, the typing fix across peers and rejoin after
  a host restart are left to the PR preview deploy.

### F11 decisions (2026-09-23, Wrench F11 — the plan was overridden)

- **Principle (Eric, 2026-09-23): don't build something for VB6 nostalgia
  when there is a clearly better way.** VB6 control arrays were that case:
  `Index`, `Name(3)` labels, template-cloning `Load`/`Unload` (a hidden copy
  of the lowest member) and the "create a control array?" paste prompt were
  built first, then deleted unmerged. What they were for — a keypad, a
  board — is covered by three plainer things below.
- **No backwards compatibility (Eric, 2026-09-23).** Wrench is new: no
  format bump and no migration for F11's fields. The file just gained them.
- **Shared handlers.** `ControlSpec.handlers` maps an event to a method of
  the form (written only when set; F19's Y.Doc stores it one key per event,
  `handlers:Click`, so two peers setting different events merge). The
  Properties window shows an **Events** category under the properties: one
  enum row per event the selection shares, offering `(default)` (the
  control's own `Name_Event`), every instance method of the form, and **New
  handler…** (a name prompt; writes `name(e) { }` and opens it). Picking with
  several controls selected — any types — assigns them all in one History
  step (`Click → digitClick`). Double-click and the Code tab open the
  assigned method instead of writing a `Name_Event` stub.
- **One event object (the M-phase shape).** A shared handler and an
  `on<Event>` closure get ONE argument, an `Event`: `sender`, `type`, and
  for mouse/key events `x`, `y`, `button`, `key`, `keyCode`, `shift`, `ctrl`,
  `alt` (booleans read from the Modifiers bits; `key` is the key's name for
  KeyDown/KeyUp, which the host now passes after `keyCode, shift`). Absent
  fields are null. Default `Name_Event(args…)` handlers are unchanged (M1
  migrates them). `preventDefault()` waits for the M-phases: nothing could
  act on it yet, so it is not shipped dead.
- **User input only.** A shared handler or closure never runs because code
  set a property; only the default handler keeps VB6's raise-on-set.
- **Routing is host-side.** For each event the runtime picks a closure
  (`on<Event>` with a function), else a method handed the event (designer or
  `on<Event>("name")`), else `Name_Event`; the prelude's `WrenchHost_.run_`
  only calls it. The boot class's `raise_` table now lists every instance
  method of the form (any method can be a handler), not just `Name_Event`s.
- **Groups are a property**, not a special syntax: `group` (text, stored in
  `props`) and `this.group(name)` → a Wren List in Tab order;
  `this.controls` lists all. Controls made in code take part.
- **Controls made in code are ordinary objects.** `Button.new()` asks the
  host for a control with its type's defaults, on no form (visible, not
  hidden like VB6's Load); `this.add(b)` / `Container.add(b)` places it at
  its rect; `b.remove()` takes it off (it keeps its values and handlers and
  can be added again). It has no name, so no default handler. Controls made
  in code go with their form when it unloads. `Tag` needed nothing new:
  closures carry data (Wren maps cannot key by object, so a closure over an
  index is the idiom — Minesweeper's squares).
- **New code uses `this`**, not `Me`, and the Event's `sender` rather than
  VB6 argument lists; existing APIs (`caption`, `Me`, default handler
  arguments) are left for M1.
- **One Event class with F6 (merged together).** F6 declared the subset of
  `Event` menus need; it was deleted in the merge, and a menu item's Click
  now gets this class (`e.sender` is the item). F17's `DragEvent is Event`.
  Menu clicks keep F6's own route (`menuClick_`: the item's closure, else its
  Handler, else `<Name>_Click`), which builds the same Event; drag events
  ride the shared-handler and closure routes unchanged.
- **Sample: Minesweeper** — the board is 81/144/225 `Button.new()` squares
  grown or shrunk per level, each with `onClick`/`onMouseDown` closures
  (right-click or Shift flags); three designer buttons share `levelClick(e)`
  and are Group `levels`. A bun fixture and the browser smoke.

### F6 decisions (2026-09-23, Wrench F6 Menus — the plan was silent or overridden)

- **Titlebar menu, not a menubar** (Eric). pc apps put their commands in the
  window's titlebar menu, and so do apps made with Wrench: a form with menu
  items mounts its run window with `titleMenu: true` and
  `installAuxiliaryTitleMenu` (document-window.ts), the same API Burst's peer
  windows use. There is no menubar strip inside the form. The designer's
  `WindowFramePreview` grew `titleMenu` (the chevron) and `onTitlePress`
  (the title's bounds), so the designed form shows it has a menu the way the
  real frame will; pressing its title opens a picture of the menu, and
  picking an item opens its Click handler, as double-clicking a control
  does. Hidden and disabled items are there too, marked, because a pick
  opens code rather than running it.
- **No VB6 nostalgia** (Eric's principle). Replaced on purpose:
  - VB6's Menu Editor dialog (a flat caption list indented with "…" and
    ←→↑↓ buttons) → a **Menu Editor dock panel**: a `Tree` (drag to reorder
    or into a submenu, F2 to retype) over a `PropertyGrid`, with Add Item,
    Add Separator, Delete, Move Up/Down, Outdent/Indent and View Code
    buttons. It edits live — every change is one named History step — so
    there is no OK/Cancel; Undo is the cancel. A panel, not a modal dialog,
    because a modal would block the IDE's own undo while it is open.
    Reached from its toolbar button, View in the document menu, a
    document-menu row, and the Outline's Menu branch.
  - A separator is `separator: true`, not a `-` caption. Booleans are real
    booleans (`checked`, `enabled`, `visible`).
  - `Caption` → **`text`** (the M-phase modern shape; Eric, 2026-09-23).
  - VB6's `PopupMenu` only popped a top-level menu that existed (usually
    hidden) → **`this.popup(menu)`, `popup(menu, x, y)`** take any `Menu`
    (its items) or a `List` of Menus, including items made in code with
    `Menu.new(text)`. With no position it opens where the pointer last was
    over the form. It returns at once; the pick runs as the next event (VB6
    ran the Click before PopupMenu returned).
  - Shared handlers: VB6 shared one handler through a menu control array
    (`mnuRecent_Click(Index)`). Here a handler gets an **`Event`** whose
    `sender` is the item, and several items share one through the
    **Handler** property (a method name; blank = `<Name>_Click`). Items can
    also take a closure: `Item.onClick {|event| … }` or
    `Menu.new(text) {|event| … }`; a closure wins over the named handler.
    `Event` is F11's shape (`Event.new_(sender, type, args)`, `sender`,
    `type`; a closure gets one Event): F6 declares the subset menus need, so
    whichever of F6/F11 merges second keeps F11's fuller class and drops
    the other declaration (prelude `class Event`, object-model `Event`).
  - Code-made items: `Menu.new(text)`, `item.add(child[, index])`,
    `remove`, `clear`, `items` — the "recent files" case VB6 did with
    control arrays and `Load mnuRecent(n)`.
  - Shortcuts are text (`Ctrl+S`, `Ctrl+Shift+Z`, `Alt+X`, `F5`),
    validated and normalized, instead of VB6's fixed list. Ctrl means Ctrl
    or ⌘. A bare letter is refused (it would steal typing); a function key
    may stand alone. A shortcut clicks an enabled, visible item in an
    enabled, visible submenu of the focused form's titlebar menu, and the
    key goes no further. The browser keeps a few chords for itself
    (Ctrl+N/T/W), so the sample avoids them.
  - VB6 fired a menu title's Click when it dropped down (programs used it to
    refresh checks). An item with a submenu has no Click here: the menu is
    built from live state each time it opens, so code sets checks and
    enabled when its state changes.
  - `&` access keys are not parsed in menu text: pc menus already jump by
    first letter. `NegotiatePosition`, `WindowList`, `HelpContextID` stay
    omitted.
- **Names** are project-wide like controls'. A new item's name follows its
  text — "Open" under File is `FileOpen` — until the user renames it; a
  separator has no name and is no object in code. Renaming an item renames
  its `_Click` handlers (the store's `followNames`), in a session too.
- **The file and the shared document hold a flat list with `parent` ids**,
  like controls: in the Y.Doc, one `Y.Map` per item (one key per field) and
  a `menuOrder` array, so two peers editing different items — or one
  reordering a submenu while the other checks an item elsewhere — both
  stick. A parent that is gone, a separator or a cycle puts the item at the
  top level (a peer deleted the submenu another peer added to). The host
  keeps names unique across controls and menu items; the rename repair and
  each form's undo scope cover the menu types. No version bump and no
  migration (Wrench is new — no backwards compatibility); the samples carry
  `menus` directly.
- **Menu engine:** `MenuItem.shortcut` (dim right-aligned text) is the one
  generic addition; checked (`current`), disabled, separators and submenus
  already existed.
- **Run time:** `run-menus.ts` holds every item's live state; the titlebar
  menu and each popup are built from it when they open, so a property code
  sets shows next time. A form's items go back to how the Menu Editor left
  them when it unloads. A menu click always enters the VM
  (`WrenchHost_.menuClick_`): a closure has no handler name the host could
  check. While a modal form is up, another form's titlebar menu and
  shortcuts are empty/ignored; a click inside the modal form goes through
  its message loop.

2026-09-22: MDI dropped entirely (Eric) — no `MDIForm`/`MDIChild`, no Tabbed/MDI IDE option, no Window menu; F14 removed. The unused `mdi-area-geom` leaf (#1014) is deleted.
2026-09-23: F17 trimmed to what has a system API (Eric) — drag and drop (kernel drag events) + Filer file drops (kernel `file-drop`); Appearance, RightToLeft, help files, ScaleMode and `Link*` dropped.
2026-09-23: F17 takes the modern shape, not VB6's (Eric: no VB6 nostalgia where a clearly better way exists; then the approved M-phase modernization fixed the event shape). VB6's `DragMode`/`DragIcon`/`Drag` method and `DragDrop(Source, X, Y)` were built first and deleted. Instead: `Draggable` + `AllowDrop` (WinForms/WPF/HTML's opt-ins — a target that never asked for drops is transparent to them, so a Label over the form no longer swallows a drop); one `DragEvent` per handler with `sender` (the control the event is on, so one helper serves several controls), `data`, `x`/`y`, `state`, `accept()`/`preventDefault()` and `paths`; a drag that carries **data** — the dragged control by default (what VB6's `Source` gave), or what `DragStart` sets; `DragOver` accepts with `e.accept()` as a browser's dragover does with `preventDefault()` (both work; in `DragStart`, `preventDefault()` cancels, also as in a browser); `Drop`; and `DragEnd` with `dropped`/`target` so "move" is the source's own business. A target with no `DragOver` handler takes whatever its AllowDrop lets in — requiring a handler just to say yes would make `Drop`-only code silently do nothing. Filer's files come through the same `Drop` as `e.paths`. Kept from VB6 only where it is the better design: one `DragOver` with a `state` (enter/over/leave) rather than three events, since every handler we wrote switched on it anyway. Where the data lives: on the Wren side (`WrenchDrag_`, keyed by a per-drag serial), so it can be any Wren value — a JSON bridge would have limited it to scalars — and the host always offers the `Drop` on release while the Wren side (which runs the queued `DragOver` first) skips it when nothing accepted, so a fast release can't lose an accepted drop. Acceptance is still reported to the host (one call per `DragOver`) only to light the outline. A file drag has no `DragOver`: the kernel's `file-drop-over` answer is synchronous and the program runs in a worker, so `AllowDrop` alone decides. Mechanism: `Draggable` rides the kernel's bubbled pointer events, not its `drag` event — `drag` pointer-captures the control's host at pointerdown, and capture retargets the click (measured in Chromium: the capturing host got the click, the ListBox row under it never did), so a draggable ListBox or Button would stop clicking. A press drags only after moving 4px (a click stays a click). The kernel's `file-drop` event gained the drop point (`onDrop(paths, point)`), generically, for `e.x`/`e.y`. `SelectList` gained opt-in `selectOnPress` (Wrench's ListBox uses it) so a drag carries the row it started on — desktop list boxes, and VB6's ListBox Click, pick on the press.
2026-09-23: samples are not pre-installed as apps (Eric) — no first-boot seed, nothing in the Start menu or on the Desktop; they stay in New From Template. Make App is for the user's projects.

### F10 decisions (2026-09-23, Wrench F10 Make App — the plan was silent or overridden)

- **A made app is a droplet.** Make App writes a snapshot of the project
  (saved or not) into `/Home/Library/Scripts/Droplets/<Name>.wrench`,
  stamped `creator: droplet:<Name>` with `icon`, `startMenu` and `madeFrom`
  (the project's inode) on the record. `droplets.ts` registers `.wren` and
  `.wrench` files through one path; the folder watch and the removal path
  (the file leaving the folder) are shared.
- **Start menu = a real top-level entry.** A made app registers with category
  `app` (it shows at `/Apps/<Name>.app`, so the Start menu, Filer's Apps
  folder and Pin to Taskbar all see it); unchecking Start menu keeps it in
  Start ▸ Droplets only. Desktop = an alias to the made app's file.
- **Dialog fields are the ones pc has a referent for:** name (file stem,
  Start-menu label, registry id; must not collide with another app's
  label), icon (a grid of 40 system icons on the existing `ToolPalette`),
  Start menu, Desktop shortcut. No version tabs. Name and icon are project
  properties (`ProjectInfo.icon` is new), so re-making remembers them.
- **Re-make updates in place** (found by `madeFrom`; same inode, same id, so
  pins and aliases keep working). **Uninstall** is a button on the same
  sheet: the file and its Desktop shortcut go to the Trash, and the folder
  watch unregisters it.
- **Open in Wrench** (icon menu on the file, its `/Apps` entry and its
  Desktop shortcut) opens the project it was made from, or the app's own
  file when that project is gone; Wrench now saves a project's body only,
  so editing a made app's own file keeps its stamp and icon.
- **Made apps never carry the debugger**: `RunInfo.mode: "app"` creates the
  VM with no debug engine. In the IDE the line hook is now installed only
  while something can stop (a breakpoint, a step, Break, an error stop):
  `wren_host.c` arms the error hook for every debugged interpret, and the
  interrupt hook installs the line hook when a Break or a breakpoint
  arrives mid-run. V8: an IDE run with no breakpoints went from +44–95% to
  ~0% on loop- and call-heavy code.
- **Lifecycle:** one run per launch under the made app's own id (windows,
  taskbar, timers); a second launch raises its forms; the run ending (last
  form unloaded, `Program.end()`, End) quits the app; a compile error says
  why in an alert first. `System.print` has nowhere to go and is dropped.
  No scripting verbs yet (`registerDynamicApp` has no `verbs`).

### 2026-09-23 — Full modernization (Eric)

- Eric's decision, and the principle behind it: **don't implement things just
  for VB6 nostalgia when there's a clearly better way.** Keep what VB6 got
  right.
- The runtime API (M1), control naming (M2) and the designer (M3) are
  modernized as § Modernization lays out, and so are the rewritten F11, F12,
  F15 and F16. § What stays records the VB6 designs that remain.
- **No invisible form controls; non-visual services are code APIs**
  (orchestrator amendment, same day). Timer and CommonDialog leave the
  Toolbox and become `Timer.every`/`Timer.after` and `Dialog.openFile`/
  `saveFile`/`pickColor`/`pickFont`. The component infrastructure
  (`controls/component.ts`, the 32×32 design tile, `ControlType.visual`) is
  deleted with them. No planned phase may add an invisible control, and F16
  binds data in code with no Data control.
- **No backwards compatibility** (Eric, same day): Wrench is a new product
  with no installed base. Nothing is migrated, there are no code rewrites or compatibility
  shims, and no deprecated aliases are kept. Replaced APIs are deleted, and
  samples, help and tests are rewritten. M1.0 deletes the existing
  version 1→2→3→4 upgrade paths. The loader reads only the current format,
  and `version` is kept only to reject any other version with a clear error.
  This supersedes every earlier format-migration line in this plan, which
  stay in place marked as superseded: § Document model's "migrate by
  `version`", F7's "version 2 → 3", F7's file format 3 bullet, and F8's
  file format 4 adoption. It also covers the "older files load unchanged"
  notes on optional fields (F3 Lock Controls, Outline lock/eye, F7
  StartUpPosition, F8 Anchor): those fields keep their defaults, but not as
  compatibility.
- **Bill Splitter replaces Tip Calculator** (Eric, same day): a full sample
  in the modernized API with line items, who-had-what, shares and fixed
  amounts, tax, pre- or post-tax tip, and cent-exact rounding. It ships with
  M1.
- Order: M1 → M2 → M3, starting once F6, F11 and F17 land. M3a (designer
  panels, keys, folding, Object Browser) may run beside M1, and M3b folds into
  M1 or waits for M2. F10 runs after F19 (#1084) merges and never beside M1
  or M2 (see the roadmap for that collision).

### 2026-09-24 — Bindings are generated from TypeScript; the Coverage track is resequenced (Eric)

- **The directive: no bespoke API wrappers — every Wren binding is
  generated from the TypeScript source.** Three rules follow, recorded in
  [2026-09-23-wren-bindings-generation.md](./2026-09-23-wren-bindings-generation.md)
  § 0 and restated in the Coverage track's principles: (1) **no backwards
  compatibility**, including Scribe droplet signatures — the
  `bindings.test.ts` droplet golden set is deleted and samples, Help
  examples and droplets are rewritten to the generated API; (2) **JSDoc
  `@wren-*` tags resolve every ambiguity** (naming, readable-property
  pairing, blocking/async, callback lifetime, enum mapping, hiding,
  designer metadata) — never a side table or config file; the complete
  vocabulary is that plan's § 5.4; (3) **no bespoke code** — the only
  hand-written code is the generator and API-agnostic runtime
  infrastructure; a case that cannot be generated is an open question for
  Eric, with no escape hatch.
- The 2026-09-23 bindings recommendation (hand-authored typed descriptors)
  is reversed in spirit: the descriptor DSL stays as the generator's
  intermediate representation, emitted into committed `js/wren/generated/`
  modules (one file per class); every authored descriptor, `build` and
  `.host.ts` from bindings phases 0–3 is deleted and regenerated, with no
  compatibility layer.
- **When bindings are generated — Option C:** in each PR the author runs
  the generator and commits its output; a `--check` gate in `bun run
  typecheck` fails a stale PR and any generation error; after merge a
  workflow modelled on `rebuild-catalogs.yml` regenerates on `main` **and
  `wrench-integration`** and pushes a `chore:` commit only if the output
  changed (deploy-key push; the ruleset's deploy-keys bypass must cover
  `wrench-integration`).
- **The seven Coverage-track decisions:** (1) drawing v2 measures the
  C-shim numeric-slot route and retained scene handles first, then decides
  from the numbers; (2) games are ordinary form projects with a `Canvas`
  control (the game category is Make App metadata); wallpapers and
  screensavers are a project with one form whose content is a full-desktop
  `Canvas`, run behind or over the desktop by Make App — no code-only
  project kind, no `Layer` class; (3) scripting verbs live in a dedicated
  `Verbs` class in a module; (4) `Net.fetch` has parity with TypeScript
  apps, no per-app permission prompt; (5) one phase at a time, sequential,
  generator first; (6) `DocumentTabs` and `Link` are controls; (7) the
  coverage report is informational only, never a gate.
- The Coverage track's C-phases become G0–G8 (generator, widgets + generic
  host, chrome/data/content annotation, made-app contract, drawing v2,
  visual kinds, services II in four sub-phases, documents, the report), 11
  phases / ~19 PRs in one sequence; schedule in that plan's § 6.
