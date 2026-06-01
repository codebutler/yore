# pc-ui v2 — Phase 4: Text editor + Collaboration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 5 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 4; §"DocumentWindow"; §"CodeEditor"; §"Webview"; §"Real-time collaboration"; §"pc-os/yjs"; §"pc-os/network"; §"pc-os-widgets/collab"; §"Slot kinds → join"; §"App lifecycle").
>
> **Assumes Phases 0–3 landed:** sandbox + renderer + emotion + lint (P0); primitives + foundation + `Window`/`AppRoot` (P1); Sidebar/Toolbar/Statusbar/Tree/ListView/Dialog/FormField/Menu/Popover + `pc-os/vfs`/`dialog`/`files`/`intent`(partial) + popup registry (P2); `pc-os/storage` (P3).

**Goal:** Ship the Text editor — the **first document app and first collaboration app** — proving end-to-end: the `DocumentWindow` save/draft/dirty/rename/recents lifecycle, the `CodeEditor` widget (wrapping carried CodeMirror, plain-language mode), the `Webview` markdown-preview pane (exercising the **sole DOM seam**, `onLoad`), and the **entire `pc-os/yjs` collab pipeline** — `Y.Doc`+`Y.Text`+`Awareness`, `joinSession` host+peer, invite mint/parse + host-key verification, the `CodeEditor.collab` y-codemirror binding, and the `pc-os-widgets/collab` chip + dialog. The spec calls Phase 4 "where the whole collab architecture gets real."

**Architecture:** `DocumentWindow` wraps `Window` and owns drafts/dirty/promotion/recents/close-prompt (spec §DocumentWindow), driven reactively from the app's open-set (`pc-os/intent.onReceive` → reactive `path` signal). `CodeEditor` instantiates CodeMirror in its host-realm impl and exposes only the `CodeEditorController` (no `EditorView` leak — spec §"DOM seams"); its `collab` prop wires `y-codemirror.next` internally. `pc-os/yjs` is a faithful facade over carried `js/collab/` (the whole `joinSession`/`createDocCollab`/invite-crypto/diff-helpers/cursor-color surface). `pc-os/network` is the facade over carried `js/network/` that `joinSession` builds on. Collab UI is `pc-os-widgets/collab`: `CollabStatus` chip + `ShareInfoDialog` (lifecycle-child of its document window) bound via `createCollabController`.

**Tech Stack:** carried `js/collab/` → `js/system/services/collab/`; carried `js/network/` → `js/system/services/network/`; vendored `vendor/{yjs,y-protocols,trystero,codemirror,y-codemirror}` (all already on main — no new vendoring); `js/code-editor.js` editor scaffold carries into the `CodeEditor` impl.

---

## Critical dependency: collab needs real relays

Per CLAUDE.md: **P2P paths that need real relays/peers (discovery, multi-peer) can't run in a locked-down sandbox — exercise those on the PR preview deploy.** So:
- bun-test the **pure** collab logic (invite mint/parse, `roomIdForSecret`, nonce sign/verify, text-diff, model-diff, cursor-color) — `js/collab/invite.js` is already dependency-light per the spec.
- Playwright-test the **local** editor + DocumentWindow behavior in the sandbox.
- Verify **actual two-peer collaboration** (host mints link → peer joins → live co-editing → cursor rendering → host-away/return auto-recover) on the **PR preview deploy** with two browser contexts. Each collab task below marks which tier verifies it.

---

## File structure

