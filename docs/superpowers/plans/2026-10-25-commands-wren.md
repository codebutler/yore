# Commands — Wren, Wrench's Commands Editor, and the Final Removal (Plan 4 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Wrench-made apps declare commands, place them in their window's
toolbar slot and curated title list, and get the title palette and Customize Toolbar the same way native apps do.
Then delete every titlebar-menu hook outside the document menu, and add a
gate so they can't come back.

**Architecture:**
- **Model.** A form's `menus` become `commands`: a flat list of
  `CommandSpec`s, where a child entry is a submenu row. A form also carries a
  default `toolbar` arrangement and designed `popups`, each a named list of
  command names.
- **Runtime.** The runtime turns `CommandSpec`s into toolkit `Command`s on the
  run window, wires each one's `Run` event to its handler, and calls
  `window.toolbar(...)`. A designed popup becomes a `Menu` of
  `command.menuItem()` rows.
- **Editor.** The Menu Editor panel becomes a Commands panel. The designer's
  frame preview draws the slot and opens the same Customize sheet over the
  form's default arrangement.
- **Removal.** Wrench is brand new, so the project format changes directly,
  with no migration and no shims. Once no caller is left,
  `extraMenuItems`, `titleMenu`, `installAuxiliaryTitleMenu`, `Window.menu`
  and the presenter/shell `setTitleMenu` path are removed.

