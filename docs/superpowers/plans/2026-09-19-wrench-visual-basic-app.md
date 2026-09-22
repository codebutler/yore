# Wrench — a Visual Basic–style form designer and runtime

**Status:** draft, awaiting review
**Date:** 2026-09-19
**Origin:** new app; no existing issue (searched `visual basic`, `form designer`, `RAD`, `hypercard` — nothing open or closed)
**Depends on:** [DockLayout D0](./2026-09-19-dock-layout.md) and **DocumentTabs T0** (same doc) — both land first (decision, Eric, 2026-09-19); Wrench never builds its IDE on nested SplitViews.
**Sequencing:** [wrench-roadmap.md](./2026-09-19-wrench-roadmap.md) — shared infrastructure lands first, each piece proven on an existing app (Scribe, Burst, Terminal, Slide…); the phases below start after that and mostly assemble.
**Parity checklist:** [wrench-vb6-parity.md](./2026-09-19-wrench-vb6-parity.md) — every VB6 / AvaloniaVisualBasic6 feature mapped to a phase. Phases below are the summary; that file is the scope of record.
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
  collides with the one-window-per-inode document machinery (a `.vbp` plus
  loose `.frm` files would).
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
- **Run interprets on a worker, one worker per VM** (roadmap **W1**). F4 does
  not ship a main-thread Run. Arbitrary Wren can loop, and `js/wren/index.ts`
  today serializes interprets across every VM, so a UI-thread handler — or one
  blocked in `MsgBox.show` — would freeze the desktop and every other Wren VM
  (Scribe's REPL, droplets, Slide buttons). That conflicts with the worker
  rule for work that can block the main thread. The code tab can land with
  I1; Run stays gated on W1. W3's watchdog rides on W2 after that.
- **Renaming a control does not rewrite code** (VB6 behavior). Its old
  handlers stay in the text as ordinary methods that no event reaches; the
  Procedure dropdown lists them under `(General)`.

## No non-goals

Decision (Eric, 2026-09-19): everything previously listed here is in the
plan. Each item is scheduled below and detailed in the parity checklist.

| Was a non-goal | Now |
|---|---|
| Debugger (Break, Step, breakpoints, Locals, Call Stack) | **F18**, on Track **W2** (forked Wren VM with a debug hook) |
| Wren off the main thread; loop watchdog | Track **W1** (gates F4 Run; one worker per VM), **W3** |
| MDI child windows | **F14** (`MdiArea` in that PR — app-specific, no prior consumer; Tabbed/MDI option) |
| Multiple projects in a group; References / Components / Add-Ins | **F12** |
| Control arrays | **F11** |
| Print | **F13** |
| Data binding, OLE container | **F16** |
| ActiveX → UserControls + control packs | **F15** |
| `.frx`, VB6 export | **F9** (import *and* export) |
| Twips / ScaleMode, Flat/3D Appearance, RightToLeft, Help context ids, Drag*/Link* | **F17** fidelity pass |
| VB string/math library | **F5** (`Vb` Wren module) |
| Collaboration (YoreLink) | **F19** |
| Slide handles / Burst panels onto the new widgets | roadmap **I8** (Burst), **I14** (Slide) |

A real BASIC dialect stays rejected (decided 2026-09-19): Wren only.

Three VB6 properties have no referent on any modern platform — `Palette`,
`PaletteMode` (256-color hardware palettes) and `NegotiatePosition` (OLE
in-place menu merging). They are **omitted** from Properties and the object
model. `.frm` import stores their raw values in `vbPassthrough`, an object
on the form and on each control (`Record<string, string>`: keys are the
`.frm` property names, values are the raw right-hand side, including any
other no-referent keys the importer does not understand). `parseForm`
migration: a document whose form or control omits the field receives
`vbPassthrough: {}` there. Keys inside the object are preserved verbatim;
`parseForm` does not treat them as control types and does not reject them.
`serializeForm` always emits the field, keys sorted, including `{}`, so an
export has the bytes to write back and version-history diffs stay stable.
Designer edits never read or write it. F9's exporter emits one `.frm` line
per entry and emits nothing the map does not hold.

**No dead UI** still holds: a menu item, toolbar button, or Options checkbox
appears in the phase that makes it work, not before.

## Document model

One userFS record per project: `type: "wrench"`, `creator: "wrench"`, display
name `Untitled.wrench`, body = **pure JSON** (decided 2026-09-19; code is a
string field):

```jsonc
{
  "version": 1,
  "form": {
    "name": "Form1",              // identifier; exposed to code as `Me`
    "caption": "Form1",
    "width": 480, "height": 320,  // client area, px
    "resizable": true,
    "backColor": null,             // null = theme
    "vbPassthrough": {}            // raw .frm keys; see above
  },
  "controls": [
    { "id": "c_9f2", "type": "button", "name": "Command1",
      "x": 40, "y": 60, "width": 100, "height": 30,
      "tabIndex": 0,
      "props": { "caption": "Command1", "enabled": true, "visible": true },
      "vbPassthrough": {} }
  ],
  "code": "class Form1 is Form {\n  construct new() {\n    super()\n  }\n}\n"
}
```

- `id` is stable identity (selection, `each()` retention, undo); `name` is the
  user-facing, code-facing identifier. Array order is z-order.
- `js/apps/wrench/form-model.ts` — pure, bun-tested: `parseForm` (validate +
  migrate by `version`, reject unknown control types with a readable error),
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

Wrench type names are plain (override 2 and F3's decisions); the VB6 class
column is what F9's `.frm` import maps through `migrateControlType`.

| Phase | Wrench type (id · default names) | VB6 class | Toolkit widget | Default event |
|---|---|---|---|---|
| F1 | Label (`label` · `Label1`) | Label | `Label` | `Click` |
| F1 | Button (`button` · `Button1`) | CommandButton | `Button` | `Click` |
| F3 | TextBox (`textbox` · `Text1`; + MultiLine) | TextBox | `Input` / `TextArea` | `Change` |
| F3 | GroupBox (`groupbox` · `Group1`) | Frame | `Fieldset` + `Legend` (visual only) | — |
| F3 | CheckBox (`checkbox` · `Check1`) | CheckBox | `Checkbox` | `Click` |
| F3 | RadioButton (`radio` · `Radio1`) | OptionButton | `Radio` (one group per form in v1) | `Click` |
| F3 | ComboBox (`combobox` · `Combo1`) | ComboBox | `Select` | `Change` |
| F3 | ListBox (`listbox` · `List1`) | ListBox | `SelectList` | `Click` |
| F3 | HSlider (`hslider` · `HSlider1`) | HScrollBar | `Slider` | `Change` |
| F3 (I13) | VSlider (`vslider` · `VSlider1`) | VScrollBar | `Slider().vertical()` (min at the bottom — see Decisions log) | `Change` |
| F3 | Image (`image` · `Image1`) | Image | `Image` (VFS path via `pickPath`) | `Click` |
| F3 | ProgressBar (`progressbar` · `Progress1`) | ProgressBar (MSComctl) | `Progress` | — |
| F5 | Timer | Timer | none; design tile is `Icon` in a `Box` | `Timer` |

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
  category: string;       // Categorized mode; Alphabetic ignores it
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
- `category` and `description` live on `PropMeta`, so every `PropSpec`
  variant carries them. The grid offers Alphabetic / Categorized
  (collapsible) and a description pane under a splitter, and keeps the same
  property selected when the object changes.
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
  with an SVG icon and a tooltip. F6's menubars are the *user's form's*
  menus (Menu Editor, run-time menubar), not the IDE's.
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

`js/apps/wrench/runtime.ts` (orchestration) + `prelude.ts` (pure Wren source
generation, bun-tested as strings).

1. **Run** snapshots the current model (unsaved edits included), then mounts a
   second window: `mountToolkitWindow({ app: "wrench", title: form.caption,
   width, height, noResize: !form.resizable, … }, (win) => buildRunView(win,
   snapshot))` — Slide's peer window is the precedent for a data-built
   transient window. `buildRunView` calls the same `buildControl(spec, "run")`
   the designer uses, placed with `absolute()`.
   **Sizing:** `form.width/height` are the *client area*, but window
   `width`/`height` are frame dimensions (Slide's Play mode adds `+16`/`+44`
   by hand; `exactInitialSize` only disables grid rounding, and `aspectBody`
   locks a ratio — neither sizes the body). Do not copy Slide's magic numbers.
   F4 adds a body-sized mount option (or a `Window` command that sets the
   content size) in `js/gui-app.ts`/`app-mount.ts`, and the fidelity check
   asserts the run window's content box equals `form.width × form.height`.
2. **VM:** one `createVM` per run (`js/wren/index.ts`) with the standard
   stdlib plus Wrench host methods. The generated prelude defines a `Control`
   class over `Host.callJSON("wrench.get" | "wrench.set" | "wrench.call", json)`
   and one module variable per control and for the form. `Host.call` accepts
   only strings (`vendor/wren/wren_host.c`); `Host.callJSON` (`js/wren/stdlib/host.wren`)
   stringifies the argument before that foreign call and parses the result, so
   `wrench.get` / `wrench.set` / `wrench.call` receive the JSON payload:

   ```wren
   var Command1 = Control.new("c_9f2")
   var Text1    = Control.new("c_a01")
   var Me       = FormObject.new()
   ```

   Property getters/setters are generated from each control's `PropSpec[]`, so
   the Properties pane and the object model cannot disagree. Values cross the
   string bridge as JSON. Methods beyond props: `setFocus()`,
   `List.addItem/removeItem/clear`, `Me.close()`, `Me.caption=`.
   VB-flavored dialogs are classes with static methods. Wren cannot call a
   module variable as `MsgBox(text)` (a function value needs `.call(...)`, and
   a class is not invoked that way), so the prelude defines `MsgBox.show(text)`
   → `Dialog.alert` and `InputBox.show(prompt)` → `Dialog.prompt`. F5 extends
   `MsgBox.show` with buttons, icons, and results.
3. **Compile:** after the prelude, interpret the form's text as-is, then
   `Me = Form1.new()`. `Form` is the prelude's base class (caption, show/hide,
   close, …) and defines `construct new()`. Wren does not inherit constructors:
   a `class Form1 is Form` with no `construct new()` makes `Form1.new()` fail
   because the Form1 metaclass does not implement `new()`. Every generated or
   recovered form class — blank drafts, `ensureHandler`'s recreated shell, F9
   imports — therefore contains:

   ```wren
   construct new() {
     super()
   }
   ```

   A compile error blocks Run (VB6 behavior) and is reported at its real line.
   The user's text is interpreted unmodified, so the constructor lives in the
   stored source and the only line offset is none.
   **Dispatch — the one narrow seam:** `fire(control, event, args)` where
   `args` is that event's parameter list in stub order. `Click` has zero
   parameters; `MouseDown` is `(button, shift, x, y)` (parity § events). If
   `handlersFor` has no `<Control>_<Event>` the JS side no-ops without touching
   the VM; otherwise it interprets one call with one Wren literal per argument:

   `vm.interpret("Me.Command1_MouseDown(" + args.map(encodeWrenLiteral).join(", ") + ")")`

   `encodeWrenLiteral` emits `1`, `"x"`, `true`, or `null`. The handler's arity
   matches the stub `ensureHandler` inserted. Fires are serialized through a
   pending chain (Slide's `createScriptSession` pattern): a handler suspended
   in `MsgBox.show` cannot be re-entered; later events queue, Timer ticks
   coalesce.
4. **Lifecycle events:** `Form_Load` after mount, `Form_Unload` on close
   (before VM dispose; dispose chains after the last pending run). These
   names are the `Form` object, the same strings `handlersFor` and
   `ensureHandler` use. They do not incorporate `form.name`, so a form
   named `Form1` still runs `Form_Load`, never `Form1_Load`.
5. **Timers** go through `getProc("wrench").setInterval` so `killApp` /
   `maybeQuit` sweep them even if Stop never runs.
6. **Errors:** `onError` → Output line with the real source line; the outline
   names the procedure; clicking jumps the editor there. The failing handler
   aborts; the run continues (F4 adds the End / Continue / Show Code dialog).
7. **Stop** = close the run window = dispose VM + timers + instances. Closing
   the designer window stops its run first. Only one run per designer window.
8. Design-window state is untouched by a run: the runtime works on the
   snapshot and its own widget instances.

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

**F2 — Properties.** `PropertyGrid` widget (Alphabetic/Categorized,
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

**F5 — Object model depth + editor.** Wrench's completion scope and
diagnostics wiring (the `CodeEditor` capabilities themselves land in roadmap
I1a/I1b on Scribe; the syntax check in I2), bookmarks, Insert File; Timer, CommonDialog; key/mouse/focus events; `default`/
`cancel` buttons, `&` access keys; list methods, `setFocus`, `move`, `zOrder`;
tab-order overlay; `MsgBox.show` with buttons/icons/results, `InputBox.show`, `App`,
`Screen`, `Vb`/`Key` constants; **Immediate window** (print sink + REPL into
the run VM), **Watches**, **Object Browser** (hoists Scribe's dictionary
builder to `js/scripting/`); samples gallery.

**F6 — Menus.** `menus[]` on the form; Menu Editor dialog; live design-time
menubar; run-time menubar; `Name_Click`; `PopupMenu`.

**F7 — Projects.** `forms[]` + `modules[]` in the one document; Project
Explorer panel; Add/Remove Form and Module; startup object (form or
`Main.run()`); Project Properties; `Show([modal])`/`Hide`/`Close` across
forms; Form Layout panel; one `DocumentTabs` tab pair per form + one per
module. Format migration `version: 1 → 2`.

**F8 — Containers + graphics.** Real parenting in the model and in
`DesignSurface` (nested surfaces; draw-into, drag-into/out-of; children follow
move/visible/enabled; OptionButtons group per container); PictureBox (container
+ closed drawing scene + `Paint`); Shape; Line; VFS-backed FileList/DirList.
The vertical `Slider` orientation it needs landed with VSlider (I13).

**F9 — VB6 `.frm` import.** Pure, bun-tested parser for the design block
(nested `Begin…End`, twips ÷ 15, `&H…&` colors with system colors → theme
tokens, fractional font sizes, unknown controls → placeholders); original code
imported as a comment block. Must load real VB6 files — the reference's own
loader cannot. VB's class names map to Wrench's types through
`form-model.ts`'s `migrateControlType` alias table (bun-tested): CommandButton
→ `button`, TextBox → `textbox`, Frame → `groupbox`, CheckBox → `checkbox`,
OptionButton → `radio`, ComboBox → `combobox`, ListBox → `listbox`,
HScrollBar → `hslider`, Image → `image`, ProgressBar → `progressbar`, Label →
`label`. VScrollBar gets `vslider` when that control exists; until then it
imports as a placeholder.

**F10 — Make App.** **Generalize droplets** (decided 2026-09-19): extend
`js/scripting/droplets.ts` so a droplet is a Wren script *or* a Wrench
project — one registration path (`registerDynamicApp`), one lifecycle
mapping, one Start-menu/Filer story. A made app launches straight into run
mode with no IDE. Wrench's runtime (`prelude`, `run-view`, control registry)
moves to a shared `js/wrench-runtime/` so the droplet host can import it
without a cross-app import.

**F11 — Control arrays.** `Index`; array-aware naming, copy/paste prompt,
handler signature, `load`/`unload` at run time; Properties + Object dropdown
show `Command1(0)`.

**F12 — Project groups + References / Components / Add-Ins.** `projects[]`;
References scopes completion and the Object Browser; Components manages
Toolbox packs; the IDE publishes `wrench.*` scripting verbs and Add-In Manager
loads Wren add-ins against them.

**F13 — Print.** Toolkit "print a widget subtree" capability on
`sdk/platform/print.ts` (roadmap I15, proven on an existing app first);
File ▸ Print / Print Setup; `PrintForm`; `Printer` object.

**F14 — MDI.** `MdiArea` is app-specific (roadmap exception: no existing app
has an MDI surface, so the widget lands in this PR with F14 as its consumer,
not as a Track I row). Options ▸ Tabbed / MDI for the IDE's document area;
MDIForm + `MDIChild` forms at run time; Window menu (Cascade, Tile, Arrange
Icons, window list); menu `WindowList`. Cascade/tile geometry is a tested
leaf in the same PR.

**F15 — UserControls.** UserControl designer on `DesignSurface`; exposed
properties/events/methods; packs under `/Home/Library/<App>/Controls/`,
surfaced through Components.

**F16 — Data + OLE.** Data control and bound controls over VFS table sources;
OLE container over Quick Look renderers.

**F17 — Fidelity pass.** ScaleMode/twips, Flat/3D Appearance, RightToLeft,
HelpFile + HelpContextID + What's This, drag-and-drop properties/events,
Link* over the bus.

**F18 — Debugger.** Needs Track W2. Debug menu, gutter breakpoints, stepping,
Locals, Call Stack, Quick Watch, data tips; Break (Ctrl+Break) and the runtime
error dialog's **Debug** button become real.

**F19 — Collaboration.** YoreLink session over the project model (Y.Doc) with
`y-codemirror` for code; peers read-only until a verified host is present;
same `ShareStatus` spine as Text.

**Still deferred (small, unscheduled):** editable ComboBox style, Quick Info /
Parameter Info, Go to Definition.

## Acceptance matrix

| Area | Check | How |
|---|---|---|
| Geometry | snap, clamp, 8-handle resize, min size, marquee, align | `bun test` geom |
| Model | parse/serialize round-trip, migration, naming, identity retention | `bun test` |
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
tabs on top · Toolbox is a closable dock panel (Burst's tool strip stays fixed
chrome) · `DesignSurface` is proven on **Slide first** · no BASIC dialect ·
no-referent VB6 properties omitted, pass-through on import · `codebutler/wren`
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
   `CommandButton`/`commandButton`/`command-button` names, and F9's `.frm`
   import maps VB's `CommandButton` to `Button` through the same table.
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

### I13 decisions (2026-09-22, vertical `Slider` + VSlider)

- **Orientation is declared state.** `Slider.vertical()` /
  `.orientation("vertical")` sets `ControlState.orientation` and
  `aria-orientation` together. Renderers realize a genuinely vertical
  control — the DOM renderer a native range in vertical writing mode, the
  Skia renderer transposed track/thumb geometry and pointer fraction — never
  a rotated horizontal one.
- **Min is at the bottom** (a fader), and keys are the same in both axes:
  Up/Right increase, Down/Left decrease, PageUp/PageDown, Home/End. There is
  **no `inverted` flag**: nothing needs top-is-min yet, and a native range
  with min at the top moves its thumb with the arrow keys (Up decreases),
  which would split the key contract per orientation. VB6's VScrollBar has
  Min at the top; Wrench's VSlider deliberately does not follow it. An
  `inverted` flag comes with a caller that needs top-is-min, with keys that
  follow it.
- **No wheel.** The horizontal Slider takes no wheel input in either
  renderer (Chromium's native range ignores it), so the vertical one does
  not either.
- **VSlider** mirrors HSlider: the same Min/Max/Value/SmallChange/LargeChange
  props (`SLIDER_PROPS`), `Change` default event, `Scroll` on drag, default
  20 × 120, min 14 × 30, icon `wrench-vslider` (HSlider's transposed).
  LargeChange is stored but, as on HSlider, not yet wired: the toolkit's
  Page step is a tenth of the range.

