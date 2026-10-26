# Commands, the title palette, and customizable toolbars

Status: design, revised 2026-10-25 (v2: the title opens the Command Palette;
replaces the "Do…" design).

## Why

The titlebar drop-down menu was meant for documents: a file's New, Open,
Recents, Save, Move, Duplicate, Export, Revert and History. It turned into a
junk drawer:

- Apps append rows through `DocumentCfg.extraMenuItems`: Text's Voice ▸ and
  Word Wrap, Wrench's twenty-odd rows, Slide's Card ▸, Page's Print…, and
  YoreLink… in Sheet and Brush.
- Non-document windows borrow the menu with `titleMenu: true`: Surf's tab
  commands, Burst's guest window, and Wrench-made forms with menus.
- Flash grew a Win32 File / Movie / Help menubar.

Nothing lists everything an app can do, and each command is declared
separately for its toolbar button, its menu row, its key binding and the
palette. Wrench's palette (`sdk/system/command-palette.ts`) scrapes the
titlebar menu, which is part of why rows pile up there.

The fix is one system-wide **command model**. An app declares each command
once, and every surface reads it: the **Command Palette**, the top-level
**toolbar**, **keyboard shortcuts**, right-click menus and shortcut hints. Their
names, icons, keys and enabled states can no longer disagree.

The divergence point, in the North star's terms: in this timeline the
menubar never left the window. It shrank into the window's title, and the
title became a search box. Every window has one.

## The user-facing model

### The title opens the Command Palette

- **Every window's title opens the Command Palette**, hung just under the
  title the way a menu would be. ⌘/Ctrl+Shift+P opens the same palette.
- **The disclosure arrow** after the title shows while the pointer is over
  the title, and on the active window. On touch, where there is no hover, it
  always shows. Clicking the title opens the palette whether or not the
  arrow is showing.
- **Document windows** keep their document icon before the title, as today.
  Double-clicking the title still renames inline, with no delay. As with
  today's menu, the first click opens the palette immediately, and the second
  click closes it and starts the rename (`installDocumentRename`,
  `sdk/system/documents.ts:866`). Eric's decision.
- **With nothing typed**, the palette shows the window's **curated list**, in
  sections:
  1. **Document**, on document windows: New, Open…, Recents ▸, Save…, Move…,
     Duplicate, Export ▸, History, Revert to ▸, Name This Version….
  2. **The app's chosen commands**, in the order and grouping the app gives.
     The rows that used to be appended to the titlebar menu go here: Print…,
     YoreLink…, Word Wrap, Card ▸, Start, Options…, Help….
  3. **Toolbar**: Show Toolbar / Hide Toolbar and Customize Toolbar…, on
     windows whose app declares commands of its own.
  4. **Window**: the built-in window commands (below).
  5. **All Commands ▸**: every command the window has, grouped under
     headings, so you can browse everything without typing. It is hidden when
     the curated list already holds every command.
- **Typing searches every command** the window has: fuzzy, best match first,
  with the matched characters marked. A row shows the icon, the label, a
  checkmark for a toggle that is on, the key, and the group as dim detail. A
  command inside a submenu matches as `Card ▸ New Card`.
- **Disabled commands are listed dimmed** and cannot run.
- **Submenus open as a list on top of the current one**, with a back row at
  the top. This applies to Card ▸, Recents ▸, Export ▸, Tile ▸ and All
  Commands ▸.
  - → or Enter on a submenu row opens it.
  - ←, or Backspace with an empty field, goes back.
  - Typing searches within the list on top.
  - Escape closes the palette.
  - Picking a row runs its command and closes the palette.
- **Every window has a palette.** Every window has at least the Window
  commands, so clicking any title shows something, Calc's included.

### The document icon is a proxy for the file

