# Wrench — VB6 feature parity checklist

**Issue:** #2700
**Status:** draft, companion to [the Wrench plan](./2026-09-19-wrench-visual-basic-app.md)
**Date:** 2026-09-19
**Modernization (2026-09-23):** VB6 is copied only where its design is still the best one. Rows touched by that decision say **Kept**, **Replaced** or **Dropped**, with the reason. The phases are M1 (runtime API), M2 (per-form names) and M3 (designer), detailed in [the Wrench plan § Modernization](./2026-09-19-wrench-visual-basic-app.md#modernization-m-phases-decided-2026-09-23). Two standing rules: **no invisible form controls** (non-visual services are code APIs), and **no backwards compatibility** (Wrench is a new product: replaced APIs are deleted, nothing is migrated).
**Reference:** [BAndysc/AvaloniaVisualBasic6](https://github.com/BAndysc/AvaloniaVisualBasic6) @ `750942e` (2024-11-17), read in full (IDE + Runtime + Standalone + tests); plus real VB6 where that project is itself a stub.

Read-only provenance: nothing is copied from it (it ships Microsoft's icons and
an MS Sans Serif clone; Wrench uses Yore's icon sets, tokens, and fonts), and
the upstream project is not to be contacted.

## How to read the reference

It is a faithful *shell* with a narrow working core. Its menus are the full
VB6 menus, but most items are dead, greyed, or "not yet implemented" boxes.
What genuinely works: dock layout with closable panels, MDI document windows,
draw-to-create + single-select + 8-handle resize on an 8px grid, z-order,
Center in Form, a Properties window (Alphabetic/Categorized, description pane,
color/font/enum/bool/string-list editors), a functional Menu Editor dialog,
Add Procedure, double-click → event stub, its own VB6-format project save/load (Wrench has no `.frm` import or export — dropped 2026-09-22),
Run/End/Restart, a compile check before Run, a VB6-styled runtime error
dialog, and Make EXE. Its interpreter parses most of VB6 and executes little
(7 builtin functions; sub parameters are never bound; no `Debug.Print`
target; menus never render at run time; Frames cannot contain controls; no
multi-select, nudging, designer clipboard, or designer undo).

So the target is **VB6 as the reference *intends* it**, not the reference as
built. Columns: **Ref** = state there (✔ works · ◐ partial · ✘ stub/missing);
**Wrench** = phase. **There are no non-goals** (decision, Eric, 2026-09-19): every row is scheduled, unless a later decision marks that row dropped. Where a VB6 concept has no referent on any modern platform (`Palette`, `PaletteMode`, `NegotiatePosition`) it is **omitted** from Properties and the object model (decided 2026-09-19).

## 1. Shell

| Feature | Ref | Wrench |
|---|---|---|
| Menu bar: File Edit View Project Format Debug Run Tools Window Help | ◐ (mostly dead items) | **F1** `MenuButton` menubar; every item wired or absent — no dead items; the Debug menu appears with F18 |
| Standard toolbar (new/open/save, clipboard, undo/redo, run/end, panel toggles) | ◐ | F1–F4 as the actions land |
| Position + size readout for the selection | ✔ (toolbar) | F1 (status bar) |
| Title shows project + `[design]` / `[run]` | ✔ | F4 (`win.setTitle` suffix) |
| Show/hide toolbar | ✔ (not persisted) | F3, persisted |
| Startup: New Project dialog | ✔ | New / Examples / Existing / Recent tabs; shown on a cold launch with no drafts to restore (drafts still win), from New… and the toolbar; "Show this dialog at startup" in the dialog and Options |
| Recent projects | ✘ | F1 (shared document recents) |
| Print / Print Setup | ✔ | **F13** — title menu Print… (Form Image / Code / Form As Text; toolbar + Ctrl/⌘+P) and Print Setup… (orientation, margins); `printForm()` **kept**. **Replaced (M1.13):** the `Printer` stream (`print`/`newPage`/`endDoc`/`killDoc`/`page`, Font keys) becomes `Printer.print(doc)` over a `PrintDocument` value built in Wren. A document is data, so it cannot be left half-sent when the program ends |
| Help ▸ Contents | ✘ | F1 `help.md`; F5 adds the object-model reference |

## 2. Docking & documents

| Feature | Ref | Wrench |
|---|---|---|
| Tool panels around a document area, draggable splitters | ✔ | DockLayout **D0** |
| Close panel, reopen from View | ✔ (Toolbox reopens on the wrong side) | D0 (`lastPosition` restores the right place) |
| Re-dock by drag with guides, tab panels together | ✘ (Dock lib could; disabled) | D0 |
| Float / auto-hide | ✘ (forced off) | D2 / D1 |
| Layout persistence | ✘ | D0 |
| Documents as MDI child windows; Cascade / Tile / Window list | ✔ | Tabs only. MDI **dropped** (Eric, 2026-09-22): no MDI IDE mode, no `MDIForm`/`MDIChild` at run time. |
| Window ▸ Split (two views of one module) | ✘ | dock-layout **D4** (split document groups) |

## 3. Designer

| Feature | Ref | Wrench |
|---|---|---|
| Click toolbox, drag to draw | ✔ | F1 |
| Click without drag → default size | ✘ | F1 |
| Double-click toolbox → add centered | ✔ | F1 |
| Sticky tool (ctrl-click in VB6) | ✘ | F3 |
| Single select; click form selects Form | ✔ | F1 |
| Shift-click multi-select, marquee | ✘ | F1 |
| Move (one gesture, not select-then-drag) | ◐ | F1 |
| 8 resize handles, min/max respected | ✔ | F1 |
| Form resize from right/bottom/corner | ✔ | F1 |
| Grid: visible dots, snap | ✔ (8px, fixed) | F1 (10px); configurable in Options **F3** |
| Snap rounds to nearest (ref floors) | ✘ | F1 |
| Arrow-key nudge; ctrl = 1px; shift = resize | ✘ | F3 |
| Delete | ✔ | F1 |
| Cut/Copy/Paste/Duplicate controls | ✘ | F3 |
| Designer undo/redo | ✘ | F2 |
| Bring to Front / Send to Back | ✔ | F3 |
| Format ▸ Align (lefts/centers/rights/tops/middles/bottoms/to grid) | ✘ | F3 |
| Format ▸ Make Same Size (width/height/both), Size to Grid | ✘ | F3 |
| Format ▸ Horizontal/Vertical Spacing (equal/increase/decrease/remove) | ✘ | F3 |
| Format ▸ Center in Form | ✔ | F3 |
| Format ▸ Lock Controls | ✘ | F3 (form-level flag; DesignSurface `locked`) |
| Tab order | ◐ (TabIndex property only) | F5 (property + click-to-number overlay). **Kept**: the Tab Order view is still the fastest way to fix focus order |
| Containers: draw *into* Frame/PictureBox; children move/hide/disable with parent; OptionButtons group per container | ✘ (flattened at every layer) | **F8** |
| Layout containers (`Row`/`Column`, working names) + edge anchors — beyond VB6 (added 2026-09-22) | ✘ (VB6 has neither) | **F8** (landed: Sizing Fixed/Fill/Grow, WinForms-style Anchor, Form_Resize) |
| Control arrays (`Index`) | ✘ | **Replaced, not ported (F11)** — shared handlers picked per event in Properties (one `Event` with `e.sender`), a `Group` property (`this.group("digits")` is a List), and controls made in code (`Button.new()`, `this.add`, `remove`, `onClick {|e| … }`) |
| Context menu: Cut Copy Paste Delete · Bring/Send · View Code · Align to Grid · Properties | ◐ | F3 |
| Double-click control → default event handler; form → `Load` | ✔ (uses first-declared event, emits no args) | F4 (registry names the default event; stub has its parameters). **Kept**: the fastest route from a control to its code. Closures (`onClick { }`, M1.1) sit beside the stubs |
| Typing with a control selected edits the sticky property (Caption) | ✔ | F2. **Kept**; the sticky property is `Text` now (M1.9, no `Caption`) |
| Live menu bar on the design form | ✔ | **F6** — the designed form's titlebar chevron (pc has no menubars); pressing its title shows the menu, a pick opens the item's handler |
| Design render = real controls | ◐ (bitmap snapshots) | F1 (real widgets under a capture layer) |
| Name validation: non-empty, unique, identifier | ✔ | F2 |

## 4. Properties window

| Feature | Ref | Wrench |
|---|---|---|
| Object dropdown (bold name + type) | ✔ | F2 |
| Alphabetic / Categorized tabs, collapsible categories | ✔ | one alphabetical list, `(Name)` first — the toggle was dropped (Eric, 2026-09-22) |
| Description pane with splitter | ✔ | F2 (`description` on `PropSpec`) |
| Sticky selected property across controls | ✔ | F2 |
| Editors: text, number | ✔ | F2 |
| Bool as True/False dropdown; enum as `n - Name` dropdown | ✔ | F2. **Replaced (M3):** enum rows show plain words (`Sizable`), not VB's `2 - Sizable`. The number was VB's storage detail, and the stored values are already words |
| Color: swatch + hex + popup with **Palette** and **System** tabs | ✔ | **F3** `ColorPicker` popover — Palette grid + **Theme** tab (Yore tokens) + hex. Closes CLAUDE.md's `<input type="color">` gap; replaces the native input everywhere (roadmap I9). **Kept** in Properties; the separate Color Palette panel is **dropped** (§12) |
| Font dialog (family/style/size) | ✔ | F3 — `font` kind → dialog over the vendored font list + size/bold/italic/underline. **Kept**; code sees one immutable `Font` value instead of five flat properties (M1.15) |
| String list `(List)` multiline popup | ✔ | F3 — `list` kind |
| Picture / file picker | ✘ | F3 — `path` kind via `pickPath` |
| Multi-select editing, mixed values | ✘ | F2 |
| Invalid value → message, revert | ✔ | F2 |

## 5. Code editor

| Feature | Ref | Wrench |
|---|---|---|
| Syntax highlighting | ✔ | F4 (Wren, existing) |
| Object / Procedure dropdowns | ✘ (hardcoded "Form"/"Load") | F4. **Kept**: still the best way to discover which events an object has |
| Full Module View / Procedure View toggle, procedure separators | ✘ | F4 built both. **Procedure View dropped (M3):** code folding (`CodeEditor.foldRanges`, fed from the outline) and the Outline panel's code mode do the same job without a second editing buffer. Full Module view and procedure separators stay |
| Auto event stubs, navigate if present | ✔ | F4 |
| Add Procedure dialog (name, kind, scope) | ✔ | F4 — kinds map to Wren: method / getter / setter / static |
| Find / Replace / Find Next | ◐ | Shared `CodeEditor` search is roadmap **I1a** (re-vendor, OS-chrome panel, `.openSearch()` / `.findNext()` / `.findPrevious()`). **F5** only wires Wrench's Edit menu and Options to that API |
| Indent / Outdent, auto-indent, tab width | ✔ / ✘ | F5 + Options |
| Insert File… | ✔ | F5 (`pickPath` → insert) |
| Bookmarks | ✘ | F5 — toggle / next / previous / clear, gutter marks (on the I1 gutter) |
| List Members / Complete Word | ✘ | F5 (`CodeEditor.completions`) |
| Quick Info / Parameter Info | ✘ | Hover docs at design time: **M3** (the data-tip channel answered from the object model). Parameter Info stays deferred |
| Auto Syntax Check on leaving a line | ✔ (modal box) | **F5 spike**: compile-without-run by wrapping the module in an uncalled `Fn.new { … }` in a scratch VM → `CodeEditor.diagnostics`. If the wrap trick fails, syntax errors surface at Run only. Never a modal box |
| Line numbers, gutter | ✘ | F4 |
| Go to Definition / Last Position | ✘ | Go to Definition for the project's own code: **M3** (from `outline()`). Last Position stays deferred |
| Object Browser (F2) | ✘ | F5 built it. **Dropped (M3)** once hover docs and Go to Definition land. Completion carries every member's description, Help ▸ Wren (#1077) ships generated, searchable references for Wren, the desktop stdlib, Wrench and the scripting verbs, and the Outline covers this project |

## 6. Project system

Single-file project: the `.wrench` document grows `forms[]` and `modules[]`, so
"multiple forms" never collides with one-window-per-inode. (A project of loose
files would need multi-file windows — dropped, decided 2026-09-19.)

| Feature | Ref | Wrench |
|---|---|---|
| Project Explorer panel (tree, View Code / View Object, folders toggle) | ✔ | **F7** |
| Add Form | ✔ (context menu only) | F7 (Project menu + explorer) |
| Add Module (code-only) | ✘ | F7 |
| Add Class Module | ✘ | F7 — same thing in Wren: a module *is* classes |
| Remove form/module (with confirm) | ◐ (no confirm) | F7 |
| Startup object: a form, or `Main` | ◐ (forms only) | F7 (`Main.run()` in a module) |
| Project Properties: name, description, startup, icon | ◐ | F7 |
| Multiple projects in a group | ✔ | **Replaced (F12):** no `projects[]` groups. A project imports another project as a library with Wren's `import "<path>.wrench" for …` (needs a module loader in pc's Wren bridge) |
| Project templates (Standard EXE + 11 unsupported) | ◐ | Blank Project + the Examples tab (every sample); no fake entries |
| Save Changes prompt | ◐ (no dirty tracking) | F1 (document-window machinery) |
| References / Components / Add-In Manager dialogs | ✘ (decorative) | **Replaced (F12)**; all three dialogs are gone. **References** → `import` lines in code. **Components** → Toolbox packs are discovered automatically (`/Home/Library/Wrench/Controls/` and imported libraries). **Add-In Manager** → the `wrench.*` scripting verbs, which stay, on the system's existing scripting mechanism (droplets, Scribe, folder actions) |
| VB6 `.frm` import and export | ◐ (own files only; real VB6 files fail to load) | dropped (Eric, 2026-09-22) |
| `.frx` binary resources | ✘ | dropped (Eric, 2026-09-22) |

## 7. Controls

Reference ships 15. Wrench target = those + the VB6 intrinsics it skipped that
have a natural Yore meaning.

| Control | Ref | Wrench | Widget / note |
|---|---|---|---|
| Form | ✔ | F1 | run window |
| Label | ✔ | F1 | `Label` |
| CommandButton | ✔ | F1 | `Button`; `default`/`cancel` (Enter/Escape) F5 |
| TextBox | ◐ (Text only) | F3 | `Input`/`TextArea`: multiline, password, maxLength, locked, alignment, selStart/selLength/selText |
| CheckBox | ◐ (Click only on check) | F3 | `Checkbox`; Click on every change; tri-state |
| OptionButton | ◐ | F3 | `Radio`; grouped per container from F8 (landed) |
| Frame | ◐ (no children) | F3 visual, **F8** container (landed) | `Fieldset`+`Legend` |
| ListBox | ◐ | F3 | `SelectList`; sorted, multiSelect. **Replaced (M1.10):** `items` is a live sequence (`add`, `insert`, `removeAt`, `[i]`, `for`…), and `selectedIndex`/`selected` are `null` when nothing is selected, instead of `addItem`/`listCount`/newline `list`/−1 |
| ComboBox | ✘ (raises nothing) | F3 | `Select`; editable style deferred (needs a combo widget) |
| HScrollBar / VScrollBar | ✔ | F3 / I13 | `Slider`; VSlider is `Slider().vertical()` (I13; min at the bottom, VB6's is at the top) |
| Timer | ✔ | F5 | **Replaced (M1.6):** no control. `Timer.every(ms) { }` / `Timer.after(ms) { }` return cancellable handles (`interval`, `enabled`, `cancel()`). A timer is not something on the form |
| PictureBox | ✘ (empty box) | **F8** | container + closed `Canvas` scene: `cls/line/circle/pset/print`, `picture` — landed F8: plus `box`/`fillBox`/`fillCircle`, CurrentX/Y, DrawWidth, `Paint` (first show, resize, `refresh()`), double-buffered |
| Image | ✘ | F3 | `Image`, `stretch` |
| Shape (6 shapes × 8 fill styles) | ✔ | **F8** | `VectorCanvas` scene; rectangle/oval/rounded may use `Box` — landed F8 on `Canvas` scenes: 6 shapes, FillStyle Transparent/Solid only (the 6 hatch styles are a gap) |
| Line | ✘ | F8 | `VectorCanvas` — landed F8 on `Canvas`: a rectangle + Direction (horizontal/vertical/two diagonals), not free X1/Y1/X2/Y2 |
| Menu | ◐ (design only; never renders at run) | **F6** — the run window's titlebar menu | see §9 |
| DriveListBox / DirListBox / FileListBox | ✘ | **F8** | VFS-backed: one `FileList` control (path, pattern) + `DirList`; drives = mounts — landed F8 (no DriveList: DirList's root row is `/`) |
| CommonDialog | ✘ | F5 | **Replaced (M1.5):** no control. The stdlib's `Dialog.openFile`/`saveFile`/`pickColor`/`pickFont` return the value (null on Cancel), for every Wren app |
| Data | ✘ | **F16** | **Replaced (F16):** reactive binding in code, with no Data control and no record cursor. A `Table` over VFS sources or Wren data, `list.bindItems(table, field)` and two-way `bind(prop, source, path)` |
| OLE container | ✘ | **F16** | **Replaced (F16):** a visible **Document view** control over the Quick Look renderers (double-click opens the document's app). OLE *Automation* already exists: `App.tell` verbs |
| ActiveX / UserControl | ✘ | **F15** | **Kept (F15)**: a UserControl designer on the same `DesignSurface`, exposing properties/events/methods. New: **Make Component from selection**. Packs are discovered automatically (no Components dialog) |

### Properties (union the registry must cover)

- **All visual:** Name, Left/Top/Width/Height, Visible, Enabled, TabIndex, TabStop, Tag, ToolTipText, MousePointer (enum over the cursor vars), Font (family, size, bold, italic, underline), ForeColor, BackColor. **M1:** `tag` holds any Wren value at run time (M1.14). The Font is one `Font` value in code (M1.15). **M2:** names are lowercase-first and per form (`button1`, reached as `this.button1` / `Forms.Main.button1`).
- **Text-ish:** Caption/Text (**replaced (M1.9):** one `text` property everywhere, the form's title included), Alignment, AutoSize, WordWrap, BackStyle (transparent/opaque), BorderStyle, UseMnemonic (`&` access keys — F5).
- **Value-ish:** Value, Min, Max, SmallChange, LargeChange, Interval (gone with the Timer control), List, ListIndex, ListCount (**replaced (M1.10):** `items`, `selectedIndex`, `selected`), Sorted, Style, Picture, Stretch, Shape, FillStyle, FillColor, BorderColor, BorderWidth.
- **F17 (trimmed 2026-09-23 to existing system APIs; modern shape):** VB6's `DragMode`/`DragIcon`/`Drag` + `DragDrop(Source, X, Y)`/`DragOver` ≙ `Draggable` + `AllowDrop` and a data-carrying drag, one `DragEvent` per handler (`sender`, `data`, `x`/`y`, `state`, `accept()`/`preventDefault()`, `paths`): `DragStart(e)` (sets `e.data`), `DragOver(e)` (enter/over/leave; `e.accept()` takes it), `Drop(e)`, `DragEnd(e)` — not VB6's names or signatures (Decisions log, 2026-09-23). `OLEDrag*`/`OLEDrop*` ≙ Filer file drops through the same `Drop(e)` as `e.paths` (kernel `file-drop`). **Dropped:** `Appearance`, `RightToLeft`, `HelpContextID`/`WhatsThisHelpID`/`HelpFile`, ScaleMode, `Link*`. `Data*` stays with F16.
- **Form:** Caption (→ `text`, M1.9), BackColor, Font (inherited by controls), BorderStyle (none / fixed / sizable / dialog / tool → `noResize`/`utility`/`noTitlebar`), ControlBox/MinButton/MaxButton (→ `noClose`/`noMinimize`/`noMaximize`) — **replaced (M3)** by five plain switches, `resizable`, `titlebar`, `closable`, `minimizable` and `maximizable`, each doing what it says (no ControlBox that silently hides three buttons). StartUpPosition (manual / center owner / center screen) — **replaced (M3)** by **Center** or **Remember position**; Windows Default is dropped because it can only be guessed, WindowState, ShowInTaskbar (→ `noTaskButton`), Icon, KeyPreview, Moveable. `ScaleMode` and `ScaleLeft`/`ScaleTop`/`ScaleWidth`/`ScaleHeight` dropped with the F17 trim (2026-09-23; pixels only). **F8:** `AutoRedraw` (persistent drawing buffer). `MDIChild` dropped with MDI (Eric, 2026-09-22). **Omitted:** `Palette`, `PaletteMode`.

### Events (with arguments — the reference binds none)

Click · DblClick · Change · Scroll · GotFocus · LostFocus · KeyDown(keyCode, shift) · KeyPress(key) · KeyUp · MouseDown/MouseUp/MouseMove(button, shift, x, y) · Timer · Form: Load, Unload, QueryUnload (return false to cancel), Resize, Activate, Deactivate, Paint (PictureBox/Form drawing, F8). Core set F4; key/mouse/focus F5.

**Modernization:** Load/Unload/Resize are **kept**. **Replaced (M1.2):** events fire for user input only, so setting `text` or `value` from code raises nothing. **Replaced (M1.7):** key and mouse handlers take one event object (`e.key` as a DOM key string, `e.ctrl`/`shift`/`alt`/`meta`, `e.button` as `"left"`/…, `e.x`/`e.y`, `e.sender`, `e.preventDefault()`), instead of positional bitmasks and the `Keys`/`Modifiers`/`Mouse` constants; KeyPress merges into KeyDown. The Timer event goes with the Timer control (M1.6). Every event can also be wired with a closure, `control.on<Event> { |e| … }` (M1.1).

### Methods

SetFocus · Move(l,t,w,h) · ZOrder · Refresh · list AddItem(text[, index])/RemoveItem/Clear · Form Show([modal])/Hide/Close (multi-form, F7) · PictureBox drawing (F8) · `popup(menu or list, x, y)` (F6).

**Modernization (M1):** `setFocus` and `move` are **kept**; `move` is the one-step way to set the rect, so anchors recompute once. **Replaced:** `zOrder(0|1)` → `bringToFront()`/`sendToBack()`. `refresh()` is **dropped** except on PictureBox, where it runs Paint. The list methods → `items`. `show(true)` → `showDialog()`, which returns what the dialog passes to `close(result)`, with no results through globals.

## 8. Run & debug

| Feature | Ref | Wrench |
|---|---|---|
| Start (F5), End, Restart (Shift+F5) | ✔ | F4 |
| Compile check before Run | ✔ | F4 |
| Design-time lockout while running | ✘ | F4 (designer + properties read-only; VB6 behavior) |
| Runtime error dialog: message + source, Continue / End / Debug | ◐ (End doesn't end; others disabled) | F4: Output line always; dialog with **End** / **Continue** / **Show Code** |
| Errors never swallowed | ✘ (bare `catch` → console) | F4 |
| Re-entrancy guard (Timer tick during a modal MsgBox) | ✘ | F4 (pending chain; Timer ticks coalesce while busy) |
| Immediate window | ✘ (read-only, never written) | **F5**: `System.print` sink + a REPL line evaluated in the run VM (Scribe's REPL is the precedent). **Kept** |
| Watches | ✘ | F5: expressions re-evaluated after each handler completes. **Kept** |
| Locals, Call Stack, Break, Step, breakpoints, Set Next Statement | ✘ | **F18**, on roadmap Track W (a `codebutler/wren` fork adding a line hook + local-name tables). Full Debug commands: Break, Step Into/Over/Out, Run To Cursor, gutter breakpoints, Set/Show Next Statement, Locals, Call Stack, Quick Watch, data tips. **Kept:** VB6's F8 keys and **session-only breakpoints**. **Added (M3):** F10 / F11 / Shift+F11, the VS keys, as extras (F11 is the browser's full-screen key, so nothing depends on it) |
| Long loop freezes UI, no DoEvents | ✘ | `DoEvents` dropped (Eric, 2026-09-22 — no VB-compat shims); `Time.sleep` already yields. The freeze itself is fixed by Track W (**W1** worker-hosted VM, **W3** watchdog → "Program not responding: End / Wait") |
| Make EXE | ◐ (desktop, needs prebuilt runtime) | **F10** Make App — droplets generalized to host Wrench projects |

## 9. Menu Editor (F6)

Reference has a working editor dialog but never renders menus at run time.
Wrench (see the app plan's F6 decisions — VB6 behaviour replaced on purpose):
`menus[]` on the form as a flat list with `parent` ids (text, name, checked,
enabled, visible, shortcut, handler, tag; `separator: true` instead of a `-`
caption); a **Menu Editor panel** — `Tree` + `PropertyGrid`, every change one
named History step — instead of VB6's indented caption list; the form's menu
is its **titlebar menu** at design time (the frame preview's chevron; a pick
opens the handler) and at run time (pc has no menubars); `Name_Click(event)`,
a shared **Handler**, or an `onClick` closure, each given an `Event` whose
`sender` is the item (instead of menu control arrays); `Menu.new(text)` +
`add`/`remove`/`clear`/`items` for items made in code; `text`/`checked`/
`enabled`/`visible`/`shortcut`/`tag` settable from code; `this.popup(menu or
list[, x, y])` for any menu. `WindowList` dropped with MDI. `HelpContextID`
dropped with the F17 trim. **Omitted:** `NegotiatePosition`, `&` access keys
in menu text (pc menus jump by first letter).

## 10. Library surface for handlers

Wren is the language, so VB's language features (types, `Select Case`,
`On Error`, `With`, `ReDim`…) have no parity row — Wren's own constructs stand
in (`Fiber.try` for error handling). What needs building is the *library*:

| VB6 | Wrench |
|---|---|
| `MsgBox(text, buttons+icon, title)` | **Replaced (M1.4):** one dialog API, the stdlib's `Dialog`. `Dialog.alert`/`confirm` as before, plus `Dialog.show(text, {"title", "buttons": [labels], "icon"})`, which returns the clicked label (null on Escape). `MsgBox` and its string constants are deleted. The call still blocks on the worker (**kept**) |
| `InputBox(prompt, title, default)`; cancel distinguishable | **Replaced (M1.4):** `Dialog.prompt(message, {"title": …, "default": …})`, which returns null on Cancel; `InputBox` is deleted |
| `Debug.Print` | F5 → Immediate window |
| `App` (title, path), `Screen` (width, height) | F5, as `Program` and `Screen`. **Kept**. **Replaced (M1.12):** `Now`'s seven separate reads become one `Date.now()` value (stdlib), so a clock can't read a torn time. **Replaced (M1.8):** `Me` → `this`, and modules receive the form explicitly |
| `Clipboard`, file I/O, settings | already in the Wren stdlib (`Clipboard`, `VFS`) |
| `Beep` | F5 |
| String/number helpers (`Left`, `Mid`, `InStr`, `Format`, `Val`, `Rnd`…) | dropped (Eric, 2026-09-22 — Wren only, no VB-compat shims; Wren's own `String`/`Num`/`Random` stand in). Was: a `Vb` Wren module. |
| Color constants, key-code constants | `Color` **kept** (it names values). The key-code, modifier and mouse-button constants (`Keys`/`Modifiers`/`Mouse`) are **dropped (M1.7)**: the event object carries names and booleans. `Vb` colour constants dropped (Eric, 2026-09-22) |

## 11. Options dialog (F3)

Reference's is a disabled mock-up. Wrench: **Editor** (tab width, auto-indent,
auto syntax check, procedure separators; "default to full-module view" is
**dropped** with Procedure View, M3),
**General** (show grid, grid size, snap to grid, prompt-to-save before Run),
**Docking** (Reset Layout). Persisted through the app-state storage seam.

## 12. Extra tool panels

| Panel | Ref | Wrench |
|---|---|---|
| Color Palette (click = ForeColor/BackColor of selection) | ✔ | F3 built it. **Dropped (M3):** it duplicated the Properties colour editor (the same `ColorPickerPanel`, one click away) |
| Form Layout (screen preview, drag the form to set startup position) | ✘ (hardcoded picture) | F7 built it. **Dropped (M3):** StartUpPosition is now Center or Remember position, so there is nothing to place by hand |

## 13. What stays (VB6 got these right — recorded 2026-09-23)

The WYSIWYG designer with one control factory for design and run · the
property grid · double-click to create a handler stub · the Object and
Procedure dropdowns for discovering events · Load/Unload/Resize lifecycle
events · blocking dialog calls on the worker · the Immediate window, Watches
and Edit and Continue · Default/Cancel buttons, `&` access keys and the Tab
Order view · pixels · anchors plus Row/Column layout · session-only
breakpoints.
