# pc-ui v2 — STATUS (progress + work-left rollup)

> ⚠️ **2026-06-06 — the "✅ parity" column below is UNVERIFIED.** Those marks were set
> off functional checks + eyeballed screenshots, never a computed v1 pixel overlay;
> stickies/dial-up/taskbar shipped visibly wrong. **`docs/superpowers/MASTER-PLAN.md`
> is now the source of truth** — it re-audits EVERY ported surface through a mechanical
> gate (run `scripts/wf/parity-remediation.js`). A row flips to "✅ gated" only after it
> passes that gate. Treat everything below as "shipped, parity unverified" until then.

**The single "where are we" page.** Everything else in `docs/superpowers/` is a
detailed reference (the master spec, per-phase plans, per-app parity audits); this
is the thin index that says what is DONE, what is IN FLIGHT, and what REMAINS, and
points at the detailed doc for each. Keep it current as a deliberate step when a
surface ships — do NOT let it duplicate the per-app specs (link them instead).

> Last refreshed: 2026-06-06. Branch `v2` → draft PR #71 → `main`. v1 lives in
> `legacy/` (and on `origin/main`); the going-forward tree is `js/{runtime,chrome,apps,ui,platform}`.

---

## 1. Architecture — SETTLED (do not relitigate)

- **Realms** (`#41`, done): `js/runtime/` = HOST (DOM allowed) · `js/ui/` = inert
  ElementSpec + widgets (no-DOM) · `js/platform/dom/` = the DOM renderer ·
  `js/chrome/` + `js/apps/` = no-DOM SES compartments · `legacy/` = v1 reference.
- **Platform = a RENDERER for a small primitive set, nothing more** (the north
  star — `v2-renderer-architecture.md`, memory `everything-floating-is-a-window`).
  `Box→div, Text→span, TextInput→input, Image→img, Canvas→canvas, WebView→iframe,
  Table→tanstack, Window→frame+our-chrome` + 4 host-I/O ops (measure / global
  pointer-keyboard-viewport source / inject-global-style / mount-in-body-at-z).
  The platform contract has collapsed to ONE handle-based `Platform` (`#69`/`#71`/`#76`).
- **Floating surfaces are WINDOWS.** Dialog/menu/sheet/toast = inert `js/ui` spec +
  agnostic `js/runtime` policy; `WindowingHost`/`InputHost`/`DialogHost`/`MenuHost`/
  `VisualHost` live in the agnostic layer, never in `js/platform` (`#68`–`#76`).
- **`.tsx` JSX everywhere; emotion-only; recipe() variants; tokens for color;
  match v1 EXACTLY** (CLAUDE.md "pc-ui v2 — code conventions").

The renderer/platform re-architecture (`#65`–`#76`) is **complete**: tag→kind rename,
Window-as-primitive, one-handle contract, contract DOM-grandfather driven to zero.

---

## 2. SHIPPED

### Apps (registered in `js/runtime/boot/app-registry.ts`, launch from Start menu)

