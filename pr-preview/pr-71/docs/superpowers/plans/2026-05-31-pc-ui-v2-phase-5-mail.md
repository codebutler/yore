# pc-ui v2 — Phase 5: Mail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 6 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 5; §"pc-os/mail"; §"pc-os/identity"; §"pc-os/notifications"; §"App kinds → Manifest plugins"; §Widget catalog → Table/Identicon/Banner/TokenField/Autocomplete; §Webview).
>
> **Assumes Phases 0–4 landed:** sandbox/renderer/lint (P0); primitives + foundation + Window/AppRoot (P1); Sidebar/Toolbar/Statusbar/ListView/Dialog/FormField/Menu/Popover + vfs/dialog/files/intent + popup registry (P2); storage (P3); TextField, Webview (the `onLoad` seam), DocumentWindow, CodeEditor, network, yjs, collab widgets (P4).

**Goal:** Ship Mail — proving the `Table` data grid, the `Webview` `onLoad` **link-interception** path (rendering a foreign HTML mail body safely), `Identicon` + `Banner` content widgets, the recipient `TokenField`/`Autocomplete`, the `pc-os/mail`/`identity`/`notifications` facades, **multi-window compose** (compose opens a separate `Window`), and the **manifest-plugin preview-renderer registry** (`getPreviewRenderers`) that Phase 7's Calendar will plug into.

**Architecture:** Mail's `App()` owns a reactive inbox signal (fed by `pc-os/mail.listInbox` + the `TOPIC_RECEIVED` bus topic) plus a reactive set of open compose windows; renders the main inbox `Window` (a `Table` of messages + a preview pane) and a `For` over compose windows. The preview pane first tries each registered `MailPreviewRenderer` (from app manifests' `plugins["pc-os/mail"]`), falling back to a `Webview`-rendered markdown→HTML body with link interception via `onLoad`. `pc-os/mail` is a facade over carried `js/mail/`; the preview-renderer registry is gathered by the system at boot from all manifests (spec §"Manifest plugins").

**Tech Stack:** carried `js/mail/` → `js/system/services/mail/`; carried `js/identity.js` → `js/system/services/identity.ts`; `vendor/tanstack-table` (already on main) backs `Table`; `vendor/marked` (already on main) renders the markdown body to HTML for the Webview.

---

## File structure

| File | Responsibility |
|---|---|
| `js/system/services/identity.ts` | carried v1 `js/identity.js` (Ed25519+X25519, IDB, profile, prefs, sign/verify) |
| `js/lib/pc-os/identity.ts` | facade: `current/loadOrCreate/setScreenName/setProfile/setPref/getPref/onChange/sign/verify` |
| `js/system/services/mail/**` | carried v1 `js/mail/` (envelope protocol, threading, drafts, attachments, send, preview-renderer registry) |
| `js/lib/pc-os/mail.ts` | facade: `sendEnvelope/listInbox/get/markRead/archive/moveToTrash/TOPIC_RECEIVED/getPreviewRenderers` |
| `js/system/plugin-registry.ts` | gathers `plugins[<service>]` from all manifests at boot; resolves fn refs against providing compartments |
| `js/lib/pc-os/notifications.ts` | facade: `showToast/showSnackbar` (+ system `ToastHost`) |
| `js/system/services/notifications.ts` | carried toast/snackbar host logic |
| `js/lib/pc-ui/widgets/table.ts` | `Table` — TanStack-backed ARIA-role grid (sort/resize/reorder/sticky) |
| `js/lib/pc-ui/widgets/identicon.ts` | `Identicon` (seeded geometric pattern from pubkey/hash) |
| `js/lib/pc-ui/widgets/banner.ts` | `Banner` (read-only/unsaved/info/warning) |
| `js/lib/pc-ui/widgets/autocomplete.ts` | `Autocomplete` (Input + popover filtered list + arrow-key nav) |
| `js/lib/pc-ui/widgets/token-field.ts` | `TokenField` (Autocomplete + inline removable `Chip`s) |
| `js/lib/pc-ui/widgets/chip.ts` | `Chip` (tag/filter/status pill) — needed by TokenField |
| `js/apps/mail/{manifest.ts,index.tsx,compose.tsx}` | the app + compose window |