A document window's icon before its title stands in for the file itself, the
way macOS proxy icons do (Eric's decision):

- **Dragging the icon drags the file.** The drag carries the same payload as
  dragging that file in Filer, so any drop target that takes Filer drags
  takes this one:
  - A Filer folder or the desktop follows Filer's rules
    (`shell/file-manager/drop-action.ts`): the same backend moves, a
    different backend copies.
  - **Alt (Option on a Mac) forces a copy.** This key is new, and it applies
    to Filer and desktop drags too, so all three share one rule.
  - After a move, the window follows the file through `followById`, as it
    does after a rename.
  - Dropping into an app that accepts files (Mail compose, Page) attaches or
    inserts the file, and dragging out of the browser exports a copy to the
    host through the existing file-transfer contract.
  - Dragging a **draft** out of `/Home/Library/<App>/Drafts` promotes it,
    the same promotion a rename does. *My call.*
- **Right-click or ⌘-click on the icon** opens a path menu, the file's
  folders from nearest to `/Home` (notes.txt ← Text ← Documents ← Home).
  Choosing a folder opens it in Filer with the item selected.
- **A plain click is a title click**, which opens the palette. A double-click
  renames.
- A press that turns into a drag starts a file drag, never a window drag.
  The rest of the titlebar still moves the window.

### Window commands (every window)

These commands are in group "Window":

- Minimize
- Maximize, or Restore while maximized
- Roll Up / Unroll, on windows that can collapse
- **Tile ▸**: Left, Right, Top, Bottom, Top Left, Top Right, Bottom Left,
  Bottom Right. These are the rows and glyphs of today's Maximize-button
  right-click menu (`sdk/system/windows/internal/window-actions.ts:510`).
- **Move to Desktop ▸**: one row per virtual desktop, shown when there is
  more than one (`sdk/system/desktops.ts`, `moveWindowToDesktop`).
- Close

Each is enabled by the window's own abilities (`canMinimize`, `canMaximize`,
`canClose`). The Maximize button's right-click menu and a new system
right-click menu on the titlebar are built from the same commands, so all
three surfaces share one list. The titlebar menu applies where the window
doesn't handle `onContextMenu` itself, and it also offers the Toolbar rows.

*My call:* Always on Top is left out. It is a mount option today, not
something you can toggle at runtime. Add it if a runtime toggle is built.

### The toolbar

- **One top-level toolbar slot per window**, drawn by the window system under
  the titlebar. It holds tools, and each app ships a curated default
  arrangement.