| App | Status | Notes / detailed doc |
| --- | --- | --- |
| **calc** | ✅ parity | physical keyboard + engine at full v1 parity. Reference for reactive form apps. |
| **clock** | ✅ parity | analog Canvas + reactive digital/calendar. Reference for animated/canvas apps. |
| **filer** | ✅ parity | PathBar + FolderView + Table list + Tree sidebar + Find + **inline rename** (F2 + context-menu, both view modes; `#80`) + drag-into-folder move. `filer-parity-audit.md`. |
| **text** | ✅ parity | CodeMirror editor, document-window chrome, new-doc-per-launch. `text-parity-audit.md`. Collab deferred (`#35`). |
| **page** | ✅ shipped | rich-text document app. |
| **mines** | ✅ shipped | (game — minesweeper). |
| **tasks** | ✅ shipped | task list app. |
| **glyphs** | ✅ shipped | icon browser (reads `img/icons/manifest.json` + attribution). |
| **viewer** | ✅ parity | PDF reader (`#77`, PdfView widget) + tabbed side panel (Pages thumbnails / Contents outline / Find with page-text highlights) + sidebar toggle + Ctrl/⌘+F (`#78`). `viewer-parity-audit.md`. Deferred: password-prompt PDFs. |
| **calendar** | ✅ parity | month/week/day/agenda + sidebar mini-month + category filter + editor + recurrence + tray badge (`#79`). `calendar-parity-audit.md` + `calendar-parity-spec.md`. Deferred (tracked): invites (`#35`), boot-minimized (`#33`), mobile. |
| **stickies** | ✅ parity | multi-window, VFS-backed, geometry persist, color palette, ruled-paper + handwriting font, paper-toned active-only chrome (`24c328e8`), **rename** (`#80` menu → dialog → `renameById`, reactive title). `stickies-parity-spec.md`. Deferred: no-jump active offset, pin-to-desktop toggle, vendor Comic Neue. |
| **flick** | ✅ parity | ASCIImation player (`#81`) — pc-os/assets (allowlisted Star Wars), SeekBar scrub, play loop, progress toggle. |
| **groove** | ✅ parity | 8×16 drum machine (`#82`) — first **pc-os/audio** client; Chris-Wilson lookahead scheduler on the audio clock + per-step playhead, beat-column tint, BPM, persist. Eric verifies SOUND on the preview. |
| **paint** | ✅ parity (core) | bitmap editor — first **CanvasController** client; 8 tools (pencil/brush/eraser/fill/picker/line/rect/ellipse), Win95 28-colour palette (fg/bg + swap), 4 sizes, snapshot-ring undo (Ctrl+Z), VFS PNG save over pc-os/documents. Deferred: collab (`#35`), canvas resize handles, PDF export. |
| **starfield** | ✅ shipped | screensaver/visual. |
| **widget-gallery** | ✅ dev tool | pixel-parity harness app (PROTECTED — `keep-widget-parity-infra`). |

Plus `egg` (tamagotchi) — **pure domain core ported** (`state/sim/lifecycle/sprites/
actions` + 40 tests) but **PARKED** (game category; Eric: non-games first). Not registered.

### System chrome — migrated to no-DOM compartments

`js/chrome/`: **desktop** (`#45`), **taskbar** (`#47`), **start-menu** (`#48`).
Window-manager → compartment + `pc-os/apps` capability (`#49`). Remaining chrome
(menus/dialogs/popups host-realized) tracked as `#50` (see §3).

### Capabilities (`js/runtime/capabilities/` — the `pc-os/*` surface)

`apps, assets, audio, bus, canvas, clipboard, dialog, documents, files, icons,
identity, keyboard, lifecycle, markdown, menu, network, open, overlay, pointer,
session, storage, theme, time, tray, vfs, viewport, visual`. Recently shipped: **assets**
(allowlisted bundled-asset loader, `#16`), **audio** (host-side WebAudio synth
from inert VoiceSpecs, `#17`; groove is the first client), **identity** (inert
Ed25519/X25519 — CryptoKey stays host-side, `#18`), **bus** (in-process pub/sub +
properties, inert-cloned payloads). `TextEncoder`/`TextDecoder` are now endowed in
every SES compartment (alongside `Intl`/`Temporal`) for crypto/encoding.

**`pc-os/network` SHIPPED** — the P2P gateway (unblocks mail/wire/buzz/surf/server/
internals). Inert per-app Trystero facade (ensureOnline + joinRoom → inert Room;
peer ids are strings, never RTCPeerConnections; SELF loopback; verify-network 5/5).
Plus its UX surface — the **v2 dial-up modal + reactive tray glyph**
(`network-chrome.tsx`: status/progress/Cancel/Disconnect + stats, auto-close after
online, state/peers tray glyph; verify-network-chrome 4/4). escape ALL BLOCKED.
Eric verifies real multi-peer on the preview. (`pc-os-network-port-notes.md`.)
- **`paint-pixel-canvas-port-notes.md`** — Paint (next big non-network app, FULLY
  headless-verifiable). The **`CanvasController` foundation is SHIPPED** (imperative
  paint surface via the Canvas primitive's `canvasRef` — pixel-draw + host-held undo
  snapshots + `toDataURL`/`drawImageURL`; big ImageData buffers never cross, only
  numbers/strings; verify-paint-canvas 7/7, escape ALL BLOCKED). The **Paint app
  core is now SHIPPED too** (8 tools + palette + undo + VFS PNG save; verify-paint
  9/9). Remaining tail: collab (`#35`), canvas resize handles, PDF export.