---

## Task 1: `pc-os/identity` facade

**Files:** carry `js/system/services/identity.ts`; create `js/lib/pc-os/identity.ts`; test.

> Likely already needed/partially carried by P4's network/yjs work (host-key signing). If a partial carry exists, finish it to the full spec surface here.

- [ ] **Step 1: Carry** `js/identity.js` → `js/system/services/identity.ts`; fix imports.
- [ ] **Step 2: Failing test** — facade exports `current/loadOrCreate/setScreenName/setProfile/setPref/getPref/onChange/sign/verify`; `Identity`/`Profile` types match spec; `sign`/`verify` round-trip a message with a generated keypair (browser-free crypto, bun-testable via WebCrypto).
- [ ] **Step 3: implement → pass.** Add `"pc-os/identity"` to module map.
- [ ] **Step 4: Commit** `feat(phase-5): pc-os/identity facade`.

---

## Task 2: System plugin registry + `pc-os/mail` facade

**Files:** carry `js/system/services/mail/**`; create `js/system/plugin-registry.ts`, `js/lib/pc-os/mail.ts`; tests.

> Spec §"Manifest plugins": the system gathers all `plugins[<service>]` entries at boot; the function refs resolve against the providing app's compartment exports. `getPreviewRenderers()` returns `{appId, render}[]`. The renderer runs in the provider's compartment; its widget-tree return renders in Mail's window (cross-compartment plugin RPC — spec §"Open questions" flags this; **pin the structured-clone-of-args + widget-tree-return decision here**).

- [ ] **Step 1: Plugin registry** — `js/system/plugin-registry.ts`: at boot, walk every manifest's `plugins` map; for `plugins["pc-os/mail"].previewRenderer = "renderInvitePreview"`, record `{ service:"pc-os/mail", hook:"previewRenderer", appId, fnName }`. Provide `getPlugins(service, hook)` returning callables that invoke the named export **in the provider's compartment** and return its (structured-cloned-safe) widget-tree result. bun-test the gather logic against fake manifests.
- [ ] **Step 2: Carry mail impl** `js/mail/` → `js/system/services/mail/`; fix imports (it used a v1 preview-renderers registry — replace that with the system plugin registry).
- [ ] **Step 3: Failing facade test** — exports `sendEnvelope/listInbox/get/markRead/archive/moveToTrash/TOPIC_RECEIVED/getPreviewRenderers`; `Mail`/`Envelope`/`MailPreviewRenderer` types match spec; `getPreviewRenderers()` reflects registered plugins.
- [ ] **Step 4: implement → pass.** `getPreviewRenderers()` delegates to the plugin registry (`getPlugins("pc-os/mail","previewRenderer")` mapped to `{appId, render}`). Add `"pc-os/mail"` to module map.
- [ ] **Step 5: Commit** `feat(phase-5): system plugin registry + pc-os/mail facade`.

---

## Task 3: `pc-os/notifications` facade + ToastHost

**Files:** carry `js/system/services/notifications.ts`; create `js/lib/pc-os/notifications.ts`; system `ToastHost` widget; Playwright.

- [ ] **Step 1: Carry/implement** the toast/snackbar host (body-mounted stack — `js/system/widgets/toast-host.ts`, system-owned, window-independent per spec §Popup ownership).
- [ ] **Step 2: Failing test** — facade exports `showToast/showSnackbar`.
- [ ] **Step 3: implement → pass.** Add `"pc-os/notifications"` to module map.
- [ ] **Step 4: Playwright** — `showToast("hi")` renders a toast that auto-dismisses; screenshot.
- [ ] **Step 5: Commit** `feat(phase-5): pc-os/notifications + ToastHost`.

