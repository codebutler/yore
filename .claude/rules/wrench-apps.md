# Wrench apps (`.wap`) and projects (`.wrench`) — build them the Wrench way

A `.wap` is a Wrench project shipped as an app (`apps/<id>/<id>.wap`, listed
in `shell/bundled-wap-catalog.ts`); a `.wrench` is the same YAML as a sample or
fixture. Both are written as a Wrench user would write them in Wrench: forms
designed in rows, state in the component tray, properties bound to formulas,
lists bound to their items, tests inside the project. Hand-written Wren
that pushes values into widgets is the exception, not the shape.

The five shipped apps were audited in Nov 2026: only Calc used bindings, and
none used the tray, Records, Repeater or a Store. Each had a `refresh_()` or
`tick()` that copied state into widgets by hand. All five were rebuilt on
the tray and bindings (Telnet and Porthole are the references for a
dock-panel app with document tabs, Tasks for a large list — a ListView
with a row template over 5,000 tasks — Clock for a ticking display). Do not add another `refresh_()`.

Read `.claude/rules/wren.md` (the language, typing, bindings) and
`.claude/rules/gui-apps.md` (the toolkit the controls are) alongside this.

## Reach for these first

Before writing code, ask which of these the behaviour is. The F16 reactive-binding architecture shipped in PR #1475 (`blog/2026-10-07-live-cords-and-shared-stores.md`); the
reference projects are `test-fixtures/wrench/todo-form.wrench` (tray Signal,
Computed, Repeater, two-way binding), `test-fixtures/wrench/rolodex.wrench`
(Store, selection, Record rules), `test-fixtures/wrench/no-code-lists.wrench`
(a ListView and a Repeater over one Store, picked together and edited in
place, with a form class that has no members), `apps/calc/calc.wap` (bound
rows, looks as rows, verbs), `apps/telnet/telnet.wap` (the reference list: a
persisted Store of Records in a ListView with a row template, objects whose
state is cells, bound commands) and `apps/porthole/porthole.wap` (bound
command Text/Icon/Checked).

