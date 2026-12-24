---
paths:
  - "sdk/lib/documents.ts"
  - "sdk/lib/documents/**"
  - "sdk/system/documents.ts"
  - "sdk/system/windows/mount.ts"
  - "sdk/system/files/follow.ts"
  - "apps/text/**"
  - "apps/page/**"
  - "apps/sheet/**"
  - "apps/slide/**"
  - "apps/brush/**"
  - "apps/burst/**"
  - "apps/viewer/**"
  - "apps/archiver/**"
  - "apps/wrench/**"
---

# Document windows — the shared file-backed-editor contract

Text, Page, Sheet, Slide, Brush, and Burst share the semantic document-window
chrome and lifecycle in `sdk/system/documents.ts`. Do not build another titlebar
menu, draft store, dirty flag, close prompt, or recents list in an app.

The document rows (New, Open…, Recents ▸, Save…, Move…, Duplicate, Export ▸,
History, Revert to ▸, Name This Version…) are **commands** — the `doc.*` ids,
registered on the window by `installDocumentWindow` — and the title palette's
Document section shows them (with `edit.undo`/`edit.redo`). There is no titlebar
menu. The document icon is a file proxy (drag = Filer's file drag, Alt forces a
copy, right-click = path menu), and double-clicking the title renames. See
`.claude/rules/gui-apps.md` § "Commands, the title palette and toolbars".

## Mounting

Use `mountToolkitInstanceWindow` with:

- `instanceKey: <inode>` so identity survives rename/move;
- `document: DocumentCfg` for the shared document commands and chrome;
- `isolated: true` and the app's semantic `Window` tree.

The app stores the returned semantic `Window`. It must not hold a native frame,
renderer `WindowHandle`, dataset/class state, or structural stand-in.

`DocumentCfg` supplies the file type, app label, icon, draft body, open action,
what the Open dialog accepts (`fileAccept`), its `templates`, `sources` and
`help`, and optional exporter. An app's own rows (Print…, Word Wrap, Card ▸,
YoreLink…) are `Command`s listed in `window.titleCommands([...])`;
`DocumentCfg` has no hook for appending rows. `DocumentCfg` is app policy.

## Value documents (`lib/documents`)

