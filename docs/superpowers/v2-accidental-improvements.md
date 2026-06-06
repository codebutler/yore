# v2 accidental improvements — decide later

Cases where the v2 rewrite **added a feature/behavior v1 doesn't have**. Per the
"match v1 exactly, never improve" rule, these are **removed for parity now** — but
the idea is recorded here so we can come back and decide whether to add it back
**deliberately** (project-wide, intentional, properly wired) instead of losing a
good idea to a parity sweep.

When the **functional line-by-line** or **adversarial review** phase of a workflow
finds a v2-only addition (something v1 lacks), the agent **logs an entry here AND
removes it for parity** — don't silently delete it.

Format per entry: what it is · where · what v1 does instead · disposition · decision (TBD).

---

## Menu keyboard accelerators
- **What:** the v2 `Menu` widget rendered a right-hand accelerator column (`Ctrl+N` / `Ctrl+O` / `Ctrl+Q`).
- **Where:** `js/lib/pc-ui/widgets/menu.tsx` (accelerator column render).
- **v1 does instead:** menus are **label-only** — `js/menu.js` + `css/cb-menu.css` have no accelerator/shortcut concept at all.
- **Disposition:** REMOVED from the render for v1 parity (widget holes-fix round). The `MenuItem.accel` field is **kept in the interface** (accepted-but-not-rendered) so re-enabling is non-breaking.
- **Decision (TBD):** add deliberately as a project-wide feature wired to the keyboard broker (`js/keyboard.js`), or drop the field entirely? Accelerators are a genuinely useful desktop-OS affordance.

## Round "?" help button
- **What:** a circular "?" help/support button — the Button `help` variant.
- **Where:** `js/lib/pc-ui/recipes/button.ts` ("Classic round '?' help button") + `ButtonVariant` "help" in `js/lib/pc-ui/widgets/button.tsx`.
- **v1 does instead:** v1 has no round-? help button; the button `data-kind`/variant CSS in `css/base.css` is DEAD (no markup ever rendered these variants — see the widget-parity audit). The real v1 buttons are the plain `button` + `.cb-dialog-btn.primary`.
- **Disposition:** flagged. Verify it isn't used by any v2 app; remove from the button parity sample / variant set for strict v1 parity when Button is finalized.
- **Decision (TBD):** keep a help-button affordance deliberately (where would it live — dialog corner? window chrome?), or drop the variant.

## Little icons on alerts / banners
- **What:** v2's Banner / Dialog(alert) render a small leading glyph (info/warning/etc.).
- **Where:** `js/lib/pc-ui/widgets/banner.tsx` / `dialog.tsx` (confirm exact source during banner/dialog parity).
- **v1 does instead:** v1 alerts (`js/dialog.js` + `css/cb-dialog.css`) and banners are text-only — no leading icon.
- **Disposition:** flagged; remove the leading icon for v1 parity when banner/dialog are finalized.
- **Decision (TBD):** add status icons deliberately (info/warn/error) as a v2 affordance, or stay text-only like v1.

