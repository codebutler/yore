# pc-ui v2 — Phase 6: Page + Sheet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 7 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 6; §"RichTextEditor"; §"Spreadsheet"; §"Real-time collaboration"; §"pc-os/yjs" model-diff helpers; §Widget catalog → AppBar).
>
> **Assumes Phases 0–5 landed:** the full foundation + document/collab stack: `DocumentWindow`, `CodeEditor`, `Webview`, `Toolbar`/`ToolButton`/`MenuButton`, `Table`, `TokenField`, the `pc-os/yjs` facade (incl. `createDocCollab` + `snapshotUnits`/`pushUnits`/`readUnits`), `pc-os-widgets/collab`, and `pc-os/vfs`/`storage`/`clipboard`.

**Goal:** Ship Page (rich-text word processor) and Sheet (spreadsheet) — the two heaviest document apps — proving the `RichTextEditor` widget (ProseMirror, with `insertCustomBlock` for Page's fancytext + clipart), the `Spreadsheet` widget (editable grid + formula bar + cell-editor overlay + image overlays), the `AppBar`, and **collaboration beyond Y.Text**: Page binds `RichTextEditor.collab` (y-prosemirror); Sheet binds `pc-os/yjs.createDocCollab` + the model-diff helpers against `Y.Map`(s) — the keyed-collection collab pattern.

**Architecture:** Both apps are `DocumentWindow`-based multi-document apps (one window per file, `instanceKey: <inode>`, reactive open-set fed by `pc-os/intent.onReceive`). `RichTextEditor` instantiates ProseMirror in its host-realm impl, exposing only `RichTextController` (no ProseMirror view leak); custom blocks round-trip as JSON payloads via `onRenderCustomBlock`. `Spreadsheet` renders a virtualized cell grid (reusing ListView's windowing math where possible) with a cell-editor overlay wrapping `Input`, a formula bar, and an image-overlay layer. Sheet's collab binds its cell `Y.Map` through `createDocCollab({ createBinding })`, diffing with `snapshotUnits`/`diffSnapshots`/`pushUnits` (concurrent edits to different cells merge; same-cell is last-writer-wins). Page's formula/clipart business logic and Sheet's formula engine carry from v1.

**Tech Stack:** **new vendoring** — ProseMirror (`prosemirror-*`) + `y-prosemirror`; a formula-evaluation lib for Sheet if v1 used one (else carry v1's formula engine). Carried: v1 Page (fancytext SVG + clipart picker `img/clipart/`) and v1 Sheet (formula engine, cell model).

---

## Task 1: Vendor ProseMirror + y-prosemirror

**Files:** `vendor/prosemirror/{entry.mjs,build.json}`, `vendor/y-prosemirror/{entry.mjs,build.json}`; modify `vendor/package.json`.

> RichTextEditor wraps ProseMirror (spec §"Widget implementation model"); neither ProseMirror nor y-prosemirror is on main (only CodeMirror + y-codemirror are). Follow the vendor pattern (Phase 0 Tasks 5–7 modeled it).

- [ ] **Step 1: Add deps** to `vendor/package.json`: the ProseMirror set (`prosemirror-state`, `prosemirror-view`, `prosemirror-model`, `prosemirror-schema-basic`, `prosemirror-schema-list`, `prosemirror-commands`, `prosemirror-keymap`, `prosemirror-history`, `prosemirror-inputrules`) + `y-prosemirror`. Pin versions.
- [ ] **Step 2: `vendor/prosemirror/entry.mjs`** re-exports the surface the RichTextEditor impl needs (EditorState, EditorView, Schema, the basic+list schema nodes, the command set, keymap, history, inputrules). `build.json` lists the packages + `expects` the key symbols + `tsNoCheck: true`.
- [ ] **Step 3: `vendor/y-prosemirror/entry.mjs`** re-exports `ySyncPlugin`, `yCursorPlugin`, `yUndoPlugin`, `undo`, `redo`, `prosemirrorToYDoc`. Keep yjs **external** (rewritten to the sibling `vendor/yjs/yjs.mjs`) so there's ONE Yjs copy — use a custom `build.mjs` like `vendor/y-codemirror` does (CLAUDE.md: y-codemirror keeps yjs+CM external via its own build.mjs). Model `vendor/y-prosemirror/build.mjs` on `vendor/y-codemirror/build.mjs`.
- [ ] **Step 4: Build** — `vendor/build.sh prosemirror y-prosemirror`. Expected: both bundle, export verifier passes, y-prosemirror's remaining imports are only the relative sibling-vendor rewrites.
- [ ] **Step 5: Commit** `feat(phase-6): vendor ProseMirror + y-prosemirror`.

---

## Task 2: `RichTextEditor` widget (ProseMirror)

**Files:** `js/lib/pc-ui-dom/widgets/rich-text-editor.ts`; Playwright.

> Spec §RichTextEditor: renders ONLY the editing surface; toolbar is the app's job (composed from `Toolbar`+`ToolButton`+`MenuButton` calling the controller). Full `RichTextController` + `SelectionInfo`. **No ProseMirror view leak** (spec §"DOM seams"). `insertCustomBlock(payload)` + `onRenderCustomBlock(payload) → WidgetTree` for Page's fancytext/clipart (payload JSON-serializable so it round-trips through save/undo/collab).

- [ ] **Step 1: Host-realm impl** — grab a Box ref, build a ProseMirror `EditorView` with the basic+list schema + a custom node type for opaque custom blocks. Map the spec's `commands` enum to ProseMirror commands; serialize on `onChange` (`format: "html"` default, `"markdown"` via carried `marked`/a serializer).
- [ ] **Step 2: Controller** — implement every `RichTextController` method (`getHtml/getText/getSelection/setHtml/setText/execCommand/isCommandActive/isCommandEnabled/insertCustomBlock/focus/blur/selectAll/selectRange/undo/redo/canUndo/canRedo/find/findNext/findPrev/replace/replaceAll`). `isCommandActive` drives `ToolButton` active state.
- [ ] **Step 3: Custom blocks** — `insertCustomBlock(payload)` inserts a custom-node holding the JSON payload; the impl renders it by calling `onRenderCustomBlock(payload)` and mounting the returned widget tree at the node position; re-render on payload change; unmount on removal.
- [ ] **Step 4: Collab prop** — `collab:{yDoc,yText,awareness,undoManager?,cursorColor?}` wires `y-prosemirror` (`ySyncPlugin`+`yCursorPlugin`+`yUndoPlugin`) internally; remote cursors via `cursorColor` (default `cursorColorForPubkey`). Local-edit-only dirty gating (same principle as CodeEditor — remote applies don't flip dirty).
- [ ] **Step 5: Playwright (sandbox)** — type + bold/italic via controller `execCommand`; `isCommandActive("bold")` toggles a ToolButton; `insertCustomBlock({kind:"fancytext",...})` renders a custom widget; selection → `onSelectionChange`. Screenshot.
- [ ] **Step 6: Spec-page entry + commit** `feat(phase-6): RichTextEditor widget (ProseMirror + custom blocks + collab)`.

---

## Task 3: `AppBar` widget

**Files:** `js/lib/pc-ui/widgets/app-bar.ts`; test + entry.

- [ ] **Step 1: Failing test** — `AppBar` is a top action bar (used by document/full-page apps): leading slot + title + trailing actions; token-driven chrome. Distinct from `Toolbar` (which is a button cluster).
- [ ] **Step 2: implement → pass → spec-page entry → commit** `feat(phase-6): AppBar widget`.

---

## Task 4: Page app (rich text + custom blocks + collab)

**Files:** `js/apps/page/{manifest.ts,index.tsx,fancytext.ts,clipart.ts,share.ts}`; Playwright + PR-preview.

- [ ] **Step 1: Manifest** — `{ id:"page", title:"Page", icon:"page", fileIcon:"page", kind:"app", opens:["page"], creates:[{label:"Page", type:"page", defaultName:"Untitled Page", defaultRecord:{...}}], schemes:["page"] }`.
- [ ] **Step 2: App** — `DocumentWindow` per file; body = `AppBar`/`Toolbar` (bold/italic/headings/lists/align/color/link/image via the `RichTextController`) + `RichTextEditor`. `onRenderCustomBlock` dispatches by payload `kind` to `fancytext.ts` (SVG word-art — carry v1's generator) or `clipart.ts` (insert from `img/clipart/`). `markDocumentEdited` on local edits; save serializes HTML into the page record.
- [ ] **Step 3: Collab (`share.ts`)** — `Y.Doc`+`Y.Text`+`Awareness`; pass `collab` to `RichTextEditor` (y-prosemirror path); `CollabStatus` chip + "Share…" menu via `pc-os-widgets/collab`/`createCollabController`. This **extends Phase 4's CodeEditor binding to RichTextEditor.collab** (spec §Phase 6).
- [ ] **Step 4: Playwright (sandbox)** — create page, format text, insert fancytext + clipart custom blocks, save/reopen (custom blocks round-trip), Share mints a `page:join?...` link. Screenshot.
- [ ] **Step 5: PR-PREVIEW two-peer** — host + peer co-edit a Page; formatting + custom blocks + cursors sync. Screenshot two-peer.
- [ ] **Step 6: Commit** `feat(phase-6): Page app (rich text, custom blocks, y-prosemirror collab)`.

---

## Task 5: `Spreadsheet` widget

**Files:** `js/lib/pc-ui/widgets/spreadsheet.ts`; tests (cell-key/selection math) + Playwright.

> Spec §Spreadsheet: editable 2D grid; reactive sparse `cells: Map<"A1", CellSpec>`; formula bar (`showFormulaBar`, default true); cell-editor overlay (wraps `Input`); column/row resize; multi-cell selection; frozen panes; image-overlay layer; full `SpreadsheetController`. The **formula computation is the app's job** (Sheet supplies `display`); the widget renders `value`/`display`/`format` and drives editing/selection.

- [ ] **Step 1: Failing bun test** — pure helpers: `A1`↔`{col,row}` conversion; range expansion (`A1:B3` → cell list); selection-extension math (shift+arrow); visible-cell windowing (reuse ListView's 2D windowing). All pure.
- [ ] **Step 2: implement → pass.** Build the virtualized cell grid (Box tree with the windowing core), the cell-editor overlay (an absolutely-positioned `Input` over the focused cell; `startEdit`/`commitEdit`/`cancelEdit`), the formula bar (reflects + edits the focused cell's `value`), column/row resize handles (`onColumnResize`/`onRowResize`), frozen panes (`frozenColumns`/`frozenRows`), and the image-overlay layer (`overlays[]` with drag/resize via pointer-DnD). Implement the full `SpreadsheetController`.
- [ ] **Step 3: Playwright (sandbox)** — enter values in cells, edit via formula bar, multi-cell select with shift, resize a column, an image overlay drags. Screenshot.
- [ ] **Step 4: Spec-page entry + commit** `feat(phase-6): Spreadsheet widget`.

---

## Task 6: Sheet app (spreadsheet + Y.Map collab)

**Files:** `js/apps/sheet/{manifest.ts,index.tsx,formula.ts,share.ts}`; Playwright + PR-preview.

- [ ] **Step 1: Manifest** — `{ id:"sheet", title:"Sheet", icon:"sheet", fileIcon:"sheet", kind:"app", opens:["sheet"], creates:[{label:"Sheet", type:"sheet", ...}], schemes:["sheet"] }`.
- [ ] **Step 2: App** — `DocumentWindow` per file; body = `AppBar`/`Toolbar` (formatting, insert image) + `Spreadsheet`. Cell model is a reactive `Map<"A1", CellSpec>`; `onCellChange` updates it; **the formula engine** (`formula.ts`, carried from v1) computes each cell's `display` (dependency graph + recompute on change). Image inserts become `overlays`. Save serializes the cell map + overlays into the sheet record.
- [ ] **Step 3: Collab (`share.ts`)** — bind the cell map through `pc-os/yjs.createDocCollab({ appId:"sheet", scheme:"sheet", createBinding })`. The binding holds a `Y.Map` of cells: `seed()` copies the cell map in; `push()` diffs current vs last-pushed snapshot via `snapshotUnits`/`diffSnapshots`/`pushUnits` (writing only changed/removed cell keys — concurrent edits to different cells merge, same-cell is LWW); `observe()` applies remote cell changes back into the reactive map via `readUnits`. This is **the keyed-collection collab pattern** (spec §Phase 6 + §pc-os/yjs model-diff). `CollabStatus` chip + Share menu.
- [ ] **Step 4: Playwright (sandbox)** — enter `=A1+A2` formula → recomputes; format cells; insert an image overlay; save/reopen; Share mints a `sheet:join?...` link. Screenshot.
- [ ] **Step 5: PR-PREVIEW two-peer** — host + peer edit different cells concurrently (both land — merge), then the same cell (LWW); formula recompute propagates. Screenshot two-peer.
- [ ] **Step 6: Gate + commit** — tsc + bun test + lint green. Commit `feat(phase-6): Sheet app (Spreadsheet + Y.Map model-diff collab)`.

---

## Self-review (against spec §"Rollout → Phase 6")

- **RichTextEditor with `insertCustomBlock` (fancytext + clipart)** → Tasks 2, 4. ✓
- **Spreadsheet (editable grid + formula bar + image overlays)** → Tasks 5, 6. ✓
- **More form widgets / possibly AppBar** → Task 3 (AppBar). ✓
- **Document apps fully exercise DocumentWindow** → Page + Sheet both `DocumentWindow`-based (Tasks 4, 6). ✓
- **Collab beyond Y.Text — Page → RichTextEditor.collab (y-prosemirror)** → Task 4 Step 3. ✓
- **Sheet → createDocCollab + snapshotUnits/pushUnits/readUnits against Y.Map (keyed-collection)** → Task 6 Step 3. ✓

**New-vendoring note:** ProseMirror + y-prosemirror were not on main (only CodeMirror + y-codemirror were). Task 1 vendors them, keeping a single shared Yjs copy via a custom `build.mjs` (the y-codemirror pattern). This is the one phase that adds significant new vendored deps.

**Type-consistency:** `CellSpec`/`CellAddress`/`CellRange` (spec §Spreadsheet) are Sheet's single cell vocabulary, shared by the widget, the formula engine, and the collab binding. The collab binding keys the `Y.Map` by the same `"A1"` cell-key the reactive map uses, so `snapshotUnits` diffs align.

**Hand-off to Phase 7:** Calendar + Viewer + Hearts + Solitaire — Tabs (all 4 variants), CSS-keyframe card animation, Canvas primitive for PDF render, ListView thumbnails, and the Calendar→Mail invite-previewer plugin (the registry built in Phase 5).