| You need | Use | Not |
|---|---|---|
| A value that changes and that widgets show | a tray **Signal** (`kind: Signal`, `type`, `value`) | a `_field` plus a `refresh_()` that copies it into widgets |
| A value derived from others (a count, a filtered list, a label) | a tray **Computed** (`formula:`), or a bound property's formula | recomputing it in every handler |
| A widget property that follows state | a **binding**: `binds: { text: "left.value == 1 ? …" }` on the control (`twoWay: true` to write back); in code `label.text = live { … }` | `label.text = …` after each change |
| A list of rows, of any length | a **ListView** with `binds: { items: …, selected: { formula: store.selection, twoWay: true } }`. Items is the only way to fill one (there is no options face): a fixed list is a formula holding a list literal, a list the code changes is a tray Signal set to a new list (`lines.value = lines.value + [text]`), and two equal strings are two rows. With no children each row is the item's text (`item.toString`, so a list of Records wants a template); when the row is more than text, its children are the row template (a flow Box for a row of controls), with `item`/`index` in their formulas and handlers taking `(e, item, index)`. The template is drawn as placed (the list's row adds no padding, keeps its washes). ItemDoubleClick (a double-click, or Enter) opens the picked item: read the Selected cell. Rows are kept by item identity and only the rows in view are built (Tasks shows 5,000) | creating widgets in a loop; a ListView filled by hand in `onRowNeeded`; code that rebuilds the list's contents after each change |
| A drop-down to pick one of a list | a **Select**, filled exactly as a ListView is: Items and Selected bound (`binds: { items: …, selected: { formula: …, twoWay: true } }`), no options face, a fixed list a list literal; with no children each row of the open list is the item's text, its children are the row template, and the closed Select shows the picked item's row. Change comes with the user's pick | `options`, or entries set from Load |
| A table whose cell is more than text (an indented name with its chevron and a share bar) | a **DataTable** column marked **Designed cell** (Edit Columns and Rows…, Items source; `template: true` on the column): the controls placed in that column's first sketched cell are its cell template, with `item`/`index` in their formulas and handlers taking `(e, item, index)`, exactly as a ListView row; the column's Sort still applies and its Cell formula is not used. Cells are built only for shown rows, kept by item identity, and go with their row (Disk Usage's Folder column) | a `cell:` formula that calls a helper building widgets |
| Files as icons, or folders as columns | an **IconGrid** or **ColumnBrowser** filled whole by a formula: `binds: { fileTiles: … }` / `binds: { columns: …, selectedItems: …, focusedItem: … }`, with the Arrow Keys row on so it works its own keys. Each file carries its `icon` name or a `picture` address; giving the same files again with better pictures redraws them in place | adding tiles in a loop, filling rows in `onRowNeeded`, a window `onKey` that calls `handleKey` |
| A stack of controls repeated per item that is not a list (a row of cards, a column of editors) | a **Repeater** with the same Items/Selected rows and template (Selectable when its rows are picked; its ItemActivate gives `e.index`) | the same, by hand |
| A structured value with fields | a project **Record** (`records:`): its fields are cells, so a two-way Checkbox edits `item.done` in place; `rules:` validate it | a Map, or a type-only `record` when the value is edited or shown |
| A collection kept in a file, with undo | a tray **Store** (`of:` a Record, `persist:` a path, `initial:` default data); `selection`, `where`, `sortBy` are live | hand-written JSON load/save/watch |
| Something on a schedule | a tray **Timer** (`interval`, `enabled`, a `Tick` handler); bind `enabled` to pause it | `Timers.every` plus pause/resume plumbing |
| Shared editing | a tray **Share**, and a Store's `share:` row | anything hand-rolled over YoreLink |
| A reusable piece of form | a **UserControl** (`userControls:`), exposing properties and raising events. Its properties (forwarded, or a getter/setter pair whose setter's parameter is typed) take `binds:` like any control's, so one card is the row template of every list (`binds: { post: item }`). One root control at 0,0 with Height Sizing Hug makes it, and a list row holding it, as tall as its content | a helper class that builds widgets |
| How a control looks (size, colour, font, padding, mobile sizes) | designer **rows**: `props:`, `states:` (hover/selected looks), `mobile:` overrides | styling calls in the Load handler, `if (Screen.mobile())` branches |
| A user action | a **command** (`commands:`, a `handler`, `toolbar:`, `titleCommands:`) whose Enabled/Visible/Checked/Text/Icon are `binds:` | buttons with click handlers for toolbar actions; setting `cmd.enabled` after each change |
| An object with changing state (a session, a connection) | a module class whose state is cells (`status as Signal(of String)`), held in a tray Signal (`active`); formulas read `active.value.status.value` | a callback that calls the form's `refresh_()` |
| A side effect that follows state (the tray icon, a system service) | `Signal.effect { … }` in Load, stopped in Unload | calling it from each handler |
| A right-click row on matching files (Subscribe in Calendar) | `app: fileActions:` in the native manifests' shape (`id`, `label`, `icon`, `match: { type, ext, under }`), answered by `Program.onFileAction` | claiming the extension with `openExts` |
| A right-click row that does its work with no window (Extract Here) | the same row with `background: true`, and `Program.onFileAction {\|e\| … }` in a **module's top-level code**, outside its classes: an app that is not running starts without its startup form or Open dialog, and ends when the handler is done or the last window it opened closes. Launched meanwhile, the same run starts up as usual | a startup form that hides itself; subscribing in the form's Load, which a background run never reaches |
| An app that shows files it never makes or writes (an archive or image viewer) | `app: document:` with `content: view` and no `type`: a window of the document form per file, titled with the file's name, `this.document.path` to read it by (`value` is null, `editable` false) and `document.onPathChange` for a rename. Its files are the app's `openExts` and `openWithExts`; a launch with no file shows the Open dialog | `Program.onOpen` with a window map, recents and rename-follow of its own |
| Files the app can open but is not the default for | `app: openWithExts: [iso]` (Open With only) | `openExts`, which claims the double-click |
| Whose work the app stands on (its About dialog) | `app: credits:`, each a name in `sdk/system/apps/credits.ts` or `{ name, license, … }` written out | text in a form |
| Script access from other programs | `project.app.verbs` and a `Verbs` class whose args and results are records | untyped `Map(of String, Any)` args |

Handlers are what is left: the code that changes state (`todos.set(…)`,
`store.add(…)`, `session.connect()`). A form whose code is only handlers is
the goal; Load mostly wires what rows cannot say.

## Known gaps — work around them, then fix them generically

- **A Store persists one JSON array file.** An app whose data is one file
  per item (Tasks: each task is a desktop file) keeps its own file layer and
  publishes its items through a Signal; it does not refresh widgets itself.
  Read the folder with `Files.readTexts` (one transaction, not a lookup per
  file), apply each `Files.watch` change to the one file it names, and
  recognise your own save coming back (Tasks keeps each file's text): a
  watch that re-reads the folder on every change made Tasks take 4 s per
  tick at 5,000 tasks.
- **A changed copy is a new item.** Rows and the pick are kept by item
  identity, so an app that replaces an item by a changed copy (Tasks: each
  task is an immutable Map) gets a new row for it, and the old item's pick
  lets go — it never moves to a neighbour. To keep the pick on the copy,
  set the Selected cell to it while the list shows it (Tasks' `edit_`).
- **A row binds only where the widget follows a signal.** A one-way bind
  sets the property to a Computed, which works when the toolkit has a
  `bind<Name>` for it (`bindText`, `bindOpacity`, `bindAriaLabel`,
  `bindPadding`, `bindIconName`); a row
  without one fails at run time with `Expected 'String' argument`. Add the
  `bind<Name>` to the widget, not a Load workaround.
- **A designed cell is as tall as its template, in every row.** A
  template column's cell is a box of the template's height (the reach of
  its top-level controls in the slot); the table's row grows to the
  tallest cell. A cell whose height follows its content is not possible
  yet. The ghost cells after the first are drawn at their designed sizes
  (a Fill control does not stretch there), as a Repeater's ghost rows are.
- **A document pane is still built in code.** A DocumentLayout asks for
  each tab's pane (`onPaneNeeded`) and has no designed pane template, so
  Telnet's session makes its TerminalSurface in a module class. The gate
  in `apps/wap-apps.test.ts` forbids constructing a control in form and
  UserControl code; module code is not covered while this gap stands.
- **A very large form fails to start** ("bootstrap failed", which now
  adds the first compile error). Observed once: Calendar's first month, six static weeks of 252 controls
  added to a form of about a hundred, failed to boot and Wrench went Not
  Responding on Start. Suspected cause, unmeasured: the form's build
  method declares one Wren local per control, and a Wren function allows
  256 locals. Use a Repeater for repeated rows; the fix is a build split
  into smaller methods.
- **A library's UserControl cannot name its library's module classes** in a
  tray item's type or value: a program's own UserControls can (their base
  classes compile with the project's text), a library's compile before it.
- **Repeater can only stack** (a column or a row): a grid of bound cells
  (Clock's month) binds each cell to a Computed list (`days.value[i]`).
  Rows that should share the list's height (Calendar's six weeks) set the
  Repeater's Rows Fill row and give the template Fill height: every row is
  then built in flow, so keep it for short lists.
- **A call that returns raw bytes does not answer early** with blocks that
  come due while it waits (there is no room in raw bytes for the early
  answer); every other call does, `t.bytes` and string-list arguments
  included.
- **Tray items let go newest first at unload, and say nothing meanwhile.**
  From the start of a form's (or UserControl's) Unload until its tray items
  are disposed, no item raises an event to it: a Timer due while a Store's
  unload save is written does not tick. Each kind's dispose member is its
  declaration (`#trayDispose` / `@wren-tray-dispose`), never a name the
  runtime knows. A new tray kind is a declaration on its class (`#tray` on
  a Wren library class, `@wren-tray` on a TypeScript one, the vocabulary in
  `.claude/rules/wren.md`), never a branch in the runtime or Wrench.
- **A Timer the test VM itself makes** is fired through the program host a
  test last opened, not the test: test a Store's save on a program
  (`sdk/wren/runtime/store-persist.test.ts`), not on a Store the test made.
- **A form's toolbar holds only commands.** A control that belongs in the
  window's toolbar (Disk Usage's root Select and total) is designed in a
  stand-in Box, then moved there from Load with `ToolbarItem.new(id,
  label).content(control)` and `addToolbarItem`, and the stand-in hidden.
- **A designed SplitView has only its Position row**: no persist key, so
  the divider is not remembered, and no pane minimums.
- **An Input's kind has no designer row**: Wren's `type` is every
  object's class, so `Input.type` cannot be a row, and a row cannot take
  another Wren name (`@wren-name`): the designer calls the setter and reader
  by their TypeScript names. Load sets date and time fields with a comment
  (Calendar's editor).
- **A Canvas's backing store is its intrinsic width.** A Fill canvas
  inside a box with a content minimum pushes that box wider, and the box
  then widens the backing. Give the boxes around it a sideways `scrolling`
  row so their width comes from the window (Calendar's timeline).
- **A dialog's argument and answer cross as plain data.** `showDialog(x)`
  and `close(x)` go through the host as `Any`, so a value object (a
  `CalendarInfo`, a `CalendarSlot`) arrives as a Map and `info.name` fails.
  Pass an id or a record and look the value up again (Calendar's Share and
  Publish sheets take the calendar's id, Find a Time answers a record).

A gap is fixed in the shared Wrench/toolkit layer, never worked around in
one app with code that knows the app (CLAUDE.md's no-app-specific rule).
The same holds one layer down: the Wrench runtime and IDE keep no
per-widget or per-tray-kind code. A control's or kind's behaviour is a
declaration on its class (`@wren-*`, `#tray…`), and
`scripts/check-wren-runtime-widget-names.mjs` (in `bun run typecheck`)
fails on a branch, table or bridge that names one
(`.claude/rules/wren.md` § "The runtime keeps no per-widget code").

## Types

Every shipped `.wap` passes the language service at **Strict** with zero
findings; `apps/wap-apps.test.ts` is the gate. So:

- Annotate fields (`_tabs as List(of DocumentLayoutTab)`), parameters and
  public results. A block body that never returns a value needs no `as
  Null`; a one-line `{ expr }` body is typed from `expr` when that is
  certain (a getter `{ _status }` over an annotated field needs nothing).
- Handlers take their event's class: `(e as ListViewChangeEvent(of
  ListView))`. The `handler-mismatch` fix writes it for you.
- No `Any`. Verb arguments and results are records (`record PressArgs {
  key as String }`); a dialog's answer is a record (`var target as
  TelnetTarget or Null = Windows.ConnectHost.showDialog()`).
- Private (`_`-suffixed) members are not checked by Strict; type them anyway
  when callers would otherwise lose the type.

## Tests live in the project

A Wrench app's tests are its `tests:` files (wren-testie + `system/testing`:
`TestRun.open("Window")`, `win.click(…)`, `win["name"].text`, `Fake.files`,
`Fake.dialogs`, `Fake.clock`, `FakeNet.rooms`…), exactly as a Wrench user tests in
Test Explorer. `apps/wap-apps.test.ts` runs every shipped `.wap`'s tests in
CI. Do not add an `apps/<id>/*.test.ts` for a `.wap`'s behaviour.

- The project's modules and records compile into the test VM: pure logic
  (`TaskDates.key`, `Telnet.feed`) is called directly; form behaviour goes
  through `TestRun.open` and the form driver.
- A form's commands are read with `form.command("name")` (`isEnabled()`,
  `getLabel()`, `getIcon()`).
- The program's network is `FakeNet.sockets.listen(port)`: a server the test
  plays (`received()`, `send(text)`, `sendBytes([…])`, `close()`); a port
  nothing listens on refuses, as the real network does.
- A control in a list's row template is named by the list and the row,
  from 0: `form["taskList[1].doneBox"]`, `form.click("favoriteList[0].star")`.
  One inside a UserControl is named after it: `form["card.title"]`, and
  `form["feed.posts[0].card.title"]` for a card in a list in another.
- A dialog window the program shows (`Windows.X.showDialog()`) is answered
  with `form.nextDialog("X").type("titleInput", "Milk").click("okButton")`
  given before the action that opens it: the steps run while it waits.
- A file or folder dialog is `Fake.dialogs.answer("open-file" | "open-folder"
  | "save-file", path)`. So is the Open dialog a view-only app launches with:
  give the answer, then `TestRun.start()`.
- What happens during a file wait is `Fake.files.onNext("read" | "write" |
  "remove" | "uniqueName" | "list") { … }` (the block runs while that call
  is in flight) and `Fake.files.failNext(operation, message)`.
- The archives a program opens with `Archive` are `Fake.archives.add(path,
  {"notes/a.txt": "text"})`, and what it extracts is in `Fake.files`.
- When a test needs something the fakes cannot do, add the fake to
  `system/testing` / `net/testing` generically (TS in
  `sdk/wren/runtime/testing/fakes.ts`, the public class in
  `sdk/system/testing.ts` or `sdk/net/testing.ts`, regenerate the bindings),
  then write the test in the project.
- TypeScript tests stay only for what is not one app's behaviour: the
  cross-app gates in `wap-apps.test.ts`, and runtime regressions, which go in
  `sdk/wren/runtime/` with a small program of their own.
- Never assert on the file's text (`code` does not contain `.hover(`): test
  what the program does.

## Editing a `.wap` by hand

- Prefer Wrench itself for layout. When editing YAML directly, keep ids
  unique and stable, controls' `parent`/`slot` correct, and a form's name
  different from every module, record and class (`Two things in this
  project are named …`).
- `serializeProject(parseProject(text))` is canonical only for some files
  (Calc); appending a `tests:` section by hand is fine, re-serializing a
  whole non-canonical file churns it.
- After editing: `bun test apps/wap-apps.test.ts` (Strict + the app's own
  tests + verbs), then open the app in agent-browser and look at it, per
  CLAUDE.md.

## Checklist before calling a Wrench app done

1. Every value a widget shows comes from a binding, a list bound to its
   items (ListView, Repeater), or a command's `live` formula; no
   `refresh_()`/`update_()` copies state into widgets.
2. State is in the tray (Signals, Computeds, Stores, Timers); structured
   data is a project Record.
3. Looks are designer rows (`props`, `states`, `mobile`), not Load code:
   no form code sets a look (padding, margin, colour, font, letter spacing,
   border, tooltip, icon, size limits…) on a designed control or the form
   itself. `apps/wap-apps.test.ts` fails on one, with no ledger. A look with
   no row gets the row: a `rows=` entry on the control's `@wren-control`
   tag (a per-control row) or `@wren-design` on the setter (every control),
   never a Load line. Padding and Margin are insets rows (`12 14`, edited
   in Properties with four fields); a starting value is a row too
   (Segmented's Selected).
4. Strict is clean (`wap-apps.test.ts`).
5. The behaviour is covered by the project's own `tests:`.
6. Any runtime gap you hit is fixed generically or listed above with an
   issue, not papered over in the app.