---

## Task 4: `Chip`, `Autocomplete`, `TokenField`

**Files:** `js/lib/pc-ui/widgets/{chip,autocomplete,token-field}.ts`; tests + Playwright + entries.

> Build in order — TokenField composes Autocomplete + Chip. Mail's "To:" is the canonical TokenField consumer (spec §Form widgets).

- [ ] **Step 1: `Chip`** — tag/filter/status pill; optional removable (x button → `onRemove`); test output.
- [ ] **Step 2: `Autocomplete`** — `Input` + Popover-anchored filtered list + arrow-key navigation + Enter-to-select; `items`/`onQuery`/`onSelect`. Playwright: type → list filters → arrow+Enter selects.
- [ ] **Step 3: `TokenField`** — Autocomplete whose selections render as inline removable `Chip`s; `value: string[]`/`onChange`. Playwright: add two recipients, remove one.
- [ ] **Step 4: Spec-page entries + commit** `feat(phase-5): Chip + Autocomplete + TokenField widgets`.

---

## Task 5: `Identicon` + `Banner`

**Files:** `js/lib/pc-ui/widgets/{identicon,banner}.ts`; tests + entries.

- [ ] **Step 1: `Identicon`** — `Identicon({ seed: pubkey, size })` → a deterministic geometric pattern (seeded grid of cells; same seed → same pattern). Pure pattern-generation is bun-testable (assert determinism + symmetry). Render via `Canvas` primitive or an inline SVG `Box` tree (no emoji/text — spec §Icons).
- [ ] **Step 2: `Banner`** — variants `read-only`/`unsaved`/`info`/`warning`; icon + message; token-driven colors. Test the variant→style map.
- [ ] **Step 3: Spec-page entries + commit** `feat(phase-5): Identicon + Banner widgets`.

---

## Task 6: `Table` widget (TanStack-backed)

**Files:** `js/lib/pc-ui/widgets/table.ts`; tests (pure column/sort state) + Playwright (resize/reorder/sticky).

> Spec §Data → table: renders as a **Box tree with ARIA roles** (`role="table"`/`rowgroup`/`row`/`cell`/`columnheader`), NOT real `<table>` — the only way virtualization + column-resize + sticky-thead cooperate. TanStack's engine is headless (already vendored). Variants `default`/`compact`/`comfortable`. Declarative `columns`/`data`; sort, column drag-reorder, column resize, sticky thead; row click → `onRowClick({row,index})`; `persist="<key>"` for localStorage column state.

- [ ] **Step 1: Failing test** — bind `columns=[{id,header,accessor,cell?,sortable?,resizable?,width?,align?}]` + `data`; assert the rendered Box tree carries the ARIA roles, the header cells, and that sorting reorders rows (drive the headless TanStack state, assert output order). Pure-ish — the TanStack state machine is headless.
- [ ] **Step 2: implement → pass.** Wire `getCoreRowModel`/`getSortedRowModel` from `vendor/tanstack-table`; render rows as Box with roles; `.is-selected` for the selected row.
- [ ] **Step 3: Playwright** — column resize drags, column reorder drags, sticky thead stays on scroll, `persist` restores column widths across reload. Screenshot.
- [ ] **Step 4: Spec-page entry (3 variants) + commit** `feat(phase-5): Table widget (TanStack ARIA grid)`.

---

## Task 7: Mail app — inbox + preview

**Files:** `js/apps/mail/{manifest.ts,index.tsx}`; Playwright.

