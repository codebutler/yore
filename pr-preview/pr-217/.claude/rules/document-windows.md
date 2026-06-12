---
paths:
  - "js/document-window.js"
  - "js/app-mount.js"
  - "js/follow-by-id.js"
  - "js/apps/text/**"
  - "js/apps/page/**"
  - "js/apps/sheet/**"
  - "js/apps/paint/**"
---

# Document windows — the shared file-backed-editor contract

File-backed editors (Page, Sheet, Text, Paint) share a system-level "document window" chrome and lifecycle defined in `js/document-window.js`. Opt in from the app's `mountWindow({...})` manifest; do not roll your own titlebar menu, draft folder, or unsaved-changes UI.

- **Opt in.** Pass `document: { type, appLabel, fileIcon, draftBody, open }` to `mountWindow`. Fields:
  - `type` — file-record type code (`'page'`, `'sheet'`, `'txt'`, `'image'`).
  - `appLabel` — human-cased dir segment under `/Home/Library/<AppLabel>/Drafts/` and `/Home/Documents/<AppLabel>/`. Stable identity — don't rename casually.
  - `fileIcon` — `px-` class for the title-bar file glyph (left of the label).
  - `draftBody` — body record or `() => body` for newly-created drafts (same shape as `vfs.write`).
  - `open(path)` — app's `show(path)` (called for New with the new draft path, and for Open/Recents/Duplicate with the chosen path).
- **Chrome.** `cb-window` stamps `.cb-title-icon` + `.cb-title-label` + `.cb-title-chevron` inside `.cb-title` when the `document` attribute is set. Single-click on the title opens the document menu (250ms-deferred so dblclick can pre-empt). Double-click on the label starts inline rename. Title is NOT uppercased — `text-transform: none` so filenames render as-typed. Apps must NOT construct titlebar UI by hand.
- **Caching.** Document apps mount with `instanceKey: <inode>` so the window cache is keyed by VFS id, not path — survives rename/move. `win.dataset.instanceKey` is the inode, and `currentPath(win)` resolves it on demand via `vfs.pathFor` (do not cache the path in app state for menu actions — the helper handles it).
- **Drafts.** New documents live at `/Home/Library/<AppLabel>/Drafts/Draft` (then `Draft 2`, `Draft 3`, …; gaps are reclaimed). Drafts persist for reload survival, but window ↔ draft is 1:1 — `restoreDrafts(documentCfg)` reopens every persisted draft at cold launch, and apps should only `createDraft(documentCfg)` if `restoreDrafts` returned 0. Don't pre-seed a scratch file; don't keep drafts around that aren't currently open.
- **Edited flag.** Apps MUST call `markDocumentEdited(win)` on the first user-driven content mutation (typically in the input/change handler — calls after the first are no-ops). This flag drives:
  - Red close-button tint (`data-dirty` attribute) — only flips on for *edited* drafts; saved files and untouched drafts stay clean.
  - Close behavior: untouched drafts hard-delete silently; edited drafts prompt "Delete this draft?" then `moveToTrash` on confirm.
- **Promotion.** Drafts auto-promote out of `/Drafts/` into `/Home/Documents/<AppLabel>/<name>` when the user renames them inline or picks "Save…" from the menu. After promotion `isDraftPath` returns false and the close flow reverts to the default hide (no delete prompt). Saved files rename in place.
- **Recents.** Maintained per-app in `localStorage` under `cb.document.recents:<AppLabel>` (top 10, deduped). Auto-noted from the `followById` subscription whenever a window's path resolves to a non-draft location. Surfaced as a submenu in the document menu.
- **Cross-app rename detection.** Apps subscribe to `followById(inode, { onPath, onGone })` from `js/follow-by-id.js` so that external Filer renames/moves propagate. `onPath` must update both `win.setAttribute('label', …)` AND `.cb-title-label.firstChild.nodeValue` so the rendered titlebar text reflows. `onGone` hides the window. The document helper's own `installDocumentDirtyTracking` uses the same hook to recompute `data-dirty` on path changes.
- **Wiring (handled by `app-mount.js`).** When `manifest.document` is set, app-mount stamps the chrome attributes, wires the click→menu handler (with 250ms single/double disambiguation + edit-mode guard), and calls `installDocumentClose`, `installDocumentRename`, `installDocumentDirtyTracking`. Apps don't call these directly.
- **Window close hooks** (generic, on `cb-window`): `win._closePrompt(win) → bool` is authoritative when set (skips the generic dirty-cluster check); `win._closeAction()` overrides the hide step entirely. The document helper sets both; apps using a document config should NOT also set these.
- **Reference apps.** `js/apps/text/index.js` is the minimal template — mounts the shared `createCodeEditor` (`language: null` for plain), wires `onUserEdit → markDocumentEdited` so only LOCAL edits flip the dirty flag (remote yCollab applies don't, since the editor's onUserEdit gates on a CM `userEvent` and ySync dispatches carry none), follows the inode via `followById`. Page/Sheet/Paint follow the same shape with their own body persistence.