A program whose document is one value per file (text or JSON) declares a kind
with `kind(program, spec, signal)` from `sdk/lib/documents.ts` in TypeScript.
Wren imports `Documents` with `import "lib/documents" for Documents` and calls
`Documents.kind(spec)`; the binding supplies its program and lifetime signal.
The spec requires `type` and `label`, with optional `icon`, `content`, `exports`,
`share`, `scheme` and `coalesce` (false: every `set` is its own Undo step,
never merged with a same-label `set` a moment before — Atlas's trips). The
kind supplies the shared configuration and keeps each
file's content in a value document: debounced saves through the window's session,
Undo/History, Revert to ▸, rename-follow and optional YoreLink (`share` requires
`scheme`).

Register `onOpen` before calling `start()`. The handler creates one window with
`WindowOptions.document` set to the event's document and shows it. By default,
`start()` opens launch files or invites, otherwise restored drafts, otherwise a
new draft; `start({ drafts: false })` disables the draft fallback in TypeScript
(Wren: `start({"drafts": false})`). Only a started kind
claims the program's open intents, and only for its own file type or invite
scheme. A second window for the same document, or a window for a document that
has closed, is refused.

A kind with `content: "view"` and `exts` (no `type`) only shows its files, as
Viewer and Archiver do: `document.path` is the file, `document.value` is null
and `set` is refused, and there are no drafts, history, revert or export.
`start()` with no file shows the Open dialog, as `choose()` does; `create()`
fails with `VIEW_ONLY`.

A Wrench app's document form uses this service. Editors with their own content
model (Text, Page, Sheet and others) use the `DocumentCfg` mounting path above.

## Starting a document: the document dialog

New and existing documents come from ONE system dialog,
`sdk/system/documents/internal/document-dialog.ts`: tabs **New** (the cfg's
`templates`, or one blank document; absent for `canCreate: false`), one tab
per `sources` entry (Wrench's Installed Apps), **Existing** (the file
picker's browse view filtered by `fileAccept`) and **Recent**. Never build an
app-local "open or create" dialog.

- The document command **Open…** (`doc.open`) opens it as a sheet on
  Recent/Existing; **New…** (`doc.new`, labeled so only when the cfg has
  `templates`) opens it on New. Without templates, **New** still makes a
  draft at once.
- `chooseDocument(cfg, { parent, signal, tab })` shows it and opens the
  choice (a template → `createDraft` with its `draftBody` → `cfg.open`).
- **An app whose window always shows a document** (Viewer, Archiver, Wrench
  after its draft restore) answers a launch with no file with
  `launchDocumentDialog(appId, cfg)`: a screen modal owned by the app's
  process, one per app at a time. Cancel leaves no window and the app quits —
  never an empty window. Apps that open an empty draft on launch (Text, Page,
  Sheet, Slide, Brush, Burst, Scribe, Groove) keep doing that.
- An app that opens documents without a document window (Wine, Amp, Flash,
  Retro, WASM-4) records them for Recent with `noteDocumentRecent(cfg, path)`.
- `localStorage["yore.documents.dialogDebug"]="1"` traces each dialog
  (`[document-dialog]`).

## Lifecycle and state

- New documents are persistent drafts under
  `/Home/Library/<AppLabel>/Drafts/`. On cold launch call `restoreDrafts`; create
  a draft only when none were restored.
- Call `markDocumentEdited(window)` only for user-originated mutations. Remote
  collaboration updates do not mark the local document dirty.
- Dirty state, close prompts/actions, history, and current path are stored in
  typed state keyed by semantic window identity. Never add raw frame expandos.
- Draft close deletes an untouched draft silently and confirms deletion of an
  edited draft. Saved documents use the normal close lifecycle.
- Rename or Save promotes a draft into `/Home/Documents/<AppLabel>/`; move and
  rename continue following the inode with `followById`.
- Recents are maintained by the shared helper through the platform storage
  capability. Apps do not read `localStorage` directly.
- Register typed close/page-lifecycle hooks once to flush saves, collaboration,
  timers, and resources. Do not subscribe to native events or inspect the
  frame.
- Every document window is a **file session** (`beginSession` in
  `sdk/system/files.ts`, opened by `installDocumentWindow`, ended when the
  window goes away). The app's save funnel passes `{ window: entry.win }` to
  `writeById`/`patchById` so its autosaves join that session — the VFS then
  keeps one version per burst of edits, not one per save. A collaboration
  host reports who joined with `noteDocumentParticipants(win, people)`.
- **Save through `documentSaves(win, write)`** (`sdk/system/documents/saves.ts`),
  never with a queue of your own. Tell it what was read (`loaded(file,
  content)`): each write is then refused if another program changed the file
  since, a failed one is told to the user, and content equal to the file is
  not written.
- **A file you could not read is never written over.** Call
  `saves.unreadable(content)` with the empty document you show instead: the
  user is told, and saves fail until a load succeeds. An editor that shows
  the file read-only instead calls `documentUnreadable(win, message)`. A
  `catch` that shows an empty document and says nothing loses the file at the
  next save.

## History panel

Every document window with a labeled history gets the shared History panel,
in two tiers. **Now** is this editing session's undo history: the start, then
the steps (click or arrow to jump; undone steps dimmed until a new edit
truncates them). **Saved** is the file's VFS history grouped for people
(`sdk/system/documents/internal/version-groups.ts`, shared with Filer's
Version History dialog): named versions pinned on top, then one group per
file session — app icon + name, "Tue 2:10–3:05 PM · 14 saves" — newest
first, collapsed to its start, named versions and end until Show All; a
picked version previews (diff / image) with Revert and Name…, a picked
session offers Revert to Start (the file as that session found it —
well-defined when sessions overlap). "Name This Version…" (panel footer and
`doc.name-version`) keeps the document as it is now as a named version. The app's
whole job is to install a history whose steps carry names:
`createHistory()`'s `record(label)` / `commit(label)` / `labelNext(label)`, or
`editorHistory()` over an editor's own stack, via `setWindowHistory`.

- The **History** command (`doc.history`) appears for any history with
  `timeline()`; the palette's Document section lists it, and a user may put it
  on a toolbar with Customize Toolbar… (a default toolbar holds no `doc.*`
  command). Apps with dock panels host the panel as a dock panel and register
  `setDocumentHistoryHost`. Never build a second history UI.
- The floating panel is a D2 tool window owned by the document window: above
  it, hidden while it is minimized/hidden, destroyed with it, moved with it.
- Restore (panel) and Revert to ▸ (`doc.revert`) are the same path and record ONE
  undoable "Restore <time>" step before `_revert.apply()` — so `apply` must not
  record a step or `clear()` the history.
- History is read-only while collaboration disables it (`enabled()` false):
  steps stay visible, inert, with a notice; Restore follows `_revert.enabled`.
- Full contract and the Wrench adoption steps: `.claude/rules/gui-apps.md`
  § "Document history".

## Editor bodies

Choose the domain widget matching the document:

- Text: `CodeEditor`;
- Page: `RichTextEditor`;
- Sheet: `Sheet`;
- Slide: `DesignSurface` over `SlideObjectView` + `SlidePaintLayer` on an `Artboard` for authoring;
  `Slide` for Play / Present / Print (all toolkit compositions — no slide renderer kind);
- Brush: closed `Canvas` pixel/scene operations;
- Burst: `VectorCanvas`.

The app owns document data, history policy, persistence, and collaboration. The
renderer owns native editors, canvas/SVG nodes, selection/caret/IME, clipboard
mechanics, measurement, and cleanup. There is no `.hostEl()`, app-local DOM
driver, native event, or `unknown` bridge.

## Verification

For any document-window change run the full gates plus focused tests for:

- existing-file compatibility and draft restore/promotion;
- dirty-close and `TOPIC_BEFORE_CLOSE` ordering;
- rename/move follow behavior and recents;
- undo/redo, find, read-only, collaboration dirtiness;
- Page selection, caret, IME composition, sanitized paste exactly once;
- renderer cleanup and zero browser `pageerror`;
- agent-browser interaction and visual parity against the known-good revision.