**Tech Stack:** TypeScript, Wren (the fork VM via `sdk/wren`), the bindings
generator, Yjs collab model, `bun test`, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-commands-and-title-palette-design.md`

**Depends on:** Plans 1–3 merged. Plan 1's `Command`, slot, palette and
`edit.*` are generated into Wren as `import "gui/commands" for Command` and
`Window.addCommand`/`toolbar`.

## Global Constraints

- Every constraint from Plan 1 applies.
- **No back-compat:**
  - Wrench project YAML drops `menus:` and gains `commands:`, `toolbar:` and
    `popups:`.
  - Fixtures and `.wap` files in the repo are converted by hand in this plan.
    The parser does not accept `menus:`.
  - Scribe droplets must keep working. They don't use form menus, but run
    `bun test apps/scribe` after each runtime change to confirm.
- Command names follow the menu-name rules they replace: lowerCamel, unique
  per form alongside controls, ids unique project-wide. The handler
  convention is `<name>Run(e as CommandRunEvent)`.
- `Tray.menu` (the system tray) is out of scope and unchanged.
- One public API: anything Wren gains is generated from TypeScript. Do not add
  hand-written Wren wrappers.

## Review Focus

1. **A designed popup that names a command later deleted or renamed:** the
   rename engine renames it inside popups; on delete it is removed from them;
   the popup never shows a dead row. Test: Task 2.
2. **YoreLink collab:** two peers editing commands concurrently converge. The
   Y.Map moves from `menus`/`menuOrder` to `commands`/`commandOrder`, plus
   `toolbar` and `popups`. Test: Task 3.
3. **A run form with tray Store or Share and no commands:** it still gets
   Undo, Redo, History and Share… as commands, and therefore a slot with
   the palette. Test: Task 4.
4. **A document form:** its form commands appear in the palette and in its slot, and
   the titlebar shows only `doc.*` rows. Test: Task 4.
5. **A shortcut on a form command colliding with a control's own keys** (a
   TextBox and mod+a): the focused control wins (Plan 1's bubbling rule).
   Test: Task 4.

---

### Task 1: The model (`CommandSpec`, toolbar, popups)

**Files:**
- Modify: `sdk/wren/runtime/form-model.ts`:
  - `MenuItemSpec` :250 → `CommandSpec`
  - `FormDoc.menus` :278 → `commands`, plus `toolbar` and `popups`
  - `formRecord`/`menuRecord` :1622/:1633 and `parseMenuItem` :1787 / `menuParents` :1830 → command equivalents
- Rename: `sdk/wren/runtime/menu-model.ts` → `command-model.ts`, with operations renamed
- Modify: `sdk/wren/runtime/project-model.ts` (validation :1542–1548)
- Test: rename `menu-model.test.ts` → `command-model.test.ts`; update `form-model.test.ts:97` and `project-model.test.ts:87`, `:519`

**Interfaces:**
- Produces:
  - `interface CommandSpec { id: string; parent?: string; name: string; text: string; icon: string | null; group: string; shortcut: string | null; toggle: boolean; checked: boolean; enabled: boolean; handler: string | null; tag: string }`. A spec with children is a submenu command.
  - `interface FormToolbarSpec { entries: readonly string[]; labels: "icons" | "icons-and-text" }`. Entries are command names, `"separator"`, `"space"` or `"flexible-space"`.
  - `interface PopupSpec { id: string; name: string; items: readonly string[] }`. Items are command names or `"separator"`.
  - `FormDoc.commands: CommandSpec[]`, `FormDoc.titleCommands: string[]` (command names and `"separator"`; the form's curated title list, default `[]`), `FormDoc.toolbar: FormToolbarSpec` (default `{ entries: [], labels: "icons" }`) and `FormDoc.popups: PopupSpec[]`. `titleCommands` is omitted from YAML when empty, and a rename or delete updates it the same way it updates the toolbar.
  - YAML: `commands:` writes only non-default fields (the same rule as `menuRecord`), `toolbar:` is omitted when it equals the default, and `popups:` is omitted when empty.
  - The model operations in `command-model.ts` are `addCommand`, `deleteCommands` (it also removes the command from the toolbar and from popups), `moveCommand`, `stepCommand`, `setCommandProp`, `commandTree`, `setToolbar`, `addPopup`, `deletePopup`, `setPopupItems`. A rename of a command updates the toolbar entries and popup items.

- [ ] **Step 1: Write the failing tests:**
  - Round-trip YAML for a form with two commands, a submenu child, a toolbar `["save","separator","run"]` and a popup.
  - `menus:` is rejected with `Error` naming `commands:`.
  - `deleteCommands` removes the name from the toolbar and from popups (Review Focus 1).
  - Rename updates the toolbar and popups.
  - Names are unique across commands and controls.
- [ ] **Step 2:** Run `bun test sdk/wren/runtime/command-model.test.ts sdk/wren/runtime/form-model.test.ts sdk/wren/runtime/project-model.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wren): form commands, toolbar and popups replace menus`.

### Task 2: Wrench store, rename engine, language service

**Files:**
- `apps/wrench/store.ts`:
  - `wireEvent` :856
  - menu API :525–544, implemented at :2097–2175
  - `recordMenu` :1089
  - rename repoint :291–313
  - `ensureMenuHandler` :2160
- `apps/wrench/refactor.ts:310`, `props.ts:399`, `make-usercontrol.ts:142–177`, `language-provider.ts:728` (`menuObjects`)
- `sdk/wren/runtime/prelude.ts:233–291` (form getters)
- `sdk/wren/runtime/form-copies.ts:49`
- Tests: `apps/wrench/store.test.ts:873`, `:908`; `refactor.test.ts:108`

**Interfaces:**
- Produces on the store: `commands`, `addCommand`, `deleteCommands`, `moveCommand`, `stepCommand`, `canStepCommand`, `setCommandProp`, `ensureCommandHandler`, `toolbar`, `setToolbar(spec)`, `popups`, `addPopup`, `setPopupItems`, `deletePopup`. Each edit is one named History step: "Add Command", "Rename Command", "Toolbar", "Edit Popup".
- `ensureCommandHandler(name)` writes `<name>Run(e as CommandRunEvent)` and wires it.
- The language provider exposes each command as a form getter of class `Command`, with a `Run` handler slot whose sample is `CommandRunEvent`. Each popup is a getter of class `Menu`.
- Generated:
  - `CommandRunEvent { source as Command }`, a TypeScript value interface in `sdk/gui/commands.ts`, which the generator emits.
  - `Command.onRun` is exposed as the event `Run`, so its handler receives a `CommandRunEvent`.

- [ ] **Step 1: Write the failing tests:**
  - Store add/rename/delete updates the toolbar and popups.
  - Rename repoints the handler.
  - `ensureCommandHandler` writes the method with the typed parameter.
  - The provider lists a command getter typed `Command`.
  - Diagnostics are clean over all shipped samples (`sdk/wren/language/diagnostics.test.ts`).
- [ ] **Step 2:** Run `bun test apps/wrench/store.test.ts apps/wrench/refactor.test.ts apps/wrench/language-provider.test.ts sdk/wren/language/diagnostics.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same tests, `bun run build:wren-bindings` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wrench): store and language service speak commands`.

### Task 3: Collab model

**Files:** `apps/wrench/collab-model.ts:15`, `:155–195`, `:355–405`, `:593–601`, `:830–859`. Test: `apps/wrench/collab-sync.test.ts:531–603`.

**Interfaces:** the Y.Doc holds `commands` (a Y.Map of `CommandSpec`), `commandOrder` (a Y.Array), `toolbar` (a Y.Map: entries and labels) and `popups` (a Y.Map of `PopupSpec`).

- [ ] **Step 1:** Rewrite the menu cases in `collab-sync.test.ts` as command cases. Add:
  - Concurrent add on two peers converges.
  - A toolbar edit on one peer while the other renames that command converges with the new name (Review Focus 2).
- [ ] **Step 2:** Run `bun test apps/wrench/collab-sync.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wrench): collab model syncs commands, toolbar and popups`.

### Task 4: Runtime

**Files:**
- `sdk/wren/runtime/runtime.ts`:
  - header :71–78
  - `loadForm` :1529–1537
  - `hostForm` :1545–1557
  - title-menu install :1648–1679 (deleted)
  - `clickMenu` :2274 → `runCommand`
  - `storeHistoryRows` :868, `trayShareRows` :813, `storeHistoryKey` :893
  - `windowDefault` :3011–3017 (`menuForShortcut`; deleted)
  - docCfg `menuItems` :931–948 (deleted)
- `sdk/wren/runtime/run-menus.ts` → `run-commands.ts`
- `sdk/wren/runtime/form-chrome.ts` (`formFrameLook` loses `hasMenu`)
- `sdk/wren/runtime/document-runtime.ts:74` (drop `extraMenuItems`)
- `sdk/wren/runtime/testing/program-host.ts:318–323`, `:1006`, `:1499–1501`
- Tests: rename `run-menus.test.ts` → `run-commands.test.ts`; update `form-chrome.test.ts`, `shared-handlers.test.ts:310`, `document-runtime.test.ts`

**Interfaces:**
- Produces: `buildFormCommands(doc, window): { byId: Map<string, Command>; popups: Map<string, Menu> }`.
- The runtime adds each `Command` to the run window. `onRun` sends `Run` with a `CommandRunEvent` to the named handler. A shared handler reads `e.source.tag`.
- `window.toolbar(doc.toolbar.entries, { id: formName, labels: doc.toolbar.labels })` and `window.titleCommands(doc.titleCommands)`.
- Tray Store:
  - The run window registers `undo`/`redo` through `editOperations`/`onEditCommand` on the store's history.
  - It adds a `form.history` command ("History", clock).
  - `storeHistoryKey` is deleted; the `edit.*` chords cover it.
- Tray Share: a `form.share` command ("Share…", handshake).
- A document form keeps the `doc.*` commands, and its form commands go in the slot and in the palette. There is no `docCfg.menuItems`.
- Designed popups:
  - The prelude form getter returns the popup `Menu`, built from `command.menuItem()` rows.
  - `this.popupMenu(form.editPopup)` is unchanged, since it still takes a `Menu`.
  - A `Menu.new()` built in code keeps working.

- [ ] **Step 1: Write the failing tests** in `run-commands.test.ts`:
  - Build from a doc with commands and check the window ids.
  - A shared handler with `e.source.tag`.
  - Live state: setting `enabled = false` from Wren disables the toolbar button.
  - A popup row runs its command.
  - A code-made `Menu` plus `popupMenu` still works.
  - A tray-Store form with no commands has `edit.undo` enabled after a store change, plus `form.history`, and so has a slot (Review Focus 3).
  - A document form's titlebar shows only `doc.*` (Review Focus 4).
  - A focused TextBox keeps mod+a (Review Focus 5).
- [ ] **Step 2:** Run `bun test sdk/wren/runtime`. Expected: FAIL.
- [ ] **Step 3:** Implement, deleting the titlebar paths listed above.
- [ ] **Step 4:** Run `bun test sdk/wren/runtime apps/scribe` (droplets) and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wren): run forms get commands and a toolbar slot`.

