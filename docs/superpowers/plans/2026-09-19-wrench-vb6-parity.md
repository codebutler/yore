# Wrench — VB6 feature parity checklist

**Status:** draft, companion to [the Wrench plan](./2026-09-19-wrench-visual-basic-app.md)
**Date:** 2026-09-19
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
Add Procedure, double-click → event stub, VB6-format `.vbp`/`.frm` save/load,
Run/End/Restart, a compile check before Run, a VB6-styled runtime error
dialog, and Make EXE. Its interpreter parses most of VB6 and executes little
(7 builtin functions; sub parameters are never bound; no `Debug.Print`
target; menus never render at run time; Frames cannot contain controls; no
multi-select, nudging, designer clipboard, or designer undo).

So the target is **VB6 as the reference *intends* it**, not the reference as
built. Columns: **Ref** = state there (✔ works · ◐ partial · ✘ stub/missing);
**Wrench** = phase. **There are no non-goals** (decision, Eric, 2026-09-19): every row is scheduled. Where a VB6 concept has no referent on any modern platform (`Palette`, `PaletteMode`, `NegotiatePosition`) it is **omitted** from Properties and the object model, and kept only as opaque pass-through data so `.frm` import → export stays lossless (decided 2026-09-19).

## 1. Shell

| Feature | Ref | Wrench |
|---|---|---|
| Menu bar: File Edit View Project Format Debug Run Tools Window Help | ◐ (mostly dead items) | **F1** `MenuButton` menubar; every item wired or absent — no dead items; the Debug menu appears with F18 |
| Standard toolbar (new/open/save, clipboard, undo/redo, run/end, panel toggles) | ◐ | F1–F4 as the actions land |
| Position + size readout for the selection | ✔ (toolbar) | F1 (status bar) |
| Title shows project + `[design]` / `[run]` | ✔ | F4 (`win.setTitle` suffix) |
| Show/hide toolbar | ✔ (not persisted) | F3, persisted |
| Startup: New Project dialog | ✔ | F5 "New From Template"; plain launch restores drafts (document-window rule) |
| Recent projects | ✘ | F1 (shared document recents) |
| Print / Print Setup | ✘ | **F13** — `sdk/platform/print.ts` exists (Page prints through it); add a "print this widget subtree" capability, proven on an existing app first. `PrintForm`, `Printer` object, File ▸ Print (form image / code / form as text), Print Setup |
| Help ▸ Contents | ✘ | F1 `help.md`; F5 adds the object-model reference |

## 2. Docking & documents

| Feature | Ref | Wrench |
|---|---|---|
| Tool panels around a document area, draggable splitters | ✔ | DockLayout **D0** |
| Close panel, reopen from View | ✔ (Toolbox reopens on the wrong side) | D0 (`lastPosition` restores the right place) |
| Re-dock by drag with guides, tab panels together | ✘ (Dock lib could; disabled) | D0 |
| Float / auto-hide | ✘ (forced off) | D2 / D1 |
| Layout persistence | ✘ | D0 |
| Documents as MDI child windows; Cascade / Tile / Window list | ✔ | Tabs are the default (decision 2026-09-19). **F14** adds VB6's Options ▸ Advanced SDI/MDI choice as Tabbed / MDI: a toolkit `MdiArea` (child frames in a pane: drag, resize, min/max/restore, Cascade, Tile H/V, Arrange Icons, working window list) |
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
| Tab order | ◐ (TabIndex property only) | F5 (property + click-to-number overlay) |
| Containers: draw *into* Frame/PictureBox; children move/hide/disable with parent; OptionButtons group per container | ✘ (flattened at every layer) | **F8** |
| Layout containers (`Row`/`Column`, working names) + edge anchors — beyond VB6 (added 2026-09-22) | ✘ (VB6 has neither) | **F8** |
| Control arrays (`Index`) | ✘ | **F11** — `Index` property; copy-paste offers "create a control array?"; handlers receive `index` first; `Command1[2]`; run-time `load(Command1, n)` / `unload` create and destroy members |
| Context menu: Cut Copy Paste Delete · Bring/Send · View Code · Align to Grid · Properties | ◐ | F3 |
| Double-click control → default event handler; form → `Load` | ✔ (uses first-declared event, emits no args) | F4 (registry names the default event; stub has its parameters) |
| Typing with a control selected edits the sticky property (Caption) | ✔ | F2 — cheap and very VB |
| Live menu bar on the design form | ✔ | F6 |
| Design render = real controls | ◐ (bitmap snapshots) | F1 (real widgets under a capture layer) |
| Name validation: non-empty, unique, identifier | ✔ | F2 |

