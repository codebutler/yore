# Commands — Group 1 Apps Implementation Plan (Plan 2 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move the document apps' titlebar rows and toolbars onto commands and
the window toolbar slot. Afterwards no app in this group passes
`extraMenuItems`, `titleMenu: true` or `installAuxiliaryTitleMenu`.

**Architecture:** Each app declares its actions as `Command`s with ids of the
form `<app>.<name>`. Its existing handlers become those commands' `onRun`, and
it calls `window.toolbar(defaults, { id: "main" })` instead of building a top
`Toolbar`. Secondary toolbars stay in the content and build their buttons with
`command.toolButton()`. Key handlers written by hand give up every chord a
command now owns. Two shared additions come first (Task 1), because several
apps need them.

**Tech Stack:** TypeScript (strict, no-DOM in `apps/`), `bun test`,
agent-browser.

**Spec:** `docs/superpowers/specs/2026-10-25-commands-and-title-palette-design.md`
**Depends on:** Plan 1 (`2026-10-25-commands-foundation.md`), merged. It
supplies `Command`, `Window.addCommand`/`toolbar`/`addToolbarItem`,
`ToolbarItem`, `command.toolButton()`/`menuItem()`, the `edit.*` commands with
`editOperations`/`onEditCommand`, the `doc.*` commands, and `openCommandPalette`.

## Global Constraints

- **Curated title lists.** Each app calls `window.titleCommands([...])`
  (Plan 1, Task 2) with its former titlebar rows, in their old order:

  | App | Title list |
  |---|---|
  | Page | `page.print, separator, page.share` |
  | Sheet | `sheet.share` |
  | Slide | `slide.print, slide.card (submenu: new, duplicate, delete), separator, slide.share` |
  | Brush | `brush.share` |
  | Burst | `burst.share`. Its View ▸ rows are the `view.panel.*` commands, reached through search and All Commands. |
  | Scribe | `scribe.save-as-droplet`. Code ▸ and Find are reached through search and All Commands. |
  | Groove | `groove.library` |
  | Surf | `surf.new-tab, surf.new-window, surf.close-tab, separator, surf.next-tab, surf.previous-tab, separator, surf.console` |
  | Viewer | `viewer.open` |

  Wrench's list is set in Plan 1, Task 12. Any other command is reached
  through search or All Commands ▸. Each app's test asserts its list.

Every Plan 1 global constraint applies. In addition:

- Command ids are `<app>.<kebab-name>`. Groups are display words ("Format",
  "Insert", "Card", "Run", "Debug", "View", "Share", "File"). The YoreLink
  command in every app is `<app>.share`: group `"Share"`, icon `handshake`,
  label `"YoreLink…"` (or `"Stop YoreLink"` while sharing).
