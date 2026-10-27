# Commands — Group 2 Apps, Flash, WASM-4 and Context Menus (Plan 3 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move every remaining app that has a top-level toolbar onto commands
and the window toolbar slot. Replace Flash's menubar and WASM-4's overlay
buttons with real toolbars. Build the right-click rows that duplicate a
command from that command.

**Architecture:** This is the same conversion as Plan 2. Each app gets
`<app>.<name>` commands that wrap its existing handlers, and
`window.toolbar(defaults, { id, labels? })` reproduces its old top toolbar.
Non-button widgets become `ToolbarItem`s. Hand-written key handling gives up
every chord a command now owns. For context menus, a row that duplicates a
command becomes `command.menuItem()`; a row that only makes sense on the
clicked object stays as it is.

**Tech Stack:** TypeScript (strict, no-DOM), `bun test`, agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-commands-and-title-palette-design.md`

**Depends on:** Plan 1 (merged) and Plan 2's Task 1 (`bindToolbarVisible`,
dock panels as `view.panel.*`, `registerFindCommands`).

## Global Constraints

- **Curated title lists.** These apps had no titlebar rows. Each app's list
  holds its few commands that don't fit a toolbar:
  - Retro: `retro.about`
  - Flash: `flash.open, flash.open-recent, flash.catalog, separator, flash.about`
  - WASM-4: `wasm4.open, wasm4.screenshot, separator, wasm4.import-disk, wasm4.export-disk, wasm4.clear-disk`
  - Machines manager: `machines.images`
  - Beacon: `beacon.share-feed`

  Every other app sets an empty list, so its palette opens on the Toolbar
  and Window sections plus All Commands ▸. Each app's test asserts its list.

Every constraint from Plans 1 and 2 applies: id/group conventions, a fresh
profile matching the old look, no system commands in default arrangements,
and one handler per chord. In addition:

- `labels: "icons-and-text"` is used only where the old toolbar used
  `look("iconLabel")`: Archiver and the Machines manager.
- No app has a menubar after this plan. A labeled row of tool buttons
  carrying menus (File / Movie / Help) is replaced by commands.
- "About" commands go in group `"Help"`. They are never in a default
  arrangement.
- Internals is out of scope (the spec says to ignore it).
- PR slicing:
  - Tasks 1–6 (Archiver, Atlas, Beacon, Calendar, Cam, Cards)
  - Tasks 7–12 (Executor, Filer, Glyphs, Help, Machines, Mail)
  - Tasks 13–18 (Omnia, Retro, Spin, Usage, Wine, Flash)
  - Tasks 19–20 (WASM-4, context menus)

  Each PR closes with Task 21.

## Review Focus

1. **Emulator and guest windows** (Retro, WASM-4, the Machines VM window,
   Wine): game keys still reach the guest while it is focused, and a command
   chord fires only when the guest didn't consume the key. Test: Tasks 11, 14
   and 19.
2. **Filer's PathBar, shared with the file picker:** making it a Filer
   toolbar item leaves the picker unchanged. Test: Task 8.
3. **Mail's actions, enabled by hand today:** with no message selected,
   Reply, Forward, Delete and View Signature are disabled in the slot and in
   the title palette. Test: Task 12.
4. **A Flash movie opened from Recent:** recents survive as an Open Recent ▸
   submenu command, and Clear Recent empties it. Test: Task 18.
5. **A context-menu row built from a command:** a command disabled at the
   moment of right-click shows disabled, and choosing a row runs the command
   once. Test: Task 20.

---

Each app task below follows the same five-step cycle, so only the decisions
are listed for each:

1. Write `apps/<app>/commands.test.ts`. It asserts:
   - the listed ids exist;
   - `toolbarEntries()` equals the default;
   - each converted chord runs once;
   - the task's own cases.
2. Run `bun test apps/<app>`. Expected: FAIL.
3. Implement. Delete the hand-built top toolbar and any key branches the
   commands replace.
4. Run `bun test apps/<app>` and `bun run typecheck`. Expected: PASS.
5. Commit `feat(<app>): commands and the toolbar slot`.

### Task 1: Archiver
`apps/archiver/view.ts:41`, `:84`

- **Commands:**
  - `archiver.open` "Open…" (folder)
  - `archiver.extract` "Extract" (download, enabled from `canExtract`)
  - `archiver.view` "View" (eye, `canView`)
  - `archiver.up` "Up" (arrow-up, `canGoUp`)
- **Default** (`labels: "icons-and-text"`): `open, extract, view, separator, up`.
- **Test:** update `view.test.ts:32` to run `archiver.view` instead of pressing the "View" label.

### Task 2: Atlas
`apps/atlas/view.ts:38`, `:59`, `:113`; `map-canvas.ts:539`

- **Commands:**
  - `atlas.mode-pan`, `atlas.mode-pin`, `atlas.mode-route` (toggles; icons globe, flag, target)
  - `atlas.zoom-in` (`+`) and `atlas.zoom-out` (`-`)
  - `atlas.clear` "Clear Pins & Route" (trash)
  - `atlas.layers` "Map Layers" (database): a submenu command whose `liveMenu` rebuilds the Roads radios and Overlays checks; checked from `editionActive`
- **Item:** `atlas.search` (the city search with its suggestion popup).
- **Default:** `mode-pan, mode-pin, mode-route, zoom-in, zoom-out, clear, atlas.layers, flexible-space, atlas.search`.

### Task 3: Beacon
`apps/beacon/view.ts:518–563`

- **Commands:** the labeled actions:
  - `beacon.refresh` "Refresh" (reload)
  - `beacon.compose` "New Post" (edit)
  - `beacon.follow` "Follow…" (plus)
  - `beacon.mark-all-read` "Mark All Read" (check)
  - `beacon.share-feed` "Copy Feed Link" (link, group Share)
- **Item:** `beacon.search` (the search Icon and Input).
- **Default:** `refresh, compose, follow, beacon.search, mark-all-read, share-feed`. Remove the `ALLOWED` entry for "Copy a link to your feed" from `toolbar-rule.test.ts`, since the rule now reads defaults.

### Task 4: Calendar
`apps/calendar/view.ts:58`, `:81`; `index.ts:96`

- **Commands:**
  - `calendar.today` "Jump to Today" (calendar-2, `t`)
  - `calendar.new-event` "New Event…" (plus, `mod+n`)
  - `calendar.view-month`, `-week`, `-day`, `-agenda` (toggles; chords `1`–`4`)
- **Items:** `calendar.view` (the Segmented) and `calendar.title` (the period text).
- **Default:** `calendar.view, flexible-space, calendar.title, flexible-space, calendar.today, calendar.new-event`.
- The event editor window has no toolbar and stays unchanged.

### Task 5: Cam
`apps/cam/view.ts:86`; `index.ts:33`

- **Commands:**
  - `cam.filter` "Filter": a submenu command; radio rows PHOTO…CRT and a "No Background" check, built from the existing `openFilterMenu` rows; the button label follows the current filter
  - `cam.snapshot` "Snapshot" (camera, `space`)
- **Item:** `cam.detail` (the DETAIL label and Slider).
- **Default:** `cam.filter, cam.snapshot, flexible-space, cam.detail`.

### Task 6: Cards
`apps/cards/view.ts:103–145`

- **Commands:**
  - `cards.previous` (chevron-left, `pageup` and `[`)
  - `cards.next` (chevron-right, `pagedown` and `]`)
  - `cards.add` "Add Card"
  - `cards.delete` "Delete Card"
- **Item:** `cards.jump` (the jump-to-letter Input).
- **Default:** `previous, next, cards.jump, flexible-space, add, delete`. Plain-key chords don't fire while `cards.jump` has focus.

### Task 7: Executor hub
`apps/executor/hub-view.ts:253`, `:279`, `:373`

- **Command:** `executor.open-selected`. Its label is `"Open <name>"` or `"Get <name>"` (dynamic), its icon is folder or download, and it is enabled when the Applications tab has a selection.
- **Default:** `executor.open-selected`.
- The in-tab toolbar keeps its SearchField and view Segmented but loses its Open/Get button, which is now in the slot. *My call:* the search and the view switch belong to that tab, so they stay inside it.

### Task 8: Filer
`apps/filer/view.ts:154–191`; `filer-window.ts:241`, `:557`

- **Commands:**
  - `filer.back` (alt+arrowleft), `filer.forward` (alt+arrowright), `filer.up` (alt+arrowup): they call the same navigation the PathBar buttons call
  - `filer.find` "Find…" (search, `mod+f`; toggle checked from `findVisible`)
  - `filer.new-tab` (`mod+t`) and `filer.close-tab` (`mod+w`)
  - `filer.next-tab` (`ctrl+tab`) and `filer.previous-tab` (`ctrl+shift+tab`)
  - `filer.view-list`, `filer.view-icons`, `filer.view-columns` (toggles)
  - Enter, Space (Quick Look) and the arrow keys stay as keys
- **Items:**
  - `filer.path`: the PathBar host, filled per tab as today. It keeps its own back/forward/up buttons.
  - `filer.view`: the view-mode Segmented.
- **Default:** `filer.path, filer.view, filer.find`.
- The find bar remains a second toolbar in the content.
- **Test:** the file picker's PathBar (`shell/file-manager/file-browse-view.ts:155`) renders unchanged; run `bun test shell/file-manager` (Review Focus 2). Update `apps/filer/view.test.ts` so it runs `filer.find`.

### Task 9: Glyphs
`apps/glyphs/view.ts:129`, `:317`

- **Commands:** `glyphs.focus-search` "Search" (search, `/` and `mod+f`).
- **Item:** `glyphs.search`.
- **Default:** `glyphs.search`.
- The select-arrow actions stay unlabeled key bindings.

### Task 10: Help
`apps/help/view.ts:280–316`

- **Commands:**
  - `help.back` (alt+arrowleft), `help.forward` (alt+arrowright), `help.home` (alt+home): they replace the NavGroup
  - `help.language-typescript` and `help.language-wren` (toggles)
- **Items:** `help.locator` (the locator text) and `help.language` (the Segmented).
- **Default:** `help.back, help.forward, help.home, help.locator, flexible-space, help.language`.

### Task 11: Machines (manager and VM window)
`apps/machines/view.ts:101`, `:153`; `vm-view.ts:116`, `:205`, `:329`

- **Manager slot** (id `"main"`, `labels: "icons-and-text"`):
  - **Commands:** `machines.new` "New" (plus), `machines.settings` "Settings" (toolcase; enabled when a powered-off VM is selected), `machines.start` (play), `machines.power-off` (power), `machines.remove` (trash), `machines.images` "Images" (hdd).
  - **Default:** those six, in that order.
  - `machines.settings` is a domain command, so add it to `toolbar-rule.test.ts`'s allowlist with the reason "per-machine hardware settings".
  - **Test:** update `view.test.ts:51` to read the manager toolbar's entries and labels.
- **VM window slot** (id `"vm"`, icons):
  - **Commands:** `machines.vm-pause` (pause), `machines.vm-reset` (reload), `machines.vm-power-off` (power), `machines.vm-debug-console` (terminal; a toggle checked from `monitorOpen`, enabled from `hasMonitor` instead of hidden).
  - **Default:** `vm-pause, vm-reset, vm-power-off, flexible-space, vm-debug-console`.
  - **Test:** a key consumed by the focused guest canvas does not run a command (Review Focus 1).
- The gallery, settings, download and images sheets are unchanged; their search bars are sheet content.

### Task 12: Mail
`apps/mail/view.ts:106–108`, `:297`, `:313`, `:317`

- **Commands:**
  - `mail.compose` "New Message" (pen-square, `mod+n`)
  - `mail.reply` (icon `undo`, `mod+r`)
  - `mail.forward` (forward)
  - `mail.delete` (delete, `Delete`)
  - `mail.view-signature` "View Signature" (lock)
- The last four bind `enabled` to a new `hasSelection` signal, which replaces `setActionsEnabled` (Review Focus 3).
- **Default:** all five, in that order.

### Task 13: Omnia
`apps/omnia/view.ts:100`, `:138`, `:486–:493`

- **Commands:** `omnia.back` (alt+arrowleft), `omnia.forward` (alt+arrowright), `omnia.home` (alt+home).
- **Item:** `omnia.search`.
- **Default:** `back, forward, home, omnia.search`.
- The `cx.window.onKey` handler keeps only Escape. The comment at :486 that says `bindKeys` can't be used goes away, since commands now own the chords.

### Task 14: Retro
`apps/retro/view.ts:49`; `retro-window.ts:308–368`

- **Commands:**
  - `retro.games` "Games" (gamepad)
  - `retro.open` "Open ROM…" (folder, `mod+o`)
  - `retro.pause` "Pause" (pause, or play while paused; label Resume while paused; a toggle)
  - `retro.reset` (reload), `retro.save-state` (download), `retro.load-state` (upload)
  - `retro.mute` (a toggle; volume-2 or volume-x)
  - `retro.about` "About Retro" (group Help)
  - Enabled states come from `updateButtons` (:308), moved into signals.
- **Default:** `games, open, separator, pause, reset, save-state, load-state, mute`. The About button leaves the toolbar; the rule's intent already excluded it.
- Fix the stale menubar comment at `index.ts:3`.

### Task 15: Spin
`apps/spin/view.ts:462`

- **Commands:**
  - `spin.new-page` (plus) and `spin.new-folder` (folder)
  - `spin.publish` "Publish" (upload; enabled when not publishing)
  - `spin.open-in-surf` "Open in Surf" (external-link)
- **Default:** `new-page, new-folder, flexible-space, publish, open-in-surf`.
- Fix the stale text "toolbar above" at :341.

### Task 16: Usage
`apps/usage/view.ts:105`, `:149`

- **Command:** `usage.rescan` (reload, `mod+r` and `f5`; enabled when not scanning).
- **Items:** `usage.root` (the Select) and `usage.total` (the text).
- **Default:** `usage.root, usage.rescan, flexible-space, usage.total`.

### Task 17: Wine catalog
`apps/wine/catalog-view.ts:136`, `:169`

- **Commands:**
  - `wine.open` "Open Windows Program…" (folder, `mod+o`)
  - `wine.run` (play; dynamic label `Run <name>`; enabled when a row is selected)
  - `wine.remove` (trash; dynamic label; enabled when the selected program is installed)
  - `wine.category`: a submenu command built from the existing `liveMenu`; checked when `group !== ""`
- **Items:** `wine.search` and `wine.view` (the Segmented).
- **Default:** `open, run, remove, flexible-space, wine.category, wine.search, wine.view`.
- Guest program windows have no slot, because they declare no commands.

### Task 18: Flash (the menubar is removed)
`apps/flash/view.ts:56`, `:140`, `:178`, `:180`; `flash-window.ts:130–173`; `index.ts:17`, `:27`, `:35`

- **Commands:**
  - `flash.open` "Open Movie…" (folder, `mod+o`)
  - `flash.open-recent` "Open Recent" (a submenu command rebuilt as it opens: one row per recent file, a separator, and "Clear Recent Movies"; disabled when there are no recents)
  - `flash.catalog` "Back to Catalog" (arrow-left; enabled while a movie is loaded)
  - `flash.rewind` (rewind), `flash.play` (play), `flash.pause` (pause): enabled when `state.started`
  - `flash.about` "About Flash" (group Help)
- **Default:** `open, open-recent, catalog, separator, rewind, play, pause`.
- Delete the menubar Toolbar and the three `Menu`s, and remove the catalog toolbar's "Open from Files…" button, which duplicates `flash.open`. The catalog SearchField stays in the catalog content. The in-stage "Catalog" hover and overlay buttons stay; they are on-stage affordances, not toolbar buttons.
- **Test:** `test("open-recent lists recents and Clear Recent empties it")` (Review Focus 4).

### Task 19: WASM-4 (the overlay buttons become a toolbar)
`apps/wasm4/view.ts:135`, `:175`, `:177`, `:254`, `:286`; `player.ts:85`; `wasm4-window.ts:37`; `index.ts:23`

- **Commands:**
  - `wasm4.open` "Open Cartridge…" (folder, `mod+o`)
  - `wasm4.launcher` "Back to Launcher" (arrow-left; enabled while playing)
  - `wasm4.save-state` (download, `2`), `wasm4.load-state` (upload, `4`), `wasm4.restart` (reload, `r`): enabled while playing
  - `wasm4.screenshot` "Save Screenshot…"
  - `wasm4.import-disk` "Import Disk…", `wasm4.export-disk` "Export Disk…", `wasm4.clear-disk` "Clear Disk…" (group Disk)
- **Default:** `open, launcher, separator, save-state, load-state, restart`.
- Delete the hover overlay's Save/Load/Restart/Files… buttons and the canvas-scoped `onKeyStroke` at `player.ts:85`. The command chords replace them; a game that consumes those keys still wins (Review Focus 1). Remove the catalog toolbar's "Open from Files…" button.
- The window keeps `contentWidth`/`contentHeight` exact. The slot is frame chrome, so the 1:1 body is unaffected; assert this in the test.

### Task 20: Context menus built from commands

**Files** (rows from the Plan 3 inventory):
- `apps/page/driver.ts:661`: Undo, Redo, Cut, Copy, Paste and Select All become `edit.*` rows; Bold and Italic become `page.*` rows; Link… becomes `page.link`.
- `apps/sheet/sheet-window.ts:369`: Undo and Redo become `edit.*`; the structure rows become `sheet.*`. "Clear contents" stays.
- `apps/slide/slide-window.ts:779`: Undo and Redo become `edit.*`; the card rows become `slide.*`.
- `apps/groove/view.ts:242`: every row becomes `edit.*`, and "Delete notes" becomes `groove.delete`.
- `apps/spin/view.ts:806`: New Page, New Folder and Open in Surf become `spin.*`. Rename, Duplicate and Delete stay as object rows.
- `apps/beacon/view.ts:573`: "Mark feed read" stays, because it acts on the clicked feed, not the selection.
- `apps/surf/view.ts:340`, `:395`: the bookmark rows stay as object rows.
- Wrench: verify that Plan 1 Task 10 already builds `designerMenuItems`, `explorerMenuItems` and the tray chip rows from commands, and convert any it missed.
- `.claude/rules/gui-apps.md`: add a rule that a context-menu row which runs a command is `command.menuItem()`.

**Interfaces:** consumes `command.menuItem()` (Plan 1, Task 1).

- [ ] **Step 1:** Write the failing tests. For each of Page, Sheet, Slide, Groove and Spin, build the context menu headless and assert:
  - the rows that run commands are those commands' rows, so their enabled state follows the command (Review Focus 5);
  - choosing a row runs its command once.
- [ ] **Step 2:** Run `bun test apps/page apps/sheet apps/slide apps/groove apps/spin`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same tests and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(apps): context-menu rows that run commands are built from them`.

### Task 21: Verification, blog, PR (once per slice)

- [ ] **Step 1:** Capture before/after with agent-browser against an `origin/main` reference worktree for every app in the slice. Check that the slot reproduces the old toolbar, that the title palette lists the app's commands, and that Customize adds and removes items. For the emulators (Retro, WASM-4, the Machines VM window), confirm game keys still reach the guest. Flash should show no menubar, and WASM-4 should show the new toolbar with play-time buttons enabled while a cartridge runs.
- [ ] **Step 2:** Run `bun run lint && bun run format:check && bun run typecheck` and `bun test apps/<slice> apps/toolbar-rule.test.ts`. Expected: all exit 0.
- [ ] **Step 3:** Write the blog post (session-blog-post skill).
- [ ] **Step 4:** Commit, push, and `gh pr create --attach` the screenshots.
