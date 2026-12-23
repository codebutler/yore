# sdk/gui toolkit apps — how to write one correctly

**NATIVE TYPESCRIPT APPS ARE BUILT ON THE `sdk/gui/` TOOLKIT.** Wrench `.wap` apps use the same toolkit through Wren bindings. The classic
path (template.html + style.css + DOM code) is **fully retired** — no app
remains on it, and the `check-classic-path` gate (wired into `bun run
typecheck`) fails CI if a `customElements.define`, a per-app template.html/
style.css, or a `loadTemplate`/template-loader use reappears. Every file of a
new app is `.ts` — manifest, stores, helpers, everything, not just the view. The
root `tsconfig.json` strictly checks every `.ts` under `apps/`, `shell/` and
`sdk/` automatically, so a breaking change to the toolkit
or any imported seam FAILS `bun run typecheck` instead of surfacing at runtime —
`.js` is for the boot scripts that run before the service worker, not app code.
Glyphs is a reference native app (PR #391 established the toolkit path).
Read this BEFORE writing a new app or porting an existing one.

## The mental model: Solid is the engine, GPUI is the steering wheel

You write GPUI-shaped code — fluent widget builders composed inside a view
setup function — and the retained renderer applies semantic state patches in
place underneath. There is **no re-render**: `render`/`notify` does not exist
here. A view runs ONCE; signals surgically update the retained tree, so hover,
focus, caret, and scroll survive an update.

```
sdk/std/internal/reactive.ts ← reactive engine: a TypeScript port of Solid's core (nothing imports it directly)
sdk/std/signal.ts       ← the seam: signal/computed/effect + owner tree
sdk/gui/toolkit.ts      ← widget classes + reactive bindings (no browser API)
sdk/platform/renderer/ ← private DOM/native realization
sdk/gui/view.ts         ← mountView + cx (views are FUNCTIONS)
sdk/system/windows/toolkit-app.ts           ← the one bridge to pc's yore-window machinery
apps/<name>/            ← your app: index.ts (lifecycle) + view.ts (UI)
```

Three code kinds, one rule each:
- **Widgets are classes** (`new Button("=")`, `new Box()`) — fluent builders;
  `extends Widget` inherits ~50 styling methods. `new X()` = a thing on screen.
- **Views are functions** (`calcView(cx)`) — run once under a Solid ownership
  root, wire signals to widgets, return `{ root, ...handle }`. Never a class
  with `render()` (we had that; it was deleted for a reason — the class only
  existed to smuggle values out of render).
- **Domain models** (calc's `Engine`) — plain classes/modules, orthogonal.

## File layout & registration

```
apps/<name>/
  manifest.ts   — module: () => import("./index.ts")   (no styles/template keys)
  index.ts      — lifecycle-only: create() → toolkitApp(opts, build, hooks)
  view.ts       — the UI: <name>View(cx) setup fn + build<Name>View(window)
  store.ts, …   — any model/helper modules: ALSO .ts (the whole app is strict-
                  checked; remember .ts↔.ts imports use explicit .ts extensions)
  help.md       — app help
```

- NO `template.html`, NO `style.css`. The toolkit is zero-CSS: styling is
  fluent methods resolved to inline style; pseudo-states are JS-composed
  refinements (`.hover(s => s.background(...))`), not CSS rules.
- **Every app file is covered automatically.** `tsconfig.programs-nodom.json`
  includes all `apps/**/*.ts(x)` for the no-DOM compile, and
  `scripts/check-app-nodom.mjs` rejects native canvas names without driver
  exceptions. `tsconfig.drivers.json` is deleted. If app code needs a native
  implementation, add a typed capability contract and put its realization in
  `sdk/platform/renderer/` or `sdk/platform/vendors/`.
- `index.ts` stays thin: window opts + hooks + scripting verbs. All UI in
  view.ts.

## Apps are DOM-free — the seams cover everything

Apps must not touch `document`, `HTMLElement`, or a widget's `.el` (typed as
HTMLElement — using it fails the gate). What you use instead:

- **Body content** → NAMED widgets only. App code never passes a tag name —
  `new Widget("span")` / `new Widget("yore-sidebar-item")` are banned in
  `apps/**/*.ts` (the toolkit-purity gate, `scripts/check-toolkit-purity.mjs`,
  wired into `bun run typecheck`). The generic container is `Box` (div), with a
  `flow`: `free` (the default), `row`, `column` or `grid` (+ `gridColumns(n)`);
  every piece of text is `Text` with a `style` — `body` (the default block),
  `inline` (a run in a line), `bold`, `code`, `codeBlock`, `caption` (a
  field's), `section` (the small uppercase group
  caption) and `heading1`…`heading6` (type-scale size, bold, heading role);
  forms are `FieldGroup`, with `Frame` (`look`: a titled group box, a tinted
  panel, a settings `section(icon, title)`, or plain) around related
  controls; tabular markup is a `Table`, whose parts the table makes:
  `table.head()`/`table.body()`, `section.row()`, `row.cell(text)` /
  `row.headerCell(text)` — every part a widget to style, none placeable on
  its own (`each()` takes `table.body()` as its reactive host, its render
  making each row with `body.row()`). Tables lower to ordinary grid tracks and
  column subgrids. `fixedLayout()` chooses toolkit sizing from first-row widths;
  `columnSpan()` uses the ordinary grid span. Shared border seams become
  layout insets, background fill bounds, and edge-stroke paint values, with
  no renderer table kinds. Horizontal seams exclude fills; stroke endpoint
  outsets prevent neighboring rows from painting a junction twice.
  A group-look Frame uses ordinary title text and `titledFrame` paint; it does
  not depend on fieldset/legend layout. If the element you need has no named widget, ADD ONE
  to the toolkit — never work around the gate.
- **Window title / keys / focus-raise** → the semantic `Window` exposed as
  `cx.window`: `title`, `onKey` (the key sample carries modifiers and
  `inText`), `activate`, geometry commands, and typed frame events. Apps never
  receive a frame host or renderer handle.
- **Popups/menus/dialogs** → a `Menu` opened with `sdk/gui/menu.ts`
  (`openMenu`/`openContextMenu`) / `sdk/system/dialog.ts` as usual; anchor
  from the `ClickInfo` bounds the event carries (`onClick((e) => openMenu({
  menu, x: e.left, y: e.bottom }))`) — never from a held element.
- **Canvas/graphics** → `Canvas`/`VectorCanvas` closed value APIs. Apps submit
  semantic scenes, pixels, or domain commands; they never receive a canvas,
  context, bitmap, pattern, or transferable. Add a reusable primitive when the
  closed vocabulary is missing one—do not mirror a native 2D context behind a
  renamed interface. A picture drawn every frame, or one with real work in it,
  is drawn off the page's thread: `canvasPainterWorker(canvas, new
  URL("./x.ts", import.meta.url))` (`sdk/gui/canvas-surface.ts`) runs the
  canvas's Update/Paint in the app's own worker,
  where `workerCanvas().onPaint(({ painter }) => …)` draws with the
  `sdk/gui/drawing.ts` Painter (theme `Color`s resolve there); send it state
  with `post` and ask for a frame with `refresh()`. Clock's face is the
  reference (`apps/clock/face-worker.ts`). The worker is app code: DOM-free.
  A Canvas's other surface modes — a retained picture (`canvasPicture`,
  recorded with a Painter on the page by `recordPicture` and read back by
  `readCanvasPicture`), pixel blits, Brush's pixel editor, an engine worker's
  transfer, a window mirror — are TypeScript-only functions in
  `sdk/gui/canvas-surface.ts` (in Wren every Canvas is a Painter canvas).
  Raw RGBA (a camera frame, computed pixels) is drawn with
  `Painter.drawPixels` / `drawPixelsRect`. A camera is a system service, not
  a widget: `openCamera()` (`sdk/system/camera.ts`) gives frames and a
  person/background mask as pixels; Cam filters them and paints a picture
  (#1803), so it runs on every renderer. There is no retained scene of primitives any
  more (G5 deleted `canvasScene`): every picture is drawn with `onPaint`.
  A canvas's size is its `onResize` sample (or `measureLayout()`), and the
  display's density is its environment's `geometry.read().scale`
  (`environmentOf(canvas)`, `sdk/gui/environment.ts`).
- **Native/vendor behavior** → a first-class capability widget with a narrow
  domain contract. Rich text, code editing, media, web views,
  spreadsheets, slides, engines/emulators, PDF, and similar integrations are
  realized only below `sdk/platform/`. No `hostEl`, `attachPlatform`, generic
  host, structural browser stand-in, cast through `unknown`, or app-local DOM
  driver is permitted.
- Network (`fetch`), timers, public `sdk/` service modules (stores, bus, files) — fine,
  they're not DOM. Keep stores importable headless per the bun-test rule.

## Views are UI-only — NO data-model code in view.ts

view.ts contains widget construction, signal wiring, and event → action
dispatch. NOTHING else. Anything you could review without knowing a widget
exists belongs in `store.ts` (per-app state + operations, headless-importable
per the bun-test rule) or a shared public `sdk/` service: history stacks, URL
normalization, VFS walks, publish/mirror logic, corpus lookups, persistence.
The store exposes plain functions/signals; the view consumes them. (Issue
#438 drove this rule in: spin's mirrorTree, omnia's history, surf's URL
parsing, and the settings panels' save/uninstall orchestration were all
unwound into stores — the audit that closed it is the reference for what
"model code" means here.)

## State & reactivity

- State = `signal`s in the view (or `cx.new(...)` entities for GPUI-style
  owned models); derived state = `computed`. Prefer **deriving over pruning**:
  if X must be null whenever it's not in Y, make X a computed — don't write an
  imperative cleanup step (glyphs' `activeSelection` is the template; its
  predecessor was an action misused as housekeeping).
- **A widget setter that draws at once must `untrack` its draw.** A program
  often builds a widget inside an effect (`bindWidget`, a view effect), and
  every signal the setter READS while drawing becomes a dependency of that
  effect. A first `ListView` drew its rows synchronously from a setter and
  read the list's own `#items`, then wrote `#items` from the signal it was
  given: the Installer's page effect came to depend on the list it was
  building, re-ran when the items landed, built another list, and so on until
  the stack overflowed (PR #1487). Setters that render directly wrap the draw in
  `untrack(...)`; the widget's own render effect keeps tracking.
- `effect()` runs synchronously on creation and flushes synchronously on
  `set()` — DOM bindings can rely on that. Effects auto-dispose with the
  view's ownership root; `dispose` from `mountView` tears everything down.
- **`each()` retention requires stable object identity.** `mapArray` keys by
  reference: an item kept by reference keeps its row's live DOM; a recreated
  object rebuilds the row. So stores must reconcile in place — reuse the same
  object when content is unchanged (a clear+reload churns every identity and defeats retention).
  Rebuild-all per change is acceptable when the list genuinely recomputes
  (glyphs' filter), just don't do it by accident.
- Huge lists: `ListView` windows its rows (`virtual({ estimateSize })`, or by
  itself past `AUTO_VIRTUAL_ROWS`) and, with `onRowNeeded`, asks the program
  to fill only the rows in view; `scrollToIndex`/`visibleRange`/`restoreTop` for a transcript that
  follows its tail — for long single-column lists; for multi-column tile grids use `contentVisibility(w, h)` +
  `containLayout()` + a `viewportHydrator` (one shared IntersectionObserver;
  tiles attach their image/mask on viewport entry and release it on exit).
  `DataTable` and `Tree` window themselves past 400 rows shown
  (`sdk/gui/internal/row-window.ts`, #1994): a spacer, the rows near the view,
  a spacer, with the keys, ranges and reveal walking the model, so
  `rowWidget`/`onRowBuilt` and the drop targets cover only realized rows. A
  `Table` windows only the rows a `withTableUpdates` batch adds, and only
  when it scrolls itself; anything else realizes every row as before.
  `localStorage["yore.toolkit.windowDebug"]="1"` logs each window
  (`[toolkit-window]`).
- What a row must ask for (a picture, a file's type) waits until it shows:
  `observeVisibility(list, 0, onShow, onHide)` on the widget that needs it.
  A table or a list below its windowing size has every row from the start.

## Commands, the title palette and toolbars

**Every user-invocable action is a `Command`** (`sdk/gui/commands.ts`, `import
"gui/commands" for Command` in Wren), declared ONCE: `new Command(id, label)`
with `.icon()`, `.group()`, `.tooltip()`, `.shortcut(chord, ...more)` (several
chords are fine), `.bindEnabled()`/`.bindChecked()`, `.bindVisible()` (a hidden
command is in no toolbar, menu, palette page or search, and its keys do not
run it), `.submenu(children | Menu)`
and `.onRun(e => e.command)`. A window owns its set — `window.addCommand(cmd)`,
`removeCommand`, `commands()`, `command(id)` — and a keymap over it matched while
the key bubbles, so a focused editor or guest that consumed a key keeps it.
Every surface reads the command: the palette row, the toolbar button
(`command.toolButton(look?)`), a context-menu row (`command.menuItem()`), the
tooltip and the key hint. Never declare an action separately for its button,
its menu row and its key. A labeled `cx.action` is a command; an unlabeled one
stays a key binding.

**Choosing a command's chord.** Never bind a bare Alt+letter chord (Option on
a Mac types a character with it — ⌥E is ´ — so the command would steal typed
text). An app command on a chord an editor uses itself (⌘F, ⌘B, ⌘/…) takes
that chord FROM the editor: a focused text widget keeps only the standard
editing chords (⌘C/X/V/A/Z, ⇧⌘Z) for itself (`claimEditingKeys`), so any other
chord the window binds runs the window's command first. Pick a chord the
focused editors do not use, or make the command the editor's own. A window's
commands answer a key before `Window.onKey` and before unlabeled `cx.bindKeys`
bindings, whether or not anything is focused, so a command and a raw key
binding must not share a chord.

In a normal browser tab Chromium takes ⌘/Ctrl+N, +T and +W before the page
receives keydown; a key handler cannot prevent them. The host-level rule in
`sdk/gui/shortcuts.ts` offers `mod+alt+n/t` while matching keys and building
hints, without changing a command's declared chords. Non-Mac tabs also offer
`mod+alt+w`; on Mac, [Apple reserves ⌥⌘W to close all app windows](https://support.apple.com/en-ie/102650),
so no W alternate is claimed. Standalone, minimal-UI, window-controls-overlay
and fullscreen displays keep the original hint. These alternates have known
gaps: Ctrl+Alt+T is commonly configured to launch a GNOME terminal and is [Crosh on ChromeOS](https://www.chromium.org/chromium-os/developer-library/reference/device/crosh/),
and Ctrl+Alt+letter is a character on AltGr layouts, which `chordMatches`
correctly leaves to typing. The title palette remains available in every case.
The Window chord family uses Ctrl+Alt+Shift+W for Close, leaving non-Mac
Ctrl+Alt+W to an app's `mod+w` browser-tab alternate. No Window command uses
Ctrl+Alt+N or Ctrl+Alt+T, so those alternates remain unambiguous.
On non-Mac browser tabs, Ctrl+Alt+Shift+W would also be the alternate for
`mod+shift+w`; it belongs to Close Window, so `availableShortcuts` does not
offer that alternate and apps must not bind `mod+shift+w`.
⌘/Ctrl+R reaches the page: a command handling it must consume keydown to
prevent reload. Avoid bare Alt+letter as above.

**System commands are the window system's.** The window system registers its
commands (`window.*`, `edit.*`, `toolbar.*`, `doc.*`) with
`windowSystem(win).addCommand`, so no content generation takes them away: a
view rebuilt in place (the dev loop's hot rebuild) keeps every one, those
added while the view was live included (a document's History once its history
arrives, Move to Desktop once the desktops start). An app's `addCommand`
during its view's build leaves with that view.

**The title opens the Command Palette.** Every window's title (and
⌘/Ctrl+Shift+P, the Window command `window.command-palette`) opens it, hung
under the title; `window.openCommandPalette({ query?, anchor? })` opens it from
code. The chevron shows on hover or while the palette is open (always on touch). A
document window keeps its icon; double-clicking the title renames a document and
does nothing more to a plain window, while double-clicking the bare titlebar
toggles Maximize/Restore (DOM renderer; Skia has no titlebar double-click). One rule places every command: **each command group is
a page**. The curated empty view is **the app's title list** (its own picks,
flat), then one row per group that opens its page: the app's groups in the
order they first appear, then **File ▸** (the `doc.*` commands, with the app's
File commands after them), **Edit ▸** (every `edit.*` command, Undo/Redo/
History first, then the app's Edit commands) and **Window ▸** (every
`window.*` command, then the `toolbar.*` ones). A group whose every command
the title list already shows has no page row. There are no section headers
and no All Commands: every command is reached through its group, and the
Edit and Window commands are never rows beside the app's, even when a title
list names one. A window with no title list opens on its group pages. Every
pushed list opens with a back row that is its title ("‹ EDIT", dim, the way
back out, never a command) and a rule under it. Pushing a
list slides it in from the right, Back from the left. The palette's height eases
to the new list's as it goes. Every row keeps a glyph slot, so labels line up
whether a command has an icon or not. The curated view
chooses no row: Enter does nothing until the user types (which chooses the
best match) or arrows, so an accidental Enter never runs Undo. Typing searches
every command ("Parent ▸ Child"), disabled ones dimmed and inert, toggles
checked. A submenu child the window also holds as a command of its own (so
its key runs it — a Wren form's File ▸ Open) is still listed once, under its
parent, and a group page shows a submenu as one row that opens. Group pages, submenus
and a command's `Menu` submenu push a list with a back row (→/Enter open, ←/
Backspace on an empty field go back, Escape closes). Picking closes the
palette, gives the focus back, then runs the command. Other searches are
`PaletteSearch`es: `window.addPaletteSearch(new PaletteSearch(prefix,
placeholder).items(rows).onPick(…))` — a query starting with the prefix
searches its items (Wrench's symbols are one). The lists are pure values
(`sdk/gui/internal/palette-model.ts`); the widget is
`sdk/gui/internal/widgets/command-palette.ts`. A data submenu (Recents, Revert
to) is `noPalette: true` so search does not walk it. A command whose
submenu is a `Menu` is not walked by search either: Wrench's Edit ▸, Code ▸,
Debug ▸, Format ▸ and View ▸ are such commands, each a `liveMenu` of its
group's existing commands' `menuItem()`s, so a search finds every command
once.

**`window.titleCommands(entries)` is where an app's own commands go** — Print…,
Options…, Help…, YoreLink…, Word Wrap, Card ▸, Start. An entry is a command id
or `"separator"`: a list of ids the app chooses, never raw `Menu` rows. There
is no hook for appending rows, so the junk drawer cannot come back. The rows
the document apps once appended to their titlebar menu are title lists now:
Text `text.word-wrap, separator, text.speak, text.voice, separator,
text.share`; Page `page.print, separator, page.share`; Sheet, Brush and Burst
their `<app>.share`; Slide `slide.print, slide.card` (New / Duplicate /
Delete Card), then `slide.share`; Scribe `scribe.save-as-droplet`; Groove
`groove.library`; Viewer none (Open PDF… stays the `viewer.open` command,
reached by search, beside the document's Open). Surf's own titlebar menu
became `surf.new-tab`, `surf.new-window`, `surf.close-tab`, `surf.next-tab`,
`surf.previous-tab`, `surf.console`; Burst's View ▸ rows are the
`view.panel.*` commands its `DockLayout` registers (search, its View page).
YoreLink is `<app>.share` in every app, Text included (group Share, glyph
`handshake`, "YoreLink…" / "Stop YoreLink"). A peer or guest window builds the
same view, so it has the same commands and slot, minus `doc.*` and minus
`<app>.share` and its title row: a peer leaves a session by closing.

**System commands the app does not declare:** `window.*` on every window
(Minimize, Maximize/Restore, Roll Up, Tile ▸, Move to Desktop ▸, Close — the
same list the Maximize button's and the titlebar's right-click menus draw),
keyed ⌃⌥ (Ctrl+Alt) like the desktop's ⌃⌥←/→: ⌃⌥↓ Minimize, ⌃⌥↑
Maximize/Restore, ⌃⌥R Roll Up, ⌃⌥⇧←/→/↑/↓ Tile halves, ⌃⌥⇧W Close
(`WINDOW_COMMAND_CHORDS`; a submenu child's chord runs it, as Tile's do);
`toolbar.show`/`toolbar.customize` on a window that declared a toolbar
(`window.toolbar`, even an empty one — never otherwise, in the palette or the
titlebar's right-click menu); `edit.undo`, `edit.redo`, `edit.cut`,
`edit.copy`, `edit.paste`, `edit.select-all`, routed by focus (the focused
widget, or its nearest ancestor that declares `editOperations`/
`bindEditOperations`/`onEditCommand`, performs them; a focused field owns its
own undo/redo; the window is the fallback); and `doc.*` on document windows.
`Widget.focusOnPress(false)` makes a control (every toolbar button, Calc's
keys) not take focus when pressed, so Copy from the toolbar acts on the field
still focused; Tab still reaches it. On Button it is the designer's Focus On
Press row (`isFocusOnPress()` reads it).

**Edit routing, press focus and local keys.** `editOperations` (and
`bindEditOperations`/`onEditCommand`) only ROUTES the `edit.*` commands: the
nearest declaring widget around the focus answers. Declaring them never makes
a widget focusable, so a container may answer for what is focused inside it
without joining the Tab order (Groove's body answers the clipboard and Select
All for the notes after a track row is pressed; Burst's dock and banner answer
Select All). A LEAF editing surface that nothing native focuses — a
`VectorCanvas` used as a drawing (Groove's piano roll, Burst's canvas) — also
calls `takeFocusOnPress()`: it becomes a focus stop that a primary press on it
focuses, so its operations and keys reach it; the nearest declaring widget
wins, so the leaf's own list beats its container's. `DesignSurface` focuses
itself on press already and needs neither. **Press focus is shared policy**
(`#focusPressedSurface` in `widget-kernel.ts`), because Skia has no browser to
do it: a primary press inside a container focus stop (`focusStop()`/`tabIndex`
— a list, grid, tree, table, tab strip) focuses it; DOM leaves that to the
browser (`pressFocusExecutor: "native-peer"`). A press never leaves nothing
focused on purpose: the desktop itself takes the focus on press
(`takeFocusOnPress()` in `shell/desktop/surface.ts`), so the window the user
left stops drawing its caret and the arrows reach the icons; the taskbar
does the same, and Tab then walks its items (each a `taskbarButton`,
`shell/taskbar/keyboard-button.ts`: a Tab stop that Enter and Space
activate, with a dashed focus rectangle).
`localStorage["yore.focus.ownerDebug"]="1"` traces it (`[focus-owner]`). A widget with a key handler claims
every plain key, so a plain-key command (Viewer's `+`, Groove's Space) steps
aside while it is focused, unless the widget names the keys it handles:
`interactions.localKeys` (a closed `KeyboardEvent.key` list; protected
`localKeys(keys)` on a `Widget` subclass). `Tree` (arrows, Home/End,
PageUp/PageDown, F2, Enter — Space instead when multi-select), `ListView`
(arrows, Home/End, PageUp/PageDown, while its rows are choices),
`ToolPalette` cells and Viewer's thumbnail strip (Enter, Space) declare
theirs. A key OUTSIDE that list which the widget does not consume bubbles on
to the window, so a plain window command on it (Wrench's Delete, Burst's
Delete) runs from there: gate such a command on where the focus is (Wrench's
Delete and Duplicate follow `designerKeys` or the Outline, so Delete from an
Explorer folder row or the Watches list deletes nothing). A Tree `onKeys`
handler that calls `preventDefault()` CONSUMES the key — it stops there and no
window command on the same chord runs too. Chord spellings: `"space"` names
the space bar (its key is " ") and `"mod++"` the plus key; `edit.redo` answers
both `mod+shift+z` and `mod+y`.

**Held key defaults.** `deferKeyDefault` is internal to the toolkit and Wren bindings; TypeScript apps answer synchronously and never need it. Widgets declare `_keyDefault` and `_replayKey` so a replayable key acts on the original focus owner after an asynchronous block.

**More window and panel commands.** `window.bindToolbarVisible(signal)` (or
`toolbarVisible(on)`) hides the toolbar slot while the app needs it gone
(Slide during Play), without touching the user's own Hide Toolbar.
`registerFindCommands(window, editor)` (`sdk/gui/code-editor-commands.ts`)
gives a window with `CodeEditor`s one `find.find` / `find.next` /
`find.previous` set (group Edit, "Find…", ⌘F, F3, ⇧F3) acting on the editor
that last had the focus; an app's own Find reads the same ("Find…", group
Edit: `page.find`, `viewer.find`). A `DockLayout` registers
`view.panel.<id>` for each CLOSABLE panel (its title and glyph, checked while
open, toggling it) plus `view.reset-layout`; a panel with `closable: false`
has none.

**Bindings stack in TypeScript, replace in Wren.** A TypeScript
`Widget.bind*(signal)` adds one more effect each call: binding a property
twice leaves both running, so bind once. `Command.bindEnabled`/`bindChecked`
replace the previous binding, and so does every Wren `bind*` (one binding per
object and property; a script that binds again changes what it follows).

**The toolbar is a window slot, curated, customizable and optional.**
`window.toolbar(defaults, { id, labels })` declares the top-level toolbar the
window system draws under the titlebar; an app places no toolbar widget for it.
`defaults` is the arrangement a fresh profile gets — ids of commands and of
`new ToolbarItem(id, label)` widgets registered with
`window.addToolbarItem(item)`. It is drawn only while it holds an item and the
user has not hidden it, so an app with nothing to put there (Calc, Brush) has
no strip; Text declares an empty one (`[]`), so a fresh profile has none but
Customize Toolbar… can fill it. The user customizes it from the strip's or titlebar's right-click
menu or the palette (Customize Toolbar…): any command can be placed, including
Undo, Print and Help, and the arrangement, label style and hidden flag are saved
per app and toolbar id (`window.setToolbarEntries/Labels/Hidden` drive the same
state). **The default arrangement holds only the app's own tools** — formatting,
Insert Clipart, New Card, Play, Publish, Find, Back/Forward. A default never
holds `edit.*`, `doc.*`, `window.*`, `toolbar.*` or a Print, Options,
Preferences, Help or Settings command; those live in the title list.
`apps/toolbar-rule.test.ts` enforces this on every `toolbar(` defaults array
and on button tooltips (`.tooltip("…")`, a `tip:` option, a `helper("icon",
"Tooltip", …)` call), with a per-entry allowlist that states why (Buzz's
Preferences footer; a domain command whose word is on the list, like Beacon's
"Copy a link to your feed" or Mail's Reply, which wears the undo glyph).
**Exception: games**, where Undo is a game move (Solitaire).
Only the top-level toolbar is customizable; a secondary toolbar inside the
content (Wrench's per-tab toolbars, Page's formatting row) stays app-built,
its buttons made from commands.

**Menubars are banned, and no window has a titlebar menu.** A row of labeled
File / Edit / View / Help (or Movie / Emulation) menu buttons is not allowed
anywhere: its items are commands in the title list. A window has no `Menu` of
its own for the title to show, and a document's `DocumentCfg` has no rows to
append — an app's own actions are `Command`s in `titleCommands`.
`scripts/check-titlebar-menus.mjs`, run by `bun run typecheck`, fails on a
menubar button — `new Button("File")` in TypeScript or `Button.new("File")` in
Wren (`.wren`, `.wap`, `.wrench`) with `.menu` in its call chain, matched by
the literal label only — and on any titlebar-menu hook (`extraMenuItems`, a
`titleMenu` option, `installAuxiliaryTitleMenu`, `window.menu(…)`), naming the
file and line; it has no ledger. Menus everywhere else are fine: `Button.menu`,
`popupMenu`, `openMenu`, `Command.submenu`, DockLayout and Select menus, the
tray.

**Right-click menus** reuse commands: a row that does what a command does (Undo,
Copy, New Card, Delete, Run…) is `command.menuItem()`, and the object's own rows
("Open link in new tab") stay as they are. The standard Edit rows are
`window.command("edit.undo")?.menuItem()` and so on: they act on the window's
last focus owner, and `takeFocusOnPress()` covers a primary press only, so a
context menu with Edit rows focuses its surface first (`surface.focus()` in the
right-click handler, as Page, Sheet, Slide and Groove do). A
command acts on the selection, so a menu over a list or tree selects the clicked
row before it builds the command rows. The desktop, Filer's icon menu, the
taskbar, tray, Start menu and engine apps' own menus are out of scope.

**The document icon is a file proxy.** Dragging it is Filer's file drag (Alt/
Option forces a copy in Filer, the desktop and proxy drops; a move makes the
window follow via `followById`); right-click or ⌘-click opens the path menu.

**Global vs. per-tab.** An app whose window hosts different kinds of document
(Wrench's Design and Code tabs) keeps its main toolbar for commands that apply
whatever is in front (Wrench: Start, End, the debugger while a program
runs) and gives each tab its own toolbar above its content for the
commands that only apply there. Commands that only matter in one state show
only then (`bindVisible`) — Wrench's Break/Step buttons exist while a program
runs, Apply Code Changes while edits are pending. Prefer a standard key over a
button: Cut/Copy/Paste/Duplicate/Delete live on the right-click menu and their
keys, not on a tab toolbar either.

**Menu buttons — the caret standard.** A toolbar icon button that opens a menu
is `new Button().look("tool").icon(name).tooltip(label).ariaLabel(label).menu(menu)`.
Setting the menu is what marks it (`semantics.hasPopup: "menu"`), and
the renderer — DOM and Skia, from the shared `MENU_CARET` geometry — draws the
small down-arrow (`img/icons/yore/menu-caret.svg`) in the button's corner. No
label, and an app never draws a caret itself. The `Menu` is live — bind its
items' check and enablement, or rebuild them as it opens (`liveMenu("", build)`
from `sdk/gui/menu.ts`) — so what shows
is current; the button stays held
down while its menu is open; click, Enter, Space and Down open it. Group many
related commands behind a few menu buttons instead of a row of icons (Wrench's
Order▾/Align▾/Size▾/Spacing▾/Center▾, the Code tab's
Bookmarks▾).

**Labeled pickers.** A toolbar button that shows a current CHOICE and opens a
menu of the others (Wrench's `Run: Form1▾` startup object, a configuration)
is `new Button().look("tool").dropdown().bindText(label).menu(menu)`.
`dropdown()` declares `paint.menuCaret: "trailing"` and reserves right padding;
both renderers draw the caret after the label (`MENU_CARET_TRAILING`). Mark
the chosen item with `.indicator("radio").checked(true)`, and head the menu
with a `.header()` item naming the setting.

**Panels▾.** An app with a `DockLayout` offers one Panels▾ menu button whose
menu is `dock.viewMenu()` — one checkable item per registered panel
(checked while open; choosing it toggles the panel) plus Reset Layout — never a
toggle button per panel. It is `dock.panelsButton(shortcut?)` (the standard
icon menu button with the caret; pass the hint if the app binds a key), and it
is the LAST child of the app's status bar, at its trailing edge — never on a
toolbar, which carries the app's tools. Burst, Wrench, Viewer, Filer, Beacon, Mail and Atlas place it there.

**Overflow.** `Toolbar` handles a narrow window itself: trailing buttons move
into a » menu button (the caret standard) and come back when there is room.
Only `Button`s (a row, or a submenu if the button has a menu) and
`ToolbarSeparator`s overflow; another widget (a `Select`) stops it, and a
`Spacer` is skipped. The overflowed buttons are held, not hidden, so an app's
own `bindVisible` keeps working, and choosing a row presses the real button.
Nothing to write in the app. `localStorage["yore.toolbar.overflowDebug"]="1"`
traces each reflow (`[toolbar-overflow]`). **Pinned trailing items:** a widget
with no menu form placed after the toolbar's LAST `Spacer` (Wrench's search
field) stays at the end instead of stopping overflow. Give it a width and a
smaller `minW`: flex shrinks it first as the toolbar narrows, then the buttons
before the Spacer move into », its width held in reserve.

**Command palette.** See "Commands, the title palette and toolbars" above: one
palette per window, opened by its title, fed by the window's commands and its
`PaletteSearch`es (`openQuickOpen` takes `modes` for a prefix list of its own,
as Wrench's search field does). It lists commands only; the one `Menu` it
shows is a command's own submenu, pushed as a list when the command is
picked.

**Shortcut hints.** Every toolbar tooltip, palette row and menu row names its
key, and it comes from the command: `command.shortcut("mod+p")` binds the chord
(more chords can follow) and produces the hint ("Print (Ctrl+P)", "⌘P" on a
Mac), so the key shown is the key bound. Where there is no command, derive the
hint, never hand-write it: `cx.shortcut(action)` for a `cx.bindKeys` keymap,
`formatShortcut(chord)` for a chord from an app's own table (Wrench's
`WRENCH_SHORTCUTS`), and `standardShortcut("undo" | "redo" | "cut" | "copy" |
"paste" | "select-all" | "find" | "print")` for the shared editing commands
(`sdk/gui/shortcuts.ts`). The palette's and menus' rows draw a Mac hint's
⌘⌥⇧⌃ and arrow/return/tab/delete/escape symbols as pixel key-cap glyphs
(`sdk/gui/internal/shortcut-glyphs.ts`, `img/icons/yore/key-*.svg`): the UI
face has none, and the fallback symbol font looked wrong beside it. They spell keys for the platform — "Ctrl+Shift+F8"
elsewhere, "⌃⇧F8" and "⇧⌘Z" on a Mac, where Redo is ⇧⌘Z (Ctrl+Y elsewhere);
`shell/main.ts` sets the platform at boot.

## Widgets: use the defaults, grow the toolkit

- **Size each axis with `widthSizing` / `heightSizing`** (`sdk/gui/sizing.ts`,
  Figma's resizing modes): `Sizing.fixed(n, { min?, max? })`, `"hug"` (the
  content's size) or `"fill"` (the container's space — a share of a row's
  free space along it, `Sizing.fill({ share })`, stretched across it; the
  container's full size in a block; between the left/right offsets when
  positioned). The value is kept on the widget and resolved by the kernel
  into the flex/box primitives both renderers already realize, again
  whenever the widget is re-parented or its container's `mode`/`align`
  changes — so it is correct in a row, a column, a block or a positioned
  box without the caller knowing which. A Fill child of a container that
  Hugs the same axis Hugs (Figma's rule). It owns width/grow/shrink/basis/
  alignSelf/min/max on its axes: do not also hand-set them. `fill()`,
  `grow()`, `flexNone()` stay as the low-level flex primitives for the
  existing call sites. `DesignSurface` items take the same modes
  (`sizing: { width, height }`), and its flow boxes are in flow so a
  hugging container sizes to its children. Tests with real geometry:
  `sdk/gui/sizing.test.ts` (Yoga) — Fill sharing, Hug, min/max, nesting.
- **A box's content alignment is `textAlign` (x: left/center/right/justify)
  + `verticalAlignment` (y: top/middle/bottom)**, a closed layout value both
  renderers realize (DOM: block `align-content`; a native button, which
  always centres, becomes a flex row that keeps its caption's spaces;
  Skia: the text's paint offset, a block's children as a group). A check
  control maps it onto its row. The CSS `vertical-align` method is
  `lineAlign()` (an inline box on its line, a table cell's content) — not
  box alignment; do not reach for it to centre text in a box.

- **Focus has ONE look: `Style.focusRing()`** (`sdk/platform/renderer/focus-ring.ts`),
  a 1px dashed accent rectangle a pixel INSIDE the control's border (the
  border itself never changes for it). Buttons, text fields, links and code
  editors wear it with no code (`DEFAULT_FOCUS_RING` and the recipes in
  `widget-defaults.ts`); a container focus stop (a list, tree, grid, table)
  says `paintState("focus", new Style().focusRing())`. `focusRing("outside")`
  is for a control too small to hold one inside (check box, radio, slider:
  the ring goes round it); `focusRing("none")` for a field whose surrounding
  row shows focus instead (`focusWithin(new Style().focusRing())` on the
  row — SearchField, Console's prompt, the IP-address group). A focus state
  never sets `outline(…)` of its own: `sdk/gui/focus-ring-rule.test.ts`
  fails on one. The ring follows Windows 2000's keyboard cues, in both
  renderers: a click focuses a control (Space/Enter still act on it) but
  draws no ring until the next non-modifier key; a text field always shows
  it. A row that marks where the keyboard is inside a focus stop (a
  multi-select tree's focus row, a table's cursor row) sets
  `paint({ focusMark: true })`, never an outline, and wears the ring when
  its focus stop does. A self-scrolling widget (Tree, ListView, DataTable…) must
  scroll ITSELF (`grow().minH(0)` in a column), never sit inside another
  `scrollY()` box, or its inset ring scrolls away with the rows.
- **`Widget.inert(on = true)` / `bindInert(signal)` exclude the whole subtree
  from focus, pointer interaction and accessibility without changing its paint
  or descendants' enabled state.** Use this for temporarily inactive content;
  `inert(false)` restores the descendants' own focus/interaction settings.
  `noPointer()` only affects pointers and does not stop Tab or programmatic
  focus. Popover uses inert while awaiting placement and during dismissal.

- **`Widget.enabled(v)` / `isEnabled()` / `bindEnabled(signal)` is the one
  enabled state for every widget** (there is no `disabled()`): a control
  greys out natively, and a disabled widget and everything inside it take no
  clicks, keys or focus (shared policy; the DOM renderer makes an element
  with no native disabled state inert, as Skia's hit test already did).
  Placement is widget API too: `move(x, y, w?, h?)` sets the left/top offsets
  (which place a positioned widget) and makes a given axis Fixed,
  `width(n)`/`height(n)` make one axis Fixed, `getLeft/getTop/getWidth/
  getHeight` read them back (a non-Fixed axis reads its laid-out size),
  `bringToFront()`/`sendToBack()` order it among its siblings (give the
  container `z(0)` so a negative z stays in front of its background), and
  `tag(value)`/`getTag()` keep a value of the caller's. `onResize` BUBBLES
  (a watched descendant's resize reaches its ancestors — Toolbar's overflow
  relies on it), so a handler that means its own size checks `e.id ===
  widget.id`; Wrench's run form shrank to its OK button without that check.

- **`Widget.onKeyStroke(sample)` / `onFocusChange(focused)`** report key
  strokes and focus changes on a widget OR anything inside it (keys and focus
  bubble from the focused widget) as immutable values: `kind`, `key`,
  `code`, `keyCode` (0 when the platform has none), `repeat`, `composing`,
  `inText` and the four modifiers. Return a response (`{ type: "consume" }`)
  to stop the key. Wrench's running form wires every control's own widget with
  them to raise `KeyDown(keyCode, shift)`, `GotFocus`…; `Window` is a widget,
  so `window.onKeyStroke` hears every key in its content. `Window.onKey`
  stays the frame-level keymap hook.

- **`DesignSurface`** (made by `Artboard.designSurface()`, which shows it as
  the artboard's surface; it is not a Toolbox control) hosts real inert
  widgets on a retained artboard, with
  selection, marquee, eight-handle resize, grid snapping and immutable
  gesture proposals. Its state is values: `designItems`/`bindDesignItems`,
  `surfaceSize`, `tool`, `selection` + `onSelectionChange`; each item's
  widget comes on request (`onItemNeeded(item)` → `itemContent(id,
  widget)`) and is kept by id while the item's `contentKey` stays (Slide
  sets it to what its object is; a new key rebuilds the widget). **Nesting:** an item with `container: true` accepts
  others; an item naming it as `parent` has x/y in its frame, is drawn inside
  its wrapper (clipped to it) and moves/hides with it. A click hits the
  innermost item; a create drawn over a container, and a move dropped on one,
  carry `parent` (`null` = the surface) with the rect / dx·dy in the NEW
  parent's frame; a move that stays put omits it, so a flat surface (Slide)
  sees exactly the old shapes. A marquee sweeps only surface-level items. The
  pure helpers are `parentsOf`/`absoluteRect`/`hitItem`/`dropTarget` in
  `design-surface-geom.ts`. **Flow mode:** a container with `flow`
  (`{ direction, gap, padding, justify, align }`) lays its children out in
  the toolkit's row/column box (no layout engine of the surface's own); a
  child's `flex` (`{ grow, stretch }`) sizes it — `grow` 0 keeps its
  width/height along the flow. Flowed items are hit and outlined where the
  renderer laid them out (measured). A create or move into a flow carries
  `index` (an insertion line shows where); a move out of one carries
  `positions` in the new frame; a flowed item's resize means only its size.
  `flowIndex`/`flowInsertion` are the pure helpers. **Slots (G2):**
  `itemSlot(id, name, widget, flow?)` makes a widget INSIDE an item's
  content (a SplitView's pane) the container its children with `slot: name`
  sit in: their wrappers are attached into it, their x/y are in its frame,
  and a create or move dropped over it carries `{ parent, slot }`. Pass
  `flow` when the widget lays its children out itself (a Toolbar: the item
  itself as slot `""`, no `flow` of the item's own). Internally each slot is
  a measured, unselectable frame item, so hit-testing, drop targets and
  insertion lines need no special case; `placed()` and every change report
  only the caller's items. `itemContent` clears an item's slots (its
  children wait in the item, never disposed with the old content) — give
  them again for the new content. A slot has no designed size (a dock
  panel's body is the panel less its header), so a placed child's Fill axis
  in a non-flow slot stretches across the slot's laid-out frame, keeping its
  leading inset at the far edge (as the running form places it), and is
  reported at its measured rectangle. `grid(step)` + `showGrid(on)` + `snap(on)` are
  independent (dots can show while gestures land on any pixel; Alt always
  bypasses snap). A `hidden` item is not drawn, hit, swept by the marquee,
  given chrome or moved by a gesture, yet stays in the selection another view
  (an outline) put it in. It has no surface grip — a host that lets the user resize
  the artboard puts it in an `Artboard`. The app commits document changes; `interact` routes
  input to exactly one child. `SlideObjectView` and `SlidePaintLayer` are
  its first content and Slide's only author view. Both are COMPOSITIONS, not
  renderer kinds (#1513, audit A2): an object is a `Text` of styled runs, a
  `Button`, an `Image` or a one-node `VectorCanvas`; a paint layer is a pixel
  `Canvas` whose tools stamp Painter rectangles (`lineStamps`/`rectStamps`/
  `ellipseStamps` in `sdk/std/pixel.ts`) and report the layer as a PNG data
  URL. `Slide` is the player only (in-window Play, a full-screen `Surface` for
  Present, `printCards` for paper), built from the same object views; do not
  put authoring back in it, and never reintroduce a slide renderer kind.
  `SlideObjectView.bindEditing(signal)` edits a text object in place while it
  is the `interact` item (the artboard un-clips; the item's own presses never
  dismiss) in a `RichTextEditor("text-box")`; leaving reports an
  `onTextEdit` value synchronously, and a view disposed mid-edit still
  reports it.
  `overlay(widget | null)` puts a layer above the chrome and capture layers,
  filling the surface, for a designer MODE that takes the pointer (Wrench's
  Tab Order view: numbered badges, clicks renumber). The caller maps press
  positions to items itself; replacing or clearing the overlay disposes it.

- **A Window IS its content root — style it in one chain.** `cx.window` is an
  ordinary widget for composition: `window.flexCol().fill().background(windowColor())
  .child(toolbar).child(host)` reads as one fluent chain, with no `.body` hop
  (the transitional `window.body` accessor is gone; so is the gate that
  policed it). The frame around it — titlebar, resize grip, chrome — is a
  private renderer-owned node the app never holds.
  - **The one sharp edge:** inherited widget methods act on CONTENT
    (`hidden()`, `bindVisible()`, `opacity()`, `onPointerEvent()`,
    `measure()`), while the NAMED frame methods act on the WINDOW
    (`visible()`, `hide()`, `rect()`, `setGeometry()`, `title()`, `onKey()`).
    The window system's own half — frame state, reveal, identity in the
    desktop's policy, pointers on the whole frame (Show Desktop's restore
    guard) — is `windowSystem(win)` (`sdk/gui/internal/window-system.ts`),
    for sdk/system and shell only: programs and Wren never see it.
  - **Never hand-add a chrome allowance to a window size.** `width`/`height`
    (manifest and `setGeometry`) are FRAME dimensions, so `stack.height + 44`
    style arithmetic bakes today's titlebar/border metrics into app code and
    silently rots when they change (compact/utility titlebars, mobile, a
    theme). State the content size instead and let the window system measure
    its own chrome:
    - **At mount:** `contentWidth`/`contentHeight` on `toolkitApp` /
      `mountToolkitWindow` / `mountWindow` — the BODY's content box, both axes
      required, mutually exclusive with `width`/`height`, and never
      grid-rounded (exactness is the point). scummvm/tic80/wasm4 are the
      reference manifests; persisted geometry and mobile auto-maximize still
      win over it.
    - **At runtime:** `window.setBodySize(w, h)` for the whole body, or
      `window.sizeToContent(target, w, h)` when the fixed-size picture sits
      BELOW the body root, under bands the app itself composes — a play bar, a
      toolbar + statusbar. `sizeToContent` measures everything between the
      frame edge and `target` (chrome AND those bands) and grows the frame by
      the shortfall. Slide's Play mode and the Machines VM window are the
      reference callers. It reads layout metrics, not visual boxes, so it is
      safe against the reveal transform — but it needs the target's final
      layout, so flip your play/run chrome on FIRST, then size.
- **Don't re-declare what the defaults already do.** `WindowBody` is a
  border-box column with full width, flexible growth and zero minimum sizes. `Button` IS the OS-standard button: the base.css face (square,
  3px/12px padding), the dialog-chrome `min-width: 72px` (yore-dialog-btn's —
  "OK"/"Close" shouldn't shrink to stamps), the standard hover/press wash
  (accent .1/.18), and the focus ring. Override per property only when the
  button genuinely differs — grid-track keys and classic-parity port recipes
  pin `.minW(0)` (calc, the settings ports); own state colors override
  `.hover()`/`.active()`. Chromeless icon affordances are `Button.look("ghost")`
  (minW already reset; pair with `.reveal()` — the 0.35 → row-hover 0.6 →
  self-hover 1 cascade — inside a `.group()` row).
- **The authoritative widget list is the `export`s of `sdk/gui/toolkit.ts` —
  grep it before hand-rolling ANYTHING; this prose list lags the code.** Every
  widget below shipped from a real caller, so the thing you're about to build
  by hand almost certainly exists: a data grid (`DataTable`), a tree
  (`Tree`), a resizable split (`SplitView`), a tabbed pane (`TabbedPane`), a
  search field (`SearchField`), a list of rows (`ListView`), a sidebar rail
  (`Sidebar`), or a sandboxed browser/document surface (`WebView`).
  Hand-rolling one that exists is a defect (internals' first port
  hand-rolled a `TreeView` + a bespoke table that both already existed — it was
  rejected and redone). If it genuinely doesn't exist, ADD it to the toolkit
  with your caller — never work around the gate with a raw `Box`/`.cls()`.
- **Sidebars, left rails, master/detail, and any pair of adjacent panes MUST be
  a resizable `SplitView`** (draggable divider, persisted width, collapsible
  side) — NEVER a fixed-width `Box` + a show/hide toggle, and never a hand-rolled
  `.cls("…-split")`. Eric's standing rule: "apps with a sidebar like Help should
  have resizable panes." The Wave-A batch (help/glyphs/server/omnia/beacon/surf/
  spin/scribe) and filer hold this; viewer/machines/internals regressed to
  fixed panels and had to be redone. A collapsible rail pairs `SplitView` with
  `bindShowA`/`bindShowB` (it hides the pane AND the divider); persist the width
  with `persistKey`.
- **`SplitView` already does the four things every call site used to spell out
  (roadmap I12) — do not re-add them.** It **self-grows** (`.grow().minW(0)
  .minH(0)` is baked in; override only to change it, as `file-picker.ts` does
  with `.growAuto()`). A fixed pane's initial size is an OPTION, never styling
  on the pane: `defaultPx` for the pane's own width, **`slotPx`** when you are
  reproducing a classic grid track or bordered rail whose `border-right` the
  divider replaces — say the classic track width and the widget subtracts its
  own divider (never hand-write `.flexNone().w(N - 1).minW(0)` again, and never
  re-derive that "minus one" in a comment). And `bindShowA`/`bindShowB` take
  **`{ persist: true }`** to store the pane's shown/hidden state next to the
  width under the same `persistKey` — `{ legacyKey }` carries an app's own
  pre-widget storage key over once. Do not hand-roll a visibility key + a
  write-back effect; nothing stored leaves the app's default alone, so
  adopting it never changes a fresh profile.
- **Tool palettes use `ToolPalette`; fixed-size artboards use `Artboard`.**
  Never hand-roll a tool grid, a tool strip of icon-look `Button`s, a toolbar of
  selected tool-look `Button`s standing in for tools, a canvas host with resize
  grips, or a padded stage around a fixed-size surface. Brush, Burst and Slide
  are the consumers; Wrench adopts both next.
  - **`ToolPalette`** (`sdk/gui/internal/widgets/tool-palette.ts`) — groups of 32×32
    bevelled icon buttons laid out `columns`-up (default 2), a rule between
    groups, Brush's face (Win95 bevel, accent 0.1 hover, accent 0.22 active),
    and an `options(widget)` slot under a rule for what belongs to the tools
    (Brush's size pips, Slide's paint colour and size), shown or hidden with
    `optionsVisible(on)`/`bindOptionsVisible`. The constructor takes layout
    only (`columns`, `views`, `label`); everything else is state and events,
    so a Wren script drives it the same way. `groups([{ items }, …])` are the
    buttons: items are `{ id, icon, label, shortcut? }` tools, `{ kind:
    "action", … }` commands reported by `onAction(id)` (Burst's Place image,
    Slide's Insert Clipart) and `{ kind: "toggle", … }` options reported by
    `onToggle(id)` and shown pressed with `toggled(id, on)` (Burst's Snap) —
    one face for all three. Selection is value-only: set the active tool with
    `value`/`bindValue`, get picks from `onPick`, write the pick back
    yourself. A group `{ id, own: true, items }` is its OWN selection set —
    sub-tools that belong to one tool (Slide's paint tools): pressed against
    `groupValue(id, tool)`, reported by `onGroupPick({ group, tool })`; any
    group with an `id` hides with `groupVisible(id, on)`. Values, toggles and
    group state are kept by id, so `groups` may be replaced. `shortcut` is a
    HINT in the tooltip ("Pencil (P)"); the key itself stays bound in the
    app's keymap. `onLock(tool)` reports the second click of a double-click
    on a main-set tool (after its pick) so a designer can keep the tool
    armed — Wrench's sticky Toolbox tool — and `locked`/`bindLocked` gives
    its button a solid accent border (only a palette that uses them gets the
    border style: it shares the pressed state's selected style). Keyboard: ONE tab stop (the active tool),
    arrows rove focus 2-D across groups (skipping hidden ones), Home/End jump,
    Enter/Space activate — moving focus never changes the tool (WAI-ARIA
    toolbar pattern), and the palette consumes those keys so a window-level
    arrow nudge does not also fire. Glyphs must not repeat anywhere in one
    palette (sub-groups included). **A tool palette is a dock panel when the
    app already has dock panels; otherwise fixed.** Fixed (Brush, Slide): place
    it with a margin (`.m(6)`) at the window's left, stretched to the work
    area's height. Docked (Wrench's Toolbox, Burst's Tools): declare it as a
    `DockLayout` panel in a narrow left column of the default layout (Burst:
    `dockTabs(["tools"])` at 112px — wide enough for the panel header's
    title, ⋯, pushpin and close), so
    it closes, re-docks, auto-hides and floats like the other panels and a
    layout stored before it existed reconciles it into that default spot.
    A docked palette also passes **`views: { persistKey }`**: the palette
    then IS the panel's body — no border, fill or margin of its own inside
    the panel's frame (never wrap it in `.m(6)`) — with icon view filling
    the panel with an auto-fill grid of 32px tiles (columns follow the
    width — `columns` is ignored — and so do Up/Down) and list view one row
    per tool with its name. The choice (stored under
    `yore-tool-palette.<key>.view`, icons by default) is NOT a button in the
    body: the palette's `viewMenu()` is an Icons / List radio pair the
    app hands to its panel's ⋯ menu (`menu: palette.viewMenu()` on the
    `DockLayout` panel). Those items use the
    `grid-2x2` and `bulletlist` glyphs, so the palette's items must not
    (Burst's Snap is `wrench-align-grid` for this). A
    fixed palette leaves `views` out and stays the framed N-up grid it was.
  - **`Artboard`** (`sdk/gui/internal/widgets/artboard.ts`) — Brush's sunken,
    scrollable client area hosting ONE fixed-size surface 1px inside the
    bevel, top-left. `.surface(widget)` places it (absolutely positioned
    content resolves against the surface box), `.bindSize(signal<{ width,
    height }>)` sizes it, `.resizable({ edges?, min?, max?, snap? })` adds
    right/bottom/corner handles that appear when the pointer comes within 28px,
    and `.onSurfaceResize(({ width, height, phase }) => …)` reports `preview`
    (a dashed outline shows the proposal), `commit` (possibly the unchanged
    size) and `cancel` (the starting size, on a lost pointer or when the handles are removed mid-drag). Proposals snap,
    then clamp. **The widget never resizes itself:** apply a commit by writing
    the size signal and recording your own undo. It self-grows like
    `SplitView`. It is a `Box`, so a host whose surface paints the window
    colour tints the backdrop with `.background(…)` to keep the edge visible.
    `.surfaceMargin(px)` moves the surface off the bevel (default 1px, Brush's;
    Wrench uses one grid cell). `.bindSurfaceInsets(signal<{ left, top, right,
    bottom }>)` declares a decoration the surface draws around its bound size
    (a window frame around a form): size, snap, limits and reports stay the
    INNER box's, while the stage, the drag outline and the handles grow to the
    decoration's outer edge. Slide's author card sits in one at
    `surfaceMargin(20)`; its handles are HyperCard's Stack Info ▸ Resize
    (`snap: 10`, 160×120 to 1920×1200), off for a read-only YoreLink peer, and
    the status bar reads the proposed size out while a drag runs. **Burst** hosts its
    `VectorCanvas` on one too: the model owns `doc.width/height`, a handle
    commit goes through Burst's `commitDoc` (one undo step, anchored top-left
    so objects keep their coordinates), the status bar reads the proposal out
    while dragging, and a read-only peer window gets `.resizable(false)`.
    `VectorCanvas`'s `checker` appearance draws no backdrop of its own — the
    Artboard is the backdrop.
  - **Wrench uses both (F3).** Its Toolbox is a 2-up `ToolPalette({ label:
    "Toolbox", … })` — a Pointer tool plus one tool per `controlTypes()` entry,
    `bindValue` over `store.tool`, `onLock`/`bindLocked` for the sticky
    (double-clicked) tool — and its form sits in an `Artboard`
    (`.resizable({ snap: GRID, min: FORM_MIN })`, backdrop tinted because the
    form paints the window colour). A handle `preview` drives a view-local
    size override so the form follows the drag; `commit` is
    `store.resizeForm(w, h)` (one undo step); `cancel` drops the override.
    DesignSurface no longer has a surface grip of its own (`surfaceResizable`
    and the `resizeSurface` change are gone): the Artboard's handles are the
    one surface-resize implementation.
  - **`WindowFramePreview`** (`sdk/gui/internal/widgets/window-frame-preview.ts`;
    made by `Artboard.windowFrame()`, which wraps the artboard's surface in
    it and follows its insets itself) — a PICTURE of an application window's
    frame around one client widget, for designers. The titlebar, caption buttons and grip are built by the same
    `buildWindowChrome` real windows use, the box wears `FRAME_DEFAULTS` and
    the bottom rule is `FRAME_EDGE`, so a chrome/theme change reaches both —
    never hand-roll a titlebar lookalike. `.bindLook(signal<WindowFrameLook>)`
    takes a closed value (`title`, `active?`, `border?: "sizable" | "fixed" |
    "dialog" | "tool" | "none"`, `utility?`, `close?`/`minimize?`/`maximize?`/
    `collapse?`); a title-only change retitles in place, anything else rebuilds
    the chrome while the client subtree stays live. `.bindClientSize(signal)`
    is the BODY size (the frame is drawn around it); `getInsets()` is the
    frame's metrics (the artboard that made it makes room for them).
    `windowFrameFlags(look)` returns the mount flags (`noResize`, `noTitlebar`,
    `noClose`, …) for the same look: mount the real window with them so the
    two cannot disagree (Wrench's run window does, via `form-chrome.ts`). It
    registers with nothing (no window manager, taskbar, focus or stacking);
    its buttons are inert and its titlebar does not drag — a titlebar press is
    reported by `.onTitlebarPress(fn)` (Wrench selects the form). No caption
    icon: Yore's frame shows one only for document windows.

- **`SplitView` stays the default for every ordinary app; `DockLayout` is
  reserved for IDE-class tool apps where rearranging panels is part of the
  work — today that is Burst, Wrench, and, at Eric's direction, Viewer
  (Pages/Contents/Find), Filer (Places/Preview), Beacon (Feeds, around a
  list/reader `ListDetail`), Mail (Folders, around a list-over-reader
  `ListDetail`), Help (Contents/Index/Search) and Atlas
  (Find/Directions/Pins/Layers/Itinerary/Overview around the map), and
  nothing else.** A sidebar,
  a rail, master/detail, an editor with a console or preview: all `SplitView`.
  Do not reach for `DockLayout` to build a sidebar. `DockLayout`
  (`sdk/gui/internal/widgets/dock-layout.ts`) renders a pure, bun-tested arrangement
  value (`sdk/gui/internal/dock-layout-model.ts` — `split | tabs | center`, one fixed
  center that never docks): declare panels once with `.panel({ id, title,
  icon?, content?, headerTools?, menu?, closable?, minWidth? })` and the work area with
  `.center(widget)`; the user drags a panel by its header to a guide compass
  (five zones over a group, four around the center, four outer edges), tabs
  panels together, closes and reopens them. Commands: `show`/`close`/`toggle`/
  `activatePanel`/`reset`, `isPanelVisible(id)` (a boolean, reactive when read
  in a computed), `viewMenuItems()`
  (ready-made View items + Reset Layout, fresh, for an app's own View menu)
  and `viewMenu()` (the same as one live menu — that of `panelsButton()`, the
  Panels▾ button that ends the status bar, see "Panels▾"). `persistKey` stores arrangement,
  sizes AND visibility under `yore-dock.<key>`. A panel's `content` is a widget
  given up front; leave it out to build it only when the panel first shows —
  the layout asks `onPanelNeeded(id)` (in its own reactive root, so the
  content's computeds and effects outlive the render pass that asked) and
  `panelContent(id, widget)` answers (Wrench's and Burst's History). Either
  way it is RE-PARENTED on a re-dock — never rebuilt. `headerTools` are
  widgets too, owned by the layout. The
  host it lives in is a `thinScrollbarScope()`, so every scroller inside a
  panel (docked, floating or slid out) gets the compact scrollbar with no
  per-panel call. **A panel with options declares a `menu`** (a live
  `Menu`; checkable and radio items welcome — Toolbox's Icons / List)
  and its header gets a ⋯ button left of the pushpin that opens exactly
  those rows — never Float / Auto Hide / Close, which have their own header
  buttons — with NO corner caret (`Button.noMenuCaret()`: the ellipsis
  already says "menu"; the one exception to the caret standard). A panel
  without a `menu` gets no ⋯. The header's right-click menu is
  the panel's items, then Float / Auto Hide / Close. A
  panel's options go there, never as a toggle row inside its body; a
  floating panel with its own rows keeps a ⋯ at the end of its tool row. So give `content` a
  widget that fills (`.grow().minH(0)`) and keep its state inside it. Each
  render runs in a scope of its own, so bindings made while a frame or a
  panel's content is built survive later renders; before F18 the render
  effect owned them and disposed them on its next run, and a kept tab strip
  stopped following its active tab.
  A default layout may close a whole tab group (`closePanel` each member):
  reopening any member puts it where the group was, and its closed tab-mates
  join it as tabs when they reopen (Wrench's Output / Immediate / Watches /
  Locals / Call Stack group). In a split that holds the center, a non-center
  child's size is PIXELS (`[1, 200]`), not a weight.
  **On a phone** (narrower than `PHONE_BELOW_PX`, 520px, the rule SplitView
  keeps) every DockLayout drills, with no app code: the open panels (docked,
  auto-hidden and floating alike) become ONE screen of tabs before the
  center, on SplitView's drill layout and its bars — a forward bar to the
  center, a back bar to the panels. A pick in a panel's list, tree or
  sidebar goes to the center (`wirePicks`, shared with ListDetail; in a
  dock panel a tree's branch expands in place and only a leaf goes), and
  `show(id)` brings the panels screen with that panel in front. The
  arrangement is untouched and nothing is persisted; widening again puts
  the desktop arrangement back with the same live content. Pushpins, strips
  and floats do not exist there. What an app may say is designer rows:
  Phone Pane (`panels` by default, `center` to start on the work area —
  Mail), Back Label (default the active panel's title) and Center Label
  (default the window's title). A ListDetail in the center drills inside
  it, one back bar at a time; its Phone Commands row puts commands (Mail's
  Reply and Delete) in the reader's back bar, and its Phone Pane binds
  (Beacon moves to the reader for New Post and an opened link). A dock has
  no content floor under Fill (`fillsWithoutContentFloor`): a wide center
  once pushed it past a phone's width and back.
  `localStorage["yore.dock.phoneDebug"]="1"` traces it (`[dock-phone]`).
  **Auto-hide (D1)** comes free with every DockLayout: each header's pushpin
  pins its panel to the edge strip it sits nearest (`pin(id, side?)` /
  `unpin(id)` from code); the strip tab slides it out on hover (after a pause,
  gone when the pointer leaves) or press/Enter (kept until an outside press,
  Escape, or the tab again), resizable from its inner edge, size persisted,
  and its sideways pushpin docks it back where it was. `isPanelVisible(id)` and the
  View rows count an auto-hidden panel as open; `show(id)` slides it out;
  `slidOut()` is the open one. The slide-out stays laid out while closed, so
  scroll and half-typed state survive. **Named modes (D1)** are for an app
  whose arrangement genuinely changes with what the user is doing (Wrench's
  design vs run): `modes: { run: layout }` beside `defaultLayout`, then
  `mode("run")` / `mode(DOCK_DEFAULT_MODE)` and `getMode()`. Each
  mode keeps its own arrangement, visibility and slide-out sizes
  (`yore-dock.<key>#<mode>`; the default mode keeps `yore-dock.<key>`), and a
  switch moves the live content — never rebuilds it. `reset()` resets the
  current mode. Build a mode's default with the pure model ops
  (`pinPanel(dockLayout(…), "output")` for a panel that starts auto-hidden,
  `closePanel(dockLayout(…), "history")` for one that starts closed but
  remembers where View puts it back — Wrench's History).
  Do not invent a mode to have one: Burst has none (its symbol-edit state
  wants the same panels). **Floating tool windows (D2)** are one call,
  `dock.floating()` (Burst's view). `sdk/gui` cannot mount a window, so the
  float host is a host service of the environment the layout is mounted in
  (`dockFloat`, `sdk/gui/internal/host-services.ts`): the desktop's mounts
  `sdk/system/windows/toolkit-app.ts`'s `floatDockPanel`
  (`shell/desktop-host-services.ts`), and Float is offered only while the
  host says it can (`available()`); a sandbox has none. Then a panel dragged out
  past the layout's edge, or floated from its header's right-click menu (Float /
  Auto Hide / Close), moves into a utility tool window
  with the SAME live content re-parented in (the DOM renderer adopts the live
  subtree across windows, so scroll, caret and half-typed input survive — it
  is not rebuilt). Dragging the float's titlebar back over the layout shows the
  compass; a drop docks it there, Escape cancels. The float's × and Escape dock
  it where it floated from. Commands: `float(id, rect?)`, `dock(id)` (a float or
  an auto-hidden panel), `isFloating(id)`; `show(id)` raises a float. Float
  geometry is in the layout value (`floating`, per mode) and persists. The float
  is OWNED by the layout's `Window` (typed `Window.owner`, never a title match):
  stacked above it, hidden while it is minimized/hidden/off-desktop, destroyed
  with it. A float reopened from a saved layout does not take the owner's
  focus; a float the user just asked for does. Pinning, moving to another
  edge, or closing a panel while its tool window is still opening wins over
  that in-flight float. Without `floating()` (or with no desktop, as in a
  test) there is no Float row and a drag released outside the layout cancels. The drag guides are a
  body-level surface in the `dockGuide` z-band (`sdk/platform/z-bands.ts` —
  the ONE desktop z table; `css/tokens.css` mirrors it under test), so they
  paint over floats. **Named layouts (D5)** let users save, switch, and delete
  custom arrangements (`saveLayout(name)`, `applyLayout(name)`,
  `deleteLayout(name)`, `savedLayouts()`, `activeLayout()`, `layoutsMenu()`):
  persisted under `yore-dock.<persistKey>:layouts` (shared across windows of
  the same app), surfaced in `viewMenuItems()` (`Layouts ▸` above `Reset
  Layout`) and as `view.layouts` / `view.save-layout` window commands
  (`Save Layout…` prompts through `WindowHost.prompt`). **Cross-window panel
  dragging (D6)** lets a panel header drag or a floating tool window drag dock
  into any other mounted `DockLayout` in the same UI environment that shares
  its drag key (`options.key ?? options.persistKey`, coordinated by
  `sdk/gui/internal/dock-drag.ts` over `frontmostWindowAt(x, y, excludeFrameId)`):
  if the target does not declare that panel id, the live panel entry (host,
  tools, reactive scope) transfers without rebuilding; if the target already
  declares that id (two windows of the same app), the source closes its copy
  and the target docks its own copy at the drop target (`onPanelAdopt` notifies
  the receiving layout). `DockPanelFrame` (internal: DockLayout's own part, not a
  program widget) is the titled frame around one dock group — tabs on TOP: a lone panel gets a header band (icon, title, tools,
  pushpin, close), several get a `subtle` reorderable tab strip. It replaces
  hand-rolled panel header bands (Burst's old `sectionHead()`); `DockLayout`
  builds it for you. A panel body does not scroll for you: content taller
  than its slot needs its own `.scrollY()` (Burst's Properties/Layers do).
- Components before hand-rolling: `DesktopIconLabel`, `SelectionMarquee`,
  `PreviewStamp`, and `ScreensaverBackdrop` are system-owned widgets, not
  toolkit API: the first two are the toolkit's own (icon labels, the marquee),
  and the shell takes the preview watermark and saver backdrop from
  `sdk/gui/desktop.ts`, a public module that is not a Wren service. `SplitView` (two panes + draggable
  divider, px/ratio modes, persisted, collapsible sides), `Tree` (the full
  TreeView surface: nodes/expanded/value, dnd, context menu, keyboard — ONE
  Tab stop with roving selection: Up/Down/Home/End/PageUp/PageDown walk the
  visible rows and report `onSelect` without the click's expand-on-select,
  Right expands or enters the first child, Left collapses or climbs to the
  parent, Enter does what a click does; an `onKeys` callback that calls
  `preventDefault` still wins, and a consumed arrow never reaches
  `Window.onKey`; a row click focuses the tree. **A selection the app makes
  is revealed**: when `value(id)` (or, multi-select, a `values()` change that
  moves the focus row) names a row other than the one last established — by
  the app or by a click/key — the tree opens its collapsed ancestors, reports
  each through `onToggle` exactly like a twisty (an app that mirrors
  expansion, as Help and Filer do, follows; one that pushes `expanded()` back
  without them wins, and the reveal ends), then centres the row if it is out
  of view (in the tree or any scrolling pane around it). A tree that is not
  laid out yet (a hidden tab, unmounted) or does not have the node yet
  finishes the reveal on its next resize or `nodes()`. Re-pushing the same
  value — a refresh, or the app echoing a click — reveals nothing, so it
  never re-opens a branch the user closed; a reveal never takes focus. Help
  relies on this for pages opened by a link, a search or Back.
  `onRename(fn)` turns on
  inline rename — F2 on the selected row, a double-click, or
  `beginRename(id)` — and reports a changed, trimmed name as a REQUEST (the
  row keeps the node's label until `nodes()` changes it, so a refused name
  needs no undo); `renamable: false` opts a node out. `onActivate(fn)` makes a double-click
  (and Enter on the selected row) OPEN the row instead — for a tree whose rows
  open something, like Wrench's Project Explorer; rename then stays on F2 and
  `beginRename`. `TreeNode.toggles` are
  closed on/off row buttons (`{ id, icon, offIcon?, label, on }` →
  `onRowToggle(id, toggle, on)`, which never selects the row); `muted` dims a
  row. **Checkbox rows:** `TreeNode.check` (`"on" | "off" | "mixed"`) draws a
  box before the label (glyphs, so both renderers paint it; `checkDisabled`
  greys it), and a click on it or Space on the selected row reports
  `onCheck(id, on)` as a REQUEST (a partly checked row asks for on; the box
  changes only when `nodes()` says so, and the press never selects the row).
  The tree claims Space only while some row has a box. Derive a branch's
  `"mixed"` from its children in the app's model (the Setup wizard's
  component tree, `apps/installer/components.ts`): `treeCheckState(children)`
  works it out over the changeable leaves, and `treeCheckTargets(nodes, id)`
  names the leaves a branch's press sets (Atlas's Layers tree,
  `apps/atlas/layers-tree.ts`). `detail` is dim text at the row's end (a
  size); `tooltip` is the row's tooltip (why its box is greyed); `legend`
  (TypeScript only) is a recorded 22×14 picture in place of the glyph, a
  map legend's sample drawn by the map's own mark functions. `sortable({ topLevel? })` + `onReorder({ id, ids, parent, index })`
  drags a row between its siblings (a node marked `fixed` does not move; a
  drop lands only among the children of a node that `holds`, the default,
  or at the top level unless `topLevel: false`) (an insertion line; the lower half of an open
  branch lands as its first child; `index` counts the siblings once every
  moving row is out) — distinct from `dnd()`/`onMove`, which drops INTO a
  branch. **Multi-select is opt-in** (`multiSelect()`; single-select stays
  the default and ignores modifiers): the selection is the APP's — show it
  with `values(ids)`/`bindValues(signal)`, take proposals from
  `onSelectionChange({ values, focus, anchor })` (`onSelect` is not
  reported). Click selects one, Ctrl/Cmd-click toggles, Shift-click takes
  the VISIBLE range from the anchor (Ctrl/Cmd+Shift adds it),
  Shift+arrows/Home/End/PageUp/PageDown extend, Ctrl/Cmd+arrows move the
  focus row alone, Space toggles; Enter is left to `onKeys`/the window.
  `values` keeps picking order (kept rows first, new ones appended, a range
  from the anchor), so a "first picked is the reference" model works. The
  focus row carries the dashed ring (not the tree), selected rows the
  `.selected` wash, the tree `aria-multiselectable`. A sortable drag of a
  selected row moves its selected SIBLINGS as one block (`ids`, tree order);
  selected rows under other parents stay put. A `dnd()` drop onto a branch
  moves EVERY selected row: `onMove(sourceId, targetId, ids)` fires once
  with `ids` in tree order, less rows inside another selected row (they
  travel with it); a single-select tree's `ids` is `[sourceId]`. Dragging a
  row that is not selected proposes it as the selection once the pointer
  passes the drag threshold (a Ctrl-click still toggles) and it moves
  alone — both drag kinds. `localStorage
  ["yore.tree.selectDebug"]="1"` traces a selection from the values through
  the rows to the renderer's `aria-selected` write. Driving `nodes()`/
  `value()`/`values()` from an app `effect` is fine: rows build under their
  own root, and the kernel re-snapshots a queued child list at flush, so the
  row states written after re-parenting are what paints. Wrench's Outline is
  the consumer — multi-select, mirrored with the designer, block drag =
  `placeInStack(ids, index)`),
  `Toolbar` (overflows into a » menu by itself)/`Button.look("tool")` (+ `.icon()`,
  `.menu(menu)` — a menu button whose caret the renderer draws — and
  `.shortcut(hint)`; see "Commands, the title palette and toolbars"), `StatusToggle` (statusbar icon
  toggle), `Spacer`, `Segmented` with `variant: "strip"` or `"subtle"` (a tab
  strip alone, over a body the app switches),
  `TabbedPane` (ONE widget since G2: a strip built from a spec array —
  trailing per-tab widget for badges — over its pages; `.pane(value, widget)`
  binds that page's visibility and parents it into the pages. Place the
  TabbedPane once; never build a host Box by hand. Its two parts are public
  for restyling: `strip` (Scribe hides it until a second tab is used, Spin
  rules it) and `panes`, an ordinary Box defaulting to
  `flexCol().grow().minH(0)` (spin's dev panes are a row). In Wrench a dropped
  TabbedPane's pages are slots, one per tab of its Tabs row — `@wren-slot
  widget value=tabLabels Page`, a keyed slot — and Selected Tab is the page
  the designer shows). **Three looks**
  (`variant`): `strip` — the tinted bar, the default of `TabbedPane` (and of a
  strip `Segmented`) (fixed option strips, app section navigation); `panes` stays unframed. `connected` — OPT-IN
  (`{ variant: "connected" }`) for property sheets and dialogs (Wrench's New
  Project, YoreNet, TCP/IP, the Executor hub), the classic tab control:
  the strip draws the frame's top rule, `panes` draws the other three sides
  on the window colour, the selected tab shares that colour and breaks the
  rule under it, unselected tabs sit 2px lower. Pad inside `panes`
  (`tabs.panes.p(8)`); when the control fills a window or rail edge to edge,
  inset it (`.p(8)` on the wrapper) so the frame does not double the window
  border. `subtle` — a light strip for
  sub-panels inside a larger surface (spin's devtabs, internals' sub-tabs,
  scribe's console, viewer's sidebar); `panes` stays unframed. A strip `Segmented`
  has no panel to connect to, so it cannot be `connected`. (#1122 briefly made
  `connected` TabbedPane's default, which silently reframed help's rail; a
  new look is opt-in, never a changed default.) Every variant is ONE Tab stop with
  Left/Right/Home/End moving the selection (WAI-ARIA tabs). Connected tabs
  never scroll — a scroll container would clip the overhang — they shrink and
  ellipsize their labels instead. **Overflow** (every variant):
  when the tabs still do not fit (connected ones only once
  they are at their minimum width), the strip shows one contiguous run and a
  » menu button (`Button.menu()`, the Toolbar's glyph and caret) lists
  the hidden tabs; the selected tab always shows, so choosing one from the
  menu or arrowing past the edge scrolls the run to it. One shared
  implementation, `TabStripOverflow` over the pure `tab-overflow.ts` — never
  hand-roll a tab chevron; `localStorage["yore.tabs.overflowDebug"]="1"`
  traces it (`[tabs-overflow]`). The document dialog (`sdk/system/documents/internal/document-dialog.ts`) is
  the reference use — these are FIXED option strips, not
  document/session tabs), `DocumentLayout`
  (`gui/tools` in Wren as in TypeScript, which may also import it from
  `sdk/gui/document-layout.ts`; the grid form of the dynamic tab well: document tabs over an app-owned, identity-retained tab
  list, arranged in a grid of GROUPS the user splits side by side or stacked —
  by dragging a tab to a pane's edge band or from the tab menu (Split Right /
  Split Down / Move to Group ▸ / Move to New Window), plus the panes it hosts.
  `tabs`/`bindTabs`, `activeTab`/`bindActiveTab` (the focused group's active
  tab; the layout writes it back, so closing a tab activates a neighbour IN
  ITS GROUP — the store must not pick a flat-list neighbour),
  `onPaneNeeded` → `paneContent(id, widget)` (asked synchronously, so wire
  it after the layout's `const` is assigned, never inside its constructor
  chain; built once per
  id in a permanent host, MOVED — never rebuilt — between groups and windows,
  hidden not disposed when inactive, disposed when the id leaves)/`onClose`
  (a REQUEST — dirty-close prompts stay app policy)/`onEmpty`/`onActivate`/
  `trailing`/`emptyState`/`onTabMenu` (`{ tab, menu }`: add rows to the
  live tab menu, after the layout's own), and commands (`splitTab`,
  `moveTabToGroup`, `moveTabToNeighbour`, `focusGroup`, `focusedTabs`,
  `groups()`). Across windows: layouts with one `key` accept each other's
  tabs — a drop calls the receiving app's `onAdopt({ tab, from })`, which
  moves the RECORD between windows' lists, and the live pane follows on its
  own (`sdk/gui/internal/document-drag.ts`); a drop on the bare desktop or
  another app (and Move to New Window, and a stored window reopening)
  raises `onTearOff({ owner, tab, rect, restore? })`: the program opens a
  window whose layout has the same key and moves the tab's record into it
  (list it there, then drop it here), and the live pane follows by the same
  claim as a drop — even to a layout whose window is shown but not mounted
  yet (the desktop mounts it asynchronously): show the window, then drop the
  record. A pane only ever moves inside one UI environment: a layout in
  another (a test run's sandbox) or not shown anywhere never takes it, and
  a keyed layout builds its panes once it is mounted. Without the handler
  there is no tear-off. TypeScript apps answer with
  `editorWindowTearOff(spec)` (`sdk/system/windows/toolkit-app.ts`) or their
  own window; a Wren program opens a `Window` of its own the same way, so
  the whole API is the same in both languages. `restore()` resolves once its
  reopened windows have taken their tabs (or after ten seconds). Inside its
  window a tab never leaves the layout (never joins dock panels). Wrench's
  document area and Terminal's windows are the consumers; the model is
  `document-layout-model.ts`, the splits Phase 1's `split-tree.ts` /
  `split-shell.ts`, shared with `DockLayout`), `Widget.reorderable` / `.reorderItem`
  / `.noDrag` + `applyReorder` (HTML5 drag-to-reorder for an `each()`-driven
  strip — `DockPanelFrame`'s strip is built on it; put the primitive on the host
  + each item, mutate the signal in `onItemReorder` (`onItemAdopt` takes items from
  strips sharing its `mime`), don't hand-roll DnD),
  `WebView` (a renderer-owned sandboxed document surface with typed
  navigation/message events and no frame/document handout), `Segmented`
  (one control for picking one of a few values, by `variant`: filter buttons
  on a flat bar (`tabs`, the default) or as `pill`s; a tab strip over a body
  the caller owns (`strip`, `subtle`); or `icons`, the bordered list/icons
  view switch — 28px flat icon buttons with a divider between them, Filer's
  toolbar and the file picker's topbar; a segment may carry an `icon` and a
  `trailing` badge),
  `StatusBar` (the yore-statusbar recipe), `EmptyState` (overlay placeholder),
  `Sidebar` (yore-sidebar on a Signal; item spec takes a Widget label,
  `trailing` for a Badge, `disabled` placeholder rows, nullable value
  signal — beacon/surf/omnia's rails), `Slider` (`onInput` while it moves,
  `onChange` once it settles — a held key's repeats settle once, on
  release; `.vertical()` / `.orientation(o)` stands it
  up with min at the BOTTOM — declared `ControlState.orientation` +
  `aria-orientation`, realized natively in both renderers (DOM: a vertical
  writing-mode range; Skia: transposed geometry), never by rotating a
  horizontal one. Keys are axis-independent: Up/Right increase, Down/Left
  decrease, PageUp/PageDown a tenth of the range unless `.pageStep(n)`
  declares a page (a scroll bar's LargeChange), Home/End. No wheel, no
  `inverted` flag yet — add one with a caller that needs top-is-min. Wrench's
  VSlider is the first vertical consumer),
  `Progress` (+ `.chunky()`; with no value its stripes move: the one sign
  that something is busy, there is no spinner widget),
  `Select` (`onChange` is a change; `onPick` is every pick from the open
list, the value already shown included, for a choice that means "do it"
again; it replaced ComboBox; two ways to fill it, no options face:
  `entries` — values with labels, headers and trailing icons, for
  TypeScript callers, whose popup is `openMenu` — or rows by key like a
  ListView's: `rowKeys`/`selectedKey`/`onRowNeeded`/`onRowReleased`/
  `onSelectionChange`, so Wren's `items(source)`/`selectedItem` and Wrench's
  Items/Selected rows and row template come by shape; its popup is then a
  ListView in a menu-band Popover, framed by the menu's own `menuFrame()`,
  whose keys the list engine moves by (`Repeater.moveByKey`: the shared
  list policy and typing, not reported as a pick), and its closed face the
  picked key's row. Every list whose rows may be picked (a selectable
  Repeater, a ListView) finds a row by typing — the next row whose text
  starts with what was typed, reset after a pause: a ListView's item
  label, else the row's accessible name or first text of a row built now),
  `TextArea`, `Link`, `Image` (`lazy()` loads it near
  the view; `pixelated()` keeps pixel art crisp), `Icon`, `Glyph` (a host-painted glyph
  whose constructor requires explicit `{ box, icon }` metrics), `Input`,
  `MediaPlayer`/`AudioPlayer`/`VideoPlayer` (controls-less playback surfaces),
  `MediaControls` (shared play/pause, SeekBar, clock, mute, volume, and video fullscreen chrome; Escape exits its shared Overlay), `TerminalSurface`
  (renderer-owned byte-duplex terminal with semantic write/input/resize/focus
  operations; xterm.js and its native host remain private), `PdfPages`
  (a PDF's pages as values: `open(bytes)`,
  `fit`/`zoom`, `page`/`jumpToPage`, `find`/`showMatch`, password answers;
  events `onLoad` (page count and the outline with page numbers),
  `onLoadError`, `onPasswordRequest`, `onPageChange`, `onZoomChange`,
  `onFindResults`. `pageSizes` and `pagePreview` let Viewer build its own
  thumbnail strip without a platform document handle. PdfPages owns page
  layout, fit, the page in view, drawing only what is near the view, Find
  (`std/occurrences`) and the password exchange. The engine is two narrow seams below it: the
  host-bound `PdfEngine` (`sdk/platform/pdf.ts` — open, page sizes, outline,
  page text, `rasterize` into pixels in a worker, and `textRuns` — where each
  text run sits; every host binds the same engine, PDFium compiled to
  WebAssembly (`vendor/pdfium/`) in a module worker from `workerHost()`
  (`sdk/platform/pdfium/`): the browser in `shell/bootstrap-pdf.ts`, the
  native desktops (macOS and iOS), and a packaged Bun-built app through
  `shell/platforms/macos-app/services/pdf.ts`; an unbound host throws;
  `yore.pdfium.debug` logs it as `[pdfium]`) and the `pdf-page` capability
  (one page at a scale, its text layer and marked ranges —
  `renderer/pdf-page-contract.ts`; both renderers draw the engine's raster
  and mark ranges from the runs with `pdf-text-geometry.ts`: DOM lays the
  runs out as transparent selectable text, `renderer/dom/pdf-page-surface.ts`;
  Skia selects by drag, `skia-pdf-pages.ts`).
  Viewer and Wren (`gui/content`) use the same public PDF API; Flash and
  WASM-4 players are owned by their apps),
  `Text` (every text node: `new Text("x")` is a block, `.style("inline")` a
  run, and `heading1`…`6`/`section`/`code`/`codeBlock`/`caption`/`legend`
  carry the other looks and roles — one widget, no per-look class), the semantic
  primitives + `Table` family (see "Apps are DOM-free" above),
  `Checkbox(label?)` (labeled = the clickable label+input+span row),
  `Button.tint()` (the settings panels' tinted secondary face),
  `HistoryPanel` (a document's history in two tiers — Now: the start, then
  the undo steps; Saved: named versions, then file sessions grouped and
  collapsible, then older versions; a `HistoryTimeline` + `HistoryPanelSaved`
  value in, jump / select / restore / revert-session / name requests out. Document apps never build it: they supply
  labeled history and `sdk/system/documents/internal/document-history.ts` mounts it — see "Document
  history" below),
  `Console` (typed immutable output entries — an entry with a `link` value is
  clickable and reported through `onLinkActivate` (Wrench's Output errors jump
  to their line) — batched appends, virtualised long
  transcripts, optional prompt, submission value events, get/set history with
  draft preservation, clear/focus commands; Scribe and droplets are the first
  consumers — evaluation and persistence stay in the application. The prompt
  is a `CodeEditor` command line (`prompt: { placeholder, language }`): Enter
  submits, Shift+Enter breaks the line, Up/Down on the first/last line walk
  the history, no wrap, growing to six lines. A Wren console wires
  `promptEditor()` with `wireCodeLanguage` on a `scratch` unit and feeds the
  service from `onPromptChange(text, replaced)`, calling the wiring's
  `documentReplaced()` when the Console replaced the text — Scribe's Console
  and Wrench's Immediate window),
  `each`/`bindWidget`, `ListView`, `Canvas`, `VectorCanvas`, `LcdDevice`
  (a retained handheld shell whose 48×32 screen is a Canvas the app paints
  and whose buttons emit A/B/C domain actions),
  `AssistantCharacter` (renderer-owned assistant sprite, gestures, sleep state,
  and speaking waveform), `Badge`
  (a small rounded count/status pill — spin's console-error tally and
  beacon's sidebar unread pill share the shape, not the colors: only
  rounded/padX/padY/size/bg/color defaults are baked in, everything else is
  a per-caller override), `Notice` (an inline bordered-left, tinted info/
  error banner — server's KV/files/log panel banners and spin's preview-
  store hint + console error rows; the tone→color mapping is baked in,
  padding/size/line-height stay overrides), `FormRow` (a fixed-width right-
  aligned label + one-or-more control widgets in a flex row — settings-
  network's `alignedRows` and settings-speech's `labelCol` rows; reproduces
  a Grid `"Wpx 1fr"` layout via `flexRow()` + `.grow()` on a lone control —
  Grid's implicit column-stretch has no flexbox default, so a caller
  porting FROM a Grid-based row must add `.grow()` explicitly, proven by
  settings-network's byte-diff), `PropertyGrid` (the classic property grid — **every properties panel uses
  it; never hand-roll name/value rows, a category band or a description strip**.
  Its DEFAULT look is the VS/VB6 Properties window in desktop tokens, so a
  consumer styles nothing: 20px rows with 1px gridlines, a shaded gutter, a
  name column the user drags wider (every row carries the handle; width
  persists under `yore-splitter.<persistKey>.columns` with
  `new PropertyGrid({ persistKey })`), the selected row's NAME cell solid
  accent while focus is in the grid (a wash otherwise, and no focus ring),
  values that differ from `bindDefaults(record)` in bold at full strength (a
  key with no default counts as set, like `(Name)`; without defaults nothing
  is bold — the pixel face has no bold cut, so the bold is a 1px doubled
  glyph), read-only values dimmed, and colours as a swatch plus hex. A
  section with a `label` is a full-width shaded CATEGORY row with a collapse
  chevron (state kept per section `id` across pushes — give ids that survive
  re-renders, e.g. the label) and its `tools` on the right; a section
  without one sits flush. The grid owns a description pane under a splitter
  (`yore-splitter.<persistKey>.description`) showing the selected spec's
  label and `description`, shown whenever any spec carries a description.
  In: `sections`/`bindSections` of `{ id, label?, tools?, specs?, content? }`
  + `values`/`bindValues` (a key→value record); out: immutable `{ key, value,
  phase: "preview" | "commit" | "cancel" }` edits. Every value cell IS its
  editor, borderless: `text`/`number`/`path` fields, `multiline` (one line at
  rest, four while focused), `enum` and `boolean` dropdowns (True/False; the
  chevron shows on the selected row), `color` (swatch + the value's
  text opening `ColorPicker`; the value is `Color` text — `accent`,
  `#336699`, `#336699/#88aadd` — so a theme pick stays a token; parse it
  with `Color.parse`, never re-validate it as hex; `unset: "Theme"` adds a
  clear affordance on the selected row that commits `""`), `readonly`, `font` (summary + "…" popover: family,
  size, Bold/Italic/Underline — ONE `formatPropertyFont` string, so one
  undo step), `list` (count + "…" popover, items joined by `\n`),
  `size` (Figma's W/H field: the number is this row's key and a compact
  Fixed/Hug/Fill dropdown edits ANOTHER key, `modeKey` — two edits, two
  undo steps; the number is read-only and dimmed unless the mode is
  `fixedMode`, so the caller shows the laid-out size there), `segmented`
  (a row of icon buttons, one click commits, the current one held down —
  alignment pickers; every option names an `icon`), and
  `path`'s "…" reports `onPickPath({ key, current })` when a handler is
  given (before the sections); the app opens its picker and answers with
  `pathPicked(key, path)`, one `commit` edit. Popovers and text
  fields preview live, commit once, and report `cancel` with the starting
  value on Escape (text fields put their value back). Keyboard: the grid is
  ONE Tab stop — Up/Down/Home/End/PageUp/PageDown move the selection
  (skipping collapsed categories; from a dropdown they also bring focus
  back), Enter/F2/Tab go into the selected value (text selected), typing a
  character on a text-shaped row starts editing it, Escape in an editor
  returns to the grid. `selectedKey(key)`/`bindSelectedKey` set the
  selection and `onSelect(key)` reports the user's (the "sticky property",
  kept across a rebuild when the key survives; a dropped key reports null);
  `focusRow(key, typed?)` is type-to-edit from a designer; `mixed(keys)`/`bindMixed`
  (a list) blanks a multi-selection's differing rows (edits still emit). Rows select
  on pointer-DOWN, never with a row `onClick` (a press handler on a row makes
  it the renderer's press target and starves the value cell's controls).
  Structure rebuilds only when the SECTIONS change, so a values-only push
  never rebuilds the row being edited — keep the sections signal independent
  of the document (key it on the selected TYPES). `content`/`tools` are the
  composition slots for what a row cannot express — an align bar, style
  chips, an "+ Add" select, an effect's move/remove buttons — and the grid
  OWNS and disposes them, so build them fresh per push. The grid scrolls
  itself; do not wrap it in a `scrollY()` box. Burst's Properties panel and
  Wrench's Properties window are the consumers),
  `ColorPicker`/`ColorPickerPanel` (roadmap I9 — the toolkit's replacement for
  `<input type="color">`, which no longer exists anywhere in the tree and is
  gate-blocked from returning. `ColorPicker` is the swatch BUTTON: give it the
  `w`/`h` the native input had and it occupies the same box, opening
  `ColorPickerPanel` in an anchored `openPopover`. `ColorPickerPanel` is the
  BODY on its own — an 8×5 palette grid, a Theme row over the palette tokens,
  a persisted Recent row, a hex field and a "Different in dark mode" checkbox
  — so a dialog can host it with no trigger (`colorDialog`). **The value is a
  `Color`** (`sdk/std/color.ts`, re-exported by the toolkit): a theme token
  (`Color.accent`), a fixed hex (`Color.hex("#336699")`) or an adaptive pair
  (`Color.adaptive("#336699", "#88aadd")`); `Color.parse`/`toString` are its
  text form (`accent`, `#336699`, `#336699/#88aadd`). **A theme colour is
  never frozen**: a Theme swatch reports the TOKEN, and `colorPaint(color)`
  hands the renderer the token or the `{ light, dark }` pair, so a Settings
  accent change or a dark-mode switch repaints it with no app code. Store the
  `Color` (or its text); call `resolveColorHex(color, environment)` only for
  a format that cannot carry a token (an exported image or HTML file) —
  `VectorCanvas` takes a `ThemeColor` wherever it takes a colour and its
  SVG/PNG export writes the painted value, and `RichTextEditor.textColor`
  keeps a token live in the document while `getStandaloneHtml()` resolves it
  for export. Pixels (a paint layer) resolve when the stroke starts.
  `Widget.colorScheme("light" | "dark" | null)` paints a subtree as the
  desktop would in that mode (tokens and pairs included, in the current
  accent) — a designer's preview (Wrench's Design tab `Preview:` picker),
  never app chrome. The
  checkbox splits a custom colour into Light/Dark halves beside the hex
  field; the field and the palette edit the active half, which previews, and
  Enter or Done commits the pair. One `onChange` reports `{ value, phase:
  "preview" | "commit" | "cancel" }`: preview = paint it, don't record it;
  commit = the value, close the undo step; cancel (Escape or
  dismiss-without-picking) = the value the picker OPENED with, so a caller
  that previewed can put it back. Arrows rove the grid (previewing as they
  go), Enter commits, Escape cancels, focus returns to the trigger),
  `DataTable` (keeps @tanstack/table-core as a
  private headless state engine and renders the retained view from the Table
  family, Box, and Icon widgets —
  `columns`/`data`/`bindData`/`persist`/`onRowClick`/`onRowDblClick`; rows
  are values `{ id, cells, sortKeys?, selected?, muted? }` (a cell is text,
  a number or a widget the table owns until its row leaves) and every event
  reports the row id; `onRowBuilt(id)` + `rowWidget(id)` reach a row's
  widget (Filer's file drag);
  sort/resize/column-reorder/localStorage-persist all carry over. Presentation
  uses fluent widget modifiers; there is no table stylesheet or raw table
  factory. Filer/archiver/internals all use this same widget, so do NOT
  hand-roll a data grid or a Box list. **Keyboard (`Tree`/`ListView`'s
  contract):** the table is ONE Tab stop (`role="grid"`, `focusStop()`, the
  dashed ring); rows never take focus, and a row click focuses the table. The
  app still owns the selection — the table reads it from each row's
  `selected` — so Up/Down/Home/End/PageUp/PageDown report the row they land
  on through `onRowClick` (a plain click; a page is the rows that fit under
  the sticky header), the row scrolls into view, and Enter calls
  `onRowDblClick`. `.multiSelect()` opts Shift+navigation in as a
  Shift-click (Filer's list view); without it Shift chords, and Ctrl/Cmd/Alt
  chords always, go to the window, and Space is never taken (Filer's Quick
  Look). A table with row actions but no selected rows (wire's browse window,
  where a click opens) moves a dashed cursor ring instead and Enter falls
  back to `onRowClick`; a table with no row actions (Internals) leaves the
  keys to the browser, which scrolls it. A key the table uses never reaches
  `Window.onKey`. Every render rebuilds the rows, so when one disposes a
  focused cell widget (Internals' per-row Quit button) focus returns to the
  table rather than the page),
  `IconGrid` (the icon-tile grid: selection, marquee, arrow-key tile
  navigation and the empty-area context menu. A tile is a file
  (`.fileTile({ id, title, isAlias?, isShared?, syncing?, … }, glyph)`, which
  returns the `FileTile`), an icon over its name (`.iconTile({ id, icon,
  label })`), or the caller's own widget (`.tile(content, { id, selected?,
  selectable?, dimmed? })`); the
  grid reports `onOpen(id)`, `onTileContextMenu({ id, x, y })` and
  `onSelectionChange(ids)`, sizes tiles with `tileWidth(px)` (80 by
  default), and `tileWidget(id)` reaches a tile's box (Filer's drag wiring). The free-positioned
  desktop is NOT a consumer: its icons sit at arbitrary x/y, not in a grid.
  `shell/file-manager/folder-view.ts`'s icon mode is the reference consumer,
  shared by Filer and the file picker),
  `ColumnBrowser` (Miller columns — the NeXT/Finder column browser: a row of
  fixed-width lists, each the contents of the branch chosen before it. The
  program sets the stack with `columns([{ id, label, items, error? }])`
  (items `{ id, label, branch?, landable?, muted? }`; passing the SAME items
  list keeps a column's rows and scroll, and a new last column scrolls into
  view), marks the choice with `selectedItems(ids)` (the branches on the way
  to the last column are highlighted too) and fills rows through
  `onRowNeeded({ column, item, row })` (the browser draws the chevron, the
  highlight and the dimming). It reports `onItemPress` (`clickCount` 2 for a
  double-click), `onColumnPress` (a column's empty space), `onContextMenu`
  (`column`/`id` null past the last column / on empty space), and, from
  `handleKey(e)` with `focusedItem(id)` set, `onFocusRequest(id)` — Up/Down
  within the column, Right into the column it opened, Left back to its
  branch. `itemWidget`/`columnWidget` reach a row or column for drag and drop.
  Filer and the file picker (`shell/file-manager/folder-view.ts`'s column
  mode) and Archiver are its consumers — never hand-roll a column strip),
  `FileTile` (one icon-view file tile, made only by `IconGrid.fileTile`: a
  file's `Glyph` over its editable name, with the alias/shared/syncing
  badges, `.spec()` for the content-type upgrade, `.syncing("up" | "down" |
  null)`, `.iconSize(px)` (24 by default: the picture's size, its box,
  marks and name width grow with it; `fileTileWidth(px)` in
  `sdk/gui/desktop.ts` is the matching `IconGrid.tileWidth`) and
  `.beginRename()`. A thumbnail is just a better spec: the shell's
  `upgradeGlyph` (`sdk/system/icons/internal/thumbnails.ts`) hands the tile
  `{ pixels }` made for its box. The caller resolves the glyph and badges
  (glyphForEntry, the VFS, folder-sync); `beginRename()` resolves with the
  new name, or null. The editable name, `IconGridLabel`, is the desktop's
  (`sdk/gui/desktop.ts`: desktop icons, Filer's list and column rows). Filer's icon mode draws it — use it for any file grid instead of re-spelling the
  glyph-over-label recipe),
  `SearchField` (the toolbar/rail search input — atlas/filer; it keeps its
  own text: `value`/`bindValue` + `onInput`), `ListView` (the one list of rows — a Repeater with the ListViewItem row: a `ListViewItem` row by default (label,
  glyph, dim detail, key hint, marked characters) — in Wren any items through
  `items(source)`, each row the item's text (there is no string-options face:
  Items is the one way to fill a list) — or the program's own rows: `onRowNeeded(({ key, index,
  row }) => …)` hands it a `ListViewRow` (`leading`/`trailing` slots, a
  `rule`) to fill for each row it shows — the toolkit's on-request idiom
  (`onPaneNeeded`, `onItemNeeded`), so a windowed list builds only the rows
  in view and a Wren program fills them the same way. The items stay
  `ListViewItem`s (their `id` is the row's key); a row is asked for again
  only when its item says something new (label, detail, key hint, marks,
  glyph, muted), so items rebuilt as new objects keep their rows;
  `picking(false)` for rows that are not choices; cards, terminal's remote
  picker, Beacon, Filer's columns, Wrench apps' lists (Telnet's Favorites); one Tab
  stop whose rows never take focus: a click focuses the list, and the same
  navigation keys as `Tree` move the selection through `onChange`; an item's
  `detail` is dim text at the row's right and `marks` bolds the label's
  matched characters), `openQuickOpen({ anchor, items, placeholder, onPick,
  onClose?, empty?, width? }, environment)` (the quick-open palette: a query
  field over a `ListView` that narrows as it is typed — fuzzy, best first,
  matches marked (`sdk/std/fuzzy.ts`'s `fuzzyMatch`/`fuzzyFilter`, which any
  filter list should reuse) — hung centred from the anchor's top in the menu
  band; Up/Down/PageUp/PageDown/Enter on the desktop key stack, Escape or a
  click outside closes. Items are `{ id, label, detail?, icon? }`; Go to
  Symbol in every Wren editor is the first caller — build other "go to" /
  command palettes on it), `MarkdownView` (renders a `StyledDocument` — see "Styled text" below — as
  toolkit widgets; `.document(doc)`/`.bindDocument`, `.look(partial)` over the
  closed `DocumentLook` (default `DOCUMENT_LOOK` is Help's look), `.onLink`,
  `.resources(map)` for resource-keyed images, `.embed(key => widget)` for
  host widgets; Help's articles and Omnia's reader. Anything that is text — an
  article, a help page — is a `StyledDocument` here, never HTML: there is no
  in-process HTML host, and art such as Omnia's Home splash is composed from
  widgets and glyphs),
  `EngineSurface` (DOOM, ClassiCube, Tux Racer or the Gecko browser in a box:
  `engine(kind)` until the first `load({ url, pubkey?, zone?, doom? })`, then
  `reload`/`back`/`forward`/`park`/`unpark` and value events; the program
  supplies no engine plumbing — DOOM's arguments and WADs ride `load`'s `doom`
  policy, and Gecko's disc, sockets and prompts are desktop services the shell
  supplies (the surface asks its environment's `sessions` host service —
  `sdk/gui/internal/host-services.ts` — for its engine; the desktop's are
  `shell/engines.ts`, Gecko's services `sdk/lib/gecko/controller.ts`).
  Every engine draws on an ordinary Canvas, so it runs on every renderer —
  Surf's Gecko mode, Doom, ClassiCube, Tux Racer). The
  engine widgets are Wren's `gui/engines` module.
  **Unification-pass primitives (audit #420):** `ListDetail` (a `SplitView`-based master/detail
  frame — list pane + detail pane, replaces internals' `detailSplit` and
  machines' fixed sidebar; defaults to a `px` rail and an UNtinted detail pane,
  so `detailBg` opts INTO a tint rather than out of one), `Frame` (titled bordered box: `look("panel")`
  + `.headerBand()` replaced `.cls('yore-panel')` reaches; `.section(icon,
  title)` is the framed settings/details section — thin rounded border,
  window colour, a glyph and title band — that Machines and Executor had
  each hand-rolled; the default `group` look is the titled group box), `StatTile` (label-above-value cell), `Text.style("section")` (the uppercase dim
  letter-spaced caption band for a group/list/panel section — `.divider()` adds
  the bottom hairline; scribe's dictionary/sidebar heads),
  `Badge.dot(size)` (round status/LED indicator — `.light()`/`.bindLight()`/
  `.ring()`/`.glow()`), `ShareStatus` (the collab-session chip wrapping the self-
  contained `<yore-share-status>` — `.show(info)`/`.clear()`; the owning app
  attaches `.onClick` to toggle its share-info dialog; every document editor's
  collab UI — Text now, Page/Sheet/Brush next), `Button` in its five looks (`standard`; `ghost`, the chromeless inline
  action; `tool`, the toolbar button — `icon(name)` for the borderless icon
  face, `.menu(menu)` to open a live `Menu` with the toolkit's own `openMenu`
  anchored to itself, `icon`, the standalone
  icon-only button whose text is its tooltip and accessible name; `iconLabel`,
  the vertical icon-over-label face — archiver's Open/Extract/View/Up strip
  + machines' manager toolbar), `ToolbarSeparator` (1px rule), `CodeEditor` (shared editing session with DOM and Skia projections; bracket auto-close and an in-editor find/replace panel — `mod+f`,
  or `.openSearch()`/`.findNext()`/`.findPrevious()` for a Find command — are on
  for every consumer; the line-number gutter is opt-in via `.lineNumbers()`,
  because prose editors read better without one.
  **Long lines never wrap by default** — they scroll horizontally, as in any
  code editor; `.lineWrap()` opts into soft wrap (Text's persisted Word Wrap
  menu row is the one caller). `Widget.wrap()` is flex-wrap, not this.
  `.fitContent()` makes one a code SAMPLE in a scrolling page: as tall as its
  document (the height follows it), in a thin frame, so the page scrolls and
  the editor never does up and down — Help's examples, with `.readOnly(true)`.
  Languages: `"wren"`, `"html"` (nested CSS/JS/`<?wren ?>`), `"markdown"`,
  `"json"`, `"typescript"` (a small highlighter for showing code), or `null`. **Every surface that edits code is a `CodeEditor`** —
  never a `TextArea` or an `Input` (Slide's button script, Internals' registry
  values and the REPL prompts were converted). `.commandLine()` makes one a
  REPL prompt or a one-line code field (Wrench's watch line, Quick Watch) —
  Enter reports `onSubmit(document)`, Shift+Enter breaks the
  line, Up on the first line / Down on the last report `onHistoryStep`, and an
  open completion list keeps those keys; it wears the text field's face and
  is as tall as its lines, up to six, so a caller sets no height or border; its popups use the space of the pane
  that clips it — and `.placeholder(text)` shows text while it is empty; the Wren structure (folds, separators, the code Outline
  tree) comes from `sdk/wren/outline.ts` + `sdk/wren/code-outline-view.ts`, and
  the fold/bookmark/find command set from `sdk/gui/code-editor-commands.ts`, so
  Wrench and Scribe cannot drift.
  `.completions({ symbols })` and `.diagnostics([{ line, col?, endCol?,
  message, severity }])` are closed-VALUE setters, not callbacks: the app
  hands over a `CodeEditorCompletionScope` (bare words complete from
  `symbols`, `<Name>.` from that symbol's `members`) and a list of
  1-BASED-line markers — `col`/`endCol` (1-based, end exclusive) narrow the
  squiggle to a span of the line, absent it underlines the line's text — and
  the renderer does the converting, clamping and drawing (gutter mark,
  squiggle, the message on hover) — no app parsing runs inside it. An empty
  diagnostics list clears the marks AND removes the lint gutter, so an editor
  that never diagnoses stays pixel-identical. `.onCompletionChange(open)`
  reports the completion list opening and closing, and `.closeCompletion()`
  closes it (true when one was open): the keyboard broker runs before the
  editor, so an editor inside a dialog pushes its own Escape while the list
  is open (`wireCodeLanguage` does) or the dialog closes instead. `.separators(lines)` is the same kind of closed value — 1-based
  lines that get a thin rule above them (Wrench's procedure separators in Full
  Module view; empty draws nothing) — and `.setSelection({ line, col })` puts
  the caret there and scrolls it into view (jump-to-handler, jump-to-error;
  queued until the editor has mounted). Completion symbols and members may
  carry `info` (documentation shown beside the list for the highlighted row;
  Wrench's object model supplies it); a completion TYPE may name an
  `element` type, so `list[0].` completes the element's members.
  `.signatureHelp({ line, col, signatures: [{ label, parameters: [{ start,
  end }], documentation? }], active, activeParameter } | null)` is signature
  help as a closed value: the app decides when it shows and what it says,
  the widget builds every overload with the active parameter marked from
  toolkit Text rows in a Popover hung at the call's `(`. Find/replace,
  go-to-line, completion and data tips are also owned by CodeEditor and use
  Input, Checkbox, Button and ListView (which replaced SelectList). Renderers
  report closed caret/pane geometry and paint the document, gutters and marks.
  Popovers follow the caret and fit inside the visible editor pane; each field
  owns its own editing/IME/undo session.
  `.highlights([{ line, col, endCol, kind: "declaration" | "write" |
  "read" }])` marks document-highlight occurrences; the marks follow edits
  until the next list, and an empty list (the default) draws nothing. Wren
  editors get both from `wireCodeLanguage`. `.semanticTokens([{ line, col,
  endCol, type, modifiers }])` classifies names (semantic colouring: a
  closed `type` — class, method, property, field, parameter, variable,
  object, module — and `modifiers` — declaration, static, library, binding,
  imported, deprecated); the renderer draws them over the syntax colouring
  from theme tokens. `.inlayHints([{ line, col, kind: "parameter" | "type",
  label }])` draws labels that are never text (a parameter's name before an
  argument, a variable's class after its name). Both follow edits until the
  next list; empty (the default) draws nothing. `.codeActions(lines | null)` is
  the lightbulb gutter: 1-based lines with a lightbulb, `null` (the default)
  for no gutter at all, `[]` for the gutter with none (so text does not
  shift as they come and go); a click reports `.onCodeActionClick((line,
  bounds) => …)` and the app shows what applies (Wren editors: the code
  actions menu). `.selectionRange()` reads the main selection as `{ from,
  to }` (1-based, ordered; equal for the caret) — Format Selection and
  Extract Method. **Bookmarks** are editor-owned line
  marks: `toggleBookmark()` (the caret's line), `nextBookmark()` /
  `previousBookmark()` (wrapping), `clearBookmarks()`, `bookmarkCount()`.
  They follow the text through edits; replacing the whole document clears
  them. They draw as a tinted line with an accent bar, not a gutter glyph
  (the vendored CodeMirror bundle exports no gutter API). Scribe is
  the reference consumer: its scope comes from the scripting Dictionary plus
  the Wren stdlib's own parsed source, and Run's errors become gutter marks
  that clear on the next edit. `.breakpoints(lines | null)` + `.executionLine(line | null)` are the debugger's closed values the same way: `null` breakpoints (the default) means no breakpoint gutter at all, so other editors stay pixel-identical; a gutter click reports `.onToggleBreakpoint(line)` and the app owns the set (Scribe is the first consumer). Marks **follow the text**: an edit maps each marked line (a line inserted above moves it down; deleting a marked line drops it) and `.onBreakpointsMoved(lines)` reports the whole new set — store it, or the next push moves them back. **Data tips**: `.dataTips(true)` makes the editor report the expression the pointer rests on (`.onHoverExpression(({ expression, line, col }) | null)`, a dotted chain up to the hovered word; keywords, literals and comments excluded) and `.dataTip({ line, col, text } | null)` shows the app's answer under it — a tip for any other place is ignored. `.expressionAtCaret()` is the one-line selection or that same expression at the caret (Quick Watch). Wrench's debugger (F18) is the consumer. A tip may also carry `detail` (a documentation paragraph under `text`) and `link` (a label; a click reports `.onDataTipLink(({ line, col }))`) — Wrench answers design-time hovers with docs this way, `Open in Help` included, so the same channel serves values and documentation. A right-click outside the selection moves the caret to the pressed place first, so an app's `onRightClick` menu reads `.expressionAtCaret()` for what was clicked (Wrench's Go to Definition row). **Folding**: `.foldRanges([{ from, to }] | null)` is a closed value of 1-based line regions (the `from` line stays visible; a last line that is only a closing bracket stays too, `foo() {…}`); `null` (the default) means no fold gutter at all. The gutter's chevrons and the `{…}` stand-in are drawn, not glyph characters. `.foldAll()` folds every INNERMOST region (members fold, their class stays open, so the text reads as its outline) and `.unfoldAll()` opens everything. Wrench feeds it its outline's classes and members; Scribe can adopt it the same way. **Tab is editing input here, not traversal**:
  the widget declares `tabKey("input")` (a `Widget` method over the closed
  `ControlState.tabKey` property), so shared focus policy stands down for an
  unmodified Tab/Shift+Tab while it is focused and CodeMirror indents,
  dedents, or accepts an open completion. Focus is not trapped — **Escape
  then Tab** traverses out, and a chord (Ctrl/Alt/Meta+Tab) always traverses.
  A widget whose Tab really is traversal — `TextArea` in a form — leaves the
  default `"traverse"`; declare `"input"` ONLY when the control's own
  executor actually acts on the key, or you build a focus trap with nothing
  on the other side. It is also a Tab stop in its own right via
  `focusStop()` (`ControlState.focusStop`): its focusable content element is
  private to the renderer, so the widget declares the stop in shared policy
  and the renderer forwards traversal focus to the native peer, reporting
  focus back as an ordinary observation on the widget. `TerminalSurface` and
  `RichTextEditor` declare it too; a new capability widget with a private
  focusable peer should do the same, and wire its renderer realization's
  `capabilityFocus`; `Button.icon(name,label?)` (tinted icon+label action);
  `success()`/`danger()`/`share()`/`monoFont()` token helpers (no raw status rgb()/hex);
  the `mountToolkitWindow` seam (sdk/system/windows/toolkit-app.ts), `win.onUnload(...)`, and
  `customDialog` (sdk/system/dialog/custom.ts) for a dialog with a toolkit body;
  every other dialog is the Dialog service in sdk/system/dialog.ts, the same API
  Wren scripts call (`parent` makes it a sheet on your window). **Floating layer (`sdk/gui/internal/widgets/surface.ts`):**
  `Surface` (fixed body-mounted host — z-bands per the yore-window scheme,
  `raise()`, `dismissOn({outside, escape})`), `openPopover({anchor, content,
  placement?, matchWidth?, boundary?, dismissOnEscape?, keyboard?})` (anchored, edge-flipped, shadow-sealed content
  adopting the layered base sheets so compiled widget states win over
  document-level base.css; `keyboard: "opener"` for one driven by the field
  under it, suggestions or a hint: where a popover is a window of its own it
  would take the keyboard, and the field lose what is typed. `openListbox` is
  one always). Programs open a `Menu` through **`sdk/gui/menu.ts`**
  (`openMenu`/`openContextMenu`/`closeAllMenus`); the engine — submenus,
  keyboard nav + typeahead, keepOpen, live redraw of an open level when its
  tree changes — is private (`sdk/gui/internal/menu-engine.ts`), built on this Surface/
  Popover primitive; `Select`'s dropdown rides it — do NOT hand-roll a
  body-mounted floater or reach into `sdk/gui/internal/widgets/surface.ts` for menu shape from
  a toolkit widget. Every menu level, submenu and popover is placed by the
  pure `fitFloating` (`sdk/gui/internal/floating-layer.ts`): the side that
  fits, else the side with more room with its height capped there (the
  frame scrolls, both renderers), and the highlighted/current row revealed
  after the cap — a long list never runs off the screen, so no app caps its
  own menu. Browsing apps such as Surf, Omnia and Help declare
  Back/Forward/Home as `Command`s in the window's toolbar slot. Mail and
  calendar folder rails use `Sidebar`. **Window:**
  `Window` is the semantic application-window root. Its titlebar, controls,
  body, resize affordance, and typed frame commands/events are retained state;
  the DOM renderer privately realizes the native frame. Apps receive and
  compose `Window`, never a `WindowSurface`, chrome facade, or native handle.
  (agent-browser: the live window selector is `.yore-window[app="<id>"]`, not the
  retired `yore-window[app="<id>"]`; body content is still reached via
  semantic accessibility state, not `win.$root`.) **Card games (`sdk/gui/card-table.ts`, #627 Phase 4 / #864):**
  `CardTable` — the retained card scene (pile frames, card faces, the
  pointer-capture stack drag, FLIP/deal/flip/waterfall animations, the
  bottom-center status line) as ONE widget; the pure slot/fan/hit math lives
  in `card-table-geom.ts` (bun-tested). The rules stay the game's, asked as
  requests a Wren script can answer too: a press asks `onDragRequest(tap)`
  and the game answers `dragCards(ids)` (no answer: a tap; a late answer
  lifts the cards where the pointer is), and a drop on another pile is an
  `onMove` PROPOSAL — the cards wait where they were dropped until the game
  commits it with `moveCards` (undo snapshot first; the "place" cue) or
  refuses it with `rejectMove()` (snap back, shake, "invalid"). Other
  gestures are value events (`onTap`/`onDoubleTap`/`onCardPress`/
  `onPileTap`, cues through `onSound`); the widget holds the authoritative
  pile model behind typed reads (`cardsIn`/`topCardOf`/`card`/
  `pileSnapshot` — the persisted-savegame shape) and commands (`place`/
  `moveCards`/`flip`/`dealAnimate` (a promise; `cancelDeal()`)/
  `removeCards`/`setCardState`/`shake`/`winWaterfall`). In Wren it is
  `import "gui/card-table" for CardTable`.
  Overlay chrome (hearts' pass button/score/match-over) mounts via `.child()`
  positioned absolutely in board coordinates and survives `setPiles`
  rebuilds. Solitaire's four variants + hearts are the consumers (pure rule
  modules in `apps/…`); `sdk/lib/cards/` keeps only the pure half
  (deck/history/persist/sfx). The strip over the table is `cardTableBar()`
  and its commands `bar.button(label)` (a `CardTableBar` and its
  `CardTableButton`s, made only there), never a hand-styled Box and Button.
- **If you're writing the same style-call recipe in a second app, STOP and
  bake it into the toolkit** (a default on the widget, or a new component) —
  that's how everything in the list above got there. Visual fidelity is
  provable: take byte-identical screenshots before/after (see Verification).
- **Default styling should work in most cases.** When a per-app override
  represents a common case — not a one-off oddity — promote it into the
  widget's default instead of repeating it at the call site. The bar isn't
  "used twice"; it's "is this a shape other apps will plausibly need." A
  widget default that only one caller ever needed is still a win over that
  caller hand-rolling it.
- **`Widget.rootCss` is an ESCAPE HATCH for the TOOLKIT, not for apps.** It
  exists so a widget's OWN implementation can adopt the one CSS-only thing
  inline styles can't express — `@keyframes`, pseudo-elements, rules keyed on
  a DOM-owning class toggle (`SplitView`'s `.yore-split-divider:hover`). App code (`apps/**/*.ts`) must not define
  its own CSS string and call `.rootCss()` directly — that's the classic
  per-app stylesheet creeping back in through a side door. If a feature needs
  a keyframe animation or a hover-driven pseudo-selector, add a widget method
  or component that owns a `rootCss` micro-sheet internally (`TextArea.resizable`, `SplitView`'s divider) so the app only
  ever calls fluent methods. The one class of rule that's legitimately
  inexpressible even at the toolkit level is a selector into a THIRD PARTY's
  own injected DOM the toolkit doesn't own (e.g. CodeMirror's `.cm-editor`)
  — and even then, check first whether the third party already sizes itself
  (CodeMirror's own `EditorView.theme` baseTheme already sets `.cm-editor {
  height: 100% }`, so spin's local copy of that rule was dead weight, not a
  necessary escape hatch) before reaching for a rule of your own.
- Colors come from the token helpers (`accent(a)`, `fg(a)`, `warn(a)`,
  `bgWindow()` …) — never hex; dark mode flips through the tokens. A widget's
  colours are `background(c)` / `foreground(c)` (`null` puts back the
  widget's own default); a toolkit widget styling ITSELF uses the protected
  `paintBackground` / `paintForeground`, so its look never becomes the
  "default" a user's `background(null)` returns to. There is no `bg`/`color`.
  State looks work the same way, in two layers the kernel composes into the
  one `paint.states` both renderers read (`sdk/gui/internal/state-layers.ts`):
  a toolkit widget styling ITSELF uses the protected `paintState(state,
  style)` (its own layer, which a restyle — a Button's look change — may
  rewrite), and `hover`/`active`/`selectedStyle`/`focusStyle`/… from whoever
  uses the widget go into the override layer laid over it, so a widget's own
  restyle never wipes them. A design tool replaces the override layer whole
  through `widgetKernel(w).setStateOverrides(states)` (Wrench's state looks).
- Widening the toolkit/reactive surface: only when a real caller appears
  (we deliberately trimmed unused exports once already).

## Styled text (runs) and documents

Mixed formatting inside one piece of text is **runs**, composed like widgets
(`sdk/gui/styled-text.ts`, re-exported by the toolkit) — never a row of
`Text` widgets, which cannot wrap as one paragraph:

```ts
new Text("Saved ", run("report.txt").bold().underline(), " — ", run("3 warnings").color(Color.warning))
label.bindText(computed(() => [run(String(n.get())).bold(), " items left"]))
new Text(icon("warning-diamond"), " Low disk")          // pixel icon inline, sized to the text
run("show").link("wrench:problems")                    // opens via the URL registry by default
run("x").link(url).hover((s) => s.underline())         // link hover state
new Text(markdown("**Saved** `x`"))                    // explicit; strings are never parsed
```

- **Bold in a face with no bold cut is faux bold.** VT323 (the UI face),
  Bitcount, Workbench, Share Tech Mono and Instrument Serif have no bold
  face, and the browser's and Skia's synthesized bold is sub-pixel at pixel
  sizes. Both renderers draw their bold as the bitmap-era doubled glyph (one
  pixel right, in the text's colour): `FAUX_BOLD_ROLES` in
  `sdk/platform/font-assets.ts`, the DOM `[data-yore-bold]` rule over an
  inherited `--yore-faux-bold`, Skia's run shadows. A widget's `weight("bold")`,
  a `Text` in the `bold` style, a `run(…).bold()` and Markdown `**…**` all get it; never hand-roll
  a 1px text shadow for emphasis.
- A run takes the widget type modifiers (`bold`, `italic`, `underline("solid"|"dotted")`,
  `strike`, `color(Color, a?)`, `background(Color, a?)`, relative `size`,
  `mono`/`font`, `code`, `opacity`, `baseline("super"|"sub")`); an inner run's
  setting wins over its parent's. Colours are `Color` values (tokens follow
  the accent and mode). Paragraph settings (alignment incl. justify, line
  spacing, wrapping) stay on the WIDGET.
- `Widget.text()`/`bindText()` take `string | Run | (string|Run)[]`; a plain
  string keeps the exact plain path. `Widget.onLink(fn)` overrides the default
  (the shell's `links` service: `dispatchUrl`, Surf for http).
  `Widget.onWordDoubleClick(fn)` reports a double-clicked word (both renderers).
- Blocks are a `StyledDocument` (`sdk/gui/styled-document.ts`): paragraph,
  heading, list, code, quote (optionally a callout), table, rule, image
  (source or resource key; optional float), embed (host widget).
  `markdownDocument(src)` builds one; `MarkdownView` renders it;
  `RichTextEditor.getDocument()/setDocument()` import and export it.
- **Floats are a layout value, not CSS.** `Widget.textFlow()` makes a document
  column (`LayoutState.mode: "flow"`); a child given `floatSide("left" |
  "right")` sits against that side out of the flow, the text of the
  children after it wraps beside it and runs the full width once it ends,
  any other child beside it (a list, table, quote, a rule that is a column)
  is narrowed to the room left, and the box's height includes its floats.
  `clearFloats(side)` starts a child below the earlier floats on that side —
  a float that clears its own side stacks under the one before it. DOM:
  `display: flow-root` + CSS `float`/`clear`. Skia: scene-layout walks the
  flow in the same pass, positions each float, measures text with the bands
  it wraps around, and the paragraph is laid out and drawn in segments
  (`sdk/platform/renderer/float-wrap.ts`, bun-tested). Give each gap between
  flow children ONE margin: the DOM collapses two, Yoga sums them.
  `MarkdownView` puts everything from the first floating image on in a flow
  box (a run of floating images is one right column; a later run clears it).
- Both renderers realize runs from the closed `ContentState.styledText`.
  Known gaps: in Skia a code chip has no padding; in Skia a paragraph
  justified beside a float leaves the last line before each cut ragged, a
  word wider than the room beside a float overflows into it (a browser
  moves the line below the float), and a box too wide for the room beside
  a float is squeezed rather than moved below it.
  `MarkdownView` renders under Skia, including plain preformatted code
  blocks; `skia-markdown.test.ts` exercises the real document tree. Tab stops
  in preformatted paragraphs and styled preformatted runs remain unsupported
  and are explicitly refused.

## The cx contract (GPUI patterns)

- **Actions are user-invocable commands** — a name that a button click, a key
  chord, and scripting can all dispatch (`cx.action("clear", …)`;
  `cx.dispatch("clear")`). Internal housekeeping is NOT an action (derive it).
- **Keymap**: `cx.bindKeys({ "7": "digit-7", "mod+f": "focus-search",
  "arrowdown": "select-down" })`. Chords are `[modifier+]key` (lowercased
  `e.key`; `mod` = ctrl-or-meta; a string with no modifier prefix is a literal
  key, so `"+"`/`"-"` bind fine). Context defaults: plain bindings do NOT fire
  while a text input has focus (typing wins); modifier chords fire anywhere;
  special plain keys (arrows/home/end) require shift-free presses. Reach for
  raw `Window.onKey` only when the keymap genuinely can't express it.
- **No held references.** Events carry values/bounds (`ClickInfo`); handlers
  close over data, not widgets; keyboard nav scrolls by model index
  (the widget reveals its own row — `Tree`/`ListView` call
  `scrollIntoView()` on the row they already own; app code never holds one),
  not via a Map of tile widgets. Shared list-key policy lives in
  `sdk/gui/internal/list-navigation.ts`.
- `cx.new` (entities) and `cx.listener` are available but optional — calc is
  the reference use; don't force them where a plain signal/closure reads better.

## Printing (`Widget.print`, roadmap I15)

Any widget prints itself and everything under it:

```ts
listWrap.print({ title: "Tasks — All", margin: "normal" });
```

`PrintOptions` is closed and all-optional — `title` (the browser's page header
and "Save as PDF" filename, restored afterwards), `orientation`
(`portrait`/`landscape`), `margin` (`normal`/`narrow`/`none`). Omitting a field
leaves the browser's own default. Tasks' titlebar Print… row and Page's
`page.print` command (Ctrl/⌘+P, in its title list) are the two consumers.

- **An app never writes print CSS.** The renderer marks the ancestor chain from
  the widget up to `<body>`, and the shared sheet
  (`sdk/platform/print-styles.ts`) hides everything off that chain, un-clamps
  what is on it, forces `print-color-adjust: exact` (without it Chromium drops
  `background-color` and every mask-tinted `.px-*` icon disappears), and adds
  the fragmentation rules (`break-inside: avoid` on rows/list items,
  `thead` repeats, headings stick to their content). A tall subtree paginates.
- **Everything prints black on white, whatever the theme.** The sheet
  re-points the THEME tokens at ink and paper — foreground and accent (text,
  borders, rules, selection washes) black, window/button/input surfaces
  white, `color-scheme: light` so `light-dark()` pairs pick their light
  side; the status tokens (danger, warning, success, share) keep their
  light-theme inks. The renderer emits token colours as
  `rgb(var(--c-fg) / α)`, so this reaches every widget. A colour the program
  chose itself — a literal `hexColor`, a Wrench form's BackColor/ForeColor, a
  swatch — prints as chosen, and so do images and canvas pixels. Pick a
  theme token when you mean "the theme's colour", a literal when you mean
  that colour on paper too.
- **Nothing is cloned or captured**, so a field's current value, a canvas's
  pixels and a list scrolled past its window all print as shown — and the live
  UI is untouched (the rules exist only inside `@media print`; measured at 0
  differing pixels across an apply/revert cycle, with focus preserved).
- **Print-only documents go through `Window.printContent`.** Content
  composed only for paper (a code listing, a report, Wrench's `Printer` pages)
  is printed with `window.printContent(content, options)`: the window keeps it
  in a host of its own — a 0×0, clipped, inert box (`PrintHost`, internal) —
  so on screen nothing shows; when printed the host is an ancestor of the
  target, so the shared sheet un-clamps it and the content flows at page
  width. The content is disposed once the print ends (its painter workers
  and canvas contexts too), or held until `yorePrint.release()` under the
  hold flag; a renderer that cannot report the end (browser Skia's
  `printWidget`) keeps it until the next print. Printed content paints in the
  light colour scheme, worker-drawn canvases included. Start a later page with `widget.pageBreakBefore()` (a layout
  fragmentation hint, `break-before: page`; nothing changes on screen) — on a
  child in BLOCK flow, not a flex item. A monospace listing is
  `new Text(text).style("codeBlock").codeFont().preWrap()` (a `<pre>` that
  wraps at the page edge). Wrench's Print… and its `Printer` object are the
  consumers.
- **Choose the subtree, not the window.** Tasks prints its list, not its
  toolbar/filter tabs/status bar. An app may still hide one thing inside the
  printed subtree from a profile sheet it already owns (Page hides its find
  bar via `.yore-print-target [role="search"]`).
- **Debugging.** `localStorage["yore.print.hold"] = "1"` makes a print apply
  its classes and sheets and then stop — no `window.print()`, no revert — until
  `yorePrint.release()`. Headless Chromium has no print dialog and the revert
  runs on the next tick, so this is the only way to screenshot or PDF-export
  the print document, and it is how the "live UI unchanged" check is taken.
- **Honest gaps.** Virtualized content (`CodeEditor`, a windowed `ListView`,
  and a `DataTable`, `Tree` or batched `Table` past 400 rows) prints only what
  it has rendered. Under the flag-gated html-in-canvas compositor
  windows live inside `layoutsubtree` canvases and print output is unverified.
  Nested scroll regions *inside* the printed subtree keep their own clipping —
  only the target and its ancestors are un-clamped.

## Lifecycle

`toolkitApp(opts, build, hooks)` in `sdk/system/windows/toolkit-app.ts` is the only mount path:
- opts: `app`, `title`, `singleton`, `width`/`height` (+ min), `minimized`,
  `hideOnClose` (tray-resident apps), `noResize`/`noMaximize`.
- hooks: `onShow` (load data, focus, unpark), `onHide` (park heavy UI),
  `onQuit` (call the view's `dispose`). `active()` returns the frontmost
  window's build value — scripting verbs reach the live instance through it,
  never the DOM.
- **Park pattern** for heavy windows: drive the rendered list from a
  `parked` signal (`visible = computed(() => parked ? [] : filtered)`); hide
  parks (all tiles dispose → resources released), show unparks and re-renders
  from the same state (glyphs).

## Porting a legacy app (learned the hard way — settings-* ports)

The playbook for converting a template.html + style.css app, in order. The
settings control panels (screensaver, packages, sharing, network) are the
worked examples; every rule below cost a byte-diff to learn.

- **Baseline FIRST, from the pre-port rev.** Screenshot the classic app
  (worktree on a second dev-server port) before touching anything. Use the
  agent-browser comparison harness with `--apps <id> --scenes apps`; it carries
  the trap defenses below (fonts.ready, animation freeze, deterministic app
  data, and isolated app navigation).
  The pre-migration eyeball reference for every app lives committed under
  `.screenshots/baselines/<sha8>/` (`scripts/visual/baseline.sh`, epic #420
  Phase 0). **Pin nondeterministic data before shooting** — anything seeded
  per browser profile (the random `net-fs` hostname, RNG content) differs
  between fresh agent-browser sessions and shows up as a false diff. Pin it
  identically on both revisions through the harness setup.
- **Port what PAINTED, not what the stylesheet declares.** Classic app
  sheets are full of DEAD rules: base.css control selectors out-specify a
  single class — `input[type="text"]` (0-1-1) beats `.my-input` (0-1-0), so
  the "13px font: inherit, 5px 8px padding" declarations never applied and
  the input really rendered the base face (14px VT323, 4px 6px). Same trap
  on compound rules: `.sn-leases-table td` (0-1-1) beat `.sn-leases-empty`
  (0-1-0). And `input:focus`/`textarea:focus` (0-1-1) paint base.css's inset
  accent outline THROUGH a class-level `outline: none` (0-1-0). When the
  byte-diff flags a control, `getComputedStyle` it on the CLASSIC rev before
  "fixing" the port — the classic values are the spec, not the classic CSS.
  Leave a comment at each mirrored dead-rule so nobody "restores" it later.
- **The adopted base sheet still styles toolkit widgets.** Inline styles
  override base.css per property; everything you DON'T set inline (input
  letter-spacing .03em, button letter-spacing .05em, checkbox look) comes
  from base.css. So reason about base.css + your inline styles together —
  e.g. the Input default's focus `outline: none` must be overridden back to
  base's inset outline when the classic control showed it.
- **`font: inherit` (the shorthand) recipe**: it resets font-size AND
  line-height to the inherited values (typically 13px / normal) but NOT
  letter-spacing. The classic per-app button translates to
  `.size(13).lineHeight("normal")` + its bg/border/padding/hover — see
  `sharingBtn`/`snBtn` in the settings ports.
- **Compare interaction states, not just rest**: if the app focuses a field
  on open (sharing's select-all hostname), shoot focused AND blurred on both
  revs; shoot each tab; shoot :focus-within composites (the IP octet group).
- **`Button.look("tool").icon()` is the BORDERLESS face — a bordered classic button
  needs an `Icon` child instead.** The `icon` attribute maps to
  `.yore-toolbar-btn--icon` in base.css (`border-color: transparent; background:
  transparent`, 24×22 fixed). A classic bordered icon button (Amp's `.amp-btn`
  transport row) ports as `new Button().look("tool").child(new Icon(name))`, which
  keeps the standard bordered `yore-toolbar-btn` face. Ditto sizes: a classic
  `.yore-mini-btn` row (11px / 2px 6px / min-width 0) ported at the full
  tool-button face (14px / 3px 10px / minW 28) overflowed Amp's fixed-width
  lead window and clipped the last button — mirror the classic metrics.
- **Preserve renderer-owned chrome metrics.** App code must not carry `:host`,
  selector, class, or scrollbar CSS forward. Express the durable requirement
  through a named recipe/typed modifier and verify native-control geometry with
  agent-browser as described in CLAUDE.md.
- **Fixed-height windows: make a flexible region absorb the slack.** Ported
  rows rarely match classic row heights to the pixel; in a fixed-height
  manifest window the difference pools as dead space under the last row.
  Give the dominant panel `.grow()` (Amp's display grid + marquee) so the
  body padding stays symmetric instead of shrinking the window per re-tweak.
- **Behavior parity beats probe expectations.** When a functional probe
  "fails" (Escape didn't add `.minimized`), run the SAME probe against the
  classic rev before changing the port — often the classic behaves
  identically and the probe's assumption is wrong (hideWindowGroup sets
  `dataset.closed` synchronously; `.minimized` lands only after the
  fade-out). Use real agent-browser key input on the focused element.
- **Mechanics checklist**: write view.ts + index.ts; manifest `module: () =>
  import("./index.ts")`; delete index.js/template.html/style.css; pass through the classic
  mountWindow flags (`utility`/`noMinimize`/…) via toolkitApp opts; for
  `noResize` windows omit width/height when the classic had none (they
  shrink-to-fit — the 600×420 fallback only hits resizable windows); if the
  app owned rules in a shared `css/` file, replace them with typed toolkit
  state or an opaque renderer-owned recipe. Every app file is automatically
  covered by the no-DOM gate; there is no driver escape list.
- **Empty-state rows inside an `each()` list**: drive the list from a
  computed that substitutes a module-level sentinel item when empty and
  branch in the render fn (folders/ports/leases in the settings ports).
  `each(items, render, host)` takes a custom host widget when the container
  can't be a div (a reactive `<tbody>`).

## Porting a file-backed document editor (the toolkit spine)

Text, Page, Sheet, Brush, and Burst share ONE shape on the toolkit — a
DOM-free `index.ts` lifecycle over the shared document-window machinery and a
`view.ts` that builds the chrome from widgets/capabilities. **`apps/text/`
is the reference**; a new editor mirrors its lifecycle, while choosing the
appropriate semantic editor capability for its body.

- **`index.ts` is DOM-free and mirrors `text/index.ts`.** Every window value it
  touches is the semantic toolkit `Window`, never `any`, `unknown`, or a
  renderer handle. It owns: the `<app>DocumentCfg` literal (`type`/`appLabel`/
  `fileIcon`/`draftBody`/`open`/`exporter`; the app's own rows are `Command`s in
  its title list), `create()`
  returning `{ show, hide, isVisible, openFile, openUrl?, onQuit }`, the
  draft flow (`restoreDrafts` on cold launch → `createDraft` only if it
  returned 0), the mount, and the collab orchestration.
- **Mount with `mountToolkitInstanceWindow`, NOT `toolkitApp`.** Document
  editors are one-window-per-file (`instanceKey: <inode>`), so use
  `mountToolkitInstanceWindow({ app, instanceKey: id, title, label,
  document: <cfg>, isolated: true, minimized: true, width, height }, (window)
  => build<App>View(window, viewOpts(...)))`. The `document:` + `isolated`
  passthrough is what stamps the shared document commands / drafts / rename-follow
  chrome (see `.claude/rules/document-windows.md`); the toolkit treats
  `document` as typed policy and app-mount wires it. Cache hits skip re-init;
  use the typed window-instance registry rather than frame expandos.
- **The circular-inference trap.** The view's callbacks must resolve the entry
  off a mutable holder, NOT the still-initializing `win`: `let entryRef; … (window)
  => buildView(window, viewOpts(() => entryRef))`, then set `entryRef = entry`
  after mount. Referencing `win` inside `build` tangles TS7022/7024 inference.
- **`markDocumentEdited(win)` on the FIRST local mutation only** (the dirty
  flag / close-prompt driver). Remote collab applies must NOT flip it — gate on
  a real user-edit signal (Text: CodeMirror's `userEvent`; Brush:
  `scheduleSave`, which only local strokes reach).
- **`win._history` + `win._revert`** are installed by index.ts's per-window
  wiring over the opaque win, driving the `edit.undo`/`edit.redo` commands and `doc.revert`
  (Revert to ▸). Both gate `enabled` on `!isSharing(entry) && isWritablePath(path)` — a
  whole-doc restore during a live session would clobber peers. `_revert.apply`
  reloads through the SAME sanitize/load path as a normal open, then
  re-baselines the commit() funnel with `sync()` — never `clear()`: the shared
  chrome has already recorded the restore as one named, undoable step (see
  "Document history" below).
- **`followById(inode, { onPath, onGone })`** keeps the label + save target in
  sync across Filer/menu/peer renames; `onGone` hides the window. Peer windows
  (no file) skip it.
- **Collab is the same for every editor**: lazy-import `./share.ts`, mint the
  invite via `buildJoinUrl({ scheme: "<app>", … })`, show `makeShareInfo({ app,
  role, link, parentWin, onStop })`, and narrate status through a `ShareStatus`
  widget in the statusbar (`.show(info)` / `.clear()`, `.onClick` toggles the
  share-info dialog). Peers join in a **transient fileless window** (fresh
  mount, no `instanceKey`, no `document:` cfg) that goes read-only until a
  verified host is present. Forward the WHOLE status payload — never
  destructure-and-rebuild (drops `hostDocName`/`participants`; see
  `.claude/rules/yorelink.md`).
- **Lifecycle teardown**: the typed semantic close lifecycle flushes
  the save, unfollows, clears timers, and stops any active share; a
  platform page-lifecycle capability covers reload/tab-close. Register both
  once in a `bindLifecycleListeners()` guarded by a module-instance flag.
- **The body split**: plain-text uses `CodeEditor`; Page uses
  `RichTextEditor`; Brush/Burst use closed graphics capabilities; Sheet/Slide
  use their domain widgets. Native editor/canvas/vendor state stays in the
  renderer implementation, never an app `-window.ts` DOM driver.

## Document history (the shared History panel)

**Document apps supply LABELED history and get the History panel for free.**
There is one panel (`HistoryPanel`, `sdk/gui/internal/widgets/history-panel.ts`, exported by
the system-only `sdk/gui/document-history.ts`, not the toolkit or Wren) and one
host (`sdk/system/documents/internal/document-history.ts`); an app never builds history UI of its own.
A window that shows no document — a Wren program's form with an undoable
model (a Wrench tray Store) — gives its history to the window as an
`UndoHistory` (`sdk/gui/undo-history.ts`, `import "gui/undo-history"`):
`window.undoHistory(h)`; the window system installs it for History and the
panel, and the Edit commands fall back to it for Undo and Redo.

The panel has two tiers. **Now**: the start row ("Open", or the `clear()`
reason), then the steps — the current one selected, undone ones dimmed;
picking a step jumps (click or arrows). **Saved**: the file's VFS history as
`version-groups.ts` groups it — named versions pinned, then one row per file
session (app, when, how many saves) collapsed to its start / named / end
versions until Show All, then versions older than sessions. Picking a version
shows its preview (image, line diff, or a note) with Revert and Name…;
picking a session offers Revert to Start. The footer's "Name This Version…"
keeps the document as it is now as a named version (`checkpoint` with a
label).

- **Name every step.** `createHistory()` (`sdk/lib/history.ts`) takes a label on
  `record(label)` / `commit(label)` — a string or `{ label, icon }` — and the
  label travels with the step through undo/redo. `labelNext(label)` names the
  next step a `commit()` funnel records when the funnel sits far from the code
  that knows what changed (Slide's `changed(label)`, Page's formatting). An
  unlabeled step shows as "Edit", so a caller that passes nothing is unchanged.
  Coalescing stays per app; a `commit()` with a DIFFERENT label ends a
  `coalesceMs` burst, so "Typing" and "Bold" are separate steps. Name the
  object and the change: "Move Rectangle 1", "Fill Color → #4a90d9", "Edit B3",
  "Pencil stroke". Icons are the tool's own glyph where the app has one.
- **`clear(reason)` says why the steps start over** (Brush's "Resize canvas",
  Burst's symbol-edit scratch history). The panel shows the reason where the
  steps begin plus "Earlier steps were cleared." `sync()` is not a reset.
- **An editor with its own undo stack** (Text's CodeMirror) adapts it with
  `editorHistory(editor, enabled)` — `CodeEditor.history()` names CodeMirror's
  events from their userEvents; the app calls `changed()` from its change funnel.
- **Install it with `setWindowHistory(win, history)`.** A history with
  `timeline()` gets the panel. `setWindowHistory` is observable: an app that
  swaps histories (Burst's symbol edit, a per-tab history) just calls it again
  and the panel follows.
- **Placement is decided once, in the framework.** The document
  commands carry "History" (`doc.history`) automatically, and that is the only way in: History is NOT a
  toolbar button (see "Commands, the title palette and toolbars"). The command
  calls `showDocumentHistory(win)` (`sdk/system/documents.ts`), which opens
  the panel in a floating tool window
  (D2's `floatDockPanel`) OWNED by the document window: above it, hidden while
  it is minimized, closed with it, and moved with it. An app that already has
  dock panels (Burst; Wrench next) declares a `DockLayout` panel
  `{ id: "history", title: "History", icon: "clock" }` built on first showing
  (`onPanelNeeded` → `panelContent("history", opts.historyPanel(window))`) —
  index.ts supplies `buildDocumentHistoryPanel`
  — starts it CLOSED in its default layout (`closePanel(…, "history")`, so the
  rest render is unchanged), and calls `setDocumentHistoryHost(win, () =>
  dock.show("history"))` so the `doc.history` command shows the dock panel instead.
- **Restore is one undoable step.** The panel's Restore and the menu's Revert
  to ▸ both run `restoreDocumentVersion`: flush → `restoreVersionById` →
  `history.record("Restore <time>")` → `_revert.apply()`. So `apply` must not
  record its own step and must not `clear()` the history (Brush's reload only
  clears when the canvas size really changes).
- `localStorage["yore.history.panelDebug"]="1"` traces the panel (`[history-panel]`).

**Wrench adoption (done in F19 — kept as the recipe; in a YoreLink session the
store's history switches engine to `sdk/net/yorelink/internal/y-history.ts`, same object):**

1. `store.ts`: `record(next, label?)` → `history.record(label)`; give every
   call site a name — "Add <Name>", "Move <Name>" / "Move N controls",
   "Resize <Name>", "Resize Form", "Delete …", "Nudge …", "Align …", and
   Properties edits as "<Property> → <value>" (Burst's `propertyStepName` in
   `apps/burst/panels.ts` is the recipe). Keep UNDO_MAX and the "a Run
   refuses the commit" guard as they are.
2. `view.ts`: replace the switching `history` facade with the window history
   itself — an effect that calls `setWindowHistory(win, …)` with the active
   Code tab's `editorHistory(codeView.editor, …)` or `store.history` whenever
   the active tab changes. The panel follows the swap, so Code tabs show
   Typing/Paste steps and the designer shows model steps.
3. Dock: declare the `history` panel (above), add it to
   `WRENCH_DEFAULT_LAYOUT` as a tab-mate of Properties and include it in the
   `closePanel` reduce so it starts closed; `index.ts` passes
   `historyPanel: (w) => buildDocumentHistoryPanel(w)` and calls
   `setDocumentHistoryHost(win, () => view.dock.show("history"))`.
4. Revert: `_revert.apply` currently ends in `store.load(project)`, which
   clears the history — the Restore step the chrome just recorded would be
   wiped. Add a store method that commits the loaded project WITHOUT clearing
   (the step is already recorded) and use it from `apply`; keep `load` for
   opens. `record()` leaves a flag that the next REAL `commit()` absorbs; a
   `record()`-only store like Wrench's never commits, so the flag is inert
   there — the only rule is that nothing after the chrome's `record()` may
   `clear()`.
5. Tests: labels on the store's record sites (pure), and an agent-browser run
   of design edits + code edits → History → jump, restore, dock/float/Reset
   Layout.

## Verification (not optional)

- Run all four gates; `bun run typecheck` includes the no-DOM gate.
- Drive the app headless (agent-browser, `--no-sandbox`, `?user=X&saver=0&welcome=0`) and exercise
  the real features — clicks, keyboard (dispatch keydown ON the focused
  element, where real keys originate — dispatching on the root gives a wrong
  `inText`), state changes.
- **Query rendered widgets by their REAL tag, not the classic one.** A toolkit
  A tool-look `Button` renders `<button class="yore-toolbar-btn">` (the un-wrap retired
  the `<yore-tool-button>` element — locate on `.yore-toolbar-btn`, not the tag);
  `Glyph` is a `<span>`; the canvas host is whatever the driver mounts. A
  locator copied from the classic app (or a pre-un-wrap `yore-tool-button`
  tag) silently matches nothing after the change — grep the widget's constructor
  in `sdk/gui/toolkit.ts` for its tag/class
  (this cost a bogus "feature broken" during the Cam port when the app was
  fine). Pierce the shadow via `win.$root` — `win.querySelector` can't.
- **Conversions must prove visual fidelity**: serve the pre-change rev from a
  `git worktree` on a second port and byte-compare window screenshots. Make
  the harness deterministic: `await document.fonts.ready` (a late-loading
  display font WILL flake the diff), freeze animations with an adopted no-op
  sheet inside the shadow root, blur inputs (caret). Check hover/press states
  via computed styles with a real `mouse.move`, not just the rest state.
- Screenshots per CLAUDE.md workflow — uploaded to the public `pc-screenshots`
  R2 bucket via `scripts/screenshot-upload.sh`, pasted into the PR body; never
  committed.
- **Screenshot-harness traps (a "0 differing pixels" can be vacuously true —
  each of these shipped a broken tips port past a byte-diff):**
  - **Never remove `.fade-in` from the yore-window.** yore-window rests at
    `opacity: 0`; the `.fade-in.visible` class PAIR is what makes it paint.
    Strip `.fade-in` and the window goes invisible — both revs then
    screenshot bare wallpaper and diff 0. Freeze animations/transitions via
    the adopted sheet only; leave the classes alone.
  - **Hide every other yore-window before an element screenshot.** Boot
    used to auto-open the welcome sticky AND Tips (seeded startup alias)
    ABOVE your target; `element.screenshot()` captures whatever composites
    on top of its box, identically on both revs. Pass `?welcome=0` (see
    CLAUDE.md) so those don't launch at all, and still `display: none` any
    other non-target windows in the same evaluate that freezes animations.
  - **Eyeball at least one shot per run** (Read the PNG). A diff of two
    wrong screenshots still reads 0 — the number alone proves nothing.
  - Assert the target paints (`getComputedStyle(win).opacity === "1"`)
    before shooting.
- **`flexRow()` also sets `align-items: center`** — a later `.items(...)`
  wins, an earlier one is silently clobbered. Call `flexRow()` FIRST, then
  `items("start"/"stretch")` when the row shouldn't center (a stretch-to-
  height sidebar band needs `items("stretch")` explicitly).

## React bindings (`sdk/gui/react.ts`) — a second way to write a view

A view may instead be React components over the SAME widgets: a
`react-reconciler` host (`sdk/gui/internal/react-host.ts`) whose host
instances are toolkit widgets. Fluent views stay the default; React is for
code that is already React-shaped. `apps/react-todo/` is the reference (hidden
from the Start menu: launch it with Run, F2 → "React Todo").

- **JSX** lives in a `.tsx` that imports `h` (and `Fragment`, written
  `<Fragment>…</Fragment>`: oxlint does not count the `<>` shorthand as a use
  of the import) from `sdk/gui/react.ts`; the transpilers compile it to `h(…)` (classic
  runtime). `scripts/check-jsx-scope.mjs` fails JSX anywhere else. React and
  `react-reconciler` are vendored together in `vendor/react/` with
  hand-written types (not `@types/react`, whose empty global DOM interfaces
  would weaken the no-DOM gate).
- **Props are the widget's own fluent API, typed from its class**
  (`host(WidgetClass, { container | textProp })`): `args` are the
  constructor's arguments (read once), `onX={fn}` is the `onX(fn)` event, any
  other prop calls the setter of that name — `true` on a no-argument modifier
  calls it bare (`grow`, `flexCol`), a tuple spreads into a several-argument
  setter, anything else is the one argument. `ref` is the widget.
- **Events subscribe once.** The host subscribes a trampoline the first
  time an event prop appears and calls the prop's current value, so a new
  closure each render never resubscribes. When the prop goes away (or is
  `undefined`) the host takes the subscription back through
  `captureSubscriptions` (`sdk/gui/internal/listeners.ts`), with what it
  declared: a Box without `onClick` is no press target. Work an event
  schedules is flushed before the trampoline returns.
- **A removed prop goes back** to what the widget's reader (`getX`/`isX`)
  said before the prop was first set. A setter without a reader keeps its
  last value (logged once, `[react-host]`); a no-argument modifier is a
  mount-time setting.
- **Children:** a `container` host commits its child list with
  `replaceChildren` once per commit and disposes removed children; a
  `textProp` host takes string children as its text. Render into a `Box` of
  your own inside the window (`createRoot(box).render(<App/>)`, synchronous).
- **Pull-style widgets** take ReactNodes instead of children, rendered
  through a reconciler portal into the widget the toolkit hands over, so the
  content shares the app's tree (context, state, the same commit):
  - **Rows:** `Repeater`, `ListView` and `Select` (any widget with the
    rows-by-key API, made with `rows(WidgetClass)`) take `items`, `getKey`,
    `renderRow(item, index)`, `selectedKey` + `onSelectionChange(key, item)`
    and `rowProps` (props for each row widget itself: `padY`, `gap`,
    `plain`). The component sends the keys (one `spliceRowKeys` for a change
    in one place, else `rowKeys`) and renders a portal per row the list asks
    for; rows are tracked by row widget, not key (a Select's face and open
    list hold two rows for one key). A row keeps its state while it stays
    and moves with its key; one scrolled away and back is a new row. On a
    rows component `items` is the list's items, not the alignment setter.
  - **Slots:** `SplitView` (`a`, `b`), `ListDetail` (`list`, `detail`),
    `Artboard` (`surface`) and `TabbedPane` (`pages`, a record by tab value;
    a value that leaves disposes its page box) take ReactNodes. Declared per
    component in `react.ts` (`slotted(name, make, resolvers)`), never by
    branching on a widget in the host.
  - **Panes:** `DocumentLayout` takes `tabs` and `renderPane(tab)` (plus
    `emptyState`, `trailing`); `DockLayout` takes `panels` (a `DockPanel` is
    a `DockPanelSpec` whose `content` is a ReactNode) and `center`.
  - **Timing:** the widget asks for rows/panes from a layout effect, never
    the render (a list answers `rowKeys` by asking for rows at once), so
    their content lands in a second synchronous commit: in place when
    `render`, or the toolkit event that asked, returns.
- **Known gaps:** a pane or panel moved to ANOTHER window's layout (a keyed
  `DocumentLayout` tear-off, a `DockLayout` cross-window drop) keeps its
  content only while the tree that rendered it is mounted; `DockLayout` has
  no way to take a panel away, so one dropped from `panels` stays declared
  showing its last content; a dock panel's `headerTools` and ListDetail's
  header widgets have no ReactNode form; commands and the toolbar slot are
  still set on the `Window` imperatively.

## Reference apps

`Widget.onOwnClick` / `onOwnDoubleClick` / `onOwnMouseDown` / `onOwnMouseUp` /
`onOwnMouseMove` / `onOwnResize` deliver events owned by that widget itself (not
descendants); Wrench wires a designed window's background pointer and click
events through its surface's `onOwn*` hooks.

- **glyphs** — Sidebar; lazy tile grid (hydrator + contentVisibility); derived
  selection; keymap with modifier chords + inText context; park/unpark.
- **settings-{screensaver,packages,sharing,network}** — the legacy-port
  worked examples (see "Porting a legacy app"): dead-CSS archaeology,
  base-sheet interplay, Tabs/Radio/TextArea/bare-Input/focusWithin, empty-
  state sentinels, reactive `<tbody>`, IpInput composite field (network).
- **text** — THE file-backed document-editor spine (see "Porting a file-backed
  document editor"): DOM-free index.ts, `mountToolkitInstanceWindow` +
  `document:`/`isolated`, drafts, `win._history`/`_revert`, followById,
  collab via `ShareStatus` + peer windows. Copy it for Page/Sheet/Slide/Brush/
  Burst; only the body changes.
- **cam / classicube / machines / emulator apps** — reference the capability
  pattern: app chrome and state are semantic widgets, while media, canvas,
  WebGL, worker transfer, input capture, and vendor lifecycle are owned by a
  typed renderer/platform implementation. An app may select a capability and
  send domain values; it may not hold a generic host, native canvas, context,
  event, or worker-transfer object.

## Prioritization (Eric's standing directive)

Order ports by **downstream leverage, not ease** — port the thing that makes
the most *later* ports mechanical (a shared spine, a reusable widget, a
documented recipe), even when it's the harder bite. When a port reveals a
recipe used a second time, **bake the primitive into the toolkit AND its first
real consumer in the SAME PR** — never a standalone "two types that do nothing"
infra PR (that got a WTF). Capture the learning in this file as you go: the
next agent should inherit the recipe, not rediscover it.