- **A fresh profile must look the same as before**, apart from the title arrow and the
  slot itself. Each app's default arrangement reproduces its old top toolbar
  in order. Only apps that had none (Brush, Burst, Viewer's 3D view) gain new
  UI.
- Default arrangements contain no `edit.*`, `doc.*`, `*.print`, `*.options`,
  `*.preferences` (except Wrench's project-scoped one, which is allowlisted)
  or Help-group commands. Plan 1's `apps/toolbar-rule.test.ts` checks this.
- Undo/Redo chords that an app handles by hand move to the system path. A
  document window's history is already the window-level fallback (Plan 1,
  Task 8). Any other surface declares
  `editOperations(["undo","redo",…])` and `onEditCommand`.
- Peer/guest windows build the same view, so they get the same commands and
  slot automatically, minus `doc.*`. None of them keeps a titlebar menu.
- PR slicing: one PR for Tasks 1–6 (Page, Sheet, Slide, Brush, Burst), one
  for Tasks 7–10 (Scribe, Groove, Surf, Viewer), and one for Task 11
  (Wrench). Each PR ends with Task 12's verification, blog and PR steps for
  its apps.

## Review Focus

1. **Typing in a field while a plain-key tool chord exists** (Brush and Burst
   tool letters, Groove's Space): the letter is typed and the tool doesn't
   switch. Test: Tasks 5, 6 and 8.
2. **The peer window of a sharing app:** it has the slot and the commands, no
   `doc.*`, and `<app>.share` reads "Stop YoreLink"/leave. Test: Task 2.
3. **Slide in Play mode:** the slot hides and comes back on Stop. Test: Task 4.
4. **Two handlers for one key:** each converted chord runs its command
   exactly once. That covers Page ⌘F (editor plus window) and Groove ⌘C
   (canvas plus `edit.copy`). Test: Tasks 2 and 8.
5. **Enabled state that used to be set by hand** (Sheet's `setEnabled`, Wrench
   debug buttons once hidden): the buttons grey out instead of vanishing, and
   the palette shows the same state. Test: Tasks 3 and 11.

---

### Task 1: Shared additions (toolbar visibility, dock panels as commands, find commands)

**Files:**
- Modify: `sdk/gui/internal/widgets/window.ts` (`bindToolbarVisible`)
- Modify: `sdk/gui/internal/widgets/dock-layout.ts` (register panel commands on the layout's window when mounted)
- Modify: `sdk/gui/code-editor-commands.ts` (`findMenuItems` :36 → commands)
- Test: `sdk/gui/internal/widgets/window-toolbar.test.ts`, `sdk/gui/internal/widgets/dock-layout.test.ts`, `sdk/gui/code-editor-commands.test.ts` (create if absent)

**Interfaces:**
- Produces:
  - `Window.bindToolbarVisible(visible: ReadSignal<boolean>): this` hides and shows the slot. Commands keep their chords.
  - `DockLayout` registers on its window one toggle command per closable panel:
    - id `view.panel.<panelId>`, group `"View"`, label = the panel title, icon = the panel icon, checked = `isPanelVisible(id)`, run = `toggle(id)`;
    - `view.reset-layout` ("Reset Layout").
    - `viewMenuItems()` now returns those commands' `menuItem()`s, and `panelsButton()` keeps working.
  - `registerFindCommands(window: Window, editor: CodeEditor): void` adds `find.find` (mod+f, "Find…"), `find.next` (F3, "Find Next") and `find.previous` (shift+F3, "Find Previous"), in group `"Edit"`, acting on that editor. `findMenuItems` returns their `menuItem()`s.

- [ ] **Step 1: Write the failing tests:**
  - `test("bindToolbarVisible hides the slot")`.
  - `test("a dock panel is a View command that toggles it")`: `command("view.panel.history")` exists, `isChecked()` follows `show`/`close`, and `run()` toggles it.
  - `test("find commands act on their editor")`: running `find.next` calls the editor's `findNext()`.
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement. A second DockLayout on the same window skips panel ids that are already registered.
- [ ] **Step 4:** Run the tests and `bun run build:wren-bindings`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(gui): dock panels and find as commands; toolbar visibility`.

### Task 2: Page

**Files:** `apps/page/view.ts` (:146–:244), `apps/page/index.ts` (:156 `extraMenuItems`, :177 `pageViewOpts`), `apps/page/driver.ts` (:551 `onKeys`). Test: `apps/page/commands.test.ts` (new).

**Interfaces:** Consumes Plan 1 and Task 1. Produces the commands below.

| id | label | icon | group | chord | kind / state |
|---|---|---|---|---|---|
| page.bold / page.italic / page.underline / page.strike | Bold / Italic / Underline / Strikethrough | bold-solid / italics-solid / underline-solid / strike-solid | Format | mod+b / mod+i / mod+u / — | toggle, checked from `activeCmds` |
| page.subscript / page.superscript | Subscript / Superscript | chevron-down / chevron-up | Format | — | toggle |
| page.align-left / page.align-center / page.align-right | Align Left / Center / Right | text-align-* | Format | — | toggle |
| page.bullet-list / page.numbered-list / page.outdent / page.indent | Bulleted List / Numbered List / Decrease Indent / Increase Indent | bulletlist / numbered-list / existing icons | Format | — | toggle (the lists) |
| page.link / page.fancy-text / page.clipart | Insert Link… / Insert FancyText… / Insert Clipart… | link / sparkles / image | Insert | — | |
| page.find / page.replace | Find… / Replace… | search / — | Edit | mod+f / mod+h | |
| page.print | Print… | printer | File | mod+p | |
| page.share | YoreLink… | handshake | Share | — | |

Toolbar items: `page.block-style` (Select), `page.font` (Select), `page.font-size` (Select) and `page.color` (ColorPicker).

Default slot `"main"`: `page.block-style, page.font, page.font-size, separator, page.bold, page.italic, page.underline, page.strike, page.subscript, page.superscript, separator, page.color`.

Row 2 stays in the content below the slot, built with `toolButton()`: align ×3 | lists and indent ×4 | link, FancyText, Clipart, flexible spacer, find.

- [ ] **Step 1:** Write the failing tests in `commands.test.ts`:
  - The ids above exist.
  - `toolbarEntries()` equals the default above.
  - `extraMenuItems` is absent from `pageDocumentCfg`.
  - The ⌘P chord runs `page.print` once.
  - In a peer window, `page.share` exists and no `doc.*` command does.
- [ ] **Step 2:** Run `bun test apps/page/commands.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete `toolbar1` and the hand-built buttons in row 2. Remove mod+F/H/P and the undo/redo keys from `driver.ts:551`; Backspace/Delete for embeds stay.
- [ ] **Step 4:** Run the test, the existing Page tests (`bun test apps/page`) and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(page): commands and the toolbar slot replace titlebar rows`.

### Task 3: Sheet

**Files:** `apps/sheet/view.ts` (:104–:217), `apps/sheet/index.ts` (:139), `apps/sheet/sheet-window.ts` (:508/:515 `setEnabled`, :566 `structureShortcut`), `apps/sheet/structure.ts` (:103, :136). Test: update `apps/sheet/view.test.ts`.

Commands:

| id | label | group | notes |
|---|---|---|---|
| sheet.bold / sheet.italic | Bold / Italic | Format | toggle |
| sheet.align-left / sheet.align-center / sheet.align-right | Align Left / Center / Right | Format | toggle |
| sheet.format-number / sheet.format-currency / sheet.format-percent | Number / Currency / Percent | Format | icons hash / dollar / percent; toggle |
| sheet.insert-row / sheet.insert-column / sheet.delete-row / sheet.delete-column | from `STRUCTURE_COMMANDS` | Structure | chords from `structure.ts` (Ctrl+Alt+= …) |
| sheet.fancy-text / sheet.clipart | Insert FancyText… / Insert Clipart… | Insert | |
| sheet.share | YoreLink… | Share | |

- Toolbar item: `sheet.cell-ref` (the A1 readout).
- Every command except share binds `enabled` to a new `editable` signal. That signal replaces the imperative `setEnabled(on)`.
- Default slot: `sheet.cell-ref, separator, bold, italic, separator, align ×3, separator, format ×3, separator, structure ×4, separator, fancy-text, clipart`.

- [ ] **Step 1:** Rewrite `view.test.ts`:
  - Its toolbar-dispatch and insert/delete cases run the commands.
  - A structure chord runs once.
  - With `editable` false, every format command `isEnabled()` is false.
- [ ] **Step 2:** Run `bun test apps/sheet`. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete `buttons[]` and `setEnabled`, and have `structureShortcut` delegate to the commands.
- [ ] **Step 4:** Run `bun test apps/sheet` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(sheet): commands and the toolbar slot`.

### Task 4: Slide

**Files:** `apps/slide/view.ts` (:167–:268), `apps/slide/index.ts` (:169), `apps/slide/slide-window.ts` (:556 key handler, :762 `cardMenuItems`), `apps/slide/slide-adapter.ts` (:393). Test: update `apps/slide/view.test.ts`.

Commands:

| id | label | icon | group | chord | state |
|---|---|---|---|---|---|
| slide.edit-background | Edit Background | section-copy | Card | — | toggle |
| slide.new-card / slide.new-background / slide.duplicate-card / slide.delete-card | New Card / New Background / Duplicate Card / Delete Card | plus / section-plus / — / trash | Card | — / — / mod+d / — | authoring-enabled |
| slide.play / slide.present | Play / Present | play / expand | Show | — | |
| slide.print | Print… | printer | File | mod+p | |
| slide.share | YoreLink… | handshake | Share | — | |

- Default slot: `slide.edit-background, separator, slide.new-card, slide.new-background, slide.delete-card, separator, slide.play, slide.present`.
- `window.bindToolbarVisible(!playActive)` hides the slot in Play mode.
- `cardMenuItems()` returns the Card commands' `menuItem()`s. The context menu is converted in Plan 3.
- Undo/redo leave `slideAuthorKeyCommand`. The author surface declares them through `editOperations`/`onEditCommand` on the history it already uses. Arrow nudges and Delete stay as keys.

- [ ] **Step 1:** Update the tests:
  - Ids and default.
  - `test("play hides the slot and stop restores it")` (Review Focus 3).
  - mod+D runs `slide.duplicate-card` once.
  - The authoring gate disables the Card commands.
- [ ] **Step 2:** Run `bun test apps/slide`. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete `authoringButtons` and the toolbar Box.
- [ ] **Step 4:** Run `bun test apps/slide` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(slide): commands and the toolbar slot`.

### Task 5: Brush (no toolbar strip by default)

**Files:** `apps/brush/view.ts`, `apps/brush/index.ts` (:135), `apps/brush/brush-window.ts` (:742 `onKey`, :837). Test: `apps/brush/commands.test.ts` (new).

Commands:
- `brush.tool-<name>`, one per `TOOLS` entry in `brush-model.ts:32`: pencil P, brush B, eraser E, fill F, picker K, line L, rect R, ellipse O. Group `"Tools"`, toggles checked from the current tool, plain-letter chords. The ToolPalette stays as the picker, and both drive the same tool signal.
- `brush.clear` "Clear Canvas" (trash, chord Delete, group "Image").
- `brush.share`.

Undo/redo leave `historyKeydown` and go through the document fallback.

Default slot: `[]`. A fresh Brush draws no toolbar strip; its commands are in the title palette. Show Toolbar or Customize adds the strip.

- [ ] **Step 1:** Write the failing tests:
  - The ids exist.
  - Pressing `p` with `inText: false` selects the pencil.
  - Pressing `p` with `inText: true` does not (Review Focus 1).
  - Default `[]`.
  - `extraMenuItems` is gone.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete `TOOL_KEYS` handling from `onKey`.
- [ ] **Step 4:** Run `bun test apps/brush` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(brush): commands and a toolbar slot`.

### Task 6: Burst (no strip by default; guest window loses its titlebar menu)

**Files:** `apps/burst/view.ts` (:130 ToolPalette), `apps/burst/index.ts` (:162 `extraMenuItems`; :260–:288 guest `titleMenu: true` + `win.menu`), `apps/burst/burst-window.ts` (:1242 `onKey`). Test: `apps/burst/commands.test.ts` (new).

Commands:
- `burst.tool-<name>` for select V, rect R, ellipse O, line L, pen P, subselect A, text T and slice (no chord). Group "Tools", toggles.
- `burst.place-image` "Place Image…" and `burst.snap` "Snap to Pixel Grid" (toggle).
- `burst.group` (mod+g) and `burst.ungroup` (mod+shift+g).
- `burst.bring-forward` (mod+]), `burst.send-backward` (mod+[), `burst.bring-to-front` (mod+shift+]) and `burst.send-to-back` (mod+shift+[).
- `burst.delete` (Delete).
- `burst.share`.

The canvas declares `select-all`, `undo` and `redo` through `editOperations`. Arrow nudges, pen Enter/Escape and Escape (symbol edit / deselect) stay as keys.

Default slot: `[]`, like Brush: no strip. *My call:* Burst's tools already live in its docked palette, and the arrange commands are a Customize away.

- [ ] **Step 1:** Write the failing tests:
  - Ids and default.
  - The guest window has no `titleMenu` and no `getMenu()`, and its View rows are `view.panel.*` commands.
  - Tool letters don't fire while typing in the text tool's field.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Delete the guest window's `titleMenu: true` and `win.menu(...)`, plus the corresponding branches of `onKey`.
- [ ] **Step 4:** Run `bun test apps/burst` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(burst): commands, a toolbar slot, no guest titlebar menu`.

### Task 7: Scribe

**Files:** `apps/scribe/view.ts` (:199 `toolButton`, :483 editor keys, :502 `codeMenuItems`, :535–:547), `apps/scribe/index.ts` (:136). Test: `apps/scribe/commands.test.ts` (new).

Commands. Each existing action gets a label, so Plan 1's Task 3 makes it a command:

| id | label | icon | group | chord |
|---|---|---|---|---|
| scribe.run | Run | play | Run | mod+r |
| scribe.stop | Stop | stop | Run | — |
| scribe.reset-vm | Reset VM | reload | Run | — |
| scribe.debug-continue / -pause / -step-over / -step-into / -step-out | Continue / Pause / Step Over / Step Into / Step Out | next / pause / redo / arrow-bar-down / arrow-bar-up | Debug | — |
| scribe.clear-output | Clear Output | trash | Run | — |
| scribe.save-as-droplet | Save as Droplet… | — | File | — |

- The Code rows come from `wireCodeLanguage` (`code.*`, Plan 1 Task 10), and the Find rows from `registerFindCommands` (Task 1).
- Enabled states are the old buttons' `bindEnabled`.
- Default slot: `scribe.run, scribe.stop, scribe.reset-vm, separator, debug ×5, separator, scribe.clear-output`.

- [ ] Steps 1–5: the same cycle as Task 2.
  - Tests: ids, default, and that `extraMenuItems` is gone.
  - mod+r runs once.
  - Command test: `bun test apps/scribe`.
  - Commit: `feat(scribe): commands and the toolbar slot`.

### Task 8: Groove

**Files:** `apps/groove/view.ts` (:83 toolbar, :193 controls, :242 context menu, :404 `onKey`), `apps/groove/index.ts` (:97). Test: `apps/groove/commands.test.ts` (new).

Commands:
- `groove.library` "Music Library…".
- `groove.play` "Play / Pause": toggle checked from `t.playing`, chord Space, icon play.
- `groove.stop` "Stop and Rewind" (stop).
- `groove.tool-select` and `groove.tool-draw` (toggles; the inner controls row builds them with `toolButton()`).
- `groove.octave-down` and `groove.octave-up`.
- `groove.delete` (Delete).

The piano-roll canvas declares `undo, redo, cut, copy, paste, select-all` and handles them (they used to be `onKey` branches). Transpose and move arrows stay as keys.

Toolbar items: `groove.tempo` (the tempo field with its "at cursor" note) and `groove.beat` (the BEAT readout).

Default slot: `groove.library, groove.play, groove.stop, groove.tempo, flexible-space, groove.beat`.

- [ ] Steps 1–5: the same cycle.
  - Tests: ids and default.
  - Space toggles playback, but not while the tempo field has focus (Review Focus 1).
  - ⌘C with the canvas focused copies once (Review Focus 4).
  - Commit: `feat(groove): commands and the toolbar slot`.

### Task 9: Surf (titlebar menu removed)

**Files:** `apps/surf/view.ts` (:129, :201, :472–:537, :653–:699), `apps/surf/index.ts` (:12, :48, :58). Test: `apps/surf/commands.test.ts` (new).

Commands:

| id | label | icon | chord |
|---|---|---|---|
| surf.back / surf.forward | Back / Forward | arrow-left / arrow-right | alt+arrowleft / alt+arrowright |
| surf.reload | Reload | reload | mod+r |
| surf.go | Go | enter-key | — |
| surf.new-tab / surf.close-tab / surf.new-window | New Tab / Close Tab / New Window | — | mod+t / mod+w / mod+n |
| surf.next-tab / surf.previous-tab | Next Tab / Previous Tab | — | ctrl+tab / ctrl+shift+tab |
| surf.console | Console | terminal | mod+shift+j |

Groups: Navigate (back, forward, reload, go) and Tabs (the rest except console). `surf.console` is a View toggle.

- Toolbar items: `surf.address` (the URL Input box) and `surf.activity` (the Throbber).
- Default slot: `surf.back, surf.forward, surf.reload, surf.console, surf.address, surf.go, surf.activity`. The NavGroup is replaced by the back and forward command buttons, and the throbber moves into the slot.

- [ ] Steps 1–5: the same cycle.
  - Tests:
    - `toolkitApp` options have no `titleMenu`.
    - `SurfView` has no `titleMenu`.
    - The ids and the default.
    - mod+t runs once.
    - Typing `t` in the address field doesn't open a tab.
  - Commit: `feat(surf): commands and the toolbar slot replace the titlebar menu`.

### Task 10: Viewer (PDF and 3D)

**Files:** `apps/viewer/view.ts` (:128–:217), `apps/viewer/index.ts` (:49–:78), `apps/viewer/engine.ts` (:291 `onKey`), `apps/viewer/obj-view.ts`. Test: `apps/viewer/commands.test.ts` (new).

PDF commands:
- `viewer.sidebar` "Show Panel" (toggle, list-box-sharp).
- `viewer.previous-page` and `viewer.next-page` (chevron-up / chevron-down; `shortcut("arrowleft", "pageup")` and `shortcut("arrowright", "pagedown")`, matching `engine.ts`).
- `viewer.first-page` (home) and `viewer.last-page` (end).
- `viewer.zoom-in` (`+`), `viewer.zoom-out` (`-`) and `viewer.find` (mod+f).
- `viewer.open` "Open PDF…" (group File).

PDF toolbar items: `viewer.page` (the page Input plus "of N") and `viewer.zoom` (Select).

PDF default slot: `viewer.sidebar, separator, viewer.previous-page, viewer.page, viewer.next-page, separator, viewer.zoom-out, viewer.zoom, viewer.zoom-in, flexible-space, viewer.find`.

3D: no commands beyond `doc.*`. Slot id `"model"`, default `[]`, so there's no strip.

- [ ] Steps 1–5: the same cycle.
  - Tests:
    - The PDF ids and default.
    - The 3D window's `toolbarEntries()` is `[]`: no strip.
    - mod+f runs once.
  - Update `scripts/e2e/retained-viewer.mjs`'s toolbar measurement to read the slot.
  - Commit: `feat(viewer): commands and the toolbar slot; the 3D view gains one`.

### Task 11: Wrench main toolbar into the slot

**Files:** `apps/wrench/view.ts` (:935 `commandButton`, :4964 `runState`, :4986 SearchField, :5006 toolbar, :5266 root). Test: update `apps/wrench/view.test.ts` (the toolbar cases at :190, :570, :660, :688, :701, :756, :794, :831).

**Interfaces:** Consumes Plan 1 Task 10's `wrench.*` commands.

Produces:
- Toolbar items:
  - `wrench.run-target`: the Select, with `bindEnabled(hasRunTargets && !running)`.
  - `wrench.run-state`: the Button showing paused/running text.
  - `wrench.search`: the SearchField; pinned trailing, as before.
- Default slot: `wrench.run, wrench.end, wrench.run-target, wrench.project-preferences, wrench.run-state, separator, wrench.debug-break, wrench.debug-step-into, wrench.debug-step-over, wrench.debug-step-out, wrench.apply-code, separator, wrench.make-app, flexible-space, wrench.search`.
- The debug and apply-code buttons no longer use `bindVisible`. They are disabled outside a debug session or when nothing is pending (Review Focus 5).
- `wrench.project-preferences` is added to `apps/toolbar-rule.test.ts`'s allowlist with the reason "project settings, a domain command".
- `wrench.run` keeps its dynamic tooltip: label `"Start"`, or `"Continue"` while paused.

- [ ] Steps 1–5: the same cycle.
  - Tests:
    - Default entries.
    - `wrench.debug-break` is present and disabled when not debugging.
    - F5 runs once.
    - The search item is the last entry.
  - Commit: `feat(wrench): main toolbar is the window slot`.

### Task 12: Verification, rules, blog, PR (once per PR slice)

- [ ] **Step 1: Browser check.** For each app in the slice, capture before/after with agent-browser (`?user=Eric&saver=0&welcome=0`) against a `git worktree add /tmp/pc-ref origin/main` reference on a second port. Check each one for:
  - the slot shows the old toolbar's items in order;
  - the titlebar menu shows only `doc.*` rows;
  - the title palette's curated list holds the former titlebar rows, and search finds every command;
  - Customize adds and removes an item.

  Also check Slide's Play/Stop, a peer window (Page or Sheet with `?mocknet=1`), and run Brush on `?renderer=skia`.
- [ ] **Step 2:** In `.claude/rules/gui-apps.md`, replace references to the removed per-app titlebar rows with the conversions (Page, Text and Surf are named there).
- [ ] **Step 3:** Run `bun run lint && bun run format:check && bun run typecheck` and `bun test apps/<slice apps> apps/toolbar-rule.test.ts`. Expected: all exit 0.
- [ ] **Step 4:** Write the blog post (session-blog-post skill).
- [ ] **Step 5:** Commit, push, and run `gh pr create --attach` with the before/after PNGs.