- **The toolbar is optional.** The strip is drawn only while it holds at
  least one item and the user hasn't hidden it. A window with nothing to put
  there (Brush, Burst, Viewer's 3D view, Calc) has no strip. The palette is
  reachable from the title either way, so no toolbar needs a palette button.
- **Customize Toolbar…** is on the strip's right-click menu, the titlebar's
  right-click menu and the palette's Toolbar section. It opens a sheet on
  the window, like Firefox's Customize Toolbar:
  - The sheet shows every command and toolbar item the app offers, plus
    separator, space and flexible space.
  - Drag an item onto the toolbar to add it, off it to remove it, and along
    it to reorder.
  - **Show: Icons / Icons and Text** sets the button style.
  - **Reset** restores the app's default; **Done** closes the sheet.
- **Every command can be placed**, including Undo, Copy, Print, Settings,
  Help and Command Palette. The existing toolbar rule (none of those on
  toolbars) now governs only the default arrangement. Those commands belong
  in the curated title list instead.
- **Only the top-level toolbar is customizable.** Secondary toolbars inside
  the content (Wrench's per-tab toolbars, Page's second formatting row) stay
  app-built, with their buttons made from commands.

### Everything else

- **Shortcuts belong to commands.** Tooltips ("Print (⌘P)"), palette rows and
  menu rows show the same key, taken from the command's chord.
- **Right-click menus reuse commands.** Inside converted apps, a context-menu
  row that does the same thing as a command (Undo, Copy, New Card, Delete,
  Run…) is built from that command. Rows that only make sense for the clicked
  object ("Open link in new tab") stay as they are. The desktop, Filer's icon
  menu, the taskbar, tray, Start menu and engine apps' own menus are out of
  scope.
- **The system supplies the standard editing commands**: Undo, Redo, Cut,
  Copy, Paste and Select All. They act on whatever field or editor has
  focus, so every app gets them in the palette and the Customize sheet
  without declaring them.
- **No app menubars and no File menus.** A row of labeled File / Edit / View /
  Help menu buttons is not allowed anywhere; its items become commands.
- **No hand-appended title rows.** The curated list is a list of command ids
  the app chooses. There is no hook for appending arbitrary `Menu` rows, so
  the junk drawer can't come back.

## Goals

1. A command model in the toolkit, the same API in TypeScript and Wren.
2. A system Command Palette, opened from every window's title and from
   ⌘/Ctrl+Shift+P. It has the curated view, search, checkmarks, a stack of
   submenu lists, All Commands, and pluggable search modes. Wrench's current
   palette moves onto it, and its symbol search becomes a mode.
3. Built-in Window commands on every window, shared with the Maximize and
   titlebar right-click menus.
4. Customizable top-level toolbars: the sheet, drag in, out and along,
   labels style, Reset, a saved arrangement, hide and show, and no strip
   when empty.
5. The old titlebar drop-down menu replaced everywhere by the palette, with
   its hooks deleted and gated.
6. Every app in the inventory converted.
7. Wrench's Menu Editor replaced by a Commands editor with full support. A
   Wrench-made app declares commands, its curated title list and its toolbar,
   and gets the palette and customizing exactly like a native app.
8. The rules rewritten so the next agent follows the new conventions.

## Non-goals

- Customizing secondary toolbars or the curated title list. Apps curate the
  title list; users customize only the toolbar.
- Internals, which is ignored entirely.
- Desktop, file-icon, taskbar, tray, Start-menu and engine context menus.
- Calc, Clock, Telnet, Terminal, Chirp, Buzz, Amp and the games gain only the
  Window commands in their title palette; nothing else changes for them.

## Anti-goals (failure even if it technically works)

- A command declared in two places that can drift apart.
- A palette list maintained by hand, or a curated list holding raw `Menu`
  rows instead of command ids.
- A titlebar that still opens a drop-down `Menu` anywhere.
- Any app hard-coded in the shared layers, or the shell knowing which app
  it is serving.
- A palette that shows only part of what an app can do, such as one missing
  the document rows, dock panels or Window commands.
- A customized toolbar that shuffles itself while the user works, with
  commands appearing and disappearing as state changes.

## Decisions made with Eric

- **Title and palette**
  - The titlebar opens the Command Palette on every window.
  - The arrow shows on hover. Also on the active window and always on touch
    (my additions).
  - Document windows keep their icon.
- **The palette's contents**
  - The empty view is a curated subset chosen by the app.
  - Typing searches everything, and an **All Commands ▸** row lets you
    browse everything without typing.
  - Toggles show checkmarks.
  - Submenus push a new list on top, with a way back.
- **No palette button on toolbars**, which also takes care of apps without
  toolbars.
- **Default Window commands on every window**, including the tiling commands
  from the Maximize button's right-click menu.
- **Toolbars**
  - Customizable Firefox-style, and every command can be added.
  - The system-command rule applies only to defaults.
  - Only the top-level toolbar is customizable.
  - The toolbar is optional and hidden when empty.
  - The top-level toolbar is a window slot, not a widget each app places.
- **The system supplies the standard editing commands**, acting on focus.
- **Scope**
  - Groups 1 and 2 of the inventory, plus Flash and WASM-4 brought in line;
    Internals is ignored.
  - Wrench-made apps get full support; the Menu Editor becomes a Commands
    editor.
  - Context menus inside converted apps are built from commands; system
    menus are out of scope.
- **The rules and CLAUDE.md** are updated as part of the project.

## Architecture

### Command (toolkit, `sdk/gui/commands.ts`)

`Command` is a public, fluent toolkit handle, generated into Wren
(`import "gui/commands" for Command`). It has:

- `id`, `label`, `icon`, `group` (the heading it sorts under, used for the
  search detail and for All Commands) and `tooltip`.
- `shortcut(...chords)`: the bindings, which also produce the hints.
- `enabled` / `bindEnabled` and `checked` / `bindChecked`.
- `submenu`: either child commands, or a `Menu` that fills itself as it
  opens (Recents).
- `onRun`, which Wren sees as an event.
- `menuItem()` for context menus, and `toolButton()` for any toolbar.

A labeled `cx.action` is a command; an unlabeled action stays a key binding
only.

### The window's commands and curated list

The semantic `Window` owns three things:

- its command set (`addCommand`, `commands()`);
- a keymap over that set, matched while the key bubbles, so a focused editor
  or guest that consumed the key keeps it;
- its curated title list, `window.titleCommands(entries)`, where an entry is a
  command id or `"separator"`.

Three systems register commands on it. The document system registers its
rows and fills the Document section. DockLayout registers its panel toggles
as View commands. The window system registers the Window commands.

### Command Palette

The palette is a toolkit widget built from the pieces of `openQuickOpen`.
It has:

- the curated view when nothing is typed, and search across every command;
- the stack of lists with a back row, and All Commands;
- checkmarks on toggles, and dimmed rows for disabled commands.

Apps can add **search modes** (a prefix, its items, and what a pick does).
Wrench's symbol search is a mode whose prefix is empty, opened from Wrench's
own search field. ⌘/Ctrl+Shift+P and the title open the palette on commands.

### The title and its arrow

Pressing the title in the frame opens the palette, for every window. This
replaces today's document-menu and auxiliary-menu drop-downs. The frame's
chevron becomes a hover / active / touch state of the title, shared by both
renderers.

### The toolbar slot

The slot belongs to the `Window`, and the frame places it between the
titlebar and the content.

- It renders the arrangement with `command.toolButton()` and `ToolbarItem`
  widgets, and overflows into the existing » menu.
- It is drawn only when it is non-empty and not hidden.
- The arrangement, the labels style and the hidden flag are saved per app
  and per toolbar id (`yore-toolbar.<app>.<id>`).
- Windows with no titlebar can still reach the palette through
  ⌘/Ctrl+Shift+P.

### Standard editing commands, keyboard capture, the Customize sheet

These are unchanged from v1:

- **Editing commands** follow focus. The focused widget, or its nearest
  ancestor that declares `editOperations`, performs them, and the window is
  the fallback. Pressing a toolbar button never takes focus.
- **Keyboard capture**: a guest that consumes a key keeps it.
- **The Customize sheet** is a body-mounted sheet installed by the system,
  like the dock float host.

### Wren and Wrench

- `Command`, `Window.addCommand`, `titleCommands`, the toolbar slot and
  toolbar items are public and generated into Wren.
- **The Commands editor replaces the Menu Editor.** A form declares:
  - commands, each with an id, label, icon, group, shortcut, toggle,
    enabled state, an optional submenu, and a handler wired like other
    events;
  - its curated title list;
  - its default toolbar;
  - designed popup menus whose rows reference commands.
- **The project format changes directly**, since Wrench has no
  back-compatibility obligation.
- **The runtime** registers the commands on the run window. The tray's
  Store/Share rows become commands, and document forms keep the Document
  section.
- **The designer's frame preview** shows the form's toolbar slot, and opens
  the same Customize sheet over the form's default arrangement.

### Removal

The titlebar drop-down `Menu` is deleted along with its hooks:

- `DocumentCfg.extraMenuItems`
- `titleMenu`
- `installAuxiliaryTitleMenu`
- `Window.menu()` and `getMenu()`
- the presenter and shell `setTitleMenu`

A gate blocks their return, and also blocks labeled File/Edit/View/Help menu
buttons.

Until the removal lands, a transitional bridge keeps every title working. It
shows a window's legacy menu rows (a still-unconverted app's `extraMenuItems`
or `Window.menu`) as a section of the curated list, so every title opens the
palette from the first PR. The bridge is deleted together with the hooks.

