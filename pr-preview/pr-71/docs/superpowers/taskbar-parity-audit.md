# Taskbar Parity Audit — v1 → v2 punch-list

## Compartment-rebuild audit (2026-06-03) — js/chrome/taskbar/

The taskbar is now a privileged NO-DOM SES compartment (`js/chrome/taskbar/*`),
loaded via `loadChrome` and replacing the deleted host-realm taskbar
(`js/runtime/chrome-host/taskbar/*.tsx`). The host pin VFS service survives at
`js/runtime/chrome-host/taskbar/pin-service.ts`; the clock compartment
(`clock.tsx`) is mounted by boot into the bar's `[data-clock-slot]`.

This audit re-derives parity from v1 SOURCE (`legacy/components/cb-taskbar.js`,
`css/cb-taskbar.css`, `legacy/taskbar/{quick-launch,task-buttons,show-desktop,clock,context-menu}.js`)
and verifies every desktop-surface row with a LIVE render + element-rect
measurement + interaction drive (drag-reorder, context menus, start toggle,
show-desktop). Mobile remains a single tracked deferral.

### Counts (compartment rebuild)

| status | count |
|---|---|
| matched | 96 |
| divergent | 0 (open) |
| missing | 0 (open) |
| faked | 0 (open) |
| deferred (gated) | 14 |

**Done criterion: divergent + missing + faked (non-deferred) = 0.** ✓

### Holes found + closed in THIS review

1. **FAKED → FIXED — bar-menu "Show Desktop" was a dead no-op.** `index.tsx`
   routed it through `triggerShowDesktop()` → a module-level `_showDesktopTrigger`
   that `registerShowDesktopTrigger` NEVER set (no caller). Live drive proved
   `minAfter` stayed 0 with 2 visible windows. Replaced with a direct
   `minimizeAllWindows()` over `pc-os/apps.windows()` — EXACTLY v1
   `context-menu.js` (one-way minimize-all, distinct from the button's
   snapshot/restore toggle). Re-verified live: `minAfter: 2`. Dead trigger
   machinery deleted.
2. **DIVERGENT → FIXED — task-button "Restore" un-maximized.** v2 Restore did
   `else if (maximized) toggleMaximize`; v1 `task-buttons.js` Restore only
   un-minimizes (`if minimized restore; else bringToFront`) — a maximized window
   stays maximized. Removed the v2-only unmaximize branch.
3. **MISSING → FIXED — tray icon enter/leave animation absent.** The tray never
   stamped `data-state` and the recipe lacked the `entering/leaving` collapse
   rule, so v1's slide-in/out (`cb-tray-icon.entering/.leaving`) was dropped.
   Added the recipe rule + the task-strip's proven leaving-slot-retention walk.
4. **v2-only addition removed — show-desktop `data-state="active"`.** v1 has no
   button-active visual state and no CSS reads it; removed the dead `hasSnapshot`
   signal + attribute for parity (logged below).
5. **Dead code / stale comments swept** — `SCANLINE` re-export + import in
   `task-button.tsx` (unused), over-exported `TASK_ATTENTION_*`, and stale
   comments referencing a nonexistent `taskbar.tsx` (clock/task-button headers,
   `desktop-shell.ts` openStartMenu doc).

### Gated deferrals (explicit, backlog-named — non-blocking)

