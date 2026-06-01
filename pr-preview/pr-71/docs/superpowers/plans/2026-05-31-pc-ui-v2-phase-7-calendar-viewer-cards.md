# pc-ui v2 — Phase 7: Calendar + Viewer + Hearts + Solitaire Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.
>
> **Plan 8 of 9.** Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 7; §Widget catalog → Tabs/DatePicker/TimePicker; §Canvas; §SVG rendering; §"pc-os/pdf"; §"pc-os/canvas"; §"Manifest plugins"; §"App kinds → games"; §"card-engine" frame).
>
> **Assumes Phases 0–6 landed:** the whole foundation + document/collab stack + Table/ListView/Webview + the Mail preview-renderer registry (the plugin seam Calendar plugs into).

**Goal:** Ship Calendar, Viewer, Hearts, and Solitaire — validating `Tabs` across all 4 variants (Calendar `segmented`, Viewer `subtle`), `DatePicker`/`TimePicker`, **CSS-keyframe-based card animation** (Hearts/Solitaire), the `Canvas` primitive with real Skia paint (Viewer's PDF page render), `ListView` thumbnails, and the **manifest-plugin invite-previewer** (Calendar contributes a `pc-os/mail` preview renderer that Mail invokes for calendar-invite envelopes — the cross-compartment plugin flow built in Phase 5, now exercised end-to-end).

**Architecture:** Calendar is a singleton `Window` with `Tabs` (segmented day/week/month) + `DatePicker`/`TimePicker` in its event editor; it mints invites (`identity.sign`) and sends them via `pc-os/mail`, and its manifest declares a `plugins["pc-os/mail"].previewRenderer` whose exported `renderInvitePreview(mail)` runs in Calendar's compartment and returns a `Card` widget tree Mail renders. Viewer loads a PDF via `pc-os/pdf`, renders each page to a `Canvas` (Skia), and shows a `ListView` of page thumbnails + `Tabs` (subtle) for view modes. Hearts/Solitaire are `kind: "game"` apps built on the carried `card-engine/` frame, animating card moves with CSS `@keyframes`/transitions (spec §"Animation primitives beyond CSS"). **This phase brings the `Canvas` primitive's Skia paint online** (Phase 1 wired only its prop surface) — vendoring CanvasKit + implementing `pc-os/canvas`.

**Tech Stack:** **new vendoring** — `vendor/canvaskit/` (CanvasKit-wasm + fonts) for the Canvas/Skia path. Carried: `vendor/pdfjs/` (Viewer), `js/card-engine/` (deck/card-el/anim/pile/dnd/sfx/persist/history — Hearts/Solitaire), v1 Calendar's event model + invite crypto.

---

## Task 1: Vendor CanvasKit + `pc-os/canvas` + Canvas-primitive Skia paint

**Files:** `vendor/canvaskit/{entry.mjs,build.json,…}`; `js/lib/pc-os/canvas.ts`; complete `js/lib/pc-ui/primitives.ts` Canvas; tests + Playwright.

> Spec §Canvas + §"Non-goals": the Canvas *primitive* IS in this spec (only the canvas *backend* is deferred). Viewer needs it. CanvasKit is a 7 MB wasm + fonts — vendor it now. The discarded `origin/v2-phase0` branch had a `vendor/canvaskit/` + a `js/lib/pc-ui-canvas/skia.js` scaffold; use them as reference, build fresh.

- [ ] **Step 1: Vendor CanvasKit.** Add the CanvasKit dep to `vendor/package.json`; create `vendor/canvaskit/{entry.mjs,build.json}` (+ a `copy` step in build.json for the `.wasm` + font `.ttf` assets, per `vendor/build.sh`'s copy-pairs support). Build via `vendor/build.sh canvaskit`. (CanvasKit init is host-only — spec §pc-os/canvas.)
- [ ] **Step 2: `pc-os/canvas` facade** — `js/lib/pc-os/canvas.ts`: `loadFont/makeImage/parseSvg/makePaint/makePath/makeLinearGradient/makeRadialGradient/readPixels/writePixels/parseColor/resolveFontFamily` (spec §pc-os/canvas). Bind CanvasKit host-side; expose only the factory surface to compartments (no raw `CanvasKit` object crosses). Add `"pc-os/canvas"` to module map.
- [ ] **Step 3: Complete the Canvas primitive** (Phase 1 wired the prop surface). The host-realm impl grabs the `<canvas>` ref, creates a Skia surface bound to it, runs the reactive `draw(skCanvas)` on a renderer-managed frame schedule (re-run on reactive-source change + resize), and routes pointer events through `hitTest` → `onPointer*(e, hitToken)` (spec §Canvas — apps don't ray-trace).
- [ ] **Step 4: Playwright (sandbox)** — a `Canvas({ draw: sk => sk.drawPath(makePath()...) })` renders a visible shape; `hitTest` routes a click to the right token. Screenshot.
- [ ] **Step 5: Commit** `feat(phase-7): vendor CanvasKit + pc-os/canvas + Canvas-primitive Skia paint`.

---

## Task 2: `Tabs` widget (all 4 variants)

**Files:** `js/lib/pc-ui/widgets/tabs.ts`; test + Playwright + entry.

> Spec §Navigation: variants `default`/`subtle`/`segmented`/`pills`; sizes `sm`/`md`; optional `reorderable?` (drag-to-reorder — Surf tabs, Wire panes, deferred to Phase 8 consumers). `<Tabs>`+`<Tab value active>` children; click → `tab-change`-equiv via `onChange(value)`; programmatic `value` set is silent.

- [ ] **Step 1: Failing test** — all 4 variants × 2 sizes map to the right style; `onChange(value)` fires on tab click; active tab carries the active style; per-app override via class (spec §UI custom-elements Tabs).
- [ ] **Step 2: implement → pass.** Light-DOM strip with no-wrap + overflow-scroll (built-in). `reorderable` via pointer-DnD.
- [ ] **Step 3: Playwright** — segmented + subtle + pills + default render; switching tabs swaps panels. Screenshot all 4.
- [ ] **Step 4: Spec-page entry (4 variants × 2 sizes) + commit** `feat(phase-7): Tabs widget (all 4 variants)`.

---

## Task 3: `DatePicker` + `TimePicker`

**Files:** `js/lib/pc-ui/widgets/{date-picker,time-picker}.ts`; tests + Playwright + entries.

> Spec §Form: `DatePicker` = calendar grid + month/year nav (compose with TimePicker for date+time); `TimePicker` = 12/24h, minute granularity. Use `pc-os/time.now()` (mockable) for "today" — never `Date.now()` directly (spec §Time; CLAUDE.md).

- [ ] **Step 1: DatePicker** — failing test for the month-grid generation (given a month, the correct day cells incl. leading/trailing); `value`(Date-ish)/`onChange`; month/year nav. Playwright: pick a date.
- [ ] **Step 2: TimePicker** — 12/24h toggle, hour/minute selection; `value`/`onChange`. Test the 12↔24 conversion.
- [ ] **Step 3: Spec-page entries + commit** `feat(phase-7): DatePicker + TimePicker widgets`.

---

## Task 4: `pc-os/pdf` facade

**Files:** `js/lib/pc-os/pdf.ts` over carried `vendor/pdfjs/`; test.

- [ ] **Step 1: Failing test** — exports `loadDocument(blob, opts?) → PdfDoc`; `PdfDoc` has `numPages`/`getPage`/`getOutline`/`destroy`; `PdfPage` has `width`/`height`/`render(skCanvas, scale)`/`getTextContent`. (Render itself verifies in Playwright — needs Skia + a real PDF.)
- [ ] **Step 2: implement → pass.** Wrap `vendor/pdfjs`; `page.render(skCanvas, scale)` rasterizes the page into the Skia surface. Add `"pc-os/pdf"` to module map.
- [ ] **Step 3: Commit** `feat(phase-7): pc-os/pdf facade`.

---

## Task 5: Calendar app + Mail invite-previewer plugin

**Files:** `js/apps/calendar/{manifest.ts,index.tsx,editor.tsx,invite.ts}`; Playwright.

> Spec §"Manifest plugins" canonical example: Calendar contributes `renderInvitePreview` to `pc-os/mail`; Mail calls it for calendar-invite envelopes. The renderer runs in Calendar's compartment, returns a widget tree Mail renders (the cross-compartment plugin RPC, registry built Phase 5 Task 2).

- [ ] **Step 1: Manifest** — `{ id:"calendar", title:"Calendar", icon:"calendar", kind:"app", plugins:{ "pc-os/mail": { previewRenderer: "renderInvitePreview" } } }`.
- [ ] **Step 2: App** — singleton `Window`; `Tabs` (segmented day/week/month views); event list/grid; event editor (`editor.tsx`) with `DatePicker`+`TimePicker`+`TextField`. Event model + persistence carry from v1 (via `pc-os/vfs` or `pc-os/storage`).
- [ ] **Step 3: Invites** — `invite.ts`: mint a calendar-invite envelope (`identity.sign` the invite payload), send via `pc-os/mail.sendEnvelope` (cross-app, not an import — uses the `pc-os/mail` facade directly since it's a service). Export `renderInvitePreview(mail)`: if `mail.body.kind === "calendar-invite"` return a `Card({title: summary}, ...RSVP buttons...)`; else `null` (spec §"Manifest plugins" example).
- [ ] **Step 4: Playwright (sandbox)** — create an event, switch day/week/month tabs, open editor with date+time pickers, send an invite. Then open **Mail** (Phase 5) on the received invite → the preview pane renders Calendar's `Card` (proves the plugin flow end-to-end). Screenshot both.
- [ ] **Step 5: Commit** `feat(phase-7): Calendar app + Mail invite-previewer plugin`.

---

## Task 6: Viewer app (PDF via Canvas + thumbnails)

**Files:** `js/apps/viewer/{manifest.ts,index.tsx}`; Playwright.

- [ ] **Step 1: Manifest** — `{ id:"viewer", title:"Viewer", icon:"document", kind:"app", opens:[{type:"file", mime:"application/pdf"}, "image"] }`.
- [ ] **Step 2: App** — `Window` per opened doc; load via `pc-os/pdf.loadDocument(vfs.readBlob(path))`; main pane renders the current page to a `Canvas` (Skia, `page.render(sk, scale)`); a `ListView` (grid mode) of page thumbnails (each a small `Canvas` render); `Tabs` (subtle) for view modes (single/continuous/thumbnails); zoom via Canvas scale. Images render via the `Image`/`Img` primitive.
- [ ] **Step 3: Playwright (sandbox)** — open a sample PDF, page renders to Canvas, thumbnail ListView scrolls, zoom works, an image file opens. Screenshot.
- [ ] **Step 4: Commit** `feat(phase-7): Viewer app (PDF via Canvas + thumbnail ListView)`.

---

## Task 7: Hearts + Solitaire (card games, CSS-keyframe animation)

**Files:** carry `js/card-engine/**`; `js/apps/{hearts,solitaire}/{manifest.ts,index.tsx}`; Playwright.

> Spec §"App kinds → games": `kind: "game"` (windowed, mutually exclusive with wallpapers/screensavers). Spec §"Animation primitives beyond CSS": card moves animate via CSS `@keyframes`/transitions in `style:{}` — `@keyframes` live at top level (CLAUDE.md), names global. Card DnD uses pointer events (spec §"Pointer-based DnD"), not HTML5 DnD. The carried `card-engine/` (deck/card-el/anim/pile/dnd/sfx/persist/history) provides the frame.

- [ ] **Step 1: Carry `card-engine`** — `js/card-engine/` → `js/lib/card-engine/` (or keep under `js/card-engine/` as an app-shape frame per spec §App-shape frames). Adapt its rendering to pc-ui widgets (cards as `Box`/`Image` trees; animation via emotion `style:{}` transitions, not direct DOM class-toggling). bun-test the pure game logic (deal/legal-move/scoring) where v1 had tests.
- [ ] **Step 2: Hearts** — `kind:"game"` Window; render the table + hands via card-engine; pass/play logic carries from v1; card moves animate via CSS transitions. `pc-os/audio` for SFX.
- [ ] **Step 3: Solitaire** — `kind:"game"` Window; tableau/foundations/stock; drag via pointer-DnD; win animation via `@keyframes`.
- [ ] **Step 4: Playwright (sandbox)** — both launch as games, a card moves with a visible animated transition, game logic works (deal a hand, make a legal move). Screenshot both. **Note:** card-deal RNG + animation produce false visual diffs (CLAUDE.md) — eyeball the report rather than trusting pixel %.
- [ ] **Step 5: Gate + commit** — tsc + bun test + lint green. Commit `feat(phase-7): Hearts + Solitaire card games (CSS-keyframe animation)`.

---

## Self-review (against spec §"Rollout → Phase 7")

- **Validates Tabs (all 4 variants — Calendar segmented, Viewer subtle)** → Task 2 (widget) + Tasks 5, 6 (consumers). ✓
- **Hearts/Solitaire validate CSS-keyframe card animation** → Task 7. ✓
- **Viewer validates Canvas primitive (PDF page render) and ListView for thumbnails** → Tasks 1 (Canvas Skia), 4 (pdf), 6 (Viewer). ✓
- **DatePicker/TimePicker** (Calendar editor) → Task 3. ✓
- **Manifest-plugin invite-previewer (Calendar → Mail)** → Task 5 (the canonical spec example; the registry from Phase 5). ✓

**Scope correction:** Phase 7 is where the **Canvas primitive's Skia paint comes online** (Task 1) — Phase 1 deferred it to "the canvas backend," but Viewer's PDF render needs it, and the spec puts the Canvas *primitive* (not the backend) in-scope. CanvasKit is the one large new vendor here. The full canvas-*rendering-backend* (every widget painted to canvas) remains in the separate canvas spec.

**Type-consistency:** `PdfDoc`/`PdfPage` (spec §pc-os/pdf) and the `SkCanvas`/`SkPaint`/`SkPath` factory surface (spec §pc-os/canvas) are shared by Viewer + the Canvas primitive. The Mail plugin contract `renderInvitePreview(mail) → WidgetTree | null` matches `MailPreviewRenderer.render` from Phase 5.

**Hand-off to Phase 8:** the long tail — 30+ remaining apps, wallpapers, screensavers, net apps. Catalog is settled; Phase 8 is mechanical and gets a templated plan.