## Inventory

### Group 1: rows leave the titlebar

| App | Former titlebar rows (now curated title-list commands) | Top-level toolbar |
|---|---|---|
| Text | Voice ▸, Word Wrap | the preview toggle |
| Page | Print…, YoreLink… | the first formatting row (the second stays as content) |
| Sheet | YoreLink… | yes |
| Slide | Card ▸, Print…, YoreLink… | yes |
| Brush | YoreLink… | none, so no strip by default |
| Burst | View ▸ (dock panels), YoreLink… (also on the guest window) | none, so no strip by default |
| Scribe | Code ▸, View ▸, the Find rows, Save as Droplet | yes |
| Groove | Music library… | the top one only |
| Wrench | Start, End, Restart, Run Tests ×2, Add Form/Module/Test, Commands, Project Preferences, Make App…, Edit/Code/Debug/Format/View ▸, Options…, Print…, Print Setup…, YoreLink…, Wrench Help | the main one only |
| Surf | the tab commands, View ▸, Console | yes |
| Viewer | — | PDF: yes; 3D: none |

### Group 2: top-level toolbar into the slot

Archiver, Atlas, Beacon, Calendar, Cam, Cards, Executor (hub), Filer, Glyphs,
Help, Machines (manager and VM window), Mail, Omnia, Retro, Spin, Usage, Wine
(catalog), and the Wrench-made Tasks and Porthole.

### Brought in line

- **Flash**: the menubar becomes commands, and Flash gets a real toolbar.
- **WASM-4**: the overlay and catalog buttons become commands, and WASM-4 gets
  a real toolbar.

### Out

Internals is ignored. The remaining apps gain only the Window commands.

## Rules and documentation

These are rewritten as part of the project:

- `CLAUDE.md`: the UI primitives section (Menus, Controls) and Document
  windows.
- `.claude/rules/gui-apps.md`: "Toolbars carry tools, not system commands"
  becomes "Commands, the title palette and toolbars". It states:
  - the title opens the palette;
  - every user-invocable action is a `Command`;
  - each app curates a title list, which is where Print, Options, Help and
    YoreLink belong;
  - the toolbar is curated, customizable, optional, and holds only tools by
    default;
  - menubars and hand-appended title rows are banned;
  - context menus reuse commands.
- `.claude/rules/document-windows.md`: no `extraMenuItems`, and the Document
  section.
- Wrench's docs: the Commands editor.
- `apps/toolbar-rule.test.ts`: checks default arrangements.

## Left to the builder

- The exact API spelling, within the shape above.
- The layout of the palette and the Customize sheet, and any keyboard
  equivalents beyond those named here.
- Each app's curated title list and default toolbar. On a fresh profile, each
  app's toolbar matches its current one.
- Command groups and ids per app.
- How the work is split into PRs, and the order apps are converted in.
- Verification, per the project rules: agent-browser, before/after against a
  known-good revision, on both the DOM and Skia renderers.
