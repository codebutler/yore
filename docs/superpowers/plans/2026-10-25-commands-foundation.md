# Commands Foundation Implementation Plan (Plan 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the system pieces (Command, the window's command set, the
window toolbar slot with Do…, the Command Palette, Customize Toolbar, the
standard editing commands, document rows as commands) and prove them on two
first consumers, Text and Wrench.

**Architecture:** `Command` is a public toolkit handle in `sdk/gui/commands.ts`.
The semantic `Window` owns a command set, a keymap over it, and a toolbar
slot that the frame (`application-window.ts`) places between the titlebar and
the content. The slot renders a persisted arrangement of commands and toolbar
items with Do… pinned at its right edge. Do… opens the palette, which is
`openQuickOpen` over the window's commands plus any search modes the app
registers. The system (`sdk/system/documents.ts`) registers the document rows
as commands, and installs the Customize sheet host the way it already
installs the dock float host.

**Tech Stack:** TypeScript (strict, no-DOM in `sdk/gui` and `apps/`), Solid
signals via `sdk/std/signal.ts`, `bun test` with `RecordingRenderer`, the
Wren bindings generator, agent-browser for verification.

**Spec:** `docs/superpowers/specs/2026-10-25-commands-and-do-palette-design.md`

## Plan sequence

This plan is the foundation; the others build on the API it ships. Each
plan's tasks name what they consume from it.

- **Plan 2 — group 1 apps** (`2026-10-25-commands-group1-apps.md`): Page,
  Sheet, Slide, Brush, Burst (and its guest window), Scribe, Groove, Surf,
  Viewer (including a toolbar for the 3D view), and Wrench's main toolbar
  moving into the slot. No app passes `extraMenuItems`, `titleMenu` or
  `installAuxiliaryTitleMenu` afterwards.
- **Plan 3 — group 2 apps, Flash, WASM-4, and context menus**
  (`2026-10-25-commands-group2-apps.md`).
- **Plan 4 — Wren/Wrench and the final removal**
  (`2026-10-25-commands-wren.md`): the Commands editor that replaces the
  Menu Editor, the runtime and project format, the designer's toolbar slot,
  popup menus built from commands, Tasks and Porthole. Then it deletes
  `extraMenuItems`, `titleMenu`, `installAuxiliaryTitleMenu` and
  `Window.menu()` and adds the gate that keeps them out. That has to come
  last, because Wren forms use those hooks until then.

## Global Constraints

- `sdk/gui/**` and `apps/**` compile without `lib.dom` (no-DOM gates in
  `bun run typecheck`). There is no `unknown`/`any` at public seams, and no
  native type crosses upward.
- No shared layer may branch on an app id, title or exe. The palette,
  toolbar, sheet and edit routing behave identically for every app.
- Every public member gets a one-sentence JSDoc, plus `@example` fences
  (```` ```wren ```` and ```` ```ts ````) for the main entry points.
  Regenerate with `bun run build:wren-bindings` and commit
  `sdk/wren/generated/` and `docs/wren/SIGNATURES.md` in the same task.
  `@wren-hidden` is not allowed.
- The button's text is exactly `Do…` (U+2026). The palette chord is exactly
  `mod+shift+p`.
- Saved toolbar arrangements use the key `yore-toolbar.<app>.<toolbarId>`,
  read and written with `readPersistentValue`/`writePersistentValue`
  (`sdk/platform/renderer/persistent-storage.ts`).
- Colors come from theme tokens and icons are `px-*` glyphs; no emoji or
  text glyphs.
- Before pushing: `bun run lint && bun run format:check && bun run typecheck`,
  plus the targeted `bun test <files>` each task names. Don't run a full
  local `bun test`; CI runs `bun run test`.
- Stage files explicitly by path, never with `git add -A`.

## Review Focus

1. **A chord that a focused editor also uses** (⌘F in a CodeEditor, ⌘Z in a
   field): the focused widget keeps it, and the window command does not run
   too. Test: Task 2.
2. **A saved arrangement naming a command that no longer exists:** the id
   is dropped, the toolbar still renders, and Do… is still there. Test:
   Task 5.
3. **A narrow window:** buttons overflow into », and Do… never does. Test:
   Task 5.
4. **Pressing a toolbar button while a text field has focus:** focus stays
   in the field, and Copy/Paste act on it. Test: Task 7, plus browser
   verification in Task 11.
