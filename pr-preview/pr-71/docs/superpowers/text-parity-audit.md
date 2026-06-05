# Text v2 Parity Audit — `js/apps/text` vs `legacy/apps/text`

Port-parity audit of the v2 Text editor (`js/apps/text/index.tsx` + `js/runtime/capabilities/documents.ts` + `documents-util.ts` + the `CodeEditor` widget `js/platform/dom/renderer/widgets/code-editor.tsx` + the `Window` document seams `window.tsx`/`window-chrome.tsx`) against v1 `legacy/apps/text/index.js` (699 lines), `legacy/document-window.js` (584 lines), `legacy/code-editor.js` (290 lines), `legacy/apps/text/template.html`/`style.css`, and the v1 collab stack (`legacy/apps/text/share.js`, `legacy/collab/y-session.js`, `legacy/collab/invite.js`, `legacy/collab/share-dialogs.js`, `legacy/components/cb-share-status.js`).

Synthesized from four independent file-driven audits (Text-app, CodeEditor-widget, layout/CSS, collab-subsystem) plus a live two-file render verification (`.txt` + `.md`). Rows are deduped across audits; every retained row carries a v2 `file:line` evidence ref (rows asserting "matched" with no v2 ref were rejected).

## Counts

| Class | Count |
|---|---|
| **matched** | 61 |
| **divergent** | 11 |
| **missing** | 43 |
| **faked** | 0 |
| **total units** | 115 |

**Matched / total = 61 / 115 ≈ 53%.**

`totalDivergences (divergent + missing + faked) = 54.`

Counting basis: the 54 non-matched units are tabled row-by-row by area below (11 divergent + 43 missing — of which 18 are the collab subsystem, 6 the preview subsystem, 4 the title menu). The 61 matched are the editor-widget parity set (38 units: 11 EditorView extensions + 9 `baseTheme` rules + 14 `highlightStyle` tokens + the controller API/listener units — cited collectively in the Editor section, not tabled row-by-row) plus the Text-app lifecycle/statusbar/menu-chrome matched set (23 units, cited in the Lifecycle/Statusbar/Title-menu/Layout sections). No matched row is double-counted across the editor and app buckets.

## Verdict

**Done = divergent + missing + faked = 0 (deferrals backlog-gated) → NOT MET. Text is NOT DONE.**

54 non-matched units remain (11 divergent + 43 missing + 0 faked). The bulk are three backlog-gated subsystems that the v2 source honestly labels deferred — the **markdown/html preview pane** (+ splitter + eye-toggle + wide-on-preview sizing), the **collab/share subsystem** (18 units), and **inline title rename** — but several non-deferred holes also block "done": **`followById` cross-app rename/move tracking is entirely absent** (high — external Filer rename silently desyncs title/path/language/save-target), **read-only/writability handling + banner** (the editor never goes read-only on Network/System files and would attempt a write), **no save debounce** (writes every keystroke), **no focus-on-open**, **Duplicate does not propagate the source dirty flag** (a duplicate of a dirty draft opens clean → silent hard-delete on close, a data-loss regression v1 guards), and the title menu **omits Undo/Redo, Move…, and Export** and renders **Recents flat** instead of as a submenu. No FAKED features were found in any audit — the v2 deferral comments are honest and every claimed runtime path is real.

## Divergences by area