- [ ] **Step 1: Manifest** — `{ id:"mail", title:"Mail", icon:"mail", kind:"app", singleton-ish via the main window, trayIds:["mail"], schemes:["mailto","mail"] }`.
- [ ] **Step 2: App — inbox** — `App()` owns a reactive inbox signal seeded from `mail.listInbox()` and updated on `bus.on(mail.TOPIC_RECEIVED)`. Main `Window` = a `Sidebar` (Inbox/Archive/Trash folders) + a `Table` of messages (from/subject/date, unread via `.is-unread`) + a preview pane. `Identicon` next to the sender; `markRead` on selection; archive/trash actions; `pc-os/notifications.showToast` on new mail; tray chip via the `TrayIcon` effect widget.
- [ ] **Step 3: Preview pane** — for the selected `Mail`: iterate `mail.getPreviewRenderers()` calling each `render(mail)`; the first non-null widget tree renders. **Fallback**: render the markdown `body` → HTML (carried `vendor/marked`) into a `Webview({ html, onLoad })`; in `onLoad`, intercept link clicks (rewrite/confirm external navigation) — **this is the canonical `onLoad` link-interception use** (spec §Phase 5). A `Banner({variant:"info"})` for special states (e.g. "external content blocked").
- [ ] **Step 4: Playwright (sandbox)** — open Mail, inbox table renders, select a message → preview renders (markdown body via Webview; link click intercepted). Screenshot inbox + preview.
- [ ] **Step 5: Commit** `feat(phase-5): Mail inbox + preview pane`.

---

## Task 8: Multi-window compose

**Files:** `js/apps/mail/compose.tsx`; Playwright.

> Spec §Phase 5: "compose opens a separate Window." The app's open-set gains compose windows; cross-app `intent.open("mail", {kind:"compose", to, subject, body})` (Calendar/Buddies use this) adds one.

- [ ] **Step 1: Compose window** — a `Window` with `TokenField` ("To:" recipient picker, `Autocomplete` over the buddies roster / known contacts), `TextField` (Subject), a body editor (`CodeEditor` plain or `TextArea`), attachment row, Send button → `mail.sendEnvelope(envelope)`. Drafts persist.
- [ ] **Step 2: Wire intents** — `onReceive({kind:"compose", to?, subject?, body?, attachments?})` opens a pre-filled compose window. Reply/Forward from the inbox open compose with quoted body.
- [ ] **Step 3: Playwright (sandbox)** — New compose → add recipient via TokenField → subject + body → Send calls `sendEnvelope` (assert the envelope shape against a mock transport); a second compose opens a second window. Screenshot.
- [ ] **Step 4: Gate + commit** — tsc + bun test + lint green. Commit `feat(phase-5): Mail multi-window compose`.

---

## Self-review (against spec §"Rollout → Phase 5")

- **Drives Table** → Task 6. **FormField** → reused from P2 (compose fields). **Webview HTML body + `onLoad` link interception** → Task 7 Step 3. **Identicon** → Task 5. **Banner** → Task 5. ✓
- **`pc-os/mail`, `pc-os/identity`, `pc-os/notifications`** → Tasks 2, 1, 3. ✓
- **Multi-window: compose opens a separate Window** → Task 8. ✓
- **Manifest-plugin preview-renderer registry** → Task 2 (the system plugin registry + `getPreviewRenderers`), consumed in Task 7 Step 3. This is the seam Phase 7's Calendar invite-previewer plugs into. ✓ (Spec §"Open questions" plugin-RPC decision pinned in Task 2 Step 1.)
- **TokenField/Autocomplete** (recipient picker) → Task 4. The spec's Phase-5 bullet doesn't name them, but compose's "To:" field is the spec's canonical TokenField consumer (§Form widgets) — included.

**Type-consistency:** `Mail`/`Envelope` (spec §pc-os/mail) is the single message shape across inbox Table, preview, and compose. `MailPreviewRenderer = {appId, render}` is what both the registry (Task 2) and the preview pane (Task 7) traffic in. Sender avatars use `Identicon({seed: pubkey})` with `pubkey` from `Mail.from`.

**Hand-off to Phase 6:** Page + Sheet — RichTextEditor (`insertCustomBlock`), Spreadsheet, AppBar, collab beyond Y.Text (y-prosemirror + Y.Map model-diff). Largest content phase.