## 4. Properties window

| Feature | Ref | Wrench |
|---|---|---|
| Object dropdown (bold name + type) | ✔ | F2 |
| Alphabetic / Categorized tabs, collapsible categories | ✔ | F2 (`PropertyGrid.sort`, `category` on `PropSpec`) |
| Description pane with splitter | ✔ | F2 (`description` on `PropSpec`) |
| Sticky selected property across controls | ✔ | F2 |
| Editors: text, number | ✔ | F2 |
| Bool as True/False dropdown; enum as `n - Name` dropdown | ✔ | F2 (checkbox for bool is fine; enum shows label only) |
| Color: swatch + hex + popup with **Palette** and **System** tabs | ✔ | **F3** `ColorPicker` popover — Palette grid + **Theme** tab (Yore tokens) + hex. Closes CLAUDE.md's `<input type="color">` gap; replaces the native input everywhere (roadmap I9) |
| Font dialog (family/style/size) | ✔ | F3 — `font` kind → dialog over the vendored font list + size/bold/italic/underline |
| String list `(List)` multiline popup | ✔ | F3 — `list` kind |
| Picture / file picker | ✘ | F3 — `path` kind via `pickPath` |
| Multi-select editing, mixed values | ✘ | F2 |
| Invalid value → message, revert | ✔ | F2 |

## 5. Code editor

| Feature | Ref | Wrench |
|---|---|---|
| Syntax highlighting | ✔ | F4 (Wren, existing) |
| Object / Procedure dropdowns | ✘ (hardcoded "Form"/"Load") | F4 |
| Full Module View / Procedure View toggle, procedure separators | ✘ | F4 — both views over one Wren text; **Full Module is the default** (decided 2026-09-19) |
| Auto event stubs, navigate if present | ✔ | F4 |
| Add Procedure dialog (name, kind, scope) | ✔ | F4 — kinds map to Wren: method / getter / setter / static |
| Find / Replace / Find Next | ◐ | Shared `CodeEditor` search is roadmap **I1a** (re-vendor, OS-chrome panel, `.openSearch()` / `.findNext()` / `.findPrevious()`). **F5** only wires Wrench's Edit menu and Options to that API |
| Indent / Outdent, auto-indent, tab width | ✔ / ✘ | F5 + Options |
| Insert File… | ✔ | F5 (`pickPath` → insert) |
| Bookmarks | ✘ | F5 — toggle / next / previous / clear, gutter marks (on the I1 gutter) |
| List Members / Complete Word | ✘ | F5 (`CodeEditor.completions`) |
| Quick Info / Parameter Info | ✘ | deferred (needs signature data; completion `detail` covers most) |
| Auto Syntax Check on leaving a line | ✔ (modal box) | **F5 spike**: compile-without-run by wrapping the module in an uncalled `Fn.new { … }` in a scratch VM → `CodeEditor.diagnostics`. If the wrap trick fails, syntax errors surface at Run only. Never a modal box |
| Line numbers, gutter | ✘ | F4 |
| Go to Definition / Last Position | ✘ | deferred |
| Object Browser (F2) | ✘ | **F5** panel: control object model + Wren stdlib + app verb dictionaries. Hoist Scribe's `buildDictionaryTree` to `js/scripting/` (no cross-app import) — Scribe and Wrench both consume it |

## 6. Project system