### Task 5: The Commands panel (replaces the Menu Editor)

**Files:**
- Rename: `apps/wrench/menu-editor.ts` → `commands-editor.ts`
- Modify: `apps/wrench/view.ts`:
  - mount :4802, dock panel `menus` :4936 → `commands`
  - default layouts :438/:476
  - Outline `OUTLINE_MENUS` :498 and nodes :1651 → commands and popups
  - Outline menu rows :1740
- Modify: `apps/wrench/index.ts` (the former "Menu Editor" row is now command `wrench.commands-editor`, "Commands")
- Test: `apps/wrench/commands-editor.test.ts` (new); `view.test.ts:557–560`

**Interfaces:**
- **Top: a Tree of commands**, grouped under their `group` as non-renamable header nodes, with submenu children nested. It supports drag to reorder or reparent, F2 to rename text, and Delete.
- **Title List:** an ordered list of command references plus separators, edited by dragging commands in from the tree above. The store op is `setTitleCommands(names)`, one History step, "Title List". The test is `test("dragging a command into the title list adds it")`.
- **Middle: Popup Menus.** A Tree of popups whose children are command references, arranged by drag. Add Popup and Delete Popup are on its toolbar.
- **Bottom: a PropertyGrid** for the selected command: Text, (Name), Icon (a `path`-style "…" opening the glyph picker), Group, Shortcut, Toggle, Checked, Enabled, Handler, Tag.
- **Panel toolbar:** Add Command, Add Submenu Command, Delete, Move Up, Move Down, Outdent, Indent, View Code. It is built with `Command.toolButton()` from panel-local commands that are not registered on the window, so they don't appear in the window's palette. *My call.*
- The dock panel id is `commands` and its title is "Commands".