## Per-item icon on the shell context-menu sample
- **What:** the shell-parity context-menu sample rendered a leading folder glyph before "Open" (`{ label: "Open", icon: "folder" }`), giving every shell context menu an icon column.
- **Where:** `scripts/visual/shell-parity.mjs` (the `contextmenu` capture's mock items). The render support lives in `js/lib/pc-ui-dom/menu-host.ts` (an item `icon` → leading `Icon`).
- **v1 does instead:** the equivalent v1 sample (`scripts/visual/shoot-shell.mjs`) is label-only — `{ label: "Open" }` — and the desktop/Filer context menus v1 actually opens carry no per-item glyph for these entries. (v1 `js/menu.js` *can* render an item `icon`, but the shell context menu doesn't use one here.)
- **Disposition:** REMOVED from the parity sample for v1 parity (the harness items are now label-only). `menu-host.ts` keeps the `icon` render support (matching v1 `js/menu.js`), it's just not exercised by the shell context-menu sample.
- **Decision (TBD):** add leading glyphs to shell context-menu entries deliberately (a real desktop affordance — Filer's Open/Get Info/Trash could all carry icons) project-wide, or stay glyph-less like v1.

## "Widget Gallery" in the Start launcher
- **What:** the v2 Start menu listed a "Widget Gallery" entry alongside the real apps (it was a flat 6-app list: Calculator, Clock, PC, Text, Mines, Widget Gallery).
- **Where:** `js/system/desktop-shell.ts` (the old flat `APPS.map(...)` start-menu items) — driven straight off `js/system/app-registry.ts`, whose `widget-gallery` manifest has NO `category`.
- **v1 does instead:** v1 has no Widget Gallery app at all — it's a v2-only pixel-parity capture surface (`js/apps/widget-gallery/`, renders every manifest widget for the diff harness), not user-facing software. v1's Start menu reads `/Apps/<Category>` VFS folders, and a dev/parity tool would never be mounted there.
- **Disposition:** REMOVED from the launcher for v1 parity. The rebuilt structured Start menu iterates the registry **by category** (Desk/Games/Internet/Media/Studio/Tools); `widget-gallery` has no `category`, so it's excluded by construction (only categories with ≥1 app render a row). It's still launchable by the parity harness via `__pcBoot.launchApp("widget-gallery")`.
- **Decision (TBD):** keep the gallery a harness-only surface (current), or give it an explicit dev/internal category if a "show all widgets" launcher entry is ever wanted in-world.

## Global `@media (prefers-reduced-motion: reduce) { transition: none }` blocks

- **What:** the #36 animation implement pass added `@media (prefers-reduced-motion: reduce) { transition: none }` to five surfaces: the context/dropdown menu (`MENU_STYLE` in `menu-host.ts`), the task button (`TASK_BTN_STYLE`), the tray strip (`TRAY_STYLE`), the tray icon (`TRAY_ICON_STYLE`), the Start menu (`STARTMENU_STYLE`), the Start submenu (`SUBMENU_STYLE`), and the window fade-in (`window.tsx`).
- **Where:** `js/lib/pc-ui-dom/menu-host.ts`, `js/system/desktop-shell.ts`, `js/lib/pc-ui-dom/widgets/window.tsx`.
- **v1 does instead:** v1 has **exactly one** `@media (prefers-reduced-motion: reduce)` block in the entire codebase — `css/cb-taskbar.css` line 345, freezing ONLY the EQ-bar animation (`cb-tray-icon[playing] .cb-tray-eq i { transform: scaleY(0.6) }`). Every other motion in v1 (window fade, context menu scale, start menu slide, tray transitions) has NO reduced-motion override.
- **Disposition:** REMOVED from all seven locations for v1 parity (#36 corrective pass). The EQ-bar reduced-motion block is deferred (along with the EQ-bar animation itself) to when Amp is ported and the v2 tray API exists.
- **Decision (TBD):** add `prefers-reduced-motion` coverage deliberately as a v2-wide accessibility policy — cover all animated surfaces (window, menu, start-menu, tray, task-button) in a single governed pass, rather than ad-hoc per surface.

## Desktop blueprint-grid major lines

- **What:** the v2 desktop compartment drew a second pass of coarse 10-cell (100px) major grid lines on top of the minor 10px lines, using the `major`/`majorA` entries in `GRID_THEME`.
- **Where:** `js/chrome/desktop/index.tsx` `mountGrid` — a second `s.stroke()` pass iterating `x += 10` / `y += 10`.
- **v1 does instead:** `js/canvas-grid.js` `draw()` (lines 80-95) strokes ONLY minor lines — the `majorA`/`major` theme values are dead in v1's base grid (they exist in the theme object but are never used in the draw path).
- **Disposition:** REMOVED from the draw pass for v1 parity (parity-remediation round). `GRID_THEME` now carries only the minor-line values.
- **Decision (TBD):** add major-line accents deliberately as a v2-only visual improvement (a heavier 100px grid reads better at scale — especially on large monitors). Would need to update `GRID_THEME` with `major`/`majorA` entries and re-add the pass.

## Desktop multi-drag live-move (vs v1 dim-only)
- **What:** the v2 desktop moves ALL selected icons live during a multi-drag (each icon's rendered position updates each pointer-move tick via reactive position signals + `ctrl.setStyle`).
- **Where:** `js/chrome/desktop/index.tsx` `wireIconDrag` — the `beginDrag.onMove` callback updates `iconPosSignals` for every member of `multiStarts`, making the whole selection slide in real time.
- **v1 does instead:** `js/desktop/icon-drag.js` used the browser's HTML5 Drag-and-Drop API (`dragstart` / `dragend`), which can only produce a "ghost" image and cannot reposition the source elements during the drag. In practice the source icons were left in place at reduced opacity (dimmed by the browser's DnD ghost rendering) — there is no live visual movement in v1.
- **Disposition:** MATCHED v1 by dimming the in-flight icons (opacity 0.4 on `onStart`, restored on `onEnd`/`onCancel`) while keeping the live position update. Pure dim-only (freeze the icons) was not implemented because the SES compartment's pointer cap (`pc-os/pointer` `beginDrag`) is event-loop-driven and already emits `onMove` per tick — suppressing the position update entirely would require a separate "freeze at start" signal path. The accepted trade: live move + dim matches the v1 ghost appearance while being architecturally simpler.
- **Decision (TBD):** keep live move + dim (current), or freeze positions for strict v1 parity (requires wiring a "drag-start snapshot" path in `wireIconDrag` and suppressing `onMove` position updates for multi-drag).

## Clock analog-face ink → `--c-fg` token (vs v1's bespoke navy literal)
- **What / where:** `js/apps/clock/index.tsx` `drawFace` — the dial circle, hour/minute hands, ticks, and hub use `rgb(var(--c-fg) / 0.95)` (resolved canvas-side via `pc-os/theme.color("--c-fg")`).
- **v1 does instead:** `js/apps/clock/index.js` used bespoke literals `rgba(20,40,90,0.95)` (light) / `rgba(230,240,255,0.95)` (dark) — a darker, less-saturated navy than `--c-fg` (`40 60 120` / `180 215 255`).
- **Disposition:** KEPT the token (Eric, 2026-06-02: "accept tokenized color"). The v2 canvas convention is `themeColor(var)` for theme-aware repaint; tokenizing beats re-introducing a one-off literal. A slight navy shift from v1 is the accepted trade.
- **Decision:** SETTLED — tokenized via `--c-fg`. (The second hand already matches v1 exactly via `--c-alert`.)

## Taskbar show-desktop `data-state="active"` button state (vs v1's stateless button)
- **What / where:** the v2 compartment ShowDesktop button (`js/chrome/taskbar/show-desktop.tsx`) carried a `hasSnapshot` signal that stamped `data-state="active"` on the button while the minimize-all snapshot was held.
- **v1 does instead:** `legacy/taskbar/show-desktop.js` keeps the snapshot in a closure variable and sets NO visual/attribute state on the button; `css/cb-taskbar.css` has no `.cb-show-desktop[data-state]` rule. The button looks identical whether or not a snapshot is held.
- **Disposition:** REMOVED for parity (compartment-rebuild review, 2026-06-03). No v2 CSS read the attribute, so it had zero visual effect — pure dead reactive state. The snapshot stays in a plain closure variable; the "clear snapshot if a snapshotted window vanishes" guard is unchanged.
- **Decision:** SETTLED — no button-active state, matching v1.

## Calendar toolbar nav: main-toolbar prev/next + independent mini-browse (vs v1's mini-arrows-as-nav)
- **What / where:** `js/apps/calendar/index.tsx` — the main toolbar carries Prev/Next (`px-chevron-left/right` → `step(±1)` by the active view's unit) + Today + New, and the sidebar mini-month's own arrows (`miniPrev`/`miniNext`) browse the mini month INDEPENDENTLY (set `browsing` without moving `focusDate`; an effect re-syncs `browsing` to `focusDate` on a toolbar/Today nav).
- **v1 does instead:** the v1 visual ref (origin/main, captured 2026-06-06) shows the calendar toolbar's right side is just `[Today (calendar-2)][New (+)]` — NO prev/next there. v1's `.cal-nav-prev`/`.cal-nav-next` (index.js:127-139, wired to `navigate(±1)`) ARE the mini-month arrows, and they move the MAIN `focusDate` (no independent mini-browse). So v1 = mini-arrows navigate the month; v2 = toolbar prev/next navigate + the mini-arrows browse independently. (My calendar-parity-spec.md Phase-1 row "Toolbar: Today, Prev/Next" mis-attributed v1's mini-arrow nav to the toolbar — caught by the visual ref, not the source read.)
- **Disposition:** UNRESOLVED — logged for a deliberate decision, not reflexively changed (ripping out working toolbar nav without re-homing it to the mini-arrows would regress month navigation). Everything else in the calendar matches v1 closely (titlebar, view tabs, mini-month, categories list, month grid, today badge, dimmed outside days).
- **Decision (TBD):** either (a) adopt v1's model — remove toolbar Prev/Next, make the mini-month arrows navigate `focusDate` (drop the independent `browsing` signal), toolbar = `[Today][New]`; or (b) keep v2's richer model (persistent toolbar nav + browse-ahead mini-month) as a deliberate UX improvement. Toolbar button ORDER also differs (v1 `[Today][New]` vs v2 `[New][Today][…]`) — fix with whichever model is chosen.