5. **A window with no commands:** no slot, no layout change, and
   `contentWidth`/`setBodySize` stay exact. Test: Task 5.
6. **An empty or hidden toolbar:** no strip, Do… in the titlebar, and every
   command chord still works. A narrow window truncates the title before it
   squeezes the titlebar Do…. Test: Task 5.

---

### Task 1: Command

**Files:**
- Modify: `sdk/gui/commands.ts` (replace the `Command` interface; add the file-level `@wren-service` JSDoc)
- Modify: `sdk/gui/toolkit.ts` (re-export `Command`)
- Test: `sdk/gui/commands.test.ts`

**Interfaces:**
- Produces, in `sdk/gui/commands.ts`:
  - `class Command`:
    - `constructor(id: string, label?: string)` and `readonly id: string`
    - `label(v: string): this` / `getLabel(): string`
    - `icon(name: string | null): this` / `getIcon(): string | null`
    - `group(path: string): this` / `getGroup(): string` (default `""`)
    - `tooltip(v: string | null): this` / `getTooltip(): string` (falls back to the label)
    - `shortcut(chord: string | null, ...more: string[]): this` / `getShortcut(): string | null` (the first one) / `getShortcuts(): readonly string[]`. Each is a `parseChord` source such as `"mod+p"`. Every chord runs the command; hints show the first.
    - `shortcutHint(): string | null` (`formatShortcut` of the chord)
    - `enabled(v: boolean): this` / `bindEnabled(v: ReadSignal<boolean>): this` / `isEnabled(): boolean` (a reactive read)
    - `checked(v: boolean | null): this` / `bindChecked(v: ReadSignal<boolean>): this` / `isChecked(): boolean | null` (null means not a toggle)
    - `submenu(menu: Menu | null): this` / `getSubmenu(): Menu | null`
    - `onRun(handler: (e: CommandRunEvent) => void): this`, where `interface CommandRunEvent { readonly source: Command }`. Wren sees this as the event `Run` (`cmd.onRun {|e| … }`). `run(): boolean` returns false when the command is disabled or has no handler.
    - `menuItem(): Menu` (a live row that follows the command's label, icon, hint, enabled, checked and submenu, and runs it)
    - `toolButton(): Button` (a tool-look button bound to the command: its icon, or the label as text when there's no icon; tooltip `"Label (hint)"`; pressed state from `isChecked`; `.menu(submenu)` when it has one; disabled from `isEnabled`; `keepFocusOnPress()`). The slot (Task 5) and any secondary toolbar build their buttons with it, so a second toolbar row can't drift from its command.
  - `type PaletteCommand = { label; path; shortcut?; icon?; enabled: boolean; run(): void }`. This renames the old interface. `commandItems(commands: readonly PaletteCommand[])` keeps its body and adds `disabled: !enabled` to each row.

- [ ] **Step 1: Write the failing tests** in `commands.test.ts`:
  - `test("a command runs only while enabled")`: `new Command("go","Go").onRun(fn)`; `run()` → true and fn called once; after `.enabled(false)`, `run()` → false and fn not called again.
  - `test("tooltip and hint derive from label and chord")`: `.shortcut("mod+p")`; `getTooltip()` → `"Go"`; `shortcutHint()` equals `formatShortcut("mod+p")`.
  - `test("menuItem follows the command")`: build `cmd.menuItem()`, read its row with `sourceRows`, then `cmd.label("Stop").enabled(false)`; re-read and expect label `"Stop"` and `disabled: true`; clicking the row while enabled runs the command.
  - `test("bindEnabled is reactive")`: `const s = signal(true)`; `cmd.bindEnabled(s)`; `s.set(false)`; `isEnabled()` → false.
  - `test("toolButton follows the command")`: with an icon, the button shows the icon; with none, its text is the label. `checked(true)` presses it, `enabled(false)` disables it, and the tooltip is `"Go (" + formatShortcut("mod+p") + ")"`.
- [ ] **Step 2:** Run `bun test sdk/gui/commands.test.ts`. Expected: FAIL (`Command` is not a constructor).
- [ ] **Step 3:** Implement `Command` in `sdk/gui/commands.ts`. Keep state in signals so `isEnabled`/`isChecked`/`getLabel` are reactive reads. Rename the old interface to `PaletteCommand`. Update `sdk/gui/view.ts` and `sdk/system/command-palette.ts` to the new name, and re-export `Command` from `toolkit.ts`.
- [ ] **Step 4:** Run `bun test sdk/gui/commands.test.ts` and `bun run build:wren-bindings`. Expected: PASS, and generation succeeds with `import "gui/commands" for Command` in `docs/wren/SIGNATURES.md`.
- [ ] **Step 5: Commit** `feat(gui): Command, one declared command for every surface`.

### Task 2: The window's command set and keymap

**Files:**
- Modify: `sdk/gui/internal/widgets/window.ts`
- Test: `sdk/gui/internal/widgets/window-commands.test.ts` (new)

**Interfaces:**
- Consumes: `Command` (Task 1); `parseChord` from `sdk/gui/shortcuts.ts`.
- Produces on `Window`:
  - `addCommand(command: Command): this` (throws `Error("duplicate command id: <id>")`)
  - `removeCommand(id: string): this`
  - `commands(): readonly Command[]` (a reactive read, in insertion order)
  - `command(id: string): Command | null`
  - `onCommandsChange(handler: () => void): this`

- [ ] **Step 1: Write the failing tests** (use the `RecordingRenderer` key-emission pattern from `key-stroke.test.ts`):
  - `test("a command's chord runs it once")`: emit keydown `p` with meta on a child Box. The command runs once, and the response is `consume`.
  - `test("a plain-key chord does not fire while typing")`: chord `"k"`, a key sample with `inText: true`. Not run.
  - `test("a focused widget that consumes the key keeps it")`: the child's `onKeyStroke` returns `{type:"consume"}` for `mod+f`. The window command bound to `mod+f` does not run (Review Focus 1).
  - `test("a disabled command's chord is not consumed")`: the response is `undefined`.
  - `test("duplicate ids throw; removeCommand forgets the chord")`.
- [ ] **Step 2:** Run `bun test sdk/gui/internal/widgets/window-commands.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep a signal-backed list and one `onKeyStroke` handler on the window (the bubbling phase, so a descendant that consumed the key wins), installed lazily on the first `addCommand`. A chord without a modifier is skipped when `sample.inText`. This keymap is also what makes a guest surface that consumes keys keep them (the spec's keyboard-capture rule); no capture state is added.
- [ ] **Step 4:** Run the test file and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): a window owns its commands and their keys`.

### Task 3: Labeled `cx.action` becomes a command

**Files:**
- Modify: `sdk/gui/view.ts`
- Test: `sdk/gui/view.test.ts` (add to it, or create it if absent)

**Interfaces:**
- Consumes: `Window.addCommand`/`command` (Task 2).
- Produces:
  - `cx.action(name, run, meta?)`: with `meta.label`, it also adds `new Command(name, meta.label).icon(meta.icon).onRun(...)` to `cx.window`.
  - `cx.bindKeys` sets `command.shortcut(chord)` on an action that has a command, instead of binding the key itself. Unlabeled actions keep today's `onKey` binding.
  - `cx.commands()` is removed. Its callers read `window.commands()`.

- [ ] **Step 1: Write the failing tests:**
  - `test("a labeled action is a window command with its bound key")`: `cx.action("print", fn, {label:"Print…"})` then `cx.bindKeys({"mod+p":"print"})`. `window.command("print")?.getShortcut()` → `"mod+p"`, and the chord runs fn exactly once.
  - `test("an unlabeled action is a key binding only")`: `cx.action("digit-7", fn)` and `bindKeys({"7":"digit-7"})`. `window.commands()` is empty, and key 7 runs fn.
- [ ] **Step 2:** Run `bun test sdk/gui/view.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Re-registering a name on a hot rebuild replaces that window command (remove, then add) rather than throwing. Remove `ViewCx.commands` and fix its callers (`sdk/system/command-palette.ts`).
- [ ] **Step 4:** Run the test file and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(gui): labeled view actions are window commands`.

### Task 4: The Command Palette

**Files:**
- Modify: `sdk/gui/commands.ts` (palette rows from commands)
- Modify: `sdk/gui/internal/widgets/quick-open.ts` (`QuickOpenItem.disabled?: boolean`: muted, and a pick does nothing)
- Modify: `sdk/gui/internal/widgets/window.ts` (`openCommandPalette`, `addPaletteSearch`, and the `mod+shift+p` command)
- Delete: `sdk/system/command-palette.ts`, `menuCommands`, `mergeCommands`
- Test: `sdk/gui/commands.test.ts`, `sdk/gui/internal/widgets/quick-open.test.ts`

**Interfaces:**
- Consumes: `Window.commands()` (Task 2).
- Produces:
  - `paletteRows(commands: readonly Command[]): QuickOpenAction[]`. Each submenu is flattened: its rows read `Card ▸ New Card`, with `detail` = the group. Disabled commands are included with `disabled: true`.
  - `interface PaletteSearch { prefix: string; placeholder: string; items(): readonly QuickOpenItem[]; empty?: string; onPick(id: string): void }`. A `prefix: ""` search takes the plain query, and commands then move to `">"`.
  - `Window.addPaletteSearch(search: PaletteSearch): this`
  - `Window.openCommandPalette(options?: { query?: string }): this`, anchored on `window.measure()`.
  - Every window that has at least one command also gets the built-in command `"command-palette"` (label `"Command Palette"`, chord `mod+shift+p`). It opens on commands: query `">"` when a `""` search exists, else `""`.

- [ ] **Step 1: Write the failing tests:**
  - `test("palette rows flatten submenus and keep disabled commands")`: a command with submenu `[A, B]` gives rows `"Card ▸ A"` and `"Card ▸ B"`; a disabled command's row has `disabled: true`.
  - `quick-open.test.ts`: `test("picking a disabled row does nothing")` fires the pick on a disabled item. `onPick` is not called, and the palette stays open.
  - `test("a default search moves commands to >")`: with a `prefix: ""` search added, `quickOpenMatches("", …)` lists the search's items and `">"` lists the commands.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3:** Implement, and delete the old menu-scraping module along with its imports.
- [ ] **Step 4:** Run the tests, `bun run typecheck` and `bun run build:wren-bindings`. Expected: PASS. Wrench still compiles once its palette call moves in Task 10; until then, keep a compiling call in Wrench that uses `window.openCommandPalette`.
- [ ] **Step 5: Commit** `feat(gui): the Command Palette lists every command`.

### Task 5: The toolbar slot, Do…, and arrangements

**Files:**
- Create: `sdk/gui/internal/toolbar-arrangement.ts` (pure model)
- Create: `sdk/gui/internal/widgets/window-toolbar.ts` (the slot widget, built on `Toolbar`)
- Create: `sdk/gui/toolbar-item.ts` (public `ToolbarItem`, re-exported from `toolkit.ts`)
- Modify: `sdk/gui/internal/window-frame/application-window.ts` (insert the slot between the titlebar and the body on demand)
- Modify: `sdk/gui/internal/widgets/window.ts` (`toolbar`, `addToolbarItem`)
- Modify: the shared control state plus both renderers: a new `Widget.keepFocusOnPress()` (closed `ControlState.pressFocus: "keep"`). DOM prevents focus on pointer-down; Skia doesn't request focus.
- Test: `sdk/gui/internal/toolbar-arrangement.test.ts`, `sdk/gui/internal/widgets/window-toolbar.test.ts`

**Interfaces:**
- Produces:
  - `type ToolbarEntry = string`: a command id, a toolbar item id, `"separator"`, `"space"` or `"flexible-space"`.
  - In `toolbar-arrangement.ts`:
    - `resolveArrangement(defaults, saved: readonly ToolbarEntry[] | null, known: ReadonlySet<string>): ToolbarEntry[]`. Uses `saved` if present, else `defaults`. Unknown ids are dropped, a repeated id keeps its first copy, and `"command-palette"` is removed (Do… is not an entry).
    - `addEntry(list, entry, index)`, `removeAt(list, index)`, `moveEntry(list, from, to)`. Spacers and separators may repeat; command and item ids may not.
    - `arrangementKey(app: string | null, id: string): string` → `yore-toolbar.<app ?? "system">.<id>`
  - `class ToolbarItem`: `constructor(id: string, label: string)`, `icon(name): this`, `content(widget: Widget): this` (the slot owns it).
  - `Window.toolbar(defaults: readonly ToolbarEntry[], options: { id: string; labels?: ToolbarLabels }): this` with `type ToolbarLabels = "icons" | "icons-and-text"` (default `"icons"`; `"icons-and-text"` renders `look("iconLabel")`, the face Archiver and Machines use). `Window.addToolbarItem(item: ToolbarItem): this`.
  - `Window.toolbarEntries(): readonly ToolbarEntry[]` (reactive) and `Window.setToolbarEntries(list: readonly ToolbarEntry[] | null): this` (null resets to the defaults).
  - `Window.toolbarLabels(): ToolbarLabels` and `Window.setToolbarLabels(v: ToolbarLabels | null): this` (null is the app's default).
  - The saved value is JSON under the arrangement key: `{ "entries": ToolbarEntry[] | null, "labels": ToolbarLabels | null }`. A null field means the app's default.
  - `Window.toolbarHidden(): boolean` (reactive) and `Window.setToolbarHidden(hidden: boolean | null): this` (null = the default, shown). The saved value gains `"hidden": boolean | null`.
  - **Where Do… goes.** The strip is drawn only when the window has at least one command, `toolbarEntries()` is non-empty, and the toolbar is not hidden. Otherwise, when the window has commands, the frame draws a titlebar Do… part. That is a new `WindowTitleDo` in `sdk/gui/internal/window-frame/` (built by `buildWindowChrome` at the titlebar's right, before the window buttons; both renderers draw it from the same chrome tree), and it opens `openCommandPalette()`. Windows with `noTitlebar`, mobile windows, and sheets always draw the strip instead, even with only Do…. `WindowFramePreview` gets the titlebar part for free, because it uses `buildWindowChrome` too.
  - **Titlebar right-click.** The window's frame menu gains **Show Toolbar** or **Hide Toolbar** (`setToolbarHidden`) and **Customize Toolbar…**, for windows with commands. These rows come from shared window policy. If the frame menu is currently built inside the DOM renderer (`sdk/platform/renderer/dom/window-frame-renderer.ts:1370`), move the row model into shared code first (renderer-boundary rule 5) and have both renderers realize it.
  - Each command entry is `command.toolButton()`. It ends with a `Spacer` and the pinned `Do…` button, which opens `openCommandPalette()`.

- [ ] **Step 1: Write the failing tests:**
  - arrangement: `test("saved wins; unknown ids drop; duplicates keep the first")`: `resolveArrangement(["a","b"], ["b","gone","b","separator"], new Set(["a","b"]))` → `["b","separator"]` (Review Focus 2).
  - arrangement: `test("moveEntry/addEntry/removeAt")` with exact before/after lists, and `addEntry` of an id already present returns the list unchanged.
  - slot: `test("no commands, no slot")`: a fresh `Window` has no slot child in its frame and no titlebar Do…. After `addCommand` with defaults `["a"]`, the slot sits between the titlebar and the body (Review Focus 5).
  - slot: `test("empty or hidden toolbar puts Do… in the titlebar")`: with defaults `[]`, there's no strip and the titlebar has a `WindowTitleDo`. `setToolbarEntries(["a"])` brings the strip back and removes the titlebar part. `setToolbarHidden(true)` hides the strip again, and the command's chord still runs (Review Focus 6).
  - slot: `test("a window with no titlebar keeps the strip")`: with `noTitlebar` and defaults `[]`, the strip is drawn with only Do… in it.
  - slot: `test("Do… is last and never overflows")`: with the `RowRenderer` approach from `toolbar.test.ts` and width 120 with six commands, the overflowed set excludes Do…, and Do… is the last visible child (Review Focus 3).
  - slot: `test("setToolbarEntries persists and null resets")`: stub `writePersistentValue` and check the key `yore-toolbar.<app>.<id>` and the value `{"entries":[…],"labels":null}`; `setToolbarEntries(null)` writes `"entries":null`.
  - slot: `test("icons-and-text renders iconLabel buttons")`.
  - slot: `test("a disabled command's button is disabled, not hidden")`.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3:** Implement. The slot is frame chrome (like the titlebar), so `sizeToContent` measures it. `contentWidth`/`setBodySize` already size the body, so they stay exact.
- [ ] **Step 4:** Run the tests, `bun run typecheck` and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): the window toolbar slot with Do…`.

### Task 6: Customize Toolbar

**Files:**
- Create: `sdk/gui/internal/widgets/toolbar-customizer.ts` (the sheet body)
- Create: `sdk/gui/internal/toolbar-customize-host.ts` (`setToolbarCustomizeHost`, the same pattern as `dock-float-host.ts`)
- Modify: `sdk/system/windows/toolkit-app.ts` (install the host; open the body with `customDialog({ parent: window, … })`)
- Modify: `sdk/gui/internal/widgets/window-toolbar.ts` (right-click menu with `Hide Toolbar` and `Customize Toolbar…`)
- Test: `sdk/gui/internal/widgets/toolbar-customizer.test.ts`

**Interfaces:**
- Consumes: `toolbarEntries`/`setToolbarEntries`, `commands()`, `ToolbarItem`, and the `moveEntry`/`addEntry`/`removeAt` operations (Task 5).
- Produces:
  - `class ToolbarCustomizer extends Box`, `constructor(window: Window)`. On the left is a well of every command (grouped by `getGroup()`, with "Other" for `""`) and every toolbar item, plus Separator, Space and Flexible Space. Below the well is a live copy of the toolbar's entries. A **Show: Icons / Icons and Text** Select calls `setToolbarLabels`. **Reset** calls `setToolbarEntries(null)` and `setToolbarLabels(null)`; **Done** closes the sheet.
  - Dragging uses `reorderable`/`reorderItem`/`onItemReorder`/`onItemAdopt` with one shared mime: well → toolbar adds, toolbar → well removes, and dragging along the toolbar reorders. Items already placed appear dimmed in the well.
  - Keyboard: Enter on a well item appends it; Delete on a toolbar entry removes it; Alt+Left/Right moves it.

- [ ] **Step 1: Write the failing tests** (drive the drag handlers directly with `ItemAdopt`/`ItemReorder` values):
  - `test("adopting from the well adds at the drop index")`.
  - `test("adopting into the well removes")`.
  - `test("reset restores defaults")`.
  - `test("keyboard add/remove/move")`, with exact entry lists after each step.
- [ ] **Step 2:** Run `bun test sdk/gui/internal/widgets/toolbar-customizer.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the body, the host seam and the right-click row. With no host installed, the row is absent.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): Customize Toolbar sheet`.

### Task 7: Standard editing commands

**Files:**
- Create: `sdk/gui/internal/edit-commands.ts`
- Modify: `sdk/gui/internal/widgets/widget.ts` (`editOperations`, `bindEditOperations`, `onEditCommand`)
- Modify: `sdk/gui/internal/text-editing.ts` session owners (`Input`, `TextArea`, `CodeEditor`) and `RichTextEditor`, so each declares its operations from its own state
- Modify: `sdk/gui/internal/widgets/window.ts` (install the six commands with the first `addCommand`)
- Test: `sdk/gui/internal/edit-commands.test.ts`

**Interfaces:**
- Produces:
  - `type EditOperation = "undo" | "redo" | "cut" | "copy" | "paste" | "select-all"`
  - On `Widget`:
    - `editOperations(ops: readonly EditOperation[]): this` and `bindEditOperations(ops: ReadSignal<readonly EditOperation[]>): this`: what the widget can do right now.
    - `onEditCommand(handler: (op: EditOperation) => void): this`
  - Window commands with ids `edit.undo`, `edit.redo`, `edit.cut`, `edit.copy`, `edit.paste`, `edit.select-all`. All are in group `"Edit"`, with labels Undo, Redo, Cut, Copy, Paste, Select All. Their chords come from `standardShortcut`, with each `standardShortcut` name mapped to its parseable chord string.
  - Resolution: start from the focused widget (the environment's `FocusScope.current()`) and walk up through its ancestors to the `Window` itself. The first widget whose operations include the op is the target. That target decides whether the command is enabled, and running the command calls its `onEditCommand`. A window-level handler is the fallback (Task 8 uses it for document history).
  - Text sessions perform their ops through their existing `copy`/`cut`/text-replace/undo inputs, with clipboard read and write going through the same renderer path those inputs already use.

- [ ] **Step 1: Write the failing tests:**
  - `test("copy goes to the focused field's nearest declaring ancestor")`: a Box declares `["copy"]` and contains a focused Button. `edit.copy` is enabled, and running it calls the Box's handler with `"copy"`.
  - `test("nothing declares it, it is disabled")`.
  - `test("the window is the fallback")`: the window declares `["undo"]`; focus is on a widget that declares nothing; undo runs on the window.
  - `test("enablement follows focus")`: emit focus on a second widget and check that `isEnabled()` changes.
  - `test("an Input with a selection offers cut/copy; read-only offers copy only")`.
- [ ] **Step 2:** Run `bun test sdk/gui/internal/edit-commands.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. The default toolbars never include these commands; they appear in Do… and in the Customize sheet.
- [ ] **Step 4:** Run the tests plus `bun test sdk/gui/internal/widgets/input.test.ts sdk/gui/internal/widgets/code-editor.test.ts`, `bun run typecheck`, and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): standard editing commands follow focus`.

### Task 8: Document rows as commands

**Files:**
- Modify: `sdk/system/documents.ts` (the document window install)
- Test: `sdk/system/documents.test.ts` (or a new `documents-commands.test.ts` using the existing headless fakes)

**Interfaces:**
- Consumes: `Window.addCommand`, `onEditCommand`/`editOperations` on the `Window` (Task 7).
- Produces:
  - Document windows get these commands in group `"File"`, with ids `doc.new`, `doc.open`, `doc.save`, `doc.move`, `doc.duplicate`, `doc.export` (submenu), `doc.history`, `doc.revert` (submenu), and `doc.name-version`. Their labels and enabled rules are the existing menu rows'.
  - The titlebar document menu is built from those commands with `menuItem()`, so both stay in step.
  - The window's history registers on the `Window` as the fallback edit target for `undo`/`redo` (replacing the menu's own Undo/Redo rows, which become `edit.undo`/`edit.redo` `menuItem()`s).
  - `extraMenuItems` keeps working until Plan 4 deletes it (Wrench document forms still use it until then).

- [ ] **Step 1: Write the failing tests:**
  - `test("a document window lists the File commands")`, checking the ids in order.
  - `test("Undo runs the window history when no field has focus")`.
  - `test("titlebar menu rows are the commands' rows")`: disabling `doc.save` disables the menu row.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(system): document rows are commands`.

### Task 9: Text, the first consumer

**Files:**
- Modify: `apps/text/index.ts` (drop `extraMenuItems`)
- Modify: `apps/text/view.ts` (commands and a default toolbar)

**Interfaces:**
- Consumes: Tasks 1–8.
- Produces:
  - Text's commands:
    - `text.word-wrap` (toggle, group `"View"`)
    - `text.voice` (submenu, group `"Speech"`)
    - the preview toggle as `text.preview` (toggle, icon from the existing button)
  - Default toolbar: `["text.preview"]`. Text's old in-content preview button is removed, so the default renders the same control once.

- [ ] **Step 1:** Write the failing test `apps/text/commands.test.ts`: build Text's view headless the way the existing Text tests do, and check that `window.commands()` includes the three ids and that `toolbarEntries()` equals `["text.preview"]`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(text): commands and a toolbar replace titlebar rows`.

### Task 10: Wrench — titlebar rows become commands; its palette is the shared one

Wrench is the palette's only consumer today, and it has the biggest titlebar
menu (`apps/wrench/index.ts:419`):
- Start, End, Restart, Run Tests, Run Tests in File
- Add Form / Module / Test, Menu Editor, Project Preferences, Make App…
- Edit ▸, Code ▸, Debug ▸, Format ▸, View ▸
- Options…, Print…, Print Setup…, YoreLink…, Wrench Help

Once Task 4 stops scraping titlebar menus, any row that isn't a command
disappears from the palette, so this task converts every one of them.
Moving the main toolbar into the slot is Plan 2.

**Files:**
- Modify: `apps/wrench/view.ts`:
  - the `openSearch` block (~:880)
  - `menuRow(label, action)` (:944) and the row builders (`editMenuItems` :5094, `designerMenuItems` :5105, and the code/debug/format/view rows), which become `Command`s whose rows are `command.menuItem()`
- Modify: `apps/wrench/store.ts` (`WRENCH_SHORTCUTS` :674 stays the one chord table; each command takes its chord from `wrenchShortcut(id)`)
- Modify: `apps/wrench/index.ts` (drop `extraMenuItems`)
- Modify: `sdk/wren/language/editor.ts`:
  - `symbolPalette` returns a `PaletteSearch`
  - `wireCodeLanguage`'s `commandMenuItems` (:704) rows become commands on the editor's window (ids `code.*`, group `"Code"`), and its right-click menu (:880) builds them with `menuItem()`

**Interfaces:**
- Consumes: `PaletteSearch`, `addPaletteSearch`, `openCommandPalette` (Task 4); `edit.*`, `editOperations`, `onEditCommand` (Task 7).
- Produces:
  - `symbolSearch(options): PaletteSearch` in `sdk/wren/language/editor.ts`, with prefix `""` and placeholder `"Go to a symbol, or type > for commands"`. Wrench registers it once.
  - Ctrl+T and Wrench's toolbar search field call `openCommandPalette({ query: "" })`. ⌘/Ctrl+Shift+P and Do… open on commands.
  - Command ids are Wrench's action names prefixed `wrench.` (`wrench.run`, `wrench.end`, `wrench.debug-step-into`, …). Groups: `"Run"`, `"Project"`, `"Code"`, `"Debug"`, `"Format"`, `"View"`, `"Help"`.
  - The Edit rows use the system `edit.*` commands. Wrench's design surface declares `editOperations` and handles `onEditCommand`; there is no `wrench.cut`. Duplicate and Delete stay Wrench commands.
  - `wrenchKeyCommand` stops handling any chord a command owns. It keeps only the keys that have no command (arrow nudges, Escape).

- [ ] **Step 1: Write the failing tests:**
  - `apps/wrench/language-provider.test.ts` `test("symbol search is a palette search")`: `items()` lists the workspace symbols, and `onPick` of a symbol calls `goTo`.
  - `apps/wrench/view.test.ts` `test("every former titlebar row is a command")`: the window's command ids include `wrench.run`, `wrench.end`, `wrench.restart`, `wrench.run-tests`, `wrench.add-form`, `wrench.make-app`, `wrench.print`, `wrench.options`, `wrench.help` and `edit.copy`. Rewrite the `getMenu()` assertions at `view.test.ts:264` and `samples.test.ts:840,851,1025` to read commands instead.
  - `apps/wrench/view.test.ts` `test("one key runs once")`: F5 runs `wrench.run` exactly once.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete the hand-rolled `typedAhead` plumbing that the shared palette replaces, keeping typed-ahead if the field still opens it. Update `scripts/e2e/wrench-samples-smoke.mjs:659,683` (`titleMenuItem`) to go through the palette.
- [ ] **Step 4:** Run `bun test apps/wrench/language-provider.test.ts apps/wrench/view.test.ts apps/wrench/samples.test.ts apps/wrench/store.test.ts sdk/wren/language`, then `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(wrench): titlebar rows are commands; the palette is shared`.

### Task 11: Rules, verification, blog, PR

**Files:**
- Modify: `CLAUDE.md` (UI primitives: Menus and Controls; Document windows)
- Modify: `.claude/rules/gui-apps.md`:
  - Replace "Toolbars carry tools, not system commands" with "Commands, toolbars and the Do… palette", which states:
    - the titlebar menu is for documents only;
    - every user-invocable action is a `Command`;
    - each window has one customizable top-level toolbar slot, with Do… at its right edge;
    - the system-command rule applies to default arrangements only;
    - app menubars and File/Edit/View/Help menu buttons are banned (the Flash/Retro exception is deleted);
    - context menus build rows with `command.menuItem()`.
  - Rewrite the "Command palette" and "Shortcut hints" paragraphs to match.
- Modify: `.claude/rules/document-windows.md` (rows are commands; `extraMenuItems` is deprecated and removed in Plan 4)
- Modify: `apps/toolbar-rule.test.ts` (also check every `window.toolbar(defaults…)` call's defaults for the `edit.*` ids, `doc.*` ids and Print/Settings/Help commands)
- Create: `blog/2026-10-25-…md` via the `session-blog-post` skill

- [ ] **Step 1:** Update the rules and the toolbar-rule test. Run `bun test apps/toolbar-rule.test.ts`. Expected: PASS.
- [ ] **Step 2: Browser verification** with agent-browser (`?user=Eric&saver=0&welcome=0`), on the DOM renderer and on `?renderer=skia`. Take screenshots of:
  - Text with the slot and Do…;
  - the palette open, showing File, Edit, View and Speech groups and a dimmed disabled row;
  - the Customize sheet mid-drag, then after Reset;
  - a narrow Text window, where » appears and Do… stays;
  - Text after Hide Toolbar, and again after removing every item: no strip, Do… in the titlebar, and Show Toolbar brings the strip back;
  - Copy from the toolbar with a field focused, leaving focus in the field (Review Focus 4);
  - Wrench's Ctrl+T on symbols and `>` on commands.

  Capture before/after pairs against a `git worktree add /tmp/pc-ref origin/main` reference on a second port. Check each expected element off in each PNG.
- [ ] **Step 3:** Run `bun run lint && bun run format:check && bun run typecheck`. Expected: all exit 0.
- [ ] **Step 4:** Write the blog post (session-blog-post skill).
- [ ] **Step 5:** Commit, push, and open the PR with `gh pr create --attach` for the screenshots.