- [ ] **Step 1: Write the failing widget tests:**
  - Adding a command shows it under its group.
  - Dragging a command onto a popup adds a reference.
  - Editing Shortcut normalizes it with `parseShortcut`.
  - View Code calls `ensureCommandHandler`.
- [ ] **Step 2:** Run `bun test apps/wrench/commands-editor.test.ts apps/wrench/view.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same tests and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wrench): the Commands panel replaces the Menu Editor`.

### Task 6: Designer preview (slot instead of chevron)

**Files:**
- `sdk/gui/internal/widgets/window-frame-preview.ts`:
  - drop `titleMenu` at :57–59, :127, :242–278
  - add `toolbar?: { entries: readonly { label: string; icon: string | null; kind: "command" | "separator" | "space" | "flexible-space" }[]; labels: ToolbarLabels }`, drawn with the shared slot builder in inert mode. With no entries the preview draws no strip, the same rule a real window follows
  - add `onToolbarPress(fn)`
- `apps/wrench/view.ts:2145–2183` (`bindLook` passes `doc.toolbar` resolved against `doc.commands`; `onTitlePress` and `designMenuRows` :512 are removed)
- `sdk/gui/internal/widgets/toolbar-customizer.ts` (Plan 1): a constructor overload over a model rather than a live window: `new ToolbarCustomizer({ items, entries, labels, defaults, onChange })`
- Tests: `sdk/gui/internal/widgets/window-frame-preview.test.ts` (create if absent); `sdk/gui/internal/window-frame/title-chevron.test.ts:32` (drop the `titleMenu` case)

