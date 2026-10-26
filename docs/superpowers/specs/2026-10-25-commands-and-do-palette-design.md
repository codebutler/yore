# Commands, the Do… palette, and customizable toolbars

Status: design, awaiting approval. Date: 2026-10-25.

## Why

The titlebar drop-down menu was meant for documents: a file's New, Open,
Recents, Save, Move, Duplicate, Export, Revert and History. It has become a
junk drawer. Apps add their own rows to it through `DocumentCfg.extraMenuItems`
(Text's Voice ▸ and Word Wrap, Wrench's Start/End/Run Tests/Add Form, Slide's
Card ▸, Page's Print…, YoreLink… in Sheet and Brush), and non-document windows
borrow it with `titleMenu: true` (Surf's tab commands, Burst's guest window,
Wrench-made forms with menus). Flash went further and grew a Win32 File /
Movie / Help menubar.

Nothing lists everything an app can do, and the same command is declared
separately for its toolbar button, its menu row, its key binding and the
palette. Wrench's palette (`sdk/system/command-palette.ts`) scrapes the
titlebar menu for commands, which is part of why things pile up there.

The fix is one system-wide **command model**. An app declares each command
once, and every surface reads it: the **Do…** command palette, the top-level
**toolbar**, **keyboard shortcuts**, right-click menus and shortcut hints. So
the name, icon, key and enabled state can't disagree between them.

## The user-facing model

- **Titlebar menu: documents only.** Its rows are the document rows above and
  nothing else. Non-document windows have no titlebar menu and no chevron.
- **Do… lists every command.** Every window with commands has a **Do…** button
  pinned to the right edge of its top-level toolbar, or in its titlebar when
  the window shows no toolbar (below). It opens the
  **Command Palette**, a fuzzy-searchable list of every command the window
  offers, the document rows included. ⌘/Ctrl+Shift+P opens it too. A row
  shows the command's icon, name, where it lives (its group) and its key.
- **The toolbar is curated.** The app ships a default arrangement of a few
  commands. Right-click on the toolbar gives **Customize Toolbar…**, which
  opens a sheet on the window like Firefox's Customize Toolbar. The sheet shows
  every command the app declares plus separator, space and flexible space.
  Drag an item onto the toolbar to add it, off the toolbar to remove it, and
  along it to reorder. **Reset** restores the app's default; **Done** closes
  the sheet.
- **Every command can go on a toolbar**, including Undo, Copy, Print, Settings
  and Help. The existing toolbar rule (none of those on toolbars) now governs
  only the **default** arrangement an app ships.
- **Shortcuts belong to commands.** Tooltips ("Print (⌘P)"), palette rows and
  menu rows show the same key, derived from the command's own chord.
- **Right-click menus reuse commands.** Inside converted apps, a context-menu
  row that does the same thing as a command (Undo, Copy, New Card, Delete,
  Run…) is built from that command. Rows that only make sense for the clicked
  object ("Open link in new tab") stay as they are. The desktop, Filer's icon
  menu, the taskbar, tray, Start menu and engine apps' own menus are out of
  scope.
- **No commands, no Do….** An app that declares no commands (Calc) has no Do…
  button and no customizing.
- **The toolbar is optional; Do… is not** (Eric's decision, for apps like
  Brush that don't need a toolbar). The strip is drawn only while it holds
  at least one item and the user hasn't hidden it. With no strip, Do… sits
  in the **titlebar** as a small button at its right end, just before the
  window buttons. The titlebar's right-click menu offers **Show Toolbar** /
  **Hide Toolbar** and **Customize Toolbar…**, and the strip's own
  right-click menu offers Hide Toolbar and Customize Toolbar…. Placing an
  item while customizing makes the strip appear, and Do… moves down into
  it. Any user can hide the toolbar in any app; the choice is saved with the
  arrangement.
- **No app menubars, no File menus.** A row of labeled File / Edit / View /
  Help menu buttons is not allowed anywhere. Its items become commands.

## Goals

1. A command model in the toolkit, the same API in TypeScript and Wren.
2. A system Command Palette component with pluggable search modes. Wrench's
   current palette is refactored onto it; its symbol search becomes a mode.
3. Customizable top-level toolbars: the sheet, drag in/out/reorder, Reset,
   persisted arrangement, Do… pinned at the right edge.
4. The titlebar menu restricted to documents, enforced by a gate.
5. Every app in the inventory below converted.
6. Wrench's Menu Editor becomes a Commands editor with full support: a
   Wrench-made app declares commands, places them on its toolbar and gets
   Do… and customizing like a native app.
7. The rules rewritten so the next agent follows the new conventions.

## Non-goals

- Customizing secondary toolbars: Wrench's per-tab and editor toolbars,
  Groove's three inner toolbars, Filer's find bar. They keep working as they
  do. Only one toolbar per window is customizable: the top-level one.
- Internals: ignored entirely.
- Desktop, file-icon, taskbar, tray, Start-menu and engine context menus.
- Calc, Clock, Telnet, Terminal, Chirp, Buzz, Amp and the games: no toolbar
  or no titlebar rows today, so nothing changes.

## Anti-goals (failure even if it technically works)

- Commands declared in two places that can drift (a toolbar button with its
  own label and a palette entry with another).
- A palette that is a separate list maintained by hand.
- The titlebar menu growing app rows again through some new door.
- Any app hard-coded in the shared layers (palette, toolbar, sheet), or the
  shell knowing which app it is serving.
- A Do… button that appears but lists only half the app (missing document
  rows, missing dock-panel toggles).
- A customized toolbar that shuffles itself while the user works (commands
  appearing and disappearing as state changes).

## Decisions made with Eric

- Titlebar menu: document rows only; app rows move to commands.
- The palette lists every command, the document rows included.
- Do… opens it, from a button pinned to the toolbar's right edge, as a
  cross-app convention. (The name **Do…** was proposed and not objected to;
  a one-word change if Eric prefers another.)
- Toolbars are customizable Firefox-style: right-click → Customize
  Toolbar…, a sheet showing every option, drag to the toolbar, a Reset
  button.
- Every command can be added to a toolbar; the system-command rule applies
  to defaults only.
- Only the top-level toolbar is customizable.
- The toolbar is optional: with no items, or hidden by the user, there is no
  strip and Do… moves into the titlebar. Show/Hide Toolbar and Customize
  Toolbar… are on the titlebar's right-click menu.
- Scope: groups 1 and 2 of the inventory, plus Flash and WASM-4.
- Flash and WASM-4: conform. No File menus, a real top-level toolbar.
- Internals: ignore.
- Wrench-made apps: full support; the Menu Editor becomes a Commands editor.
- Search: the palette has system support for extra search modes (Wrench's
  symbols).
- Context menus: built from commands inside converted apps; system menus out.
- Rules and CLAUDE.md are updated as part of the project.
- **The top-level toolbar is a window slot**, not a widget each app places.
  The window system draws it under the title and pins Do… at its right edge
  whenever the window has commands; an app (or a Wren form) declares which
  commands it shows by default.
- **The system supplies the standard editing commands** (Undo, Redo, Cut,
  Copy, Paste, Select All) acting on whatever field or editor has focus, so
  every app gets them in Do… and the Customize sheet without declaring them.

## Architecture

### Command (toolkit, `sdk/gui/commands.ts`)

`Command` becomes a public toolkit class, a fluent widget-style handle that
the Wren generator binds like other toolkit classes
(`import "gui/commands" for Command`):

- `id` (stable string; persistence keys the toolbar arrangement on it),
  `label`, `icon` (a `px-` name, optional), `group` (a display path such as
  "View" or "Card", shown as the palette row's detail and used to group the
  Customize sheet), `tooltip` (optional; defaults to the label).
- `shortcut(chord)`: the command's own key binding, one source. The window's
  keymap binds it; hints everywhere are derived with `formatShortcut`.
  Bindings follow the existing keymap context rules (plain keys don't fire
  while typing in a field; modifier chords fire anywhere).
- `enabled` / `bindEnabled`, `checked` / `bindChecked` (a toggle command shows
  pressed on the toolbar and checked in menus), and `onRun`.
- A command may carry a submenu (`menu(Menu)`) for commands like Card ▸ or
  Voice ▸: on a toolbar it is a menu button with the standard caret; in the
  palette its rows are listed as `Card ▸ New Card`.
- `menuItem()` (or a `Menu.command(cmd)` builder) makes a menu row that
  follows the command, for context menus.

`cx.action(name, run, meta)` with a label is folded into this: a labeled
action is a command. Unlabeled actions stay keymap targets only (digit keys,
arrow navigation) and are not listed. Builder's call: whether `cx.action`
is reimplemented over `Command` or replaced at every call site. Either way,
one registry per window.

### The window's commands

The semantic `Window` owns its command set (`window.addCommand(cmd)`,
`window.commands()`), so system code (the document menu, the palette, the
toolbar, the Customize sheet) and Wren programs reach them without a `cx`.
The document system registers its rows on document windows as commands
(group "File"), and DockLayout registers its panel toggles (group "View"),
so the palette lists them with no work from the app.

### Command Palette (`sdk/system/command-palette.ts`)

`openCommandPalette(window, { modes?, query? })` opens the existing
`openQuickOpen` over the window's commands. It replaces `windowCommands`'s
menu-scraping. Apps add **search modes** (prefix, placeholder, items or a
provider): Wrench's Ctrl+T symbol search is a mode. Do… and ⌘/Ctrl+Shift+P
open straight to commands. Wrench's toolbar search field may keep opening on
symbols with `>` for commands, through the same component.

Disabled commands are **listed, dimmed and not runnable** (Eric's "always
shows all actions"); this is a change from today's palette, which drops
them. *My call.*

### The window's toolbar slot

The top-level toolbar belongs to the `Window`, not to the app's widget tree
(Eric's decision). The window system realizes it directly under the title
area, above the window's content, on both renderers. An app (or a Wren form)
gives the window a default arrangement — command ids plus `separator`,
`space`, `flexible-space` and toolbar items (below) — through a `Window`
command such as `window.toolbar(defaults, { id })`; the user's customized
arrangement replaces the default. A window whose arrangement is empty, or
whose toolbar the user hid, draws no strip: its Do… is a titlebar part,
drawn by the frame like the window buttons. A window with no titlebar
(`noTitlebar`, mobile) always draws the strip, even with only Do… in it, so
Do… is never unreachable. A window with no commands (Calc) has neither. Built from `sdk/gui/internal/widgets/toolbar.ts`
so overflow and button looks are shared, but owned and placed by the window
system, like the frame chrome.

Apps whose top area is unusual fit the slot rather than bypass it: Page's
second formatting row and Surf's tab strip become ordinary content below the
slot (or, for Page, the formatting controls become commands and toolbar
items). Builder's call per app, so long as there is exactly one slot and it
is the customizable one.

The slot renders each command as a tool-look button (icon, or
the label as text when the command has no icon), keeps overflow into the
existing » menu, and pins Do… after the last item at the right edge (the
existing pinned-trailing behavior). Do… is not removable and never
overflows.

**Widget items.** Several toolbars hold widgets that are not buttons: search
fields (Glyphs, Omnia, Filer), NavGroup (Surf, Omnia, Help), Select and
Segmented controls. An app may declare these as **toolbar items** with an
id, label and icon for the Customize sheet. They are placeable and
removable like commands but don't appear in the palette (a matching command
such as "Focus Search" can). *My call*, modeled on Firefox, where the URL and
search bars are customizable items.

**Contextual commands.** On the customizable toolbar, a command that only
applies sometimes (Wrench's Break/Step while a program runs, Apply Code
Changes) stays put and greys out when it can't run, instead of hiding. This
replaces the current `bindVisible` convention for top-level toolbars only.

### Standard editing commands (system)

The system supplies Undo, Redo, Cut, Copy, Paste and Select All as commands
on every window that has a command set (Eric's decision). They act on the
widget that has focus: a text field, `TextArea`, `CodeEditor`,
`RichTextEditor`, or an app's own editing surface. This needs a new shared
path: the focused widget (or its capability's editing session) advertises
which of these it can perform now and performs them on request, and a
toolbar or palette click must reach it without stealing its focus (the
click must not blur the field first). An app with its own notion of these
(Slide's card Undo, Sheet's cell Copy, Brush's canvas Undo, a document's
history Undo) supplies the handler for when its surface has focus, through
the same command, never a second "Undo". Enablement follows focus and the
target's state. These commands are never on an app's default toolbar
(toolbar rule) but are always in Do… and the Customize sheet.

### Keyboard capture

When a surface has captured the keyboard (an emulator or remote-desktop
guest: Machines' VM window, Porthole, Retro, Wine, Flash, WASM-4), keys go to
the guest — command shortcuts and ⌘/Ctrl+Shift+P included. Do… stays
reachable with the mouse. This is shared keymap policy keyed on the existing
capture state, never per app. *My call.*

### Customize Toolbar sheet

A sheet on the window (`customDialog` with `parent`), built from toolkit
widgets: a grid of every command and toolbar item (grouped by `group`) plus
separator, space and flexible space; the live toolbar is the drop target.
Drag uses the toolkit's reorder/drag primitives (`Widget.reorderable`). Items
already on the toolbar show as placed. Reset and Done buttons. Keyboard
users get an equivalent (add/remove/move with keys) — builder decides the
exact keys.

**Persistence:** per app and per toolbar id (every window of one kind
shares one arrangement; Machines' manager and VM windows, Viewer's PDF and
3D views, and a Wrench-made app's forms each keep their own), through the
app-state prefs, keyed by command id. *My call.* An id that no longer
exists is dropped silently; a new default command does not appear in a
customized arrangement until Reset. *My call* (matches Firefox).

### Titlebar menu restriction

- `DocumentCfg.extraMenuItems` is removed.
- `titleMenu: true`, `installAuxiliaryTitleMenu` and `Window.menu()` as a
  titlebar menu for non-document windows are removed.
- A gate (`bun run typecheck`) fails if any of them, or a labeled
  File/Edit/View/Help menubar, reappears in `apps/` or `sdk/`.
- The document menu's own rows stay. Undo/Redo/History stay in it (they are
  document history).

### Wren and Wrench

- `Command`, `Window.addCommand`, the toolbar's command mode and toolbar
  items are public and generated into Wren like any toolkit API (one public
  API — see `.claude/rules/wren.md`).
- Wrench's **Menu Editor becomes a Commands editor**: each form declares
  commands with id,
  label, icon, group, shortcut, enabled/checked, an optional submenu, and a
  handler wired like other events. The designer edits the form's default
  toolbar arrangement in the form's toolbar slot (the frame preview draws the
  slot with Do…). A form's toolbar is that slot, not a placed `Toolbar`
  control: Tasks' and Porthole's placed toolbars convert to slot defaults.
  The placed `Toolbar` control stays for secondary toolbars inside a form.
- **Popup menus survive:** a form can still design right-click menus
  (`popupMenu`), but their rows reference the form's commands (the same rule
  as native context menus). *My call.* The project format changes directly — Wrench has no
  back-compat obligation (no migration, no shims).
- The run-time form (`sdk/wren/runtime/runtime.ts`) stops making titlebar
  menus for non-document forms. A form's tray Store/Share rows (Undo, Redo,
  History, Share…) become commands. Document forms keep the document menu.

## Inventory

### Group 1 — titlebar cleanup

| App | Rows leaving the titlebar menu | Top-level toolbar today | Work |
|---|---|---|---|
| Text | Voice ▸, Word Wrap | none | gains a top-level toolbar |
| Page | Print… | yes (two rows; the top one is customizable) | Do… + customizing |
| Sheet | YoreLink… | yes | Do… + customizing |
| Slide | Card ▸, Print… | yes | Do… + customizing |
| Brush | YoreLink… | none (tool palette) | gains a top-level toolbar |
| Burst | View ▸ (also the guest window) | none (docked tool palette) | gains a top-level toolbar; guest window loses its titlebar menu |
| Scribe | Save as Droplet | yes | Do… + customizing |
| Groove | Music library… | yes, plus three inner toolbars | the top one only |
| Wrench | Start, End, Restart, Run Tests ×2, Add Form, Add Module | yes, plus per-tab/editor toolbars | the main one only |
| Surf | its whole titlebar menu (tabs, View ▸, Console) | yes | titlebar menu removed |
| Viewer | — | PDF view yes; 3D view none | Do…; the 3D view gains a toolbar |

### Group 2 — top-level toolbar, gains Do… + customizing

Archiver, Atlas, Beacon, Calendar, Cam, Cards, Executor (hub), Filer, Glyphs,
Help, Machines (manager and VM window), Mail, Omnia, Retro, Spin, Usage,
Wine (catalog), and the Wrench-made Tasks and Porthole.

### Conform

- **Flash**: the File / Movie / Help menubar becomes commands; a real
  top-level toolbar with a curated default.
- **WASM-4**: its catalog search bar is replaced by a real top-level
  toolbar; its actions become commands.

### Out

Internals (ignored); Calc, Clock, Telnet, Terminal, Chirp, Buzz, Amp, the
games and engine apps (no change).

## Rules and documentation

Rewritten in the project, so they describe the new world:

- `CLAUDE.md` — "UI primitives" (Menus, Controls), "Document windows".
- `.claude/rules/gui-apps.md` — "Toolbars carry tools, not system commands"
  becomes "Commands, toolbars and the Do… palette": the titlebar menu is for
  documents only; every user-invocable action is a command; the top-level
  toolbar is curated, customizable, Do… at its right edge; the system-command
  rule governs defaults only; app menubars and File menus are banned (the
  Flash/Retro menubar exception goes); context menus reuse commands. The
  "Command palette" and "Shortcut hints" paragraphs are rewritten for the
  new component.
- `.claude/rules/document-windows.md` — no `extraMenuItems`.
- `.claude/rules/wren.md` / Wrench docs — the Commands editor.
- `apps/toolbar-rule.test.ts` checks default arrangements instead of
  tooltips.

## Left to the builder

- Exact API spelling within the shape above, and how `cx.action` folds in.
- The Customize sheet's layout details and keyboard equivalents.
- Each app's default toolbar arrangement, within the toolbar rule for
  defaults. Defaults should keep each app's current visible toolbar where it
  already has one, so a fresh profile looks the same apart from Do….
- Command groups and ids per app.
- PR slicing (system first, then apps in batches, then Wrench), and the
  order of app conversions.
- Verification follows the project rules: agent-browser, before/after
  screenshots from a known-good rev for every converted app, the toolbar
  and the sheet on both the DOM and Skia renderers.