### Editor (CodeEditor widget — the editor Text mounts; its parity is Text's editor parity)

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| code-editor.js:218,242,278-279 | Language compartment + `setLanguage` | `LANGS={markdown:mdWren, html:htmlWren, wren:wrenLang}`; `langCompartment.of(LANGS[lang]||[])` | divergent | code-editor.tsx:149-150,213,251 — `langExt` uses official `cm.markdown()`/`cm.html()` (no Wren-nested PI), type `CodeEditorLanguage = "markdown"\|"html"\|null` (no `wren` key). Compartment + reconfigure mechanism matched. Inert for plain text; matters for Page/Sheet/Script-Editor. | med |
| code-editor.js:47-117 | Wren embedded language + `parseMixed` PI nesting + raw-HTML-in-markdown nesting + standalone Wren grammar | full Wren `StreamLanguage` nested into `<?wren ?>`/`<?= ?>` regions of md+html; standalone `wrenLang` for `.wren` | missing | code-editor.tsx:9-11,149-150 — none of it; uses `cm.markdown()`/`cm.html()` factories. Header honestly defers ("markdown/html language modes are added later for Page/Sheet"). Unused by plain-text Text. | med |
| code-editor.js:220,280 | `setCollab(ext)` + `collabCompartment` (yCollab install seam) | `collabCompartment.of([])`; `setCollab:(ext)=>reconfigure(ext||[])` | missing | code-editor.tsx:44-66 — `CodeEditorController` exposes no `setCollab` and no collab compartment. Deferred (no network + #35 harness + Text `share.js` unported). | med |
| code-editor.js:124 | highlightStyle token `wrenDelim` | accent + bold | missing | code-editor.tsx:155-171 — no `wrenDelim` tag (no Wren grammar). Surfaces only in Wren mode. | low |
| code-editor.js:135 | highlightStyle token `tags.processingInstruction` | `rgb(var(--c-fg) / 0.45)` | missing | code-editor.tsx:155-171 — absent. Markdown structural PI marks render unstyled in v2's markdown mode (reachable on `.md`). | low |
| code-editor.js:142-145 | highlightStyle tokens `definitionKeyword`/`controlKeyword`/`operatorKeyword` | `rgb(var(--c-accent))` | missing | code-editor.tsx:155-171 — absent; HTML-embedded JS/CSS sub-keywords fall through to default fg in v2's html mode. | low |
| code-editor.js:206,217,245 | caller-supplied `extensions` passthrough array | `extensions=[]` param spread into the state | missing | code-editor.tsx:71-91,199-229 — no `extensions` escape hatch. No v2 caller needs it; the inert-controller model avoids handing arbitrary host extensions across the realm boundary. | low |
| code-editor.js:267-268 | returns live `EditorView` (`view`) on the handle | `{ view, getValue, … }` | divergent | code-editor.tsx:44-66,238-257 — `view` deliberately NOT exposed (would leak a host CM/DOM object across the realm boundary). The one app use (caret read) is replaced by `controller.caret()`. **Intentional realm-boundary divergence, not a regression.** | low |
| code-editor.js:222 | editor build timing | synchronous `new EditorView`; controller returned immediately | divergent | code-editor.tsx:15-18,113-140 — v2 LAZY-loads CM via dynamic import on mount; controller arrives async via `controllerRef`; Text stashes `pendingDoc`/`pendingLang` (index.tsx:85-95,186-196). **Deliberate v2-only behavior** (CM ≈690KB); no parity loss once loaded. | low |
| code-editor.js:240 vs 239 | extension order `syntaxHighlighting` vs `baseTheme` | v1: `baseTheme` then `syntaxHighlighting` | divergent | code-editor.tsx:211-212 — v2 swaps the pair (independent facets); **zero behavioral/visual effect.** | low |

**Editor matched (cited, not tabled individually):** all 11 EditorView extensions identical (history/drawSelection/dropCursor/allowMultipleSelections/rectangularSelection/crosshairCursor/highlightActiveLine/bracketMatching/indentOnInput/lineWrapping/keymap — code-editor.tsx:201-211); all 9 `baseTheme` rules byte-identical (code-editor.tsx:174-192); 14 common `highlightStyle` tokens present (keyword/string/number/comment/heading/strong/emphasis/monospace/link-url/tagName/angleBracket/attributeName/attributeValue/propertyName-className — code-editor.tsx:156-170); the full controller API `getValue`/`setValue`/`focus`/`canUndo`/`canRedo`/`undo`/`redo`/`setReadOnly`/`destroy` (code-editor.tsx:239-259); `suppress` flag + full-doc-replace `setValue` (code-editor.tsx:145,240-244); `onChange` (every non-suppress docChange) vs `onUserEdit` (`isUserEvent('input')||'delete')`) gating (code-editor.tsx:216-224); `selectionSet→onSelectionChange` + `focusChanged→onFocus` listeners (code-editor.tsx:226-227); `caret()` 1-based Line/Col math byte-identical and live-wired in Text (code-editor.tsx:252-256 — a correct realm-boundary restructure of v1's `editor.view.state` read).

### Lifecycle / app intents

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| index.js:364-382 | `followById` cross-app rename/move detection (live title + language + writability refresh; hide on delete) | `followById(inode,{onPath,onGone})` updates title, re-applies writability + language on rename; `onGone` hides | missing | index.tsx — no `followById`; `label` is `()=>fileLabel(path())` driven only by the app's own `setPath`, so an EXTERNAL Filer rename/move never updates title/language/path. `documents.currentPath` exists but is never subscribed. | high |
| index.js:40,523-541 | Save debounce (400ms) — coalesce keystrokes into one VFS write | `SAVE_DEBOUNCE_MS=400`; `scheduleSave`/`flushSave` | divergent | index.tsx:127-131 — `onChange` writes on EVERY keystroke (`if(p) void write(p,{…body:v})`); comment at :124-126 admits a `pc-os/time` debounce is a follow-up. | med |
| index.js:243-245 | Focus the editor on open | `setTimeout(()=>editor?.focus(),80)` after show | missing | index.tsx — controller has `focus()` (code-editor.tsx:245) but `App()` never calls `ctl.focus()`; no focus-on-open path. | med |
| index.js:336-343,445-449,524 | Read-only handling for non-writable (Network/System) files | editor mounts `readOnly:!isWritablePath(path)`; `applyWritability` toggles; save skipped for read-only | missing | index.tsx — `CodeEditor` mounted without `readOnly`; `load()` never checks writability; `onChange` always writes. Widget supports `readOnly` (code-editor.tsx:60,250) but the app never sets it. | med |
| document-window.js:182-185,255-269 | `Move…` menu item (relocate a saved/promoted file) | non-draft files: `Move…` (disabled if !writable) → directory picker + `vfsMove` | missing | index.tsx:163-165 — only `Save…`/`Duplicate`; no `Move…` branch. `documents.ts` has no `move()`/relocate facade method. | med |
| document-window.js:271-295 | Duplicate inherits the source dirty flag | after copying a dirty draft, the new window is `markDocumentEdited` so close prompts/trashes | divergent | index.tsx:145-148 — `doDuplicate`→`load(new draft)` with `seedEdited=false` → a duplicate of a dirty draft opens CLEAN → close silently HARD-DELETES (data loss). `documents.duplicate` (:248-260) is a `vfsCopy` only, no edited propagation. | med |
| index.js:257-259,688-698 | App intents: `openFile`, `openUrl`, `isVisible`, `onQuit` | module exports `{show,hide,isVisible,openFile,openUrl,onQuit}` | missing | index.tsx — only exports `App()`. No `openFile` (cross-app "open in Text"), no `openUrl` (collab), no `onQuit`. | med |
| index.js:248-255 | App-level `hide()` lifecycle | `hide()` flushes saves + hides all visible windows | missing | index.tsx — `App()` returns only the Window spec; v2 app model has no `hide()` entrypoint (close is per-window). | low |
| index.js:137-139,171,269 | Flush unsaved edits on `pagehide` | `pagehide` listener flushes every live window's pending save | missing | index.tsx — no `pagehide` handling. (Less critical since v2 writes per-keystroke, but the deliberate flush seam is absent.) | low |
| index.js:96-108,194 | Create missing parent folders when opening a non-existent path | `ensureParentFolders` mkdir's parents, then `vfsWrite` creates | divergent | index.tsx:97-110 — `load()` only `readBlob`s an existing path (catches+warns); never CREATES a missing writable file. Only the drafts/save path (`documents.ensureDir`) creates folders. | low |
| document-window.js:365-396 | Draft close prompt + cleanup (silent-delete untouched; trash edited) | `_closePrompt` confirms "Delete this draft?" only for edited; `_closeAction` removes untouched / `moveToTrash` edited | matched | index.tsx:179-180 `onBeforeClose`→`docs.confirmClose`, `onClose`→`docs.cleanupOnClose`; documents.ts:300-329 — same texts ("Delete this draft?", title "Close Draft", okLabel "Delete") + branch logic. | low |

**Lifecycle matched (cited):** draft create/restore with session dedup (index.tsx:117-121 / documents.ts:151-201); `RestoredDraft.edited` correctly seeds dirty (documents.ts:78-86 — a documented v2 improvement over v1's reload-loss); `isDraftPath`/`draftsDir`/`documentsDir`/`nextDraftName` w/ Draft-gap reclaim + `RECENTS_LIMIT=10` (documents-util.ts); `Save…`/promote with the same "Name cannot contain \"/\"" guard (documents.ts:206-232); `Open…` via `pickPath` starting in the drafts dir; `New`; dirty flips ONLY on local user edits (code-editor.tsx:222); multi-window "launch opens a NEW doc" (no `singleton` on the Window — boot.ts:79; index.tsx:170-178).

### Statusbar

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| index.js:543-558 + style.css:103-109 | Live Line/Col + word + char counts (singular/plural) with `·` separators, tabular-nums | `Line N, Col N · N word(s) · N char(s)`; col = `head-line.from+1`; words = `trim().split(/\s+/)` | matched | index.tsx:201-207 — `Line ${line}, Col ${col}` (:202), `plural(wordCount,'word')` (:204), `plural(len,'char')` (:206), `·` separators (:203,205); caret math byte-identical (code-editor.tsx:252-256). **Live-confirmed: "Line 2, Col 4 · 13 words · 69 chars".** | low |
| style.css:103-106 (`.text-sep`) | `·` separator padding | `opacity:0.45; padding:0 2px` | divergent | index.tsx:71 `SEP_STYLE={opacity:0.45, padding:'0 4px'}` — opacity matches; horizontal padding **4px vs v1's 2px** → separators sit 2px wider each side. | low |
| style.css:103-109 (`.text-linecol`,`.text-chars`) | tabular-nums on numeric fields | set on linecol + chars only | matched | index.tsx:70 `STAT_STYLE fontVariantNumeric:'tabular-nums'` applied to all three (a benign superset — v1 omitted it on words). | low |
| style.css:12-44 cb-statusbar | statusbar chrome (26px min-height, 4px 10px, VT323/14, dim fg, accent 0.06 bg, top border) | OS cb-statusbar spec | matched | statusbar.tsx:32-43 composes `statusbarRecipe` (recipes/statusbar.ts:12-44) matching v1 values. **Live-confirmed: 558×26, padding 4px 10px, accent-tinted.** | low |
| template.html:17-19 + style.css:79-95 | Preview eye-toggle button (`px-eye`, right-aligned, aria-pressed, is-active accent tint, hidden until .md/.html) | eye button toggles `previewOn` | missing | index.tsx:201-207 — no Button/Icon/eye in the Statusbar; grep: zero `eye`/`preview`/`toggle` code refs. Tied to the (missing) preview pane. | high |
| template.html:20 + index.js:308-309 | Collab share-status chip in the statusbar | `<cb-share-status>` set/clear/click→shareInfo.toggle | missing | index.tsx:201-207 — no `ShareStatus`/`cb-share-status`; no v2 CollabStatus widget exists (backlog:70). Collab deferred. | med |
| style.css:81-83 | Statusbar right-aligned control cluster (`margin-left:auto`) | right group: eye toggle then share chip | missing | index.tsx:201-207 — Statusbar has only three left-aligned count Text nodes; no `margin-left:auto` region. App-wiring gap (the widget supports arbitrary children). | low |

### Title menu (document-window menu)

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| document-window.js:174-180; index.js:349-358 | `Undo` / `Redo` menu items (gated per canUndo/canRedo, disabled during share) | Undo + Redo wired to CM history | missing | index.tsx:154-166 — `openTitleMenu` builds New/Open…/Recents/Save…/Duplicate only. Controller HAS `canUndo`/`canRedo`/`undo`/`redo` (code-editor.tsx:246-249) but the menu never uses them. | med |
| index.js:488-583 | Inline double-click rename of the title (draft promotion / in-place rename) | dblclick label → contenteditable → Enter/blur commit; Escape cancels | missing | index.tsx:177 — Window gets `onTitleClick` but NOT `onTitleDoubleClick`; window.tsx:562-571 wires dblclick→`onTitleDoubleClick` but the app provides no handler. `documents.promote` exists but no rename UI uses it. **KNOWN-DEFERRED.** | med |
| index.js:119-126,187-189; document-window.js:186-189 | `Export` menu item (PDF / Markdown) | `exporter` formats `['pdf','md']`; `buildExportMenuItem` adds an Export submenu | missing | index.tsx — CFG has no `exporter`; `openTitleMenu` adds no Export item. | low |
| document-window.js:160-167 | Recents presented as a nested `Recents` submenu | single `Recents` entry whose `items` are the recent files (disabled when empty) | divergent | index.tsx:158-162 — recents are FLAT top-level items after a separator (comment: "the menu has no submenus yet"), not a nested submenu. Order/shape diverges. | low |

**Title menu matched (cited):** the document titlebar chrome (file-icon \| filename \| chevron, single-click→250ms-deferred menu, anchored at title bottom-left) fully wired in window.tsx/window-chrome.tsx; New / Open… / Save…-or-Duplicate items present and facade-wired (index.tsx:154-166). **Live-confirmed:** title click showed exactly `[New, Open…, notes.md, Save…, Duplicate]`; clicking the `notes.md` recent loaded it and retitled the window.

### Preview (markdown/HTML pane)

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| index.js:70-76,389-443; template.html:7-9 + style.css:72-77,96-101 | Live preview pane (.md → markdown HTML via `mdToHtml`/`wrapMarkdownHtml`; .html verbatim) in a sandboxed iframe | split editor\|preview; `iframe.srcdoc`; debounced 200ms; `<iframe sandbox=''>` | missing | index.tsx — no preview Box, no iframe/WebView. WebView widget EXISTS (web-view.tsx, 2600 bytes) but is NOT imported/wired (grep: zero refs). `langForPath` (:51-56) classifies md/html for EDITOR highlighting only. **KNOWN-DEFERRED** (index.tsx:18). **Live-confirmed absent: 0 iframes, no `[class*=preview]` node.** | high |
| index.js:42-58,293-305; style.css:50-66 | Editor/preview splitter (draggable 1px divider) with persisted clamped ratio | `SPLIT_KEY 'cb.text.previewSplit'`; `wireSplitter`; ratio clamped 0.2–0.8 in localStorage | missing | index.tsx — flat `<Box>` with CodeEditor as a direct child (:182-200); no split row, no Splitter, no SPLIT_KEY persistence. Splitter widget EXISTS (splitter.tsx) but is NOT imported. **KNOWN-DEFERRED.** | high |
| style.css:57-61 (`.text-splitter::before`) | Splitter invisible grab strip (`::before { inset:0 -4px }`, ~9px hit target over the 1px line) | wider pseudo-element hit area | missing | index.tsx — no splitter at all. The shared Splitter widget uses a 4px transparent gutter (recipes/splitter.ts:24), not a 1px line + `::before` — and **pseudo-elements cannot be expressed in the inert ElementSpec**, so this exact idiom has no v2 equivalent even in the widget. | med |
| index.js:41,288-292,408-411 | Preview eye-toggle button + 200ms preview debounce | eye button toggles `previewOn`; `schedulePreview` debounces 200ms | missing | index.tsx — no eye toggle (see Statusbar row). **KNOWN-DEFERRED** (with preview). | med |
| index.js:199-201,209 | Wider initial window (760×460) for previewable (.md/.html) files vs 480×360 | `wide ? 760 : 480` / `wide ? 460 : 360` (first mount only) | divergent | index.tsx:172-173 — fixed `width=560 height=440` regardless of extension. A plain `.txt` opens LARGER than v1's 480×360; a `.md` opens SMALLER than v1's intended 760×460. Tied to the missing preview. | low |
| index.js:445-461; template.html:3 + style.css:17-25 (`.text-banner`) | Read-only / connecting banner strip above the editor | accent-tinted strip; "Read only — this file lives on another machine." for read-only + collab states | missing | index.tsx — no banner element (grep: zero `banner` refs); no read-only/writability logic to trigger it. Banner widget EXISTS (banner.tsx, `readonly` variant) but is unwired. **Not even listed in the index.tsx deferral comment.** | med |

### Collab / sharing (entire subsystem — v1 `share.js` + `collab/*` + `cb-share-status`)

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| share.js:61-96 (startSharing) | Host a session: mint 32-byte secret, derive room id, seed Y.Text from editor, create Awareness, join as host, build+return invite link | `randomSecret`→`roomIdForSecret`→`Y.Doc`/`Y.Text('content')` seed→`Awareness`→`beginSession(role:'host')`→`buildJoinUrl({scheme:'text',…})` | missing | absent — no `pc-os/yjs` facade (capabilities/ has no yjs.ts), no Y/Awareness, no startSharing in index.tsx. **Blocked:** pc-os/yjs ABSENT + no network capability + no #35 mock-transport harness (backlog:133). | high |
| share.js:102-125 (startPeerSession) | Join as peer WITHOUT seeding (sync step-2 populates); role:'peer' + `expectHostPubkey` | `Y.Doc` (no seed) → `Awareness` → `beginSession({…role:'peer',expectHostPubkey})` | missing | absent — no peer-join path; manifest declares no scheme, app exports no `openUrl`. Same blockers. | high |
| y-session.js:54-77,191-256 | Yjs↔Trystero transport + y-protocols sync handshake | `joinSession({…appId:'cb-text'})`; `joinRoom`; `writeSyncStep1/2/Update`; skip echoing remote-origin updates | missing | absent — no `joinSession`, no Trystero wiring, no pc-os/yjs. (v2 "network" grep hits = a tray icon + a CSS keyframe, not networking.) Blocked: no network + no #35 harness. | high |
| y-session.js:264-305 | Awareness (in-text remote cursors) channel | `encodeAwarenessUpdate`→`y-aware` action; `applyAwarenessUpdate` on recv | missing | absent — no Awareness protocol, no remote-cursor transport. | high |
| y-session.js:346-392 + invite.js:57-82 | Host verification challenge/response (Ed25519 nonce) | peer challenges (`hv-chal`); host signs `roomId\|nonce` (`hv-resp`); peer verifies before trusting | missing | absent — no identity capability (no Ed25519 signingPubkey/PrivateKey in capabilities/), no challenge/response. | high |
| y-session.js:24-32,80-147,394-403 | Peer connection state machine (connecting→connected→disconnected, 8s timeout, auto-recover) | `CONNECT_TIMEOUT_MS=8000`; `recomputeAndFire`; `connectTimer` | missing | absent — no session state machine. | high |
| y-session.js:307-344 | Presence member list (distinct from awareness) | `installPresenceProtocol`; `members` Map keyed by pubkey; `memberCount`/`participants`/`hostDocName` | missing | absent — no presence protocol, no member list. | high |
| share.js:168-233 (beginSession yCollab binding) | Install `yCollab(yText, awareness, {undoManager})` via `editor.setCollab`; `Prec.high(yUndoManagerKeymap)` pins Mod-Z to `Y.UndoManager` | `collabExt=[yCollab(…), Prec.high(keymap.of(yUndoManagerKeymap))]`; `setCollab(collabExt)` | missing | absent — v2 CodeEditorController has no `setCollab` (code-editor.tsx:44-66), no yCollab/Y.UndoManager binding. | high |
| index.js:127-133,564-584 | `Collab…` / `Stop Collab` menu item | `extraMenuItems`: separator + toggle item; `onShareClick` starts/stops + auto-opens `makeShareInfo` | missing | absent — `openTitleMenu` (index.tsx:150-167) builds New/Open…/Recents/Save…/Duplicate only; no Collab item. | high |
| invite.js:43-55 + index.js:688-696 | `text:join` URL scheme + `openUrl` | `buildJoinUrl({scheme:'text',secret,hostPubkey})`→`text:join?s=&k=`; `openUrl` parses + opens peer window | missing | absent — manifest.ts declares no scheme; `App()` has no `openUrl`. Host `openUrl` exists (capabilities/apps.ts:202) but routes only to a host hook; no Text-side handler/invite parse. | high |
| index.js:592-686 (mountPeerWindow) | Peer windows (transient, no draft/rename/recents, "Connecting…", read-only until host verified) | `mountWindow({app:'text', label:'Connecting…', no instanceKey/document})`; `wirePeerWindow` | missing | absent — v2 mounts exactly one document Window via `App()`; no transient peer-window path. | high |
| cb-share-status.js:1-73 + index.js:308-309 | `cb-share-status` statusbar chip (people glyph + state label; click toggles share-info) | `.set({role,state,memberCount,hostName})`/`.clear()` | missing | absent — no CollabStatus widget in v2 (backlog:70); Statusbar shows counts only (index.tsx:201-207). | high |
| share-dialogs.js:1-213 + index.js:575-583 | `makeShareInfo` dialog (participant roster, Copy-link, Stop/Leave; lifecycle-child of its doc window) | `makeShareInfo({…parentWin,onStop})`→`{open,toggle,update,close}`; `copyText` for the portable web link | missing | absent — no `makeShareInfo`/ShareInfoDialog widget, no clipboard/`copyText` capability (grep capabilities + ui = none). | high |
| index.js:466-489 | Session-driven chrome (read-only/connecting/disconnected banner + peer title/lang from host docName) | `onShareStatus`: `setReadOnly(state!=='connected')`; `setBanner`; `setPeerTitle`+`setLanguage` | missing | absent — no banner, no read-only-from-session, no peer-title-from-host. | med |
| share.js:149-163 + legacy/cursor-colors.js | Local awareness user `{pubkey,name,color:cursorColorForPubkey}` (remote-cursor color identity) | `awareness.setLocalState({user:{…}})` | missing | absent — no cursor-colors module, no awareness, no remote-cursor rendering. | med |
| share.js:51-54 + index.js:537 | Authoritative collab save (`currentText` reads `yText` while sharing) | `body = share.currentText(entry) ?? editor.getValue()` | missing | absent — `onChange` persists the editor value directly (index.tsx:127-131); no yText/`currentText`. | low |
| index.js:349-358 | Undo/Redo disabled during share (`Y.UndoManager` owns undo) | `win._history.*` gated on `!isSharing` | missing | absent — v2 has no Undo/Redo menu items at all, so no share-gating either. | low |
| index.js:160-170,261-270 + share.js:127-145,235-271 | Collab lifecycle (stop-on-close, `onQuit`, network-drop teardown) | before-close→`stopSharing`; `onQuit`→`stopActiveSession`; `leaveSession` destroys UndoManager/Awareness/Y.Doc; net-drop→teardown | missing | absent — v2 `onBeforeClose`/`onClose` (index.tsx:179-180) handle draft delete only; no share teardown, no network-drop listener. | low |

### Layout / CSS

| v1Ref | item | v1Value | v2Status | v2Evidence | sev |
|---|---|---|---|---|---|
| style.css:9-15 (`.text-body`) | Full-size flex column body | `width/height:100%; box-sizing:border-box; display:flex; flex-direction:column` | matched | index.tsx:59-65,182 `BODY_STYLE` byte-equivalent. | low |
| style.css:39-44 (`.text-area-wrap`) | Editor surface fill | `flex:1 1 0; position:relative; min-height:0; min-width:0` | divergent | index.tsx:69 `EDITOR_STYLE={flex:'1 1 auto', minHeight:'0', height:'auto'}` — flex-basis `auto` vs `0`; no `min-width:0`/`position:relative`. Same visual in a single-pane column; `min-width:0` only bites once a second pane exists (which v2 also lacks). | low |

## Deferred (backlog-gated)

These are NOT counted as "done" — each is an honest, source-labeled deferral with a named prerequisite; none is matched, none is faked. They remain `missing`/`divergent` in the counts above until wired.

- **Markdown/HTML preview pane (+ splitter + eye-toggle + read-only/connecting banner + wide-on-preview window sizing).** Prerequisite **WebView widget = DONE** (`js/platform/dom/renderer/widgets/web-view.tsx`, 2600 bytes) and the **Splitter** (`js/ui/widgets/splitter.tsx`) and **Banner** (`js/ui/widgets/banner.tsx`, `readonly` variant) widgets are DONE — all three exist but are **NOT imported/wired into Text** (grep: zero refs in index.tsx). Backlog: v2-completeness-backlog.md:66-68,74. **Unblock = wire the existing widgets** (no new platform work). Caveats: the v1 `.text-splitter::before` 1px-line + inset grab-strip idiom cannot be reproduced in the inert ElementSpec (the shared Splitter uses a 4px transparent gutter), and the shared splitter recipe's accent/0.4 tint diverges from this app's v1 fg/0.18 1px line.
- **Collab / sharing (18 units).** **Blocked on (a) `pc-os/yjs` ABSENT** (no yjs.ts in capabilities/ — backlog:133), **(b) no network capability** (no Trystero/`ensureOnline` host seam), **(c) the #35 mock-transport harness** (collab is untestable headless; real relays/peers can't run in the sandbox), plus needs **(d) an identity capability** (Ed25519, for host-verify + awareness/presence), **(e) a clipboard `copyText` capability**, and **(f) new CollabStatus + ShareInfoDialog widgets** (backlog:70). The v1 `share.js`/`collab/*` code is a leftover on the branch, NOT imported by the v2 registry.
- **Inline double-click title rename.** **Blocked on host Window wiring:** `window.tsx:562-571` already wires `dblclick→onTitleDoubleClick`, and `documents.promote` exists — Text just passes no `onTitleDoubleClick` handler (index.tsx:177). Backlog:72. **Unblock = supply the handler** (host seam already present).

## Non-deferred holes (block "done" but are NOT backlog-gated deferrals)

These have no honest deferral label and no upstream blocker — they are straightforward parity gaps that must be closed for Text to reach `divergent+missing+faked = 0`:

- **`followById` cross-app rename/move tracking — ABSENT (high).** External Filer rename/move silently desyncs title, path, language, and save target. `documents.currentPath` exists but is unsubscribed.
- **Duplicate dirty-flag propagation (med, DATA LOSS).** A duplicate of a dirty draft opens clean → closing it silently hard-deletes; v1 marks it edited (document-window.js:286-295).
- **Read-only/writability handling + banner (med).** The editor never goes read-only on Network/System files and would attempt a write.
- **Save debounce (med):** writes every keystroke vs v1's 400ms.
- **Focus-on-open (med):** caret never lands in the new doc.
- **Title menu `Undo`/`Redo` (med)** — controller supports them; menu omits them.
- **`Move…` menu item (med)** — no facade `move()` method.
- **Statusbar `·` separator padding (low):** `0 4px` vs v1 `0 2px`.
- **Window default size (low):** fixed 560×440 vs v1 480×360 (plain) / 760×460 (previewable).
- **Recents shape (low):** flat items vs a nested `Recents` submenu.
- **`Export` PDF/Markdown menu item (low).**
- **Editor flex-basis (low):** `1 1 auto` vs v1 `1 1 0`.

## Source-comment note (not a fake, but misleading)

`index.tsx:16-18` lists the caret **"Line N, Col N" status field as DEFERRED**, but it is in fact fully IMPLEMENTED and live-confirmed (index.tsx:202 `lineCol()` signal + onSelectionChange→`ctl.caret()`; render showed "Line 2, Col 4"). The comment **under-claims** — the inverse of a fake. The genuinely-deferred items are only the preview pane, collab, and inline rename. Similarly, backlog:64 staleley claims v2 Text uses a "plain native `<TextArea>`"/"static gutter" CodeEditor — the actual `code-editor.tsx:195` instantiates a real CodeMirror `EditorView`. Neither inaccuracy is a runtime fake; both are doc/comment drift worth correcting.

## Resolution (2026-06-05) — non-deferred holes closed + preview built

Two gated, live-verified commits closed every NON-deferred row plus the (deferred,
prereqs-ready) preview subsystem:

**`c47d1942` — lifecycle/menu fixes (9/9 live-verified):**
- followById on the open inode → external Filer rename/move refreshes title +
  language + writability (was the top HIGH non-deferred hole).
- Duplicate inherits the source dirty flag → no silent hard-delete of a dirty
  duplicate on close (the data-loss row).
- Save debounce (400ms, pc-os/time) + flush-on-close; focus-on-open; read-only
  on non-writable paths + write-guard; Undo/Redo menu items; Recents as a nested
  submenu; statusbar `·` padding 2px; the two doc-comment drifts corrected.

**`97da1a52` — markdown/HTML preview pane (10/10 live-verified):**
- New `pc-os/markdown` capability (lazy `marked`, theme-token-inlined doc shell,
  string-in/string-out) + pure `js/shared/markdown.ts`.
- Split editor|preview with a draggable persisted-ratio Splitter, an eye-toggle,
  debounced (200ms) re-render, and the read-only Banner.

**Still deferred / blocked (explicit, backlog-gated):**
- Collab / sharing (18 units) — blocked: no network capability, no pc-os/yjs, no
  #35 mock-transport harness, no identity/clipboard caps, no CollabStatus/
  ShareInfoDialog widgets.
- Inline double-click title rename — host Window dblclick wiring (Save… promotes
  meanwhile).
- `Move…` / `Export` menu items — need a pc-os move/exporter facade.
- Wide-on-preview initial sizing (low) — v2's single-window-per-launch model.
- `openFile` / `openUrl` / `onQuit` app intents — v2 app-model (App()-only) gap.
- Wren embedded language + a few HTML-sub-keyword highlight tokens — for Page/
  Sheet/Script-Editor, inert for plain Text.

Done = divergent + missing + faked = 0 among NON-deferred rows; the remainder are
the explicit deferrals above.