### Infra / tooling

Parity tool (`/parity` page + `scripts/visual/parity.mjs` + `ref-v1.sh`), widget-parity
harness, escape-e2e (ALL BLOCKED), oxlint promise + DOM-ban lints, committed-subset gate.

---

## 3. IN FLIGHT / REMAINING

### Open harness tasks (the canonical "work left")

| # | Task | Blocked-by | Detailed doc |
| --- | --- | --- | --- |
| `#27` | Bring v2 apps to v1 parity (per-app) — ongoing umbrella | `#39`,`#35` | per-app `*-parity-audit.md` |
| `#33` | pc-os service gaps — unblock the next app tier | `#39`,`#50` | **`app-port-backlog.md`** (the cap-gap map) |
| `#35` | Collab mock-transport harness (Phase-4 prep; unblocks Text/Paint share) | `#39` | phase-4 plan |
| `#38` | Re-audit + fix NON-chrome surfaces (widgets, pc-os facades) to v1 parity | `#39`,`#33` | `v2-completeness-backlog.md` (stale-flagged; `#38` = regenerate it) |
| `#39` | Migrate remaining system chrome to the renderer-agnostic arch | — | `wm-compartment-migration-plan.md`, `v2-renderer-architecture.md` |
| `#50` | Menus + dialogs + popups → compartment-rendered (host realizer thin) | — | `menu-dialog-migration-plan.md`, `float-window-unification-plan.md` |
| `#25` | Widget-gallery fixture-parity + visual-completeness audit | `#39`,`#33` | `plans/...widget-pixel-parity.md` |

### Remaining v1 apps to port (ranked)

**`docs/superpowers/app-port-backlog.md` is the authoritative list** — 18 recon'd
apps grouped into Tier 1/2/3 by which capability gap blocks them, with a Phase A–E
execution order. Highest-leverage missing caps (each unblocks several apps):
`pc-os/audio` (≈6 apps), `pc-os/network` (≈7), `pc-os/identity`+crypto (≈6), plus
collab, wren, bus, media, pixel-canvas (Paint), processes. **Games are parked until
non-game apps are done** (Eric).

### Per-app deferrals (tracked, not lost)

Filer rename/drag-move · Text collab · Calendar invites/boot-minimized/mobile ·
Stickies active-only-titlebar/pin/inline-rename/Comic-Neue · Viewer side-panel/find ·
calc cross-app scripting verbs (`#33`) + mobile layout. Each is logged in its
per-app parity spec/audit with a named unblock.

---

## 4. The canonical detailed docs (this page just indexes them)

- **Master spec** (the complete intended project — 63 widgets / 31 services / 52
  apps): `specs/2026-05-31-pc-ui-v2-design.md`.
- **Per-phase task lists**: `plans/2026-05-31-pc-ui-v2-phase-0..8-*.md`.
- **Remaining-apps backlog + cap-gap map**: `app-port-backlog.md`.
- **Per-surface gap audit vs v1** (2026-06-01 snapshot, partly stale — `#38`
  regenerates): `v2-completeness-backlog.md`.
- **Per-app parity** (spec = the v1→v2 contract; audit = the evidence pass):
  `{stickies,calendar}-parity-spec.md`, `{filer,text,calendar,taskbar,chrome,viewer}-parity-audit.md`.
- **Architecture / renderer**: `v2-renderer-architecture.md`,
  `platform-rearchitecture-plan.md`, `adding-a-renderer-or-platform.md`.
- **Accidental-improvements log** (v2-only behavior to remove-for-parity or
  deliberately keep): `v2-accidental-improvements.md`.
- **Code-quality audit + review**: `v2-code-quality-audit.md`, `v2-code-review-2026-06.md`.
- **Process**: `port-parity-audit-procedure.md` (run before any port is "done").

> The live per-session task list (`#21`–`#79`) is tracked in the harness, not
> committed. This page is the committed mirror of its open items (§3).