| File | Responsibility |
|---|---|
| `js/system/services/network/**` | carried v1 `js/network/` (Trystero singleton, joinRoom, dial-up modal, state machine, presence, TURN) |
| `js/lib/pc-os/network.ts` | facade: `ensureOnline/isOnline/onConnectionChange/joinRoom/broadcastPresence/getPresence/openWebSocket` |
| `js/system/services/collab/**` | carried v1 `js/collab/` (`y-session`, `doc-collab`, `invite`, `text-diff`, `model-diff`, `share-dialogs` logic) |
| `js/lib/pc-os/yjs.ts` | facade: `Y`, `Awareness`, `joinSession`, `createDocCollab`, invite crypto, diff helpers, `cursorColorForPubkey` |
| `js/lib/pc-ui-dom/widgets/code-editor.ts` | `CodeEditor` widget (CodeMirror + y-codemirror collab binding) |
| `js/code-editor.js` → carried into the impl | v1 editor scaffold |
| `js/lib/pc-ui-dom/widgets/webview.ts` | `Webview` widget (the sole DOM seam: `onLoad(frameWin)`) |
| `js/lib/pc-ui/widgets/text-field.ts` | `TextField` (5 variants × 2 sizes) |
| `js/lib/pc-ui/widgets/document-window.ts` | `DocumentWindow` widget + `DocumentWindowController` |
| `js/system/services/document-drafts.ts` | draft/recents storage logic (carried from v1 document-window helper) |
| `js/lib/pc-os-widgets/collab.ts` | `CollabStatus`, `ShareInfoDialog`, `createCollabController` |
| `js/apps/text/{manifest.ts,index.tsx,share.ts}` | the Text app + its collab wiring |

---

## Task 1: `pc-os/network` facade

**Files:** carry `js/system/services/network/**`; create `js/lib/pc-os/network.ts`; tests.

> `joinSession` (Task 3) builds on this. Carry v1's network module wholesale — Trystero singleton, instrumented `joinRoom`, dial-up modal, connection state machine, presence, TURN config, the `?mocknet=1` short-circuit (CLAUDE.md — needed for sandbox Playwright).

- [ ] **Step 1: Carry** `js/network/` → `js/system/services/network/`; fix imports. Keep the `?mocknet=1` probe short-circuit and the vendored `vendor/trystero/trystero.mjs` static import.
- [ ] **Step 2: Failing facade test** — exports `ensureOnline/isOnline/onConnectionChange/joinRoom/broadcastPresence/getPresence/openWebSocket`; the central TURN config + joinRoom proxy is applied (spec §"Vendored third-party → TURN").
- [ ] **Step 3: implement → pass.** Add `"pc-os/network"` to module map. The system `NetworkDialUpModal` (carried) mounts when offline.
- [ ] **Step 4: Playwright (sandbox, `?mocknet=1`)** — `ensureOnline()` reaches `online`; dial-up modal opens then auto-closes. Screenshot.
- [ ] **Step 5: Commit** `feat(phase-4): pc-os/network facade over carried network module`.

---

## Task 2: `pc-os/yjs` facade — pure helpers first

**Files:** carry `js/system/services/collab/**`; create `js/lib/pc-os/yjs.ts`; tests.

> Build the facade in two passes: **(2)** the pure, dependency-light surface (bun-testable), then **(3)** the session lifecycle (relay-dependent). Spec §"pc-os/yjs" is the full surface; keep `invite`/`text-diff`/`model-diff` leaf-clean (no identity/IDB import) so they load under `bun test` (spec §collab).