**Interfaces:** A press on the preview slot opens the Customize sheet over the form's commands and `doc.toolbar`. Its edits call `store.setToolbar`, which is one History step. Reset clears to `[]`.

- [ ] **Step 1: Write the failing tests:**
  - A look with toolbar entries renders the inert slot.
  - A look with commands and no entries renders no strip; the preview's title press (or a "Toolbar…" designer command) opens the Customize sheet over the form's default.
  - No look has a titlebar chevron unless it is a `document` look.
  - The model-backed customizer reports `onChange` with the entries.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests, `bun run typecheck` and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(wrench): designer shows and edits the form's toolbar slot`.

### Task 7: Convert Tasks, Porthole, fixtures and docs

**Files:**
- `apps/tasks/tasks.wap`:
  - The placed `c_toolbar` (:80) is removed.
  - Commands: `add` (plus, handler `addClick`), `remove` (minus), `clear` "Clear Done".
  - `toolbar: { entries: [add, remove, clear] }`.
  - The `filterTabs` Segmented moves into `c_body` above the list.
  - Rename the handlers to `addRun`/`removeRun`/`clearRun` with `CommandRunEvent`.
- `apps/porthole/porthole.wap`:
  - `c_toolbar` (:43) is removed.
  - Commands: `connect` (plus, "Connect to desktop"), `control` (cursor-minimal, disabled), `key` (text-box, disabled), `display` (expand, disabled), `disconnect` (logout, disabled).
  - `toolbar: { entries: [connect, separator, control, key, separator, display, flexible-space, disconnect] }`.
  - Code that set `.enabled` on the buttons sets it on the commands instead.
- `test-fixtures/wrench/legacy-samples/address-book.wrench:163`, `:304`, `:313`, `flashcards.wrench:141`, `tasks-form.wrench:150`, `:324–330`, `tasks-code.wrench:136–142`, `:158`, `:189`:
  - Menus become commands.
  - The address-book `edit` menu (`visible: false`, used as a popup) becomes `popups: [{ name: editPopup, items: [editUpper, editLower] }]`.
  - Code-made Recent items stay `Menu.new` rows inside an `openRecent` submenu command's menu.
  - `win.menu = model.menu` becomes `addCommand` calls.