Single-file project: the `.wrench` document grows `forms[]` and `modules[]`, so
"multiple forms" never collides with one-window-per-inode. (A VB6-style
`.vbp` + loose `.frm` files would need multi-file windows — dropped, decided 2026-09-19.)

| Feature | Ref | Wrench |
|---|---|---|
| Project Explorer panel (tree, View Code / View Object, folders toggle) | ✔ | **F7** |
| Add Form | ✔ (context menu only) | F7 (Project menu + explorer) |
| Add Module (code-only) | ✘ | F7 |
| Add Class Module | ✘ | F7 — same thing in Wren: a module *is* classes |
| Remove form/module (with confirm) | ◐ (no confirm) | F7 |
| Startup object: a form, or `Main` | ◐ (forms only) | F7 (`Main.run()` in a module) |
| Project Properties: name, description, startup, icon | ◐ | F7 |
| Multiple projects in a group | ✔ | **F12** — `projects[]` in the one document; Add/Remove Project, Set as Start Up, per-project properties |
| Project templates (Standard EXE + 11 unsupported) | ◐ | F5 samples gallery; no fake entries |
| Save Changes prompt | ◐ (no dirty tracking) | F1 (document-window machinery) |
| References / Components / Add-In Manager dialogs | ✘ (decorative) | **F12** — real meanings: **References** = which scriptable-app dictionaries are in scope (drives completion + Object Browser); **Components** = which control packs are in the Toolbox (built-ins + UserControl packs, F15); **Add-In Manager** = Wren scripts that drive the IDE through its own scripting verbs (`wrench.*`), with a load-on-startup flag |
| VB6 `.frm` **import and export** (design block: nested `Begin … End`, twips ÷ 15, `&H…&` colors incl. system colors → theme tokens, `BeginProperty Font` with fractional sizes, unknown controls → placeholder) | ◐ (own files only; real VB6 files fail to load) | **F9**, pure bun-tested parser. Code is imported as a comment block (VB ≠ Wren) and exported the same way; a `.vbp` is written alongside; geometry × 15 on the way out |
| `.frx` binary resources | ✘ | **F9** — read Picture/Icon/List blobs by offset on import (pictures land as VFS files beside the project); export writes them back |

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
| OptionButton | ◐ | F3 | `Radio`; grouped per container from F8 |
| Frame | ◐ (no children) | F3 visual, **F8** container | `Fieldset`+`Legend` |
| ListBox | ◐ | F3 | `SelectList`; sorted, multiSelect, itemData F5 |
| ComboBox | ✘ (raises nothing) | F3 | `Select`; editable style deferred (needs a combo widget) |
| HScrollBar / VScrollBar | ✔ | F3 | `Slider`; **vertical orientation is a toolkit addition** |
| Timer | ✔ | F5 | non-visual |
| PictureBox | ✘ (empty box) | **F8** | container + closed `Canvas` scene: `cls/line/circle/pset/print`, `picture` |
| Image | ✘ | F3 | `Image`, `stretch` |
| Shape (6 shapes × 8 fill styles) | ✔ | **F8** | `VectorCanvas` scene; rectangle/oval/rounded may use `Box` |
| Line | ✘ | F8 | `VectorCanvas` |
| Menu | ◐ (design only; never renders at run) | **F6** | see §9 |
| DriveListBox / DirListBox / FileListBox | ✘ | **F8** | VFS-backed: one `FileList` control (path, pattern) + `DirList`; drives = mounts |
| CommonDialog | ✘ | F5 | non-visual: `showOpen/showSave` → `pickPath`, `showColor`, `showFont` |
| Data | ✘ | **F16** | recordset over a VFS table source (CSV, Sheet document, JSON array, net-web kv): `DataSource`/`DataField` on bound controls, MoveFirst/Next/Previous/Last, AddNew/Update/Delete, `Reposition`/`Validate` events |
| OLE container | ✘ | **F16** | embeds any VFS document through the Quick Look preview renderers; double-click = open in its app. OLE *Automation* already exists: `App.tell` cross-app verbs |
| ActiveX / UserControl | ✘ | **F15** | UserControl designer (a form-shaped document on the same `DesignSurface`) exposing properties/events/methods; saved packs appear in Components and the Toolbox |