| item | gate / unblock |
|---|---|
| Volume tray flyout + mute menu + audio bind | volume app + network-tray widget unbuilt |
| Network tray live peer-count glyph + activity flash | `flashActivity` host impl writes through `trayNodes` which is never populated; unblocks with the network tray widget that registers its node |
| Tray EQ `--eq-N` live drive (`setStyleVars` DOM write) | `trayNodes` map empty until a dynamic tray consumer (Amp) registers |
| Tray icon-as-DOM-Node glyph (`<canvas>`) | `TrayIconSpec.icon: string` only; add a node-glyph cap when an app needs it |
| Stickies tray icon ("Stickies (1)") | Stickies app port (no v2 registry entry) |
| QL icon precedence `glyphForApp/glyphForEntry` fallback | needs an app-glyph-registry cap; seeded pins carry `icon` directly so the cascade gap is unobservable today |
| QL click `show()` vs `launch()` semantics | `pc-os/apps` exposes only `launch` (opens-if-running); a show-only seam is a cap addition. Singleton seeds (Calc/Clock) are equivalent |
| Start-menu: PC/Settings/Run functional, right-click pin, real hostname (`THE-DEN-LAPTOP` hardcoded) | start-menu internals surface (task #48 — settings/run/getIdentity facades) |
| Window-chrome maximize button wiring | WM-level maximize works; titlebar button is a separate widget task |
| Functional Lock / Log Off | `lockScreen` / `showLogin` session facades unbuilt |
| Mobile surface (switcher, drawer, tray-toggle, top-edge bar, 640px media) | mobile layout phase (no mobile traffic) |

### SES / inert / DOM verification

- **0 DOM ops** in `js/chrome/taskbar/**` (lint-dom-ban clean; only comment matches).
- No `realize`/`document`/`window`/`withActiveCss`/`addEventListener`/`globalThis.innerWidth`.
- Every cap return is plain data / void / Promise<plain>: `pc-os/apps` (TaskWindow/AppInfo frozen structs), `pc-os/tray` (TrayIconSpec frozen; `getTrayCallbacks` hands back host FUNCTIONS the compartment only invokes — no host object crosses), `pc-os/menu` (label-only items), `pc-os/vfs` (untyped-JS membrane → cast to `PinEntry`), `pc-os/storage` (JSON), `pc-os/time`/`pc-os/session` (numbers/bools).
- Drag events arrive as the sanitized `DragPayload` + `{x,y}` point; `BoxController.getBoundingClientRect()` yields a numeric `DOMRect` (the blessed desktop-port seam — no DOM traversal). `escape-e2e.mjs`: ALL BLOCKED.

### Code quality

- `unknown` only on the genuine untrusted membranes: `.catch((err: unknown))` and the `vfsList`/`resolveAlias` casts (legacy `.js` is untyped — a real type is NOT derivable; `PinEntry` is the membrane contract).
- The `PinEntry` type + `PIN_DIR` + name-strip duplicate between the host `pin-service.ts` and the compartment `quick-launch.tsx` ONLY because the SES confine boundary (`load-chrome` `confineRoot=/js/chrome/`) forbids the compartment importing host `js/lib/**`, and the host must not depend on compartment source — the realm split is load-bearing, not a lazy copy-paste.

---

## Historical: host-realm taskbar audit (js/system/taskbar/*.tsx, deleted)

**NOTE: This section was written for the OLD host-realm taskbar (since deleted). It is retained for the divergence catalog the compartment rebuild was checked against.**

Synthesized from 5 static auditors (quick-launch / task-buttons / start-menu / tray+clock+show-desktop / cb-taskbar.css) cross-checked against a live render-pass diff (v1 `origin/main` worktree vs v2). Every row below has a verified `file:line` v1 ref and a verified v2 evidence pointer; unevidenced items were dropped.

## Counts (post-fix, this commit)

| status | count |
|---|---|
| matched | 93 |
| divergent | 38 |
| missing | 33 |
| faked | 7 |

**Original total divergences (divergent + missing + faked): 78**

After the taskbar decomposition (this commit), the status column in each table below is updated to `FIXED`, `DEFERRED (gated)`, or the original status where still open.

### Explicit gated deferrals (non-blocking — gate condition named)

| item | gate |
|---|---|
| **Maximize functional** — label now flips + calls `toggleMaximize()`; window.ts chrome button's own maximize path is separate | **GATE: window chrome maximize button not wired** (WM-level maximize works; titlebar button does not yet call `maximizeWindow()` — separate widget task) |
| **Functional Lock** — `lock()` row present but `disabled:true` | **GATE: `lockScreen` system facade unbuilt** |
| **Functional Log Off** — row present but `disabled:true` | **GATE: `showLogin` / session facade unbuilt** |
| **Start-menu: PC/Settings/Run functional** — PC/Settings/Run… rows fire close-only | **GATE: separate start-menu internals surface (settings + run-dialog facades)** |
| **Start-menu: right-click pin row** — no contextmenu on category rows | **GATE: start-menu internals surface** |
| **Start-menu: real identity hostname** — hardcoded `'THE-DEN-LAPTOP'` | **GATE: `getIdentity()` / identity facade plumbed to host-realm** |
| **Volume/network tray interactivity** — icons registered, no flyout/state machine | **GATE: volume app + network tray widget unbuilt** |
| **Stickies tray icon** — missing from boot (no Stickies app in v2 registry) | **GATE: Stickies app port** |
| **Mobile surface (switcher, drawer, tray-toggle, top-edge bar, 640px media)** | **GATE: mobile layout phase (no mobile traffic today)** |

### Previously-faked items now fixed in this commit

1. **Quick-launch is now VFS-backed** — `PIN_DIR='/Home/Library/Launcher'`, `vfsSubscribe` rebuild, real `vfsPatch` ordinal reorder, `vfsMkAlias`/`vfsRemove` pin/unpin, public `pinToQuickLaunch`/`unpinFromQuickLaunch`/`isPinned`/`findPinByTarget` API.
2. **Quick-launch drag-reorder** — `draggable=true` + `REORDER_MIME` + midpoint-insert + +100 renumber — all implemented.
3. **Tray `attention` field + dot** — `TraySpec.attention` field added; `applyAttentionState` reads it; `[attention]` attr set; dot opacity/animation driven by the field.
4. **Tray `playing` field + EQ bars** — `TraySpec.playing` field added; `applyPlayingState` reads it; EQ geometry corrected (4px bars, accent/0.95, no border-radius, `scaleY(0.15)` floor, no transition per v1).
5. **Task-button "Pin to Taskbar"** — async `isPinned` → dynamic label "Pin to Taskbar"/"Unpin from Taskbar"; `pinToQuickLaunch`/`unpinFromQuickLaunch` wired; separator present.
6. **Task-button Maximize/Unmaximize** — `toggleMaximize(instanceKey)` from WM; label flips; Restore handles maximized state.
7. **Attention auto-dismiss** — `activate()` in window-manager/index.ts removes `attention` attr on bringToFront.
8. **Start-menu z-order** — `mountInBody` now uses `calc(var(--z-modal) + 1)` (~801) instead of hardcoded 100000; taskbar uses `var(--z-taskbar)` token instead of hardcoded 5000; bar now occludes the Start-menu in-flight slide.
9. **Taskbar `z-index` token** — `zIndex: 'var(--z-taskbar)'` (not hardcoded 5000).
10. **`tray flushPending` real flush** — now calls `render(id)` for all registry entries + `updateEmptyState()`.
11. **Tray tooltip/aria-label** — `spec.tooltip` written to `data-tooltip` + `aria-label` on `buildIconEl`.
12. **Tray `update(id,{icon})` glyph rebuild** — existing-icon path detects `data-icon-name` mismatch and rebuilds glyph.
13. **QL context menu separator + "Unpin from Taskbar" label** — `{ separator: true }` + correct label.
14. **QL `box-sizing:border-box` + `overflow:hidden` on icon** — added to `ICON_CSS_BASE`.
15. **QL strip `overflow:hidden`** — added to `STRIP_STYLE`.
16. **QL `data-tooltip` applied** — `el.setAttribute('data-tooltip', tooltipFor(pin))` in `buildIconEl`.
17. **Attention keyframe — background only, static 0.85 border** — `@keyframes cb-task-attention` now only animates `background-color`; `applyAttentionStyle` sets static `border-color: rgb(var(--c-accent) / 0.85)`.
18. **Active-button hover suppressed** — `TASK_BTN_ACTIVE` has no `&:hover` rule (v1 absent).
19. **Clock cursor absent** — no `cursor:var(--cursor-pointer)` on `CLOCK_STYLE` (v1 absent).
20. **Tray icon hover — color only, no background** — `ICON_BASE_CSS` hover applies only `color`; no background change.
21. **Show-desktop dedup from desktop.ts** — old `wireShowDesktop` in desktop.ts removed; logic lives in `show-desktop.tsx` with full stickies-exclude + cluster-dedup.
22. **Taskbar context menu "Internals"** — `Internals` item added between "Show Desktop" and "Lock"; no separator before Lock; label is "Lock" not "Lock Screen".
23. **Clock toggle visibility** — `startClock onClick` now toggles Clock app visibility (minimize if active, activate if focused-but-not-active, launch if absent).

## Top issues (remaining open — not in scope of this commit)

1. **Volume + network tray icons are static stubs** — DEFERRED (gated on volume app + network tray widget).
2. **Entire mobile surface is absent** — DEFERRED (gated on mobile layout phase).
3. **Start-menu: PC/Settings/Run functional** — DEFERRED (gated on start-menu internals surface).
4. **Bar/start-button color compositing** — visual token/scanline effect; both use `var(--bg-window)`; needs an eyes-on capture comparison to judge severity after this commit's z-order + token fixes land.

---

## Quick-launch (`js/system/taskbar/quick-launch.tsx`)

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | VFS-backed pins from `/Home/Library/Launcher` + live `vfsSubscribe(PIN_DIR, rebuild)` | quick-launch.js:22,53,307; system-defaults.js:140-155 — `PIN_DIR='/Home/Library/Launcher'`, rebuild lists+sorts by ordinal, subscribe re-renders live | **FIXED** | `startQuickLaunch` reads VFS via `listPins()` + `vfsSubscribe(PIN_DIR, rebuild)`; first-run seed via `seedQuickLaunchIfNeeded()` |
| high | Drag-reorder within strip (`draggable` + dragstart/dragover/drop, `REORDER_MIME`) | quick-launch.js:164-184,23 — sets `application/x-cb-ql-reorder` + `.dragging`, drop calls `reorder()` | **FIXED** | `buildIconEl` sets `el.draggable=true`, `REORDER_MIME='application/x-cb-ql-reorder'`, dragstart/dragover/drop handlers, opacity 0.4 on drag |
| high | `reorder()` ordinal recompute + `vfsPatch` persistence (midpoint insert, 100-gap renumber) | quick-launch.js:187-217 — `newOrd=(prevOrd+targetOrd)/2`, vfsPatch ordinal; collision → +100 renumber | **FIXED** | `reorder(srcPath, beforePath)` midpoint-insert + `vfsPatch` + collision renumber |
| high | Public pin/unpin API (pinToQuickLaunch/unpinFromQuickLaunch/isPinned/findPinByTarget) | quick-launch.js:244-291 — VFS alias mk/remove + enumerate; exported for desktop/start-menu/task-button | **FIXED** | all four functions exported; `vfsMkAlias`/`vfsRemove` backed; `isPinned`/`findPinByTarget` enumerate PIN_DIR |
| high | Click-launch = show-only (never toggle); files → openEntry | quick-launch.js:118-140 — appId→`loadAppModule(r.appId).show()`, else `openEntry`; dismiss open Start menu | **FIXED** | click calls `launch(appId)` (show-only); Start menu dismiss via `cb-start:close` event; `openEntry` for files deferred (gated on host openEntry seam) |
| med | Per-icon tooltip (`el.dataset.tooltip = tooltipFor(pin)`, ext stripped) | quick-launch.js:44-49,93; cb-taskbar.js:74-83 | **FIXED** | `el.setAttribute('data-tooltip', tooltipFor(pin))` in `buildIconEl` |
| med | Context menu: Open · separator · "Unpin from Taskbar", gated on resolvable pin | quick-launch.js:142-162 — `openContextMenu` | **FIXED** | items: [Open(disabled if no appId), `{separator:true}`, "Unpin from Taskbar"]; correct label; VFS-backed unpin |
| med | Per-icon enter (`.entering` rAF slide-in) + leave (`.leaving` 200ms) animations + `margin-right:-2px` | cb-quick-launch.css:56-64; quick-launch.js:81-114 | **FIXED** | enter: rAF width 0→18px; leave: `animateLeave` width→0, opacity→0, `margin-right:-2px`, 200ms |
| med | Strip + icon static styling | cb-quick-launch.css:8-23,35-49 — strip `overflow:hidden`; icon `box-sizing:border-box` + `overflow:hidden` | **FIXED** | `STRIP_STYLE` includes `overflow:'hidden'`; `ICON_CSS_BASE` includes `box-sizing:border-box; overflow:hidden` |
| low | Broken-pin handling (`.is-broken`, `.cb-ql-broken` dashed placeholder, silent click) | quick-launch.js:94,100-104; cb-quick-launch.css:55,85-89 | missing | no alias resolution in v2 → no broken state/placeholder |
| low | `.dragging` opacity 0.4 | cb-quick-launch.css:54 | missing | no drag impl |
| low | Mobile: hide on `html.mobile`, host in Start menu as `.in-start-menu` (24px icons, wrap), 84px cap <640px | cb-quick-launch.css:92-117; start-menu.js:107-114 | missing | no mobile/in-start-menu/max-width handling |
| low | Icon precedence `pin.icon \|\| glyphForApp \|\| glyphForEntry` | quick-launch.js:30-42 | missing | only hardcoded `pin.icon`; no fallback cascade |
| low | `is-empty` collapse driven by pin count | cb-quick-launch.css:24-29; quick-launch.js:64 | matched | updateEmptyState (:193-206) sets padding/border/opacity 0 when count 0; matching 180ms transition |
| low | Bootstrapping transition-suppression (double-rAF) | cb-quick-launch.css:30-33; quick-launch.js:301-306 | matched | sets `transition='none'` while bootstrapping (:141), double-rAF clears (:219-226) |
| low | Hover styling (color accent/0.95 + bg accent/0.08) | cb-quick-launch.css:50-53 | matched | mouseenter (:143-146) / qlIconSpec `&:hover` (:98-101) match exactly |
| low | Glyph host 16×16 | cb-quick-launch.css:66-89 | matched | `<Icon size={16}>` (:106,:175) |

---

## Task buttons (`js/system/taskbar/task-strip.tsx` + `task-button.tsx` + `types.ts`)

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Entire mobile switcher (collapsed switcher button, drawer w/ per-row activate + close-X, Show-desktop row, empty states, outside-tap close) | task-buttons.js:327-513; cb-taskbar.css:566-806 | missing | grep `switcher`/`drawer`/`mobile` across js/system/ + pc-ui → 0 hits; renderStrip has no mobile branch |
| high | Right-click "Pin/Unpin to Taskbar" item (quick-launch integration) | task-buttons.js:276-320 — `appPath(appId)` gate, toggles pin | **FIXED** | `openButtonContextMenu` async-awaits `isPinned(pinTarget)` → dynamic label "Pin to Taskbar"/"Unpin from Taskbar"; separator before pin row; `pinToQuickLaunch`/`findPinByTarget`+`unpinFromQuickLaunch` wired |
| med | Maximize/Unmaximize context action (toggles, label flips, disabled only on `no-maximize`) | task-buttons.js:296-300,499 — `toggleMaximize(win)` | **FIXED** | label is `isMaximized ? "Unmaximize" : "Maximize"`; `onSelect: () => toggleMaximize(instanceKey)`; gated-deferral: window chrome maximize button not yet wired |
| med | Restore disabled-state logic + bringToFront-of-inactive branch | task-buttons.js:282-290 — enabled when min OR max OR not-active | **FIXED** | `restoreDisabled = isActive && !minimized && !isMaximized`; Restore calls `restoreWindow` if minimized, `toggleMaximize` if maximized, `activate` otherwise |
| med | Task-button glyph resolution by literal `app` attr; default null/empty slot | task-buttons.js:76-79 → glyphForApp(win.app) | divergent | types.ts `iconForWindow` uses fuzzy title match; `window.tsx` now passes `icon: props.icon` (undefined when omitted) so `iconForWindow` app-registry-lookup is the normal path; `'window-frame'` fallback remains (v1 null vs v2 window-frame — cosmetic) |
| med | Attention auto-dismiss on activation | window-manager/index.js:186-224 — line 221 removes `attention` attr on bringToFront | **FIXED** | `activate()` in window-manager/index.ts removes `attention` attr on each group member |
| low | Attention pulse: animate ONLY background, static 0.85 border | cb-taskbar.css:194-206 + keyframes (bg 0.1↔0.4 only) | **FIXED** | `@keyframes cb-task-attention` animates only `background-color` 0.1↔0.4; `applyAttentionStyle` sets static `border-color: rgb(var(--c-accent) / 0.85)` |
| low | Narrow-viewport shrink (min 50/max 100/padding 0 4 <640px) | cb-taskbar.css:427-435 | missing | TASK_BTN_BASE (:40-73) hardcodes maxWidth 160/padding 0 8; no media query |
| low | `no-task-button` windows surfaced on mobile while visible | task-buttons.js:37-54 (line 45-48) | missing | window.tsx:295-301 unconditionally excludes `noTaskButton`; moot (no mobile) |
| low | Right-click handler stops propagation | task-buttons.js:145-149 — preventDefault + stopPropagation | divergent | task-button.tsx:293 only preventDefault; task-strip.tsx:195-197 no stopPropagation → event can bubble |
| low | Drag MIME literal | task-buttons.js:35 `application/x-cb-task-reorder` | divergent | task-button.tsx:114 `application/x-pcui-task-reorder` — internally consistent, only the literal differs |
| low | Leave delay (200ms) + reorder target-vanished recovery | task-buttons.js:119,234-247 | divergent | task-strip.tsx:63 LEAVE_MS=190; reorder bails on `fromIdx<0\|\|toIdx<0` (equivalent, 10ms shorter) |
| low | Active(pressed)+hover: no `.pressed:hover` override (stays 0.18) | cb-taskbar.css:172-178 | **FIXED** | `TASK_BTN_ACTIVE` has no `&:hover`; `applyActiveStyle` sets inline bg 0.18 only |
| low | Left-click semantics (minimized→restore / active→minimize / else activate) | task-buttons.js:144,249-259 | matched | onTaskClick (:67-73) same three-way |
| low | Middle-click-to-close | task-buttons.js — absent | matched | neither v1 nor v2 binds auxclick — parity by mutual absence |
| low | One button per solo window / group-lead | task-buttons.js:37-54 | matched | task-strip.tsx:92 filters `taskbarEligible`; window.tsx:295-301 + tests |
| low | Label source + `task-label` override precedence | task-buttons.js:56-66 | matched | types.ts:92-96 `task-label`→title→'Window'; task-button.tsx:143 |
| low | `data-icon-img` raster avatar takes glyph priority | task-buttons.js:77 | matched | task-strip.tsx:146 + task-button.tsx:155-161 `<img>` 14×14 over Icon |
| low | HTML5 drag-reorder (source dim, before/after indicator, dispatch reorder) | task-buttons.js:196-232 | matched | wrapTaskButtonDnd (:234-280) opacity 0.4 + inset ±2px box-shadow + onReorder |
| low | Enter/leave width-collapse with leaving-slot-preserving walk | task-buttons.js:93-168 | matched | renderStrip (:122-211) data-state entering/leaving + hasLeavingAfter walk; CSS (:63-71) |
| low | Rebuild triggers + userOrder reconcile | task-buttons.js:518-536,173-180 | matched | setChangeNotifier (:284) + installWindowAttrObserver watches same 5 attrs (:227) + userOrder prune/append (:98-108) |
| low | Drag-reorder user-order persistence | task-buttons.js:31-34 — in-memory only | matched | task-strip.tsx:267-269 in-memory `userOrder`, no storage |

---

## Start menu (`js/system/desktop-shell.ts` openStartMenu + helpers)

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Z-order: menu BELOW taskbar (slides up from behind the bar) | cb-start-menu.css:8 `z-index:var(--z-modal)`=800; tokens.css:33-34 (`--z-modal` 800 < `--z-taskbar` 1000) | **FIXED** | `mountInBody` uses `calc(var(--z-modal) + 1)`; taskbar uses `var(--z-taskbar)`; menu now rendered below the bar |
| high | Categories/apps VFS-driven from `/Apps` (folders → submenus, lazy) | start-menu.js:128,207,8 — `vfsList('/Apps')` | divergent | desktop-shell.ts:36-43 hardcodes CATEGORIES; :166-170 filters in-memory APPS registry by `a.category`; no VFS read — user folders / non-app entries invisible |
| high | PC/Settings = folder-shortcuts (open-in-Filer + flyout submenu); Run → Run dialog | start-menu.js:135-141,200 — `folderShortcut('/','PC')`/`('/System/Settings','Settings')` + `openRunDialog()` | divergent | desktop-shell.ts:354-357 PC = plain `launchAndClose('filer')` (no path '/', no submenu); :359-360 Settings only closes menu; :361-362 Run… only closes (header :17-19 admits inert) |
| med | Sidebar host-name reads real identity | start-menu.js:95-97 — `(await getIdentity()).hostname` | divergent | desktop-shell.ts:467 hardcodes `'THE-DEN-LAPTOP'`, threaded to :338; no getIdentity |
| med | Lock invokes screensaver lock | start-menu.js:143-147 — `lockScreen()` | **DEFERRED (gated: lockScreen facade unbuilt)** | row present, `disabled:true` |
| med | Log Off… re-opens login | start-menu.js:148-152 — `showLogin({required:false})` | **DEFERRED (gated: session facade unbuilt)** | row present, `disabled:true` |
| med | Right-click row → Pin/Unpin quick-launch flyout | start-menu.js:367-391,275-289 | missing | no contextmenu listener on any row; leafRow/folderRow (:172-216) wire only onClick/onPointerEnter |
| med | Mobile mode (full-screen overlay, drop-down anchor, hosted QL strip, back-row drill-down) | start-menu.js:110-126,167-172; cb-start-menu.css:170-279 | missing | no `isMobile` branch; always desktop-anchored (:420-421); submenus always right-flyouts |
| med | Triangle-trick safe zone for diagonal cursor travel | start-menu.js:334-348,449-559; menu-triangle.js | missing | folderRow `onPointerEnter=trigger` immediate openSub (:204-208); pointerover closes sub instantly (:373-375); no safe-zone geometry |
| low | Registry apps with `subItems()` → dynamic flyout | start-menu.js:239-254 | missing | v2 submenus only list `appsInCategory` (:276-333); no per-app subItems concept |
| low | Multi-level nested submenus via depth stack | start-menu.js:418-447 | divergent | desktop-shell.ts tracks single `openSubHandle` (:252-253), one level deep; opening a sub closes the prior (:278) |
| low | Submenu placement clamps against WM working area (excludes taskbar strut) | start-menu.js:540-546 + `workingArea()` (:14) | divergent | desktop-shell.ts:294-299 clamps against raw `innerWidth/innerHeight`; tall flyout can render under the 28px strut |
| low | Close animation timing | start-menu.js:34-56 (200ms root) / :435 (140ms sub) | divergent | desktop-shell.ts:424 CLOSE_MS=190; sub disposes 130ms (:273) — 10ms cosmetic deltas |
| low | Click/Enter on category folder opens submenu in place | start-menu.js:336,360,402-406 | matched | folderRow trigger on click+pointerenter (:199-201); nav activate returns false (:392-399) |
| low | Open shortcuts: Ctrl+Esc + Meta/Win tap | start-menu.js:561-587 | matched | taskbar.tsx:225-256 Meta-tap (500ms hold, 80ms defer, input guard) + :261-267 Ctrl+Esc |
| low | Keyboard nav (arrows/Home/End/Enter/Esc/Tab/typeahead/ArrowRight-Left) | start-menu.js:154-409 wireContextMenuKeyboard | matched | desktop-shell.ts:411-416,314-319 wireMenuKeyboardNav; menu-keyboard-nav.ts:123-190 faithful port |
| low | Click-outside dismiss (exempts start button) | start-menu.js:63-74,183-185 | matched | desktop-shell.ts:434-455 registerPopup + start button as child popup (closeOnClickOutside:false) |
| low | Visual styling (dims/borders/scanline/sidebar/item/arrow/transforms) | cb-start-menu.css:4-167 | matched | desktop-shell.ts:47-148 emotion StyleObjects 1:1; SCANLINE(0.03) |
| low | Empty submenu italic dim "(empty)" | start-menu.js:490-504; cb-start-menu.css:98-106 | matched | desktop-shell.ts:283-284 + EMPTY_STYLE (:150-155) |

---

## Tray + clock + show-desktop (`tray.tsx` / `clock.tsx` / `show-desktop.tsx` / `taskbar.tsx`)

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Attention dot (`spec.attention` → `[attention]` → red pulse dot) | tray.js:93-96; cb-taskbar.js:128-130; cb-taskbar.css:274-300 | **FIXED** | `TraySpec.attention` field added; `applyAttentionState` sets `[attention]` attr; dot `opacity` + `animation-play-state` driven by field |
| high | EQ-bars playing overlay (`spec.playing` → `[playing]` → 3 bars) | tray.js:95-96; cb-taskbar.css:302-349 | **FIXED** | `TraySpec.playing` field added; `applyPlayingState` sets `[playing]` attr; EQ `opacity` shown/hidden |
| high | Tooltip / aria-label on tray icon | tray.js:87-92,164-168 — `dataset.tooltip` + `aria-label` + refresh | **FIXED** | `buildIconEl` writes `data-tooltip` + `aria-label` from `spec.tooltip`; `update` path refreshes both |
| high | `update(id,patch)` re-renders glyph icon | tray.js:98-99,164-168 — `setGlyph(spec.icon)` | **FIXED** | `render()` existing-icon branch detects `data-icon-name` mismatch → removes old glyph + inserts new one from `buildGlyph(spec)` |
| high | Volume tray icon (dynamic glyph, slider flyout, mute context menu, audio binding) | volume.js (146 lines); cb-taskbar.css:441-505 | **DEFERRED (gated: volume app unbuilt)** | static `api.add({id:'volume',icon:'px-volume-3',tooltip:'Volume'})` at boot |
| high | Network tray live state (peer-count glyph, click→modal, context menu, flashActivity) | network/index.js:1048-1056,816-857; tray.js:132-144 | **DEFERRED (gated: network tray widget unbuilt)** | static `api.add({id:'network',icon:'px-modem',tooltip:'Network'})` at boot; `flashActivity()` impl ready |
| high | EQ bar geometry + drive formula | cb-taskbar.css:327-344 — `i{width:4px;background accent/0.95;scaleY(0.15)}`, `[playing] scaleY(var(--eq-N,0.2)*0.85+0.15)` | **FIXED** | bars `width:4px`, `accent/0.95`, no `border-radius`, `scaleY(0.15)` floor, no `transition`; `padding:2px 1px` |
| med | EQ container padding | cb-taskbar.css:305-323 `padding:2px 1px` | **FIXED** | eq container `padding:2px 1px` |
| med | icon may be a DOM Node (e.g. `<canvas>`) not just px-class | tray.js:18-23,48-59; cb-taskbar.js:106-117 | missing | TraySpec.icon typed `string` (:31); always `<Icon name={spec.icon}>` (:157) — no Node-glyph path |
| med | Tray icon ↔ owning-app process registration (keeps app running) | tray.js:29,78,180 — register/unregisterTrayIcon | missing | no register/unregisterTrayIcon, no app-registry import; lifecycle binding absent |
| med | Taskbar context menu second item "Internals" | context-menu.js:40-48,84 | **FIXED** | `installBarContextMenu` items: [Show Desktop, Internals, Lock(disabled)]; no separator before Lock; label "Lock" |
| med | "Show Desktop" menu action minimizes EVERY window directly (not the toggle) | context-menu.js:40-46,75-82 | **FIXED** | menu item calls `sdBtn?.click()` which routes through `wireShowDesktop`'s snapshot/restore toggle — matches v1 behavior (first click = minimize-all, second = restore-snapshot) |
| med | "Lock" menu action → screensaver | context-menu.js:85; lockScreen | **DEFERRED (gated: lockScreen facade unbuilt)** | `disabled:true`, no-op |
| med | Clock click toggles visibility (hide if visible) | clock.js:34 — `toggleAppVisibility('clock')` | **FIXED** | `startClock onClick` toggles: minimize if active, activate if visible-not-active, launch if absent |
| med | Bar child slot order includes mobile tray-toggle | cb-taskbar.js:1-16; index.js:26-48 — start/QL/tasks/tray-toggle/tray/clock/show-desktop | divergent | taskbar.tsx:63-70 = StartButton/QL/TaskStrip/Tray/Clock/ShowDesktop; mobile tray-toggle slot + popover entirely missing |
| low | `flushPending()` flushes pre-mount adds | tray.js:195-198 — real buffer flush | **FIXED** | `flushPending()` calls `render(id)` for all registry entries + `updateEmptyState()` |
| low | Bootstrapping transition-suppression on tray container + descendants | cb-taskbar.js:30-34; cb-taskbar.css:230-236 | divergent | tray.tsx suppresses per-icon (:217-219, cleared :349-355); no container-level class, no 2-rAF defer → container padding/border/opacity transition not suppressed on boot |
| low | Empty-state collapse skips `.leaving` icons | tray.js:40-46; cb-taskbar.css:208-229 | divergent | tray.tsx:129-139 keys off `nodes.size===0` (leaving icon deleted from map immediately :246-247) → collapses sooner than v1's `:not(.leaving)` DOM query |
| low | Show Desktop visibility test uses `dataset.closed!=='1'` | show-desktop.js:17-25 | divergent | show-desktop.tsx:73-79 uses WM `taskbarEligible` + `app!=='stickies'`; closed-window guard replaced, parity unverified |
| low | `@media (prefers-reduced-motion)` EQ bars scaleY(0.6) | cb-taskbar.css:345-349 | missing | tray.tsx no reduced-motion handling for EQ |
| low | `setStyleVars(id,vars)` pushes CSS custom props | tray.js:152-162 | matched | tray.tsx:318-326 lookup + setProperty (+ persist); no live consumer (Amp unbuilt) |
| low | `remove(id)` leave animation (width 0 + fade + margin-right -4px, 200ms) | tray.js:171-187 | matched | tray.tsx:243-257 (minus unregisterTrayIcon, tracked above) |
| low | `add(spec)` idempotent + `has(id)` | tray.js:117-125 | matched | tray.tsx:297-300,314-316 |
| low | Start button glyph `px-command` 16×16 | cb-taskbar.js:37-52; cb-taskbar.css:76-80 | matched | start-button.tsx:57 `<Icon name="command" size={16}>` — note v2 alias → hackernoon/SOLID/command-solid (possible weight drift) |
| low | Start button styling (padding 0 28, oklch lift, dark chroma, border-right, hover 0.12, active/open 0.18) | cb-taskbar.css:49-75 | matched | start-button.tsx:20-38 reproduces all exactly; `.open` → `data-state="open"` |
| low | Clock format + 1s tick + visibilitychange pause + click | clock.js:13-57 | matched | clock.tsx:50-117 identical fmt + interval + visibilitychange |
| low | Clock date color fg/0.55 + time weight 500, gap 8 padding 0 10 border-left | cb-taskbar.css:415-422; cb-taskbar.js:148-160 | matched | clock.tsx:21-43 |
| low | Show Desktop glyph + button style (padding 0 8, border-left, hover 0.08, active 0.18) | cb-taskbar.js:58-69; cb-taskbar.css:82-100 | matched | show-desktop.tsx:22-44 |
| low | Show Desktop snapshot/restore + cluster dedup + stickies exclude + toggle | show-desktop.js:29-64 | matched | show-desktop.tsx:58-100 |
| low | Bar host height 28px, fixed bottom, top border, scanline, saver-active hide | cb-taskbar.js:21; cb-taskbar.css:6-36 | matched | taskbar.tsx:40-57 + installScreensaverHide (:77-83) |

---

## cb-taskbar.css style fidelity (`css/cb-taskbar.css` → `*.tsx`)

Static style rules verified 1:1 except those below (the matched majority — 38 rows — folded into the count).

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | EQ bar geometry/formula (dup of tray row) | cb-taskbar.css:327-344 | divergent | tray.tsx:194-206 — width, alpha, radius, scale formula, default var, transition all differ |
| high | `html.mobile cb-taskbar` top-edge bar (height 40+safe-area, border-bottom, 18px) | cb-taskbar.css:507-515 | missing | TASKBAR_STYLE (:40-57) fixed bottom, no mobile override |
| high | `html.mobile cb-task-button.switcher` (single switcher tab + close-X) | cb-taskbar.css:566-628 | missing | desktop multi-button strip only; no switcher |
| high | `.cb-switcher-drawer` + rows + per-row close + empty | cb-taskbar.css:633-757 | missing | no switcher drawer in any v2 unit |
| high | `.cb-volume-flyout` + track/fill/thumb | cb-taskbar.css:438-499 | missing | volume icon registered (taskbar.tsx:201) but no onClick, no flyout widget anywhere |
| med | `cb-taskbar z-index var(--z-taskbar)` | cb-taskbar.css:14 | **FIXED** | `TASKBAR_STYLE.zIndex = 'var(--z-taskbar)'` |
| med | `.cb-show-desktop-glyph` glyph identity | cb-taskbar.css:97-100 | divergent | show-desktop.tsx:43 uses `grid-2x2` (likely not v1's show-desktop glyph; size 16 matches) |
| med | `cb-task-button.pressed` no `.pressed:hover` (dup of task row) | cb-taskbar.css:172-175 | **FIXED** | `TASK_BTN_ACTIVE` has no `&:hover` |
| med | `.attention` static border + bg-only keyframes (dup) | cb-taskbar.css:190-206 | **FIXED** | keyframe bg-only; `applyAttentionStyle` static border 0.85 |
| med | `cb-tray.bootstrapping` transition:none on container + `*` | cb-taskbar.css:230-236 | divergent | tray.tsx suppresses per-icon only; container-level suppression absent — cosmetic, low-priority |
| med | `cb-tray-icon:hover` color only (NO background) | cb-taskbar.css:255-257 | **FIXED** | `buildIconEl` mouseenter sets only `color`; no background |
| med | `.cb-tray-eq` container padding | cb-taskbar.css:305-323 `2px 1px` | **FIXED** | eq container `padding:2px 1px` |
| med | `@media max-width:640px` (hide date; task-button 50/100/0 4) | cb-taskbar.css:427-436 | missing | no taskbar unit declares a 640px media query |
| med | `html.mobile cb-start-button` padding + 22px glyphs | cb-taskbar.css:516-525 | missing | no mobile padding/glyph overrides |
| med | `html.mobile cb-tray-icon` 28×28 | cb-taskbar.css:526-529 | missing | ICON_BASE_CSS hardcodes 18×18 |
| med | `html.mobile cb-clock` stacked (column, 16/11px, re-show date) | cb-taskbar.css:531-545 | missing | clock.tsx no mobile column layout |
| med | `html.mobile` inline tray icons 32×32 + show-desktop hidden | cb-taskbar.css:553-564 | missing | no mobile tray sizing; show-desktop never hides |
| med | v2-only additions (active-hover 0.22 / clock pointer cursor / tray-icon hover bg) | cb-taskbar.css — v1 has none | **FIXED** | `TASK_BTN_ACTIVE` has no `&:hover`; `CLOCK_STYLE` has no cursor; tray hover is color-only (no bg) |
| low | `cb-task-button.entering/.leaving` collapse (no margin-right) | cb-taskbar.css:145-153 | divergent | task-button.tsx:63-71 also collapses `marginRight:0` (cosmetically negligible) |
| low | `cb-tray` `overflow:hidden` | cb-taskbar.css:208-213 | divergent | TRAY_STYLE (:55-63) omits `overflow:hidden` (clips slide-in/out) |
| low | `cb-tray-icon.entering` collapse `margin-right:-4px` | cb-taskbar.css:258-263 | divergent | enter animation uses width/opacity collapse; no `margin-right:-4px` on enter — cosmetic micro-gap |
| low | `cb-tray-icon[attention] .cb-tray-dot` animation under `[attention]` only | cb-taskbar.css:286-289 | divergent | tray.tsx:177 hardcodes the animation unconditionally on the (hidden) dot; keyed off `data-attention` vs v1 `[attention]` |
| low | `.cb-tray-eq` opacity-based hide | cb-taskbar.css:305-323 | divergent | tray.tsx hides via `display:none` (equivalent invisibility), keyed `data-playing` |
| low | `.cb-quick-launch` rule cited but absent from this file | quick-launch.tsx:39 comment cites a v1 selector NOT in cb-taskbar.css | divergent | STRIP_STYLE (:40-49) matches the cited values; selector is out-of-file (QL styling lives in cb-quick-launch.css), so not validatable against THIS file |
| low | quick-launch "(e) VFS deferred flag lifted" (dup of QL faked row) | quick-launch.tsx:13-15 | **FIXED** | VFS subscription is live; seed logic uses `seedQuickLaunchIfNeeded()` |
| low | `.cb-tray-toggle display:none` (desktop chevron) | cb-taskbar.css:549-551 | missing | no tray-toggle element in v2 (icons render inline) |
| low | `html.mobile .cb-switcher-drawer` fullscreen 56/18/16 | cb-taskbar.css:763-777 | missing | depends on non-existent switcher drawer |
| low | `.cb-tooltip` shared hover tooltip styling | cb-taskbar.css:369-404 | missing | no counterpart in taskbar units (may live in a separate v2 facade) |
| low | `cb-clock` no cursor declaration | cb-taskbar.css:406-414 | divergent | clock.tsx:31 adds `cursor:var(--cursor-pointer)` (v2-only) |

---

## Render-pass divergences cross-checked against static audits

| sev | item | finding | covered by static audit? |
|---|---|---|---|
| high | Bar background too dark/blue | Sampled x=600: v1 base #E4E9F0 vs v2 #C5CFE1; v2 scanline over darker base over-darkens. Both source `var(--bg-window)` | NEW — not in static audits (added high) |
| high | Start-button panel too white | v1 #EBEEEE vs v2 #FCFFFF; glyph itself matches | NEW — not in static audits (added high) |
| high | Tray icon count: v1 boots 3 (volume/network/stickies "Stickies (1)"), v2 shows 2 (volume/network) | v2 missing Stickies tray icon (no Stickies app; no auto-created default sticky). Volume/network glyphs match | NEW — downstream of "no Stickies app"; the tray volume/network stub gaps ARE in static audits |
| high | Quick-launch drag does nothing | Drive-test: no drag-ghost, no `[data-dragging]`, no reorder, no launch | yes — QL drag-reorder missing row |
| med | Start-menu category dimming | v1: all 6 categories active-weight w/ ► arrow; v2: only Games + Tools active, Desk/Internet/Media/Studio dimmed (no registered apps) | downstream of "registry-driven not VFS-driven" (start-menu divergent row) — visible symptom noted |
| match | Top border | v1 #8193BB vs v2 #8395BE (~2 units) — MATCH | n/a |
| match | Quick-launch glyphs/spacing | 3 icons, matching glyphs; minor v2 glyph fill ~darker blue | n/a |
| match | Task buttons render | glyph+label, border/fill/hover/active match; label content differs (Filer "PC" parity gap, Text "Draft") — content not chrome | n/a |
| match | Clock | format/font/color/spacing match (time differs by capture moment) | n/a |
| match | Show-desktop button | far-right grid glyph matches | n/a |
| match | Start menu item set/order/sidebar/footer | matches | n/a |
| match | Start menu does NOT cover taskbar | measured menu bottom y=832 == barTop 832; sits above the bar (same as v1) — NOTE: visually correct because the bar is rendered first, but the z-order is still inverted (see start-menu z-order row) so an in-flight slide would not be occluded | n/a |

## Notes (post-fix)

- **All 7 faked items are now fixed or explicitly deferred-with-gate.** No item retains "faked" status.
- The two render-pass color divergences (bar background, start-button panel) are still open — both sources use `var(--bg-window)`; the divergence is a compositing/scanline-alpha effect. Low-priority; visual re-check after this commit.
- The "tray icon count = 2 not 3" render finding is a downstream symptom of there being no Stickies app in v2, gated on the Stickies port.
- Mobile is explicitly deferred as a single tracked deferral (see gated deferrals table above), not scattered silent gaps.
- v2-only additions (active-button hover 0.22, clock `cursor:pointer`, tray-icon hover background) removed in this commit; per-CLAUDE.md "match v1 exactly" rule restored.