- `apps/wrench/help.md`:
  - :1133–1208 "## Menus" → "## Commands and the toolbar": the Commands panel, groups, shortcuts, toggles, the slot, popups, "Commands in code" with `Command.new(...)`, `window.addCommand` and `onRun`.
  - Delete the stale "Resizable Notes" reference at :1206.
  - Update :353–387 (Wrench's own title menu and toolbars), :253–259, :272–273, :1335 and :1827.
- `docs/wren/desktop/share.md:13` (Share… is a command)
- Tests: `apps/wrench/samples.test.ts`, `make-usercontrol.test.ts`, `telnet.test.ts`, `references.test.ts`, `language-provider.test.ts`, `semantic.test.ts`, `sdk/wren/runtime/print-model.test.ts`, `prelude-boot.test.ts`, `scripts/e2e/wrench-samples-smoke.mjs`

- [ ] **Step 1:** Convert the files. Run `bun test apps/wrench sdk/wren/runtime apps/help` (`apps/help` runs the Wren examples in `help.md`). Expected: PASS.
- [ ] **Step 2:** Run Tasks and Porthole in agent-browser:
  - The slot shows the converted buttons, and the title palette lists the commands.
  - Tasks' add, remove and clear work.
  - Porthole's commands enable on connect.
  - Capture before/after against `origin/main`.
- [ ] **Step 3: Commit** `feat(tasks,porthole): toolbars are command slots; fixtures and help speak commands`.

### Task 8: Remove the titlebar hooks and gate them

**Files** (from the Plan 2 inventory):
- `sdk/system/documents.ts`:
  - :268–272 (append `extraMenuItems`)
  - :356–357 (HMR proxy)
  - :419–423 (`installAuxiliaryTitleMenu`, deleted)
  - keep `titleMenu(win)` (the document menu getter), renamed `documentTitleMenu(win)` for clarity, and update `scripts/native/text-*.test.ts`
- `sdk/system/documents/model.ts:45` (drop `extraMenuItems`)
- `sdk/system/windows/toolkit-app.ts:304–305`, `internal/toolkit-app.ts:23`, `internal/window-mount-contract.ts:41`, `internal/semantic-window-mounts.ts:239`, `:379` (drop the `titleMenu` option)
- `sdk/system/windows/internal/browser-window-mounts.ts:103–104`, `:194–201` (drop `setTitleMenu` and `withTitleMenu`)
- `shell/desktop-runtime.ts:17`, `:246`, `:256–257`, `:263` (drop the presenter's `titleMenu` and the `menu` field)
- `sdk/gui/internal/window-presenter.ts:41` (drop `titleMenu?`)
- `sdk/gui/internal/widgets/window.ts:551–580` (delete `Window.menu`/`getMenu`; `popupMenu` stays)
- `sdk/gui/internal/window-frame/application-window.ts:214`, `:220` (chevron only for `options.document`)
- `sdk/platform/renderer/window-frame-contract.ts:158` (drop `titleMenu`)
- Create: `scripts/check-titlebar-menus.mjs`, wired into `bun run typecheck` (`package.json`). Over `apps/`, `sdk/` and `shell/`, it fails on:
  - the identifiers `extraMenuItems` and `installAuxiliaryTitleMenu`;
  - an object key `titleMenu:`;
  - `.menu(` on an expression typed or named `window`/`win`;
  - a `new Button("File"|"Edit"|"View"|"Help"|"Movie"|"Emulation")` that has `.menu(`.

  Each failure names the file and line and points to `.claude/rules/gui-apps.md` § Commands. There is no ledger; it must pass with zero hits.
- Regenerate: `bun run build:wren-bindings`. `Window.menu` leaves `docs/wren/SIGNATURES.md`; review that diff.
- `CLAUDE.md:127` and `.claude/rules/gui-apps.md:193–195`, `:283`, `:1623`: remove every mention of these hooks.

- [ ] **Step 1:** Write the failing gate test `scripts/check-titlebar-menus.test.ts`:
  - A fixture string containing each banned pattern is reported with its line.
  - A clean fixture passes.
  - `documentTitleMenu` and `Button(...).menu(` with a non-menubar label are allowed.
- [ ] **Step 2:** Run `bun test scripts/check-titlebar-menus.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the gate, then delete the hooks above until `bun run typecheck` (which now runs the gate) exits 0.
- [ ] **Step 4:** Run `bun test sdk/system sdk/gui/internal/widgets sdk/gui/internal/window-frame sdk/wren apps/wrench apps/text scripts/check-titlebar-menus.test.ts`, then `bun run lint && bun run format:check && bun run typecheck`. Expected: all exit 0.
- [ ] **Step 5: Commit** `refactor: titlebar menus are for documents only, enforced`.

### Task 9: Verification, blog, PR

- [ ] **Step 1:** Agent-browser, on the DOM renderer and `?renderer=skia`:
  - In Wrench, add a command in the Commands panel, set its icon and shortcut, drag it into the designer's slot via Customize, and run the form. The command appears in the run window's slot and in its title palette, and its shortcut works.
  - A designed popup opens from MouseUp.
  - A document-form sample shows only `doc.*` rows in its titlebar.
  - Tasks and Porthole work.
  - No non-document window anywhere shows a titlebar chevron. Check Surf, Burst's guest window, and a run form with a tray Store.

  Capture before/after screenshots.
- [ ] **Step 2:** Write the blog post (session-blog-post skill).
- [ ] **Step 3:** Commit, push, and `gh pr create --attach`. After it merges, close the project's tracking issue with links to the four plans' PRs.