### Properties (union the registry must cover)

- **All visual:** Name, Left/Top/Width/Height, Visible, Enabled, TabIndex, TabStop, Tag, ToolTipText, MousePointer (enum over the cursor vars), Font (family, size, bold, italic, underline), ForeColor, BackColor.
- **Text-ish:** Caption/Text, Alignment, AutoSize, WordWrap, BackStyle (transparent/opaque), BorderStyle, UseMnemonic (`&` access keys — F5).
- **Value-ish:** Value, Min, Max, SmallChange, LargeChange, Interval, List, ListIndex, ListCount, Sorted, Style, Picture, Stretch, Shape, FillStyle, FillColor, BorderColor, BorderWidth.
- **F17 (fidelity pass):** `Appearance` Flat/3D (a classic-bevel style recipe in the toolkit, per control); `RightToLeft` (a toolkit `direction` modifier); `HelpContextID` / `WhatsThisHelpID` + project `HelpFile` (a Markdown doc; F1 opens the Help app at the anchor through its registry intent; What's This mode = click-for-tooltip); `DragMode`/`DragIcon` + `DragDrop`/`DragOver` events (toolkit `onDrag`); `LinkMode`/`LinkTopic`/`LinkItem` (DDE ≙ `js/bus.ts` topics); `Data*` with F16; `OLEDrag*`/`OLEDrop*` ≙ VFS-entry drag-and-drop from Filer.
- **Form:** Caption, BackColor, Font (inherited by controls), BorderStyle (none / fixed / sizable / dialog / tool → `noResize`/`utility`/`noTitlebar`), ControlBox/MinButton/MaxButton (→ `noClose`/`noMinimize`/`noMaximize`), StartUpPosition (manual / center owner / center screen), WindowState, ShowInTaskbar (→ `noTaskButton`), Icon, KeyPreview, Moveable. **F17:** `ScaleMode` + `ScaleLeft/Top/Width/Height` (twips, points, pixels, characters, inches, mm, cm, user — a pure bun-tested conversion module; storage stays pixels; the Properties window and code both see scaled units). **F8:** `AutoRedraw` (persistent drawing buffer). **F14:** `MDIChild`. **Omitted (pass-through on import):** `Palette`, `PaletteMode`.

### Events (with arguments — the reference binds none)

Click · DblClick · Change · Scroll · GotFocus · LostFocus · KeyDown(keyCode, shift) · KeyPress(key) · KeyUp · MouseDown/MouseUp/MouseMove(button, shift, x, y) · Timer · Form: Load, Unload, QueryUnload (return false to cancel), Resize, Activate, Deactivate, Paint (PictureBox/Form drawing, F8). Core set F4; key/mouse/focus F5.

### Methods

SetFocus · Move(l,t,w,h) · ZOrder · Refresh · list AddItem(text[, index])/RemoveItem/Clear · Form Show([modal])/Hide/Close (multi-form, F7) · PictureBox drawing (F8) · PopupMenu (F6).

## 8. Run & debug

| Feature | Ref | Wrench |
|---|---|---|
| Start (F5), End, Restart (Shift+F5) | ✔ | F4 |
| Compile check before Run | ✔ | F4 |
| Design-time lockout while running | ✘ | F4 (designer + properties read-only; VB6 behavior) |
| Runtime error dialog: message + source, Continue / End / Debug | ◐ (End doesn't end; others disabled) | F4: Output line always; dialog with **End** / **Continue** / **Show Code** |
| Errors never swallowed | ✘ (bare `catch` → console) | F4 |
| Re-entrancy guard (Timer tick during a modal MsgBox) | ✘ | F4 (pending chain; Timer ticks coalesce while busy) |
| Immediate window | ✘ (read-only, never written) | **F5**: `System.print` sink + a REPL line evaluated in the run VM (Scribe's REPL is the precedent) |
| Watches | ✘ | F5: expressions re-evaluated after each handler completes |
| Locals, Call Stack, Break, Step, breakpoints, Set Next Statement | ✘ | **F18**, on roadmap Track W (a `codebutler/wren` fork adding a line hook + local-name tables; the hook suspends through ASYNCIFY). Full Debug menu: Break, Step Into/Over/Out, Run To Cursor, gutter breakpoints, Set/Show Next Statement, Locals, Call Stack, Quick Watch, data tips |
| Long loop freezes UI, no DoEvents | ✘ | `DoEvents` in **F5**: a host call that awaits a macrotask (ASYNCIFY already suspends the fiber), so the UI pumps. The freeze itself is fixed by Track W (**W1** worker-hosted VM, **W3** watchdog → "Program not responding: End / Wait") |
| Make EXE | ◐ (desktop, needs prebuilt runtime) | **F10** Make App — droplets generalized to host Wrench projects |

## 9. Menu Editor (F6)

Reference has a working editor dialog but never renders menus at run time.
Wrench: `menus[]` tree on the form (caption, name, checked, enabled, visible,
shortcut, separator via `-`); Menu Editor dialog with the VB6 list + ←→↑↓
indent/reorder, Next/Insert/Delete; live menubar on the design form (click an
item → its `Click` handler); run time renders a `Toolbar` of `MenuButton`s;
`Name_Click` events; `checked`/`enabled`/`visible` settable from code;
`PopupMenu(menu)` via `openContextMenu`. `WindowList` with F14 (lists MDI children). `HelpContextID` with F17. **Omitted (pass-through on import):** `NegotiatePosition`.

## 10. Library surface for handlers

Wren is the language, so VB's language features (types, `Select Case`,
`On Error`, `With`, `ReDim`…) have no parity row — Wren's own constructs stand
in (`Fiber.try` for error handling). What needs building is the *library*:

| VB6 | Wrench |
|---|---|
| `MsgBox(text, buttons+icon, title)` → vbOK/vbCancel/vbYes/vbNo/vbRetry… | F5: `MsgBox.show(text, buttons, title)` over `customDialog`, with `Vb.yesNo`, `Vb.question`, … and results `Vb.yes`… (the stdlib's `Dialog.alert/confirm/prompt` stay available). Wren call syntax is `MsgBox.show(...)`, not `MsgBox(...)` |
| `InputBox(prompt, title, default)`; cancel distinguishable | F5: `InputBox.show(prompt, title, default)` (`null` on cancel) |
| `Debug.Print` | F5 → Immediate window |
| `App` (title, path), `Screen` (width, height) | F5 |
| `Clipboard`, file I/O, settings | already in the Wren stdlib (`Clipboard`, `VFS`) |
| `Beep` | F5 |
| String/number helpers (`Left`, `Mid`, `InStr`, `Format`, `Val`, `Rnd`…) | **F5** — a `Vb` Wren module (pure Wren over `String`/`Num`/`Random`): Left Right Mid Len InStr InStrRev Replace Trim LTrim RTrim UCase LCase Space String StrReverse Split Join Asc Chr Str Val Format CInt CLng CDbl CStr CBool Int Fix Abs Sgn Sqr Rnd Randomize Now Date Time Timer DateAdd DateDiff IsNumeric IsEmpty. Tested under bun if W0 gets the VM running there, else in-browser |
| Color constants, key-code constants | F5 (`Vb.red`, `Key.enter`…) |

## 11. Options dialog (F3)

Reference's is a disabled mock-up. Wrench: **Editor** (tab width, auto-indent,
auto syntax check, default to full-module view, procedure separators),
**General** (show grid, grid size, snap to grid, prompt-to-save before Run),
**Docking** (Reset Layout). Persisted through the app-state storage seam.

## 12. Extra tool panels

| Panel | Ref | Wrench |
|---|---|---|
| Color Palette (click = ForeColor/BackColor of selection) | ✔ | F3 (same `ColorPicker` body as the property editor) |
| Form Layout (screen preview, drag the form to set startup position) | ✘ (hardcoded picture) | F7, functional, tied to StartUpPosition |
