# Commands Foundation Implementation Plan (Plan 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the system pieces and prove them on Text and Wrench. Afterwards
every window's title opens the Command Palette: a curated list, search, and
submenus that stack with a way back. Every window also has Window commands
and an optional, customizable toolbar slot, the standard editing commands
act on whatever has focus, and the document rows are commands.

**Architecture:**
- `Command` is a public toolkit handle in `sdk/gui/commands.ts`.
- The semantic `Window` owns a command set, a keymap over it, a curated title
  list (`titleCommands`), and a toolbar slot. The frame places the slot
  between the titlebar and the content, and draws it only when it isn't
  empty.
- Pressing the title, or ⌘/Ctrl+Shift+P, opens `CommandPalette`. It is a
  toolkit widget built from QuickOpen's pieces, with a stack of lists.
- The window system registers the Window commands. The document system
  registers the document rows as commands. The system installs the Customize
  sheet host the same way it installs the dock float host.
- A transitional bridge shows a still-unconverted window's legacy title menu
  (`extraMenuItems` or `Window.menu`) as a section of the curated list, so
  every title opens the palette from this plan on. Plan 4 deletes the bridge.

**Tech Stack:** TypeScript (strict, with no DOM in `sdk/gui` or `apps/`), Solid
signals via `sdk/std/signal.ts`, `bun test` with `RecordingRenderer`, the Wren
bindings generator, and agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-commands-and-title-palette-design.md`

## Plan sequence

- **Plan 1, this plan:** the system, plus Text and Wrench as the first
  consumers.
- **Plan 2, `2026-10-25-commands-group1-apps.md`:** Page, Sheet, Slide, Brush,
  Burst, Scribe, Groove, Surf, Viewer, and Wrench's main toolbar. Their
  former titlebar rows become curated title-list commands.
- **Plan 3, `2026-10-25-commands-group2-apps.md`:** the group 2 apps, Flash,
  WASM-4, and context menus.
- **Plan 4, `2026-10-25-commands-wren.md`:** Wren/Wrench's Commands editor and
  runtime, Tasks and Porthole, then deleting the drop-down hooks, removing the
  bridge, and adding the gate.

## Global Constraints

- `sdk/gui/**` and `apps/**` compile without `lib.dom`. No public seam uses
  `unknown`/`any`, and no native type crosses upward.
- No shared layer may branch on an app id, title or exe. The palette,
  toolbar, sheet, Window commands and edit routing must behave identically
  for every app.
- Every public member gets a one-sentence JSDoc. The main entry points also
  get ```` ```wren ```` and ```` ```ts ```` examples. Regenerate with
  `bun run build:wren-bindings` and commit `sdk/wren/generated/` and
  `docs/wren/SIGNATURES.md` in the same task. `@wren-hidden` is not allowed.
- The palette chord is exactly `mod+shift+p`. Saved toolbar arrangements use
  the key `yore-toolbar.<app>.<toolbarId>` through `readPersistentValue`/
  `writePersistentValue` (`sdk/platform/renderer/persistent-storage.ts`).
- Colors come from theme tokens and icons are `px-*` glyphs. No emoji or text
  glyphs.
- Before pushing, run `bun run lint && bun run format:check && bun run typecheck`
  plus the targeted `bun test <files>` each task names. Don't run a full local
  `bun test`.
- Stage files explicitly by path, never with `git add -A`.

## Review Focus

1. **A chord a focused editor also uses** (⌘F in a CodeEditor, ⌘A in a field):
   the focused widget keeps it, and the window command doesn't run too.
   Test: Task 2.
2. **A saved toolbar arrangement naming a command that no longer exists:**
   the id is dropped, the rest still renders, and an empty result draws no
   strip. Test: Task 7.
3. **The palette on a window with only Window commands** (Calc): the title
   opens it; it shows the Window section, no Toolbar rows, and no All
   Commands row. Test: Tasks 5 and 6.
4. **Pressing a toolbar button while a text field has focus:** focus stays in
   the field, and Copy/Paste act on it. Test: Task 9, plus the browser check
   in Task 13.
5. **Back navigation at the root list, and typing inside a pushed list:**
   Backspace on an empty field at the root does nothing, and the search is
   scoped to the list on top. Test: Task 5.

---

### Task 1: Command

**Files:**
- Modify: `sdk/gui/commands.ts`. Replace the existing palette-gatherer
  `interface Command` and add the file-level `@wren-service` JSDoc.
- Modify: `sdk/gui/toolkit.ts` (re-export).
- Test: `sdk/gui/commands.test.ts`

**Interfaces:**
- Produces in `sdk/gui/commands.ts`:
  - `class Command`, `constructor(id: string, label?: string)`, `readonly id`:
    - `label(v)` / `getLabel()`
    - `icon(name | null)` / `getIcon()`
    - `group(path)` / `getGroup()`, default `""`
    - `tooltip(v | null)` / `getTooltip()`, falling back to the label
    - `shortcut(chord: string | null, ...more: string[])`, with
      `getShortcut()` (the first chord) and `getShortcuts()`. Every chord runs
      the command, and hints show the first. Chords are `parseChord` sources.
    - `shortcutHint(): string | null`, the `formatShortcut` of the first chord
    - `enabled(v)` / `bindEnabled(s)` / `isEnabled()`: a reactive read
    - `checked(v: boolean | null)` / `bindChecked(s)` / `isChecked()`, where
      null means the command isn't a toggle
    - `submenu(children: readonly Command[] | Menu | null)` / `getSubmenu()`.
      Child commands form a fixed list. A `Menu` fills itself on open
      (Recents) and is read through `sourceRows`.
    - `onRun(handler: (e: CommandRunEvent) => void)`, with
      `interface CommandRunEvent { readonly source: Command }`. Wren sees it as
      the event `Run`.
    - `run(): boolean`, false when disabled or when there's no handler
    - `menuItem(): Menu`, a live row that follows the command and runs it
    - `toolButton(): Button`, a tool-look button: its icon, or its label as
      text when it has none; tooltip `"Label (hint)"`; pressed from
      `isChecked`; `.menu(...)` when it has a submenu; disabled from
      `isEnabled`; `keepFocusOnPress()` (added in Task 7)
  - The old interface is deleted, and its three users (`view.ts`,
    `command-palette.ts`, Wrench) are moved in Tasks 3, 5 and 12.

- [ ] **Step 1: Write the failing tests**
  - `test("runs only while enabled")`
  - `test("tooltip and hint derive from label and first chord")`
  - `test("menuItem follows label, enabled and checked")`, re-reading through
    `sourceRows`
  - `test("bindEnabled is reactive")`
  - `test("toolButton follows the command")`: icon or label text, pressed,
    disabled, and the tooltip `"Go (" + formatShortcut("mod+p") + ")"`
  - `test("a Menu submenu is read when asked")`
- [ ] **Step 2:** Run `bun test sdk/gui/commands.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep the state in signals.
- [ ] **Step 4:** Run `bun test sdk/gui/commands.test.ts && bun run build:wren-bindings`.
  Expected: PASS, and `import "gui/commands" for Command` appears in
  SIGNATURES.md.
- [ ] **Step 5: Commit** `feat(gui): Command, one declared command for every surface`.

### Task 2: The window's command set, keymap and curated list

**Files:** `sdk/gui/internal/widgets/window.ts`. Test:
`sdk/gui/internal/widgets/window-commands.test.ts` (new).

**Interfaces:**
- Produces on `Window`:
  - `addCommand(command: Command): this`, which throws
    `Error("duplicate command id: <id>")`
  - `removeCommand(id: string): this`
  - `commands(): readonly Command[]`, a reactive read in insertion order
  - `command(id: string): Command | null`
  - `titleCommands(entries: readonly string[]): this` and
    `getTitleCommands(): readonly string[]`. An entry is a command id or
    `"separator"`, and unknown ids are skipped when the palette renders.

- [ ] **Step 1: Write the failing tests.** Use the `RecordingRenderer`
  key-emission pattern from `key-stroke.test.ts`.
  - `test("a chord runs its command once")`
  - `test("a plain-key chord does not fire while typing")` (`inText: true`)
  - `test("a focused widget that consumes the key keeps it")` (Review Focus 1)
  - `test("every chord of a multi-chord command runs it")`
  - `test("a disabled command's chord is not consumed")`
  - `test("duplicate ids throw; removeCommand forgets the chords")`
  - `test("titleCommands round-trips")`
- [ ] **Step 2:** Run `bun test sdk/gui/internal/widgets/window-commands.test.ts`.
  Expected: FAIL.
- [ ] **Step 3:** Implement. Keep a signal-backed list and install one
  `onKeyStroke` on the window lazily, in the bubbling phase. Skip a chord with
  no modifier when `inText` is true. This is the keyboard-capture rule; don't
  add any other capture state.
- [ ] **Step 4:** Run the test file and `bun run build:wren-bindings`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): a window owns its commands, their keys and its title list`.

### Task 3: Labeled `cx.action` becomes a command

**Files:** `sdk/gui/view.ts`. Test: `sdk/gui/view.test.ts` (create it if it's
absent).

**Interfaces:**
- `cx.action(name, run, meta?)` with `meta.label` also adds
  `new Command(name, meta.label)` (with its icon) to `cx.window`.
- `cx.bindKeys` sets `command.shortcut(...)` on an action that has a command,
  and doesn't bind that key itself.
- Unlabeled actions keep today's `onKey` binding.
- `cx.commands()` is removed.

- [ ] **Step 1: Write the failing tests**
  - `test("a labeled action is a window command with its bound key")`: the
    chord runs it exactly once.
  - `test("an unlabeled action is a key binding only")`
- [ ] **Step 2:** Run `bun test sdk/gui/view.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. A hot rebuild that registers the same name again
  replaces the command instead of throwing.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(gui): labeled view actions are window commands`.

### Task 4: Window commands, with the Maximize and titlebar right-click menus built from them

**Files:**
- Modify: `sdk/system/windows/internal/window-actions.ts`. The tile list is at
  :510–:522 and `openWindowSnapMenu` at :527. Register the commands on every
  app window when it mounts, and build the snap menu from them.
- Modify: `sdk/system/desktops.ts`, so Move to Desktop rows read the desktop
  list.
- Modify: the frame's titlebar right-click. Add a system frame menu built
  from Window commands plus the Toolbar rows (Task 8), which applies when the
  window doesn't handle `onContextMenu` itself. The row model lives in shared
  code. If the DOM renderer builds frame menus today
  (`sdk/platform/renderer/dom/window-frame-renderer.ts:872` for the Maximize
  button's `contextmenu`, and :1370), move that decision into shared window
  policy first (renderer-boundary rule 5) and have both renderers report the
  press.
- Test: `sdk/system/windows/internal/window-commands.test.ts` (new).

**Interfaces:**
- Commands in group `"Window"`:
  - `window.minimize` "Minimize"
  - `window.maximize`: "Maximize", or "Restore" while maximized
  - `window.roll-up`: "Roll Up" / "Unroll", only on windows that can collapse
  - `window.tile`: "Tile", with submenu `window.tile-<region>` for left,
    right, top, bottom, top-left, top-right, bottom-left and bottom-right,
    using the labels and glyphs from the existing list
  - `window.move-to-desktop`: "Move to Desktop", one child per desktop,
    present only with more than one desktop
  - `window.close` "Close"
- Each is enabled from `canMinimize`/`canMaximize`/`canClose`.
- The default curated title list ends with these commands in the order above
  (Task 5 adds them).

- [ ] **Step 1: Write the failing tests**
  - `test("every mounted window has the Window commands")`
  - `test("tile left snaps the window")`, with the snap call stubbed
  - `test("Maximize reads Restore while maximized")`
  - `test("the Maximize right-click menu is the tile submenu")`, comparing
    its rows to the `window.tile` children
  - `test("move-to-desktop appears only with two desktops")`
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `bun test sdk/system/windows` and `bun run typecheck`.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(system): Window commands on every window`.

### Task 5: CommandPalette

**Files:**
- Create: `sdk/gui/internal/widgets/command-palette.ts`, the widget plus a
  pure `palette-model.ts` beside it.
- Modify: `sdk/gui/internal/widgets/quick-open.ts`. Export the row/list
  pieces, and add `QuickOpenItem.checked?: boolean`, `disabled?: boolean` and
  `opens?: boolean` (a ▸ trailing mark).
- Modify: `sdk/gui/internal/widgets/window.ts`: `openCommandPalette`,
  `addPaletteSearch`, and the `mod+shift+p` command.
- Delete: `sdk/system/command-palette.ts`, `menuCommands`, `mergeCommands`.
- Test: `sdk/gui/internal/palette-model.test.ts`,
  `sdk/gui/internal/widgets/command-palette.test.ts`.

**Interfaces:**
- `palette-model.ts`, pure:
  - `type PaletteList = { title: string | null; rows: readonly PaletteRow[] }`
  - `type PaletteRow = { kind: "command"; command: Command } | { kind: "header"; text: string } | { kind: "separator" } | { kind: "back" } | { kind: "all-commands" } | { kind: "legacy"; row: MenuItem }`
  - `curatedList(window): PaletteList` lays out sections:
    1. Document: the `doc.*` ids the document system registered (Task 10).
    2. The app's `getTitleCommands()`.
    3. A legacy section from the bridge (below).
    4. Toolbar: `toolbar.show` / `toolbar.customize` from Task 8, only when
       the window has a non-Window command.
    5. Window.
    6. `all-commands`, omitted when the sections already hold every command.
  - `allCommandsList(window): PaletteList`: every command grouped by
    `getGroup()` under headers, groups in order of first registration, with
    `""` shown as "Other".
  - `submenuList(command): PaletteList`
  - `searchRows(query, list | "everything", window)`: fuzzy (`fuzzyFilter`).
    Searching "everything" flattens submenus as `Parent ▸ Child`, and
    disabled commands are kept.
- `class CommandPalette`: a stack of `PaletteList`.
  - `push(list)`; `back()`, which is a no-op at the root (Review Focus 5).
  - Enter or → on an `opens` row pushes; ← or Backspace on an empty query
    pops; Escape closes.
  - Picking a command row runs it and closes the palette. Picking a disabled
    row does nothing.
- `interface PaletteSearch { prefix: string; placeholder: string; items(): readonly QuickOpenItem[]; empty?: string; onPick(id: string): void }`
- `Window.addPaletteSearch(s): this`
- `Window.openCommandPalette(options?: { query?: string; anchor?: "title" | "center" }): this`.
  The anchor `"title"` hangs the palette under the title pill; the frame
  supplies its bounds (Task 6).
- The built-in command `window.command-palette` "Command Palette"
  (`mod+shift+p`, group `"Window"`) opens it on commands.
- **Bridge:** if the window still has a legacy title `Menu` (a document
  window's `extraMenuItems` rows through `documentMenu`, or `Window.getMenu()`),
  `curatedList` adds those rows as `legacy` rows after the app section, with
  submenus pushing. Plan 4 deletes the bridge.

- [ ] **Step 1: Write the failing tests**
  - In `palette-model.test.ts`:
    - `test("curated sections in order")`, with exact row kinds and ids for a
      window with doc, app, toolbar and window commands
    - `test("a window with only Window commands has no Toolbar rows and no All Commands")`
      (Review Focus 3)
    - `test("all commands groups under headers")`
    - `test("search flattens submenus and keeps disabled rows")`
    - `test("legacy menu rows appear as a section")`
  - In `command-palette.test.ts`:
    - `test("push, back, back at root is a no-op")`
    - `test("typing in a pushed list searches only that list")` (Review Focus 5)
    - `test("picking a disabled row does nothing")`
    - `test("checked toggles show checked")`
- [ ] **Step 2:** Run both. Expected: FAIL.
- [ ] **Step 3:** Implement. Move Wrench onto it in Task 12. Until then,
  keep Wrench compiling with `window.openCommandPalette`.
- [ ] **Step 4:** Run the tests, `bun run typecheck` and
  `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): the Command Palette, with curated, search and stacked lists`.

### Task 6: The title opens the palette; the arrow on hover

**Files:**
- Modify: `sdk/gui/internal/window-frame/application-window.ts` (:214, :220).
  Every titled window gets a pressable title and a `WindowTitleChevron`, with
  its visibility as frame state.
- Modify: `sdk/gui/internal/window-frame/title-chevron.ts` and `title.ts`.
  The chevron's shown state is `hovered || active || touch`.
- Modify: `sdk/gui/internal/widgets/window.ts`. A title press opens
  `openCommandPalette({ anchor: "title" })`.
- Modify: `sdk/system/documents.ts`. The document title press no longer
  opens its drop-down `Menu`; the palette's Document and bridge sections
  replace it.
- Modify: `sdk/system/windows/internal/browser-window-mounts.ts` (:194–:201)
  and `shell/desktop-runtime.ts` (:246–:263). `setTitleMenu` now records the
  legacy menu for the bridge instead of opening a drop-down.
- Test: `sdk/gui/internal/window-frame/title-chevron.test.ts`;
  `sdk/gui/internal/widgets/window-title-palette.test.ts` (new).

**Interfaces:**
- Produces:
  - `WindowFrameOptions.document` keeps the document icon.
  - `titleMenu` no longer changes anything visible (Plan 4 deletes it).
  - The chevron state is `{ shown: boolean }`, derived from frame pointer
    hover, `active`, and `environment.input.touch`. Both renderers draw it
    from the chrome tree.
- Unaffected: windows with `noTitlebar`, mobile windows and sheets have no
  title to press. They reach the palette through `mod+shift+p`.

- [ ] **Step 1: Write the failing tests**
  - `test("pressing any window's title opens the palette anchored under it")`
  - `test("the chevron shows on hover and on the active window, always on touch")`
  - `test("a document window shows its icon; a plain window does not")`
  - `test("double-click closes the palette and starts the rename")`: emit a title press with `clickCount 1`, then one with `clickCount 2`. The palette opens on the first press, with no delay. The second press closes it and calls `beginTitleEdit`. This keeps today's `installDocumentRename` and `closeAllMenus` pairing (`documents.ts:363–378`), with the palette closed in place of the menus.
  - `test("a legacy setTitleMenu menu shows in the palette, not as a drop-down")`
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `bun test sdk/gui/internal/window-frame sdk/gui/internal/widgets sdk/system/documents`
  and `bun run typecheck`. Update `scripts/native/text-document-menu-test.ts`
  and `text-*.test.ts` (`titleMenuItems`) to read the palette's curated list.
  Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): every title opens the Command Palette`.

### Task 6b: The document icon is a proxy for the file

**Files:**
- Modify: `sdk/gui/internal/window-frame/title-icon.ts`. `WindowTitleIcon`
  becomes a frame part that reports a press, a drag start and a context
  press as closed frame events. Both renderers report them from the shared
  chrome tree.
- Modify: `sdk/gui/internal/widgets/window.ts`, which routes those events to
  the window system's half.
- Modify: `sdk/system/documents.ts`.
  - On a drag start, call the GUI file-transfer contract
    (`FileDragSnapshot`, through `prepareFileDragSnapshot` in
    `sdk/system/files/internal/file-transfer.ts`) with the window's current
    path. The drag is identical to dragging the file's tile in Filer.
  - A context press opens the path menu.
  - A drop that moves the file is followed through `followById`.
  - A draft that is moved out of its Drafts folder is promoted, using the
    promotion logic that rename already calls.
- Modify: `shell/file-manager/drop-action.ts`. `dropOnFolder(src, dst, { copy?: boolean })`:
  `copy: true` skips the move. Filer (`folder-view.ts`) and the desktop
  (`shell/desktop/surface.ts`) pass `copy` from the drop's Alt modifier. If
  the closed drop value doesn't carry modifiers yet, add `modifiers.alt` to
  it in `sdk/gui/internal/drag-drop.ts`; both renderers already see the
  native event.
- Test: `sdk/gui/internal/window-frame/title-icon.test.ts`,
  `sdk/system/documents-proxy.test.ts`, and `shell/file-manager/drop-action.test.ts`
  (create these if they don't exist).

**Interfaces:**
- Frame events: `{ type: "title-icon-press", clickCount }`,
  `{ type: "title-icon-drag-start" }` and `{ type: "title-icon-context", x, y }`.
- A press on the icon (one that never becomes a drag) is treated as a title
  press: it opens the palette, and a double-click renames.
- `documentPathMenu(path): Menu` lists rows from the nearest folder up to
  `/Home`, each opening Filer on that folder with the item selected.

- [ ] **Step 1: Write the failing tests:**
  - `test("dragging the icon starts the file's Filer drag")`: the snapshot's
    paths equal the window's path.
  - `test("a click on the icon opens the palette; double-click renames")`
  - `test("Alt forces copy in dropOnFolder")`: with `copy: true` on the same
    backend, the source still exists.
  - `test("same backend moves, cross backend copies")`: today's behavior,
    pinned.
  - `test("a moved document window follows its file")`
  - `test("dropping a draft into Documents promotes it")`
  - `test("the path menu lists the folders up to /Home")`
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests,
  `bun test shell/file-manager shell/desktop sdk/system/documents` and
  `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(system): the document icon is a proxy for its file`.

### Task 7: The toolbar slot

**Files:**
- Create: `sdk/gui/internal/toolbar-arrangement.ts`, a pure model.
- Create: `sdk/gui/internal/widgets/window-toolbar.ts`, the slot, built on
  `Toolbar`.
- Create: `sdk/gui/toolbar-item.ts`, the public `ToolbarItem`.
- Modify: `application-window.ts` (inserting the slot) and `window.ts`.
- Modify: the shared control state plus both renderers.
  `Widget.keepFocusOnPress()` becomes `ControlState.pressFocus: "keep"`. The
  DOM renderer prevents focus on pointer-down; Skia doesn't request focus.
- Test: `sdk/gui/internal/toolbar-arrangement.test.ts`,
  `sdk/gui/internal/widgets/window-toolbar.test.ts`.

**Interfaces:**
- `type ToolbarEntry = string` (a command id, an item id, `"separator"`,
  `"space"`, or `"flexible-space"`).
- `type ToolbarLabels = "icons" | "icons-and-text"`.
- In `toolbar-arrangement.ts`:
  - `resolveArrangement(defaults, saved, known)`: the saved list wins;
    unknown ids are dropped; a duplicate keeps its first position.
  - `addEntry(list, entry, index)`, `removeAt(list, index)`,
    `moveEntry(list, from, to)`.
  - `arrangementKey(app, id)` returns `yore-toolbar.<app ?? "system">.<id>`.
  - The saved JSON is
    `{ "entries": ToolbarEntry[] | null, "labels": ToolbarLabels | null, "hidden": boolean | null }`,
    where null means the default.
- `class ToolbarItem`: `constructor(id, label)`, `icon(name)`,
  `content(widget)`.
- On `Window`:
  - `toolbar(defaults, { id, labels? })`
  - `addToolbarItem(item)`
  - `toolbarEntries()` / `setToolbarEntries(list | null)`
  - `toolbarLabels()` / `setToolbarLabels(v | null)`
  - `toolbarHidden()` / `setToolbarHidden(v | null)`
- The strip is drawn only when `toolbarEntries()` is non-empty and the
  toolbar isn't hidden. Command entries render with `command.toolButton()`;
  `"icons-and-text"` uses `look("iconLabel")`. Overflow goes into the
  existing » menu.

- [ ] **Step 1: Write the failing tests**
  - In `toolbar-arrangement.test.ts`:
    - `resolveArrangement(["a","b"], ["b","gone","b","separator"], new Set(["a","b"]))`
      gives `["b","separator"]` (Review Focus 2).
    - The add/move/remove lists, checked exactly.
  - In `window-toolbar.test.ts`:
    - `test("empty or hidden draws no strip; commands still run by key")`
    - `test("non-empty draws between titlebar and body")`
    - `test("persists {entries,labels,hidden}; null resets")`
    - `test("icons-and-text uses iconLabel")`
    - `test("a disabled command's button is disabled, not hidden")`
    - `test("contentWidth stays exact with a strip")`
- [ ] **Step 2:** Run both. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests, `bun run typecheck` and
  `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): the optional window toolbar slot`.

### Task 8: Customize Toolbar and the Toolbar commands

**Files:**
- Create: `sdk/gui/internal/widgets/toolbar-customizer.ts`. The sheet is
  opened through the window's UI environment: its `windows` host service's
  `customizeToolbar(win)` (`sdk/gui/internal/host-services.ts`). (This task
  first shipped a page-global `setToolbarCustomizeHost`; #2096 moved it onto
  the environment's host services and deleted the global.)
- Modify: the desktop's `windows` host service (`shell/desktop-host-services.ts`)
  delegates to `sdk/system/windows/internal/toolbar-customize-sheet.ts`'s
  `customizeToolbar(owner)`, which opens the sheet with
  `customDialog({ parent: window, … })`.
- Modify: `window-toolbar.ts`. Its right-click menu has Hide Toolbar and
  Customize Toolbar….
- Test: `sdk/gui/internal/widgets/toolbar-customizer.test.ts`.

**Interfaces:**
- Window commands in group `"Toolbar"`:
  - `toolbar.show`: "Show Toolbar" or "Hide Toolbar", toggling
    `setToolbarHidden`.
  - `toolbar.customize`: "Customize Toolbar…".
- Both are registered on a window once it has a command outside the Window
  group. The palette's Toolbar section and the titlebar right-click menu
  (Task 4) show them.
- `class ToolbarCustomizer extends Box` takes either
  `constructor(window: Window)` or
  `constructor(model: { items; entries; labels; defaults; onChange })`
  (Plan 4's designer uses the model form). It shows:
  - a well of every command, grouped, and every toolbar item, plus
    Separator, Space and Flexible Space, with items already placed dimmed;
  - the live toolbar copy;
  - Show: Icons / Icons and Text;
  - Reset (entries and labels back to their defaults, and `hidden` set to
    false);
  - Done.
- Drag and drop uses `reorderable`/`onItemAdopt` with one shared mime.
- Keyboard: Enter on a well item appends it, Delete removes the selected
  toolbar entry, and Alt+←/→ moves it.
- Opening Customize while the toolbar is hidden shows the strip
  (`setToolbarHidden(false)`).

- [ ] **Step 1: Write the failing tests**
  - Adopting an item from the well adds it at the drop index.
  - Adopting an entry into the well removes it.
  - Reset restores the defaults and shows the toolbar.
  - Keyboard add, remove and move, with exact lists.
  - `toolbar.show` toggles the hidden flag.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): Customize Toolbar`.

### Task 9: Standard editing commands

**Files:**
- Create: `sdk/gui/internal/edit-commands.ts`.
- Modify: `widget.ts`, adding `editOperations`, `bindEditOperations` and
  `onEditCommand`.
- Modify: the session owners of `text-editing.ts` (`Input`, `TextArea`,
  `CodeEditor`) and `RichTextEditor`, so each declares its own ops.
- Modify: `window.ts`, which installs the commands on the first `addCommand`.
  Every window has Window commands, so in practice that means every window.
- Test: `sdk/gui/internal/edit-commands.test.ts`.

**Interfaces:**
- `type EditOperation = "undo" | "redo" | "cut" | "copy" | "paste" | "select-all"`.
- Commands `edit.undo`, `edit.redo`, `edit.cut`, `edit.copy`, `edit.paste` and
  `edit.select-all`, in group `"Edit"`, with chords from `standardShortcut`.
- Resolution walks from `FocusScope.current()` up through its ancestors to the
  `Window`. The first widget that declares the op is the target; the window
  itself is the fallback.
- Text sessions perform each op through their existing `copy`, `cut`,
  text-replace and undo inputs.
- None of these commands goes on a default toolbar.

- [ ] **Step 1: Write the failing tests**
  - Copy goes to the nearest ancestor that declares it.
  - With no declaring widget, the command is disabled.
  - The window is the fallback.
  - Enablement follows focus.
  - An Input with a selection offers cut and copy; a read-only Input offers
    copy only.
  - (Review Focus 4) A `toolButton()` press doesn't move focus off a focused
    Input. Check this through the `pressFocus: "keep"` state plus the focus
    scope.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests, `input.test.ts`, `code-editor.test.ts`,
  `bun run typecheck` and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): standard editing commands follow focus`.

### Task 10: Document rows as commands

**Files:** `sdk/system/documents.ts`. Test: `sdk/system/documents-commands.test.ts`
(new).

**Interfaces:**
- Document windows get these commands in group `"File"`:
  - `doc.new`, `doc.open`, `doc.recents` (a submenu `Menu`, filled on open)
  - `doc.save`, `doc.move`, `doc.duplicate`
  - `doc.export` (a submenu)
  - `doc.history`
  - `doc.revert` (a submenu `Menu`)
  - `doc.name-version`

  Labels and enabled rules come from the existing rows.
- The palette's Document section is these commands, in this order.
- The window's history registers on the `Window` as the fallback edit target
  for undo and redo.
- `documentMenu` keeps returning a `Menu` built from `menuItem()`s, for the
  bridge and the native tests, until Plan 4.
- `extraMenuItems` reaches the palette through the bridge until Plan 4.

- [ ] **Step 1: Write the failing tests**
  - The document commands come in order.
  - With no field focused, Undo runs the window history.
  - The Document section matches the commands.
  - `extraMenuItems` rows appear as a legacy section.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(system): document rows are commands`.

### Task 11: Text, the first consumer

**Files:** `apps/text/index.ts` (drop `extraMenuItems` at :180) and
`apps/text/view.ts`. Test: `apps/text/commands.test.ts` (new).

**Interfaces:**
- Commands:
  - `text.preview`: a toggle, using the existing icon.
  - `text.word-wrap`: a toggle, group "View".
  - `text.voice`: a submenu, group "Speech".
  - `text.print`: "Print…", `mod+p`, group "File", if Text prints today;
    otherwise leave it out.
- Title list: `["text.word-wrap", "text.voice"]`.
- Default toolbar: `["text.preview"]`. The preview button that sits in the
  content is removed.

- [ ] **Step 1: Write the failing test.** Check the ids, the title list, the
  toolbar default, and that `extraMenuItems` is absent.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `bun test apps/text` and `bun run typecheck`. Expected:
  PASS.
- [ ] **Step 5: Commit** `feat(text): commands, a title list and a toolbar`.

### Task 12: Wrench, with its titlebar rows as commands and its palette on the shared component

Wrench's titlebar rows are in `apps/wrench/index.ts:419`:
- Start, End, Restart, Run Tests, Run Tests in File
- Add Form/Module/Test, Menu Editor, Project Preferences, Make App…
- Edit ▸, Code ▸, Debug ▸, Format ▸, View ▸
- Options…, Print…, Print Setup…, YoreLink…, Wrench Help

The bridge would keep them visible, but Wrench is the palette's main user,
so convert them now.

**Files:**
- `apps/wrench/view.ts`:
  - `openSearch` (~:880)
  - `menuRow` (:944), `editMenuItems` (:5094), `designerMenuItems` (:5105),
    and the code, debug, format and view row builders, which all become
    `Command`s whose rows are `menuItem()`s
- `apps/wrench/store.ts`: `WRENCH_SHORTCUTS` (:674) stays the one table of
  chords.
- `apps/wrench/index.ts`: drop `extraMenuItems`.
- `sdk/wren/language/editor.ts`:
  - `symbolPalette` becomes `symbolSearch(): PaletteSearch`, with prefix `""`
    and placeholder `"Go to a symbol, or type > for commands"`.
  - The `commandMenuItems` rows (:704) become `code.*` commands, and the
    right-click menu (:880) builds them with `menuItem()`.

**Interfaces:**
- Command ids are `wrench.<action>`, with groups Run, Project, Code, Debug,
  Format, View and Help.
- Edit uses the system `edit.*` commands; the design surface declares
  `editOperations` and handles `onEditCommand`.
- Title list: `wrench.run, wrench.end, wrench.restart, separator, wrench.run-tests, wrench.run-tests-in-file, separator, wrench.add-form, wrench.add-module, wrench.add-test, wrench.commands-editor, wrench.project-preferences, wrench.make-app, separator, wrench.options, wrench.print, wrench.print-setup, wrench.share, wrench.help`.
  The Edit, Code, Debug, Format and View rows are reached through search and
  All Commands, not the title list.
- Wrench registers `symbolSearch` once, and Ctrl+T and its search field
  open the palette with `query: ""`.
- `wrenchKeyCommand` keeps only the keys that have no command.

- [ ] **Step 1: Write the failing tests**
  - `language-provider.test.ts`: `test("symbol search is a palette search")`.
  - `view.test.ts`:
    - `test("every former titlebar row is a command")`, checking the ids
      listed above.
    - `test("the title list matches")`.
    - `test("F5 runs wrench.run once")`.
  - Rewrite the `getMenu()` assertions at `view.test.ts:264` and
    `samples.test.ts:840,851,1025` so they check commands instead.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Update
  `scripts/e2e/wrench-samples-smoke.mjs:659,683` to use the palette.
- [ ] **Step 4:** Run
  `bun test apps/wrench/language-provider.test.ts apps/wrench/view.test.ts apps/wrench/samples.test.ts apps/wrench/store.test.ts sdk/wren/language`
  and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(wrench): titlebar rows are commands; the palette is shared`.

### Task 13: Rules, verification, blog, PR

**Files:**
- `CLAUDE.md`: UI primitives (Menus, Controls) and Document windows.
- `.claude/rules/gui-apps.md`: replace "Toolbars carry tools, not system
  commands" with "Commands, the title palette and toolbars", which says:
  - the title opens the palette;
  - every user-invocable action is a `Command`;
  - `titleCommands` is where Print, Options, Help and YoreLink go;
  - the toolbar slot is curated, customizable, optional and holds only tools
    by default;
  - menubars and hand-appended title rows are banned (delete the
    Flash/Retro exception);
  - context menus use `command.menuItem()`.

  Also rewrite the "Command palette" and "Shortcut hints" paragraphs.
- `.claude/rules/document-windows.md`: the rows are commands, and
  `extraMenuItems` is deprecated and goes in Plan 4.
- `apps/toolbar-rule.test.ts`: also check every `window.toolbar(defaults…)`
  call's defaults for `edit.*`, `doc.*`, `window.*`, `toolbar.*`, and the
  print, options, preferences and help ids.

- [ ] **Step 1:** Update the files above and run
  `bun test apps/toolbar-rule.test.ts`. Expected: PASS.
- [ ] **Step 2: Browser check.** Use agent-browser with
  `?user=Eric&saver=0&welcome=0`, on the DOM renderer and on
  `?renderer=skia`. Take screenshots of:
  - Text's curated palette (Document, View/Speech, Toolbar, Window, All
    Commands)
  - a pushed Voice ▸ list with the back row
  - a search with a dimmed row
  - Calc's palette, showing the Window section only
  - the chevron on hover versus a non-active window
  - Tile ▸ Left snapping the window
  - Text's document icon dragged into a Filer folder: the file moves and the window's title follows. Then Alt-drag: the file copies. Then right-click the icon: the path menu, where choosing Documents opens Filer
  - the Maximize button's right-click menu
  - Customize mid-drag, and after Reset
  - Hide Toolbar, then Show Toolbar
  - Copy from the toolbar with a field focused, focus staying in the field
  - Wrench's Ctrl+T showing symbols, and `>` showing commands

  For each changed surface, capture the same view from a
  `git worktree add /tmp/pc-ref origin/main` reference on a second port, and
  check every element off in each PNG.
- [ ] **Step 3:** Run `bun run lint && bun run format:check && bun run typecheck`.
  Expected: exit 0.
- [ ] **Step 4:** Write the blog post (session-blog-post skill).
- [ ] **Step 5:** Commit, push, and open the PR with `gh pr create --attach`.