- [ ] **Step 1: Carry** `js/collab/{y-session,doc-collab,invite,text-diff,model-diff,share-dialogs}.js` → `js/system/services/collab/`. Keep `invite.js`/`text-diff.js`/`model-diff.js` import-clean.
- [ ] **Step 2: Failing tests for pure helpers** (port v1's existing collab tests + assert the spec surface):

```ts
import { test, expect } from "bun:test";
import { randomSecret, roomIdForSecret, buildJoinUrl, parseJoinParams,
         computeTextDiff, snapshotUnits, diffSnapshots, cursorColorForPubkey } from "./yjs.ts";

test("buildJoinUrl/parseJoinParams round-trip", () => {
  const url = buildJoinUrl({ scheme: "text", secret: "abc", hostPubkey: "deadbeef" });
  expect(url).toBe("text:join?s=abc&k=deadbeef");
  const parsed = parseJoinParams(new URL(url));
  expect(parsed).toEqual({ secret: "abc", hostPubkey: "deadbeef" });
});

test("roomIdForSecret is deterministic SHA-256", async () => {
  expect(await roomIdForSecret("x")).toBe(await roomIdForSecret("x"));
});

test("computeTextDiff finds the minimal single splice", () => {
  expect(computeTextDiff("hello", "heLLo")).toEqual({ start: 2, delLen: 2, insStr: "LL" });
  expect(computeTextDiff("same", "same")).toBeNull();
});

test("cursorColorForPubkey is stable per pubkey", () => {
  expect(cursorColorForPubkey("k1")).toBe(cursorColorForPubkey("k1"));
});
```

- [ ] **Step 3: implement the facade's pure surface** re-exporting from the carried impl: `Y` namespace, `Awareness`, `randomSecret/randomNonce/roomIdForSecret/buildJoinUrl/parseJoinParams/signRoomNonce/verifyRoomNonce`, `computeTextDiff/applyTextDiff/adjustCaretAcrossDelta`, `stableStringify/snapshotUnits/diffSnapshots/pushUnits/readUnits`, `cursorColorForPubkey`. Add `"pc-os/yjs"` to module map.
- [ ] **Step 4: Run, expect pass.** `bun test js/lib/pc-os/yjs.test.ts`.
- [ ] **Step 5: Commit** `feat(phase-4): pc-os/yjs facade — Y namespace + invite crypto + diff helpers`.

---

## Task 3: `pc-os/yjs` — session lifecycle (`joinSession` + `createDocCollab`)

**Files:** extend `js/lib/pc-os/yjs.ts`; verified on PR preview.

- [ ] **Step 1: Expose `joinSession`** (spec signature: `{appId, roomId, password, role, ydoc, awareness, expectHostPubkey?, docName?, hooks}` → `{leave()}`) from the carried `y-session`. It opens the Trystero room (via `pc-os/network` internally), runs y-protocols sync + awareness, member-list presence, the `connecting→connected→disconnected` machine (8s timeout, host-presence auto-recover), and host nonce challenge/response. Re-export the `CollabStatus` type.
- [ ] **Step 2: Expose `createDocCollab`** (spec: `{appId, scheme, createBinding}` → `{isSharing, startHost, startPeer, pushLocal, stopSharing, stopActive}`) + `DocCollabBinding`/`CollabHooks` types. Enforces one-session-per-app (spec §"One session per app").
- [ ] **Step 3: tsc clean** + a bun test asserting the functions exist and `joinSession` returns the `{leave}` shape against a mock Trystero (don't attempt real signaling in bun).
- [ ] **Step 4: Commit** `feat(phase-4): pc-os/yjs joinSession + createDocCollab lifecycle`.
- [ ] **Step 5: (deferred to Task 9 PR-preview verification)** real two-peer session — marked here as the dependency.

---

## Task 4: `TextField` widget

**Files:** `js/lib/pc-ui/widgets/text-field.ts`; test + entry.

- [ ] **Step 1: Failing test** — wraps the `Input` primitive with border chrome, optional `prefix`/`suffix` slots, optional clear button; variants `default`/`search`/`inline`/`numeric`/`password`, sizes `sm`/`md` (spec §Form widgets). `value`/`onChange` reactive; `numeric` sets `inputMode`.
- [ ] **Step 2: implement → pass → spec-page entry → commit** `feat(phase-4): TextField widget`.

---

## Task 5: `Webview` widget — the sole DOM seam

**Files:** `js/lib/pc-ui-dom/widgets/webview.ts`; Playwright.

> Spec §"DOM seams" + §Webview signature: an `<iframe sandbox>` whose `onLoad(frameWin)` is the **only** place app code may touch DOM (the lint carve-out matches this AST shape). The `frameWin` is a foreign realm — per spec §"Open questions", wrap it in a **thin proxy revoked on iframe unload** so post-`onLoad` access throws.

- [ ] **Step 1: Implement** the widget: `src` xor `html`(→`srcdoc`), `sandbox` (default `""`), `referrerPolicy`/`allow`, `onLoad(frameWin)`, `onError`, `onNavigate(url)`, `ariaLabel`, `hidden`. The host-realm impl grabs the `<iframe>` ref, listens for `load`, and forwards a **revocable proxy** of `contentWindow` to `onLoad`. On unload/unmount, revoke → subsequent access throws.
- [ ] **Step 2: Confirm the lint carve-out** (Phase 0 Task 12) recognizes `Webview({ onLoad: (fw) => { fw.document... } })` as allowed and `Box({ onLoad: ... })` as banned — re-run the lint test; add the Webview fixture if missing.
- [ ] **Step 3: Playwright** — render a `Webview({ html: "<h1>hi</h1>", onLoad })`; assert `onLoad` fires with a usable `frameWin`; assert link clicks inside fire `onNavigate`; assert post-unload access throws. Screenshot.
- [ ] **Step 4: Commit** `feat(phase-4): Webview widget (sole DOM seam, revocable frameWin proxy)`.

---

## Task 6: `CodeEditor` widget (CodeMirror + collab binding)

**Files:** `js/lib/pc-ui-dom/widgets/code-editor.ts`; carry `js/code-editor.js`; Playwright.

> Spec §CodeEditor: renders ONLY the editing surface; **does not expose the CodeMirror `EditorView`** (advanced needs go through `CodeEditorController.registerLinter` / future `addExtension`). Full controller + `CodeSelectionInfo`/`Diagnostic` types per spec. The `collab` prop wires `y-codemirror.next` (`yCollab(yText, awareness, {undoManager})`) internally — apps never call `yCollab` (spec §"What's NOT here").

- [ ] **Step 1: Carry** `js/code-editor.js` (the v1 CodeMirror scaffold) into the widget impl; adapt to the host-realm-impl shape (grab a Box ref, `EditorView.create({ parent: el, ... })`).
- [ ] **Step 2: Implement the widget surface** — `value`(reactive)/`onChange`, `language`(`"plain"`→no grammar; others lazy-load CM language packages), `theme`, `showLineNumbers`(default true)/`wordWrap`/`tabSize`(2)/`readOnly`/`placeholder`/`autofocus`/`height`, events `onFocus`/`onBlur`/`onSelectionChange(CodeSelectionInfo)`/`onPaste`, and `controllerRef(CodeEditorController)` — implement every controller method (`getValue/setValue/insertAtCursor/getSelection/setSelection/selectAll/focus/blur/undo/redo/setLanguage/setTheme/registerLinter`).
- [ ] **Step 3: Implement the `collab` prop** — when `{yDoc,yText,awareness,undoManager?,cursorColor?}` is set, wire `y-codemirror.next` yCollab; remote cursors render with `cursorColor` (default `cursorColorForPubkey`); `undoManager` scopes Ctrl+Z to local origin. **The editor's `onChange` (onUserEdit) must gate on a CM `userEvent`** so remote ySync applies don't flip the document dirty flag (spec §"Reference apps → text").
- [ ] **Step 4: Playwright (sandbox)** — plain-language editing: type → `onChange` fires, selection → `onSelectionChange`, `registerLinter` renders gutter markers. Screenshot.
- [ ] **Step 5: Commit** `feat(phase-4): CodeEditor widget (CodeMirror + y-codemirror collab)`.

---

## Task 7: `DocumentWindow` widget + draft/recents service

**Files:** `js/lib/pc-ui/widgets/document-window.ts`; `js/system/services/document-drafts.ts`; tests + Playwright.

> Spec §DocumentWindow is the full surface. Owns: chrome (`.cb-title-icon`+label+chevron; single-click→doc menu w/ 250ms dblclick deferral; dblclick→inline rename; `text-transform:none`), drafts under `/Home/Library/<AppLabel>/Drafts/`, dirty flag (red close tint + close-prompt), promotion to `/Home/Documents/<AppLabel>/`, recents (`cb.document.recents:<AppLabel>`, top 10), cross-app rename via `vfs.followById`, the `onBeforeClose` unsaved-changes flow. `instanceKey: <inode>` so the cache survives rename/move.

- [ ] **Step 1: Draft/recents service** — `js/system/services/document-drafts.ts`: `restoreDrafts(cfg)` / `createDraft(cfg)` / draft-path allocation (`Draft`, `Draft 2`, … gap-reclaiming) / `isDraftPath` / recents list. bun-test the pure path-allocation + recents-dedup logic.
- [ ] **Step 2: DocumentWindow widget** — proxies Window pass-throughs; renders the document chrome; wires `controllerRef(DocumentWindowController)` (`markEdited`/`isDirty`/`currentPath`/`promoteToFile`/`revertToDisk`); the document menu (New/Open/Recents submenu/Save/Save As/Duplicate/Revert/Export via `exporter`/`extraMenuItems`); the close flow (untouched draft → silent hard-delete; edited draft → "Delete this draft?" prompt → `moveToTrash`; saved file → plain hide). Subscribes `vfs.followById(inode, {onPath,onGone})` — `onPath` updates `label` + `.cb-title-label.firstChild.nodeValue`; `onGone` hides.
- [ ] **Step 3: tsc + Playwright (sandbox)** — a throwaway minimal document app: New draft → edit → red close tint → close prompts → confirm trashes; rename inline promotes out of `/Drafts/`; reopen via Recents. Screenshot the chrome + menu.
- [ ] **Step 4: Commit** `feat(phase-4): DocumentWindow widget + draft/recents service`.

---

## Task 8: `pc-os-widgets/collab` — CollabStatus + ShareInfoDialog + createCollabController

**Files:** `js/lib/pc-os-widgets/collab.ts`; tests + Playwright.

> Spec §"pc-os-widgets/collab" + §"Real-time collaboration → UI". `CollabStatus` is the statusbar chip (right-aligned; click toggles the dialog). `ShareInfoDialog` is a **lifecycle-child of its document window** (`parentWin` → closes when the doc closes) showing participants + Copy-link + Stop/Leave. `createCollabController` wraps `pc-os/yjs.createDocCollab` and returns a reactive `{status, participants, role, link, stop}` the chip + dialog bind to.

- [ ] **Step 1: `createCollabController`** — factory over `createDocCollab`; exposes reactive signals. **Forward the WHOLE `onStatusChange` payload** to the UI (`hooks.onStatus({...s, role})`) — never destructure-and-reconstruct (spec §collab gotcha: drops `participants`/`hostDocName`).
- [ ] **Step 2: `CollabStatus` chip** — reads the controller's reactive status; shows connecting/connected/disconnected + member count; click toggles dialog.
- [ ] **Step 3: `ShareInfoDialog`** — participant list, Copy-link (wraps the internal `text:join?...` URL into a portable `#link=` web link via `pc-os/clipboard`/`js/clipboard.js` — carry that helper), Stop (host)/Leave (peer). Parented to its doc window.
- [ ] **Step 4: bun-test** the controller's payload-forwarding (no field drop); **Playwright** the chip + dialog render (local, mock status).
- [ ] **Step 5: Commit** `feat(phase-4): pc-os-widgets/collab (chip + dialog + controller)`.

---

## Task 9: Text app — local, then collab end-to-end

**Files:** `js/apps/text/{manifest.ts,index.tsx,share.ts}`; Playwright (sandbox) + PR-preview (two-peer).

> Spec §"Reference apps → text" is the minimal template: mounts `CodeEditor` (`language:"plain"`), wires `onUserEdit → markDocumentEdited` (only LOCAL edits flip dirty), follows the inode via `followById`. Multi-window per file via `instanceKey: <inode>` and the reactive open-set.

- [ ] **Step 1: Manifest** — `{ id:"text", title:"Text", icon:"document", fileIcon:"document", kind:"app", opens:["txt"], creates:[{label:"Text Document", type:"txt", defaultName:"Untitled", defaultRecord:{type:"note", body:""}}], schemes:["text"] }`.
- [ ] **Step 2: App (local first)** — `App()` owns a reactive open-set of `{inode}`; `onReceive` handles `{kind:"openFile"}` (push path) and `{kind:"show"}` (new draft if none); renders `For` → `DocumentWindow` per file, body = `CodeEditor` bound to the note body. `markDocumentEdited` on local edits; save writes the note via `vfs.write`. `onBeforeClose` is handled by DocumentWindow's dirty flow. Playwright (sandbox): new doc, type, save, reopen, rename, multi-window two files.
- [ ] **Step 3: `share.ts` (collab wiring)** — build a `Y.Doc` + `Y.Text` + `Awareness`; `createCollabController({ appId:"text", scheme:"text", createBinding })` where the binding seeds/pushes the note text into `Y.Text`; pass `collab:{yDoc,yText,awareness,undoManager,cursorColor}` to the `CodeEditor`; add the `CollabStatus` chip to the `DocumentWindow` statusbar + a "Share…" `extraMenuItem`. Handle `onReceive({kind:"join", inviteUrl})` → `parseJoinParams` → open a window → `startPeer`.
- [ ] **Step 4: Playwright (sandbox)** — Share menu mints an invite link (assert `text:join?s=...&k=...` shape); the chip shows "connected" for the host. (Single-context — no real peer.)
- [ ] **Step 5: PR-PREVIEW two-peer verification** — deploy the PR; in two browser contexts: host shares → copy link → peer opens link → peer joins read-only until host verified → live co-edit syncs both ways → remote cursors render in per-peer colors → host closes → peer flips to "disconnected" → host returns → peer auto-recovers. **This is the acceptance gate for the collab architecture.** Capture screenshots of two-peer co-editing and surface via SendUserFile.
- [ ] **Step 6: Gate + commit** — `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs` green. Commit `feat(phase-4): Text editor app with full collab pipeline`.

---

## Self-review (against spec §"Rollout → Phase 4")

- **DocumentWindow** → Task 7. ✓ **TextField** → Task 4. ✓ **`TextArea` primitive** → already in P1 Task 2. ✓
- **CodeEditor (plain)** → Task 6. ✓ **Webview (markdown preview / sole DOM seam)** → Task 5 (Text's preview pane uses it; the markdown→HTML render uses carried `vendor/marked`). ✓
- **CollabStatus + ShareInfoDialog + createCollabController** → Task 8. ✓
- **`Window.onBeforeClose` dirty-prompt** → DocumentWindow Task 7 Step 2 (uses P1's `onBeforeClose`). ✓
- **`pc-os/vfs.followById` inode rename tracking** → Task 7 Step 2 + Task 9 Step 2. ✓
- **Full `pc-os/yjs` pipeline**: Y.Doc+Y.Text+Awareness, joinSession host+peer, invite mint (`randomSecret`+`buildJoinUrl`), parse (`parseJoinParams`), host verify (`signRoomNonce`+`verifyRoomNonce`), `CodeEditor.collab` (y-codemirror.next+UndoManager), cursor-color resolver → Tasks 2, 3, 6, 9. ✓
- **"join" intent slot drives peer entry** → Task 9 Step 3. ✓

**Spike note:** the spec flags Webview `frameWin` membrane semantics as an open question — Task 5 implements the revocable-proxy decision. If two-peer verification (Task 9 Step 5) reveals a relay/TURN gap, that's a `pc-os/network` (Task 1) issue, not an app issue.

**Hand-off to Phase 5:** Mail — Table, FormField (done), Webview `onLoad` link interception (done, Task 5), Identicon, Banner; `pc-os/mail`/`identity`/`notifications`; multi-window compose.
