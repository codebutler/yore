# Taskbar Parity Audit — v1 → v2 punch-list

Synthesized from 5 static auditors (quick-launch / task-buttons / start-menu / tray+clock+show-desktop / cb-taskbar.css) cross-checked against a live render-pass diff (v1 `origin/main` worktree vs v2). Every row below has a verified `file:line` v1 ref and a verified v2 evidence pointer; unevidenced items were dropped.

## Counts

| status | count |
|---|---|
| matched | 93 |
| divergent | 38 |
| missing | 33 |
| faked | 7 |

**Total divergences (divergent + missing + faked): 78**

`matched` is the union of all auditors' matched rows (deduped); the three problem buckets are deduped across auditors so a single defect counted once even when multiple auditors flagged it.

## Top issues (fix backlog priorities)

1. **Start-menu z-order is inverted** — v2 menu (z 100000) renders *above* the taskbar (z 5000); v1 menu (`--z-modal` 800) sits *below* the taskbar (`--z-taskbar` 1000) so the bar occludes the in-flight slide. Breaks the "emerge from behind the bar" premise.
2. **Quick-launch is faked + functionally hollow** — no VFS read from `/Home/Library/Launcher` (hardcoded `DEFAULT_PINS`), no drag-reorder, no real pin/unpin (Unpin only removes the DOM node → reappears on reload), no ordinal persistence, no public pin API. The Surf default pin (`appId:null`) does nothing on click. The header comment "(e) … deferred flag lifted" is false.
3. **Start button / bar render too bright + bluer** — start-button area #FCFFFF (v2) vs #EBEEEE (v1); bar body #C5CFE1 (v2) vs #E4E9F0 (v1). v2's darker base + scanline over-darkens the bar; the start panel reads pure-white. Both use `var(--bg-window)` in source, so the divergence is a token/scanline compositing effect to chase visually.
4. **Volume + network tray icons are static stubs** — registered as fixed glyphs with no onClick / flyout / context menu / state machine. The entire volume slider flyout and the network signal-strength/activity state machine are unimplemented.
5. **Tray attention-dot + EQ-bars are dead paths** — `TraySpec` has no `attention`/`playing` field; the dot/EQ overlays are built but no setter ever turns them on. EQ bar geometry + drive formula also diverge.
6. **Entire mobile surface is absent** — no mobile switcher button, no drawer, no tray-toggle chevron, no top-edge bar, no safe-area insets, no `@media (max-width:640px)` narrow-shrink. ~10 missing rows.
7. **Spacing / styling micro-gaps** — missing `overflow:hidden` on the strip + tray + QL icon; missing `box-sizing:border-box` on QL icon; container-level bootstrap transition-suppression incomplete; several v2-only additions (active-button hover 0.22, clock `cursor:pointer`, tray-icon hover background) violate "match v1 exactly."

---

## Quick-launch (`js/system/taskbar/quick-launch.tsx`)

| sev | item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | VFS-backed pins from `/Home/Library/Launcher` + live `vfsSubscribe(PIN_DIR, rebuild)` | quick-launch.js:22,53,307; system-defaults.js:140-155 — `PIN_DIR='/Home/Library/Launcher'`, rebuild lists+sorts by ordinal, subscribe re-renders live | faked | quick-launch.tsx:13-15 comment claims "(e) VFS subscription … deferred flag lifted"; only source is hardcoded `DEFAULT_PINS` (:31-35); startQuickLaunch (:127-231) never reads VFS; teardown (:229) admits "nothing to disconnect since we don't have a VFS subscription yet" |
| high | Drag-reorder within strip (`draggable` + dragstart/dragover/drop, `REORDER_MIME`) | quick-launch.js:164-184,23 — sets `application/x-cb-ql-reorder` + `.dragging`, drop calls `reorder()` | missing | buildIconEl (:135-180) attaches only mouseenter/leave/click/contextmenu; no `draggable`, no dnd handlers, no REORDER_MIME |
| high | `reorder()` ordinal recompute + `vfsPatch` persistence (midpoint insert, 100-gap renumber) | quick-launch.js:187-217 — `newOrd=(prevOrd+targetOrd)/2`, vfsPatch ordinal; collision → +100 renumber | missing | no reorder fn, no ordinal logic, no vfsPatch; no persistence layer |
| high | Public pin/unpin API (pinToQuickLaunch/unpinFromQuickLaunch/isPinned/findPinByTarget) | quick-launch.js:244-291 — VFS alias mk/remove + enumerate; exported for desktop/start-menu/task-button | missing | exports only `QuickLaunchStrip`+`startQuickLaunch` (:67,:127); Unpin → removePinEl (:182-191) DOM-only, pin reappears on rebuild |
| high | Click-launch = show-only (never toggle); files → openEntry | quick-launch.js:118-140 — appId→`loadAppModule(r.appId).show()`, else `openEntry`; dismiss open Start menu | divergent | :153-155 wires click only when appId truthy; Surf pin (appId:null) gets no handler; no openEntry path; uses `launchApp` not `show()`; no Start dismiss |
| med | Per-icon tooltip (`el.dataset.tooltip = tooltipFor(pin)`, ext stripped) | quick-launch.js:44-49,93; cb-taskbar.js:74-83 | missing | `tooltip` field threaded through (:31-35,:83,:135) but NEVER applied to any node — value is dead, hover shows nothing |
| med | Context menu: Open · separator · "Unpin from Taskbar", gated on resolvable pin | quick-launch.js:142-162 — `openContextMenu` | divergent | :158-172 builds [Open(disabled if no appId), Unpin]; label "Unpin" not "Unpin from Taskbar"; no separator; Unpin is DOM-only |
| med | Per-icon enter (`.entering` rAF slide-in) + leave (`.leaving` 200ms) animations + `margin-right:-2px` | cb-quick-launch.css:56-64; quick-launch.js:81-114 | divergent | leave-only approximated in removePinEl (190ms vs 200ms); NO enter animation; no live add path |
| med | Strip + icon static styling | cb-quick-launch.css:8-23,35-49 — strip `overflow:hidden`; icon `box-sizing:border-box` + `overflow:hidden` | divergent | STRIP_STYLE (:40-49) omits `overflow:hidden`; ICON_CSS_BASE (:52-62) omits `box-sizing:border-box` + `overflow:hidden` |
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
| high | Right-click "Pin/Unpin to Taskbar" item (quick-launch integration) | task-buttons.js:276-320 — `appPath(appId)` gate, toggles pin | faked | task-button.tsx:286 TSDoc claims "Pin to Taskbar"; live items (:303-323) = [Restore, Minimize, Maximize(disabled), sep, Close] — no Pin item, `_launchApp` unused |
| med | Maximize/Unmaximize context action (toggles, label flips, disabled only on `no-maximize`) | task-buttons.js:296-300,499 — `toggleMaximize(win)` | divergent | :312-317 permanently `disabled:true` no-op; no Unmaximize flip; no `toggleMaximize` exists |
| med | Restore disabled-state logic + bringToFront-of-inactive branch | task-buttons.js:282-290 — enabled when min OR max OR not-active | divergent | :305-309 `disabled:!minimized` — disables Restore for any non-minimized window; no bringToFront path |
| med | Task-button glyph resolution by literal `app` attr; default null/empty slot | task-buttons.js:76-79 → glyphForApp(win.app) | divergent | types.ts:81-85 `iconForWindow` uses FUZZY TITLE match (:59-70) → wrong glyph when title diverges; default `'window-frame'` (always-painted) vs v1 null |
| med | Attention auto-dismiss on activation | window-manager/index.js:186-224 — line 221 removes `attention` attr on bringToFront | missing | window-manager/index.ts `activate()` (:162-203) never touches `attention`; `grep -c attention` → 0. Clicking to focus does not stop the pulse |
| low | Attention pulse: animate ONLY background, static 0.85 border | cb-taskbar.css:194-206 + keyframes (bg 0.1↔0.4 only) | divergent | task-button.tsx:124-127 keyframe animates BOTH bg AND border-color (0.35↔0.85); applyAttentionStyle (:219-225) never sets static 0.85 border → border pulses instead of holding |
| low | Narrow-viewport shrink (min 50/max 100/padding 0 4 <640px) | cb-taskbar.css:427-435 | missing | TASK_BTN_BASE (:40-73) hardcodes maxWidth 160/padding 0 8; no media query |
| low | `no-task-button` windows surfaced on mobile while visible | task-buttons.js:37-54 (line 45-48) | missing | window.tsx:295-301 unconditionally excludes `noTaskButton`; moot (no mobile) |
| low | Right-click handler stops propagation | task-buttons.js:145-149 — preventDefault + stopPropagation | divergent | task-button.tsx:293 only preventDefault; task-strip.tsx:195-197 no stopPropagation → event can bubble |
| low | Drag MIME literal | task-buttons.js:35 `application/x-cb-task-reorder` | divergent | task-button.tsx:114 `application/x-pcui-task-reorder` — internally consistent, only the literal differs |
| low | Leave delay (200ms) + reorder target-vanished recovery | task-buttons.js:119,234-247 | divergent | task-strip.tsx:63 LEAVE_MS=190; reorder bails on `fromIdx<0\|\|toIdx<0` (equivalent, 10ms shorter) |
| low | Active(pressed)+hover: no `.pressed:hover` override (stays 0.18) | cb-taskbar.css:172-178 | divergent | TASK_BTN_ACTIVE (:76-80) ADDS `&:hover` → 0.22 (v1-absent); applyActiveStyle inline bg beats emotion hover → inconsistent between fresh-realize and reused nodes |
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
| high | Z-order: menu BELOW taskbar (slides up from behind the bar) | cb-start-menu.css:8 `z-index:var(--z-modal)`=800; tokens.css:33-34 (`--z-modal` 800 < `--z-taskbar` 1000) | divergent | renderer.ts:277 mount wrapper hardcodes `z-index:100000`; taskbar.tsx:46 zIndex 5000 → v2 menu (100000) renders ABOVE the bar (5000), inverse of v1; bar no longer occludes the slide |
| high | Categories/apps VFS-driven from `/Apps` (folders → submenus, lazy) | start-menu.js:128,207,8 — `vfsList('/Apps')` | divergent | desktop-shell.ts:36-43 hardcodes CATEGORIES; :166-170 filters in-memory APPS registry by `a.category`; no VFS read — user folders / non-app entries invisible |
| high | PC/Settings = folder-shortcuts (open-in-Filer + flyout submenu); Run → Run dialog | start-menu.js:135-141,200 — `folderShortcut('/','PC')`/`('/System/Settings','Settings')` + `openRunDialog()` | divergent | desktop-shell.ts:354-357 PC = plain `launchAndClose('filer')` (no path '/', no submenu); :359-360 Settings only closes menu; :361-362 Run… only closes (header :17-19 admits inert) |
| med | Sidebar host-name reads real identity | start-menu.js:95-97 — `(await getIdentity()).hostname` | divergent | desktop-shell.ts:467 hardcodes `'THE-DEN-LAPTOP'`, threaded to :338; no getIdentity |
| med | Lock invokes screensaver lock | start-menu.js:143-147 — `lockScreen()` | missing | desktop-shell.ts:364-365 Lock onClick = `close` only; no lock facade |
| med | Log Off… re-opens login | start-menu.js:148-152 — `showLogin({required:false})` | missing | desktop-shell.ts:366-367 onClick = `close` only; no session facade |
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
| high | Attention dot (`spec.attention` → `[attention]` → red pulse dot) | tray.js:93-96; cb-taskbar.js:128-130; cb-taskbar.css:274-300 | faked | tray.tsx render (:241-294) never sets `data-attention`; TraySpec (:29-39) has NO `attention` field; dot built display:none, update reads `hasAttribute('data-attention')` (:265) but nothing sets it → unreachable |
| high | EQ-bars playing overlay (`spec.playing` → `[playing]` → 3 bars) | tray.js:95-96; cb-taskbar.css:302-349 | faked | render never sets `data-playing`; TraySpec has NO `playing` field; EQ built display:none, update reads `hasAttribute('data-playing')` (:266,268) but no setter → unreachable |
| high | Tooltip / aria-label on tray icon | tray.js:87-92,164-168 — `dataset.tooltip` + `aria-label` + refresh | missing | stores `spec.tooltip` (:32) but render/buildIconEl never writes data-tooltip/title/aria-label; no accessible name, no hover tooltip |
| high | `update(id,patch)` re-renders glyph icon | tray.js:98-99,164-168 — `setGlyph(spec.icon)` | divergent | update (:302-307) merges + render(), but existing-icon branch (:260-275) only touches dot/eq/styleVars — never rebuilds glyph from `spec.icon` → `update(id,{icon})` is a no-op |
| high | Volume tray icon (dynamic glyph, slider flyout, mute context menu, audio binding) | volume.js (146 lines); cb-taskbar.css:441-505 | missing | taskbar.tsx:200 only `api.add({id:'volume',icon:'px-volume-3'})` — static, no onClick/contextMenu/flyout/audio; no volume.tsx |
| high | Network tray live state (peer-count glyph, click→modal, context menu, flashActivity) | network/index.js:1048-1056,816-857; tray.js:132-144 | missing | taskbar.tsx:201 only `api.add({id:'network',icon:'px-modem'})` — static; no state machine; tray.tsx flashActivity (:328-343) exists but NOTHING calls it |
| high | EQ bar geometry + drive formula | cb-taskbar.css:327-344 — `i{width:4px;background accent/0.95;scaleY(0.15)}`, `[playing] scaleY(var(--eq-N,0.2)*0.85+0.15)` | divergent/high | tray.tsx:194-206 bars `flex:1` (not 4px), accent/0.85 (not 0.95), border-radius:1px (v1 none), `scaleY(var(--eq-i,0.5))` raw (no *0.85+0.15 clamp), transition 80ms (v1 none), eq padding 4px 3px (v1 2px 1px) |
| med | EQ container padding | cb-taskbar.css:305-323 `padding:2px 1px` | divergent | tray.tsx eq cssText `padding:4px 3px` |
| med | icon may be a DOM Node (e.g. `<canvas>`) not just px-class | tray.js:18-23,48-59; cb-taskbar.js:106-117 | missing | TraySpec.icon typed `string` (:31); always `<Icon name={spec.icon}>` (:157) — no Node-glyph path |
| med | Tray icon ↔ owning-app process registration (keeps app running) | tray.js:29,78,180 — register/unregisterTrayIcon | missing | no register/unregisterTrayIcon, no app-registry import; lifecycle binding absent |
| med | Taskbar context menu second item "Internals" | context-menu.js:40-48,84 | divergent | taskbar.tsx:104-122 = [Show Desktop, sep, Lock Screen(disabled)]; "Internals" missing; v1 has no separator; label "Lock Screen" vs v1 "Lock" |
| med | "Show Desktop" menu action minimizes EVERY window directly (not the toggle) | context-menu.js:40-46,75-82 | divergent | taskbar.tsx:110-113 routes through the BUTTON `.click()` (snapshot + stickies-exclude + cluster-dedup) — second click no-ops, unlike v1 raw minimize-all |
| med | "Lock" menu action → screensaver | context-menu.js:85; lockScreen | missing | taskbar.tsx:116-120 `disabled:true` no-op; no lock facade |
| med | Clock click toggles visibility (hide if visible) | clock.js:34 — `toggleAppVisibility('clock')` | divergent | clock.tsx:116 onClick=`launch('clock')` — opens/focuses, never hides |
| med | Bar child slot order includes mobile tray-toggle | cb-taskbar.js:1-16; index.js:26-48 — start/QL/tasks/tray-toggle/tray/clock/show-desktop | divergent | taskbar.tsx:63-70 = StartButton/QL/TaskStrip/Tray/Clock/ShowDesktop; mobile tray-toggle slot + popover entirely missing |
| low | `flushPending()` flushes pre-mount adds | tray.js:195-198 — real buffer flush | faked | tray.tsx:345-347 empty body comment "No-op in v2 … Kept for API parity"; v1 deferred-registration semantics absent |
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
| med | `cb-taskbar z-index var(--z-taskbar)` | cb-taskbar.css:14 | divergent | taskbar.tsx:46 hardcoded `5000` instead of `--z-taskbar` token |
| med | `.cb-show-desktop-glyph` glyph identity | cb-taskbar.css:97-100 | divergent | show-desktop.tsx:43 uses `grid-2x2` (likely not v1's show-desktop glyph; size 16 matches) |
| med | `cb-task-button.pressed` no `.pressed:hover` (dup of task row) | cb-taskbar.css:172-175 | divergent | TASK_BTN_ACTIVE (:76-80) adds `&:hover` 0.22; inline applyActiveStyle inconsistent |
| med | `.attention` static border + bg-only keyframes (dup) | cb-taskbar.css:190-206 | divergent | task-button.tsx:124-127 keyframes animate border; no static 0.85 border |
| med | `cb-tray.bootstrapping` transition:none on container + `*` | cb-taskbar.css:230-236 | divergent | tray.tsx:216-219 suppresses ICONS only, not the container |
| med | `cb-tray-icon:hover` color only (NO background) | cb-taskbar.css:255-257 | divergent | tray.tsx:147-150 sets color 0.95 AND background 0.08 — bg is v2-only |
| med | `.cb-tray-eq` container padding | cb-taskbar.css:305-323 `2px 1px` | divergent | tray.tsx eq cssText `padding:4px 3px` |
| med | `@media max-width:640px` (hide date; task-button 50/100/0 4) | cb-taskbar.css:427-436 | missing | no taskbar unit declares a 640px media query |
| med | `html.mobile cb-start-button` padding + 22px glyphs | cb-taskbar.css:516-525 | missing | no mobile padding/glyph overrides |
| med | `html.mobile cb-tray-icon` 28×28 | cb-taskbar.css:526-529 | missing | ICON_BASE_CSS hardcodes 18×18 |
| med | `html.mobile cb-clock` stacked (column, 16/11px, re-show date) | cb-taskbar.css:531-545 | missing | clock.tsx no mobile column layout |
| med | `html.mobile` inline tray icons 32×32 + show-desktop hidden | cb-taskbar.css:553-564 | missing | no mobile tray sizing; show-desktop never hides |
| med | v2-only additions (active-hover 0.22 / clock pointer cursor / tray-icon hover bg) | cb-taskbar.css — v1 has none | divergent | task-button.tsx:79 + clock.tsx:31 + tray.tsx:149 — per CLAUDE.md "match v1 exactly," should be logged + removed |
| low | `cb-task-button.entering/.leaving` collapse (no margin-right) | cb-taskbar.css:145-153 | divergent | task-button.tsx:63-71 also collapses `marginRight:0` (cosmetically negligible) |
| low | `cb-tray` `overflow:hidden` | cb-taskbar.css:208-213 | divergent | TRAY_STYLE (:55-63) omits `overflow:hidden` (clips slide-in/out) |
| low | `cb-tray-icon.entering` collapse `margin-right:-4px` | cb-taskbar.css:258-263 | divergent | tray.tsx:280-293 enter sets width/opacity 0 but NO `margin-right:-4px` → adjacent icons jump instead of sliding |
| low | `cb-tray-icon[attention] .cb-tray-dot` animation under `[attention]` only | cb-taskbar.css:286-289 | divergent | tray.tsx:177 hardcodes the animation unconditionally on the (hidden) dot; keyed off `data-attention` vs v1 `[attention]` |
| low | `.cb-tray-eq` opacity-based hide | cb-taskbar.css:305-323 | divergent | tray.tsx hides via `display:none` (equivalent invisibility), keyed `data-playing` |
| low | `.cb-quick-launch` rule cited but absent from this file | quick-launch.tsx:39 comment cites a v1 selector NOT in cb-taskbar.css | divergent | STRIP_STYLE (:40-49) matches the cited values; selector is out-of-file (QL styling lives in cb-quick-launch.css), so not validatable against THIS file |
| low | quick-launch "(e) VFS deferred flag lifted" (dup of QL faked row) | quick-launch.tsx:13-15 | faked | only hardcoded DEFAULT_PINS; no VFS read |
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

## Notes

- The two render-pass color divergences (bar background, start-button panel) are NEW — no static auditor flagged them because both v2 sources reference `var(--bg-window)`; the divergence is a compositing/scanline-alpha effect that only the eyes-on capture caught. Added as high.
- The "tray icon count = 2 not 3" render finding is a downstream symptom of there being no Stickies app in v2 (no auto-created default sticky to register a persistent tray icon), not a taskbar-chrome defect per se — but recorded because it is a visible boot-state difference.
- Faked items (7) are the highest-trust-risk: each has a comment/TSDoc asserting a feature with no runtime path (QL VFS subscription ×1 + dup citation, tray attention dot, tray EQ playing, tray flushPending, task-button Pin item). The QL "deferred flag lifted" claim and the task-button "Pin to Taskbar" TSDoc are the most misleading.
- Mobile is wholesale-missing (~12 rows across switcher button, drawer, tray-toggle, top-edge bar, safe-area, 640px shrink, mobile glyph sizes). If mobile is deliberately deferred it should be a single tracked deferral rather than scattered silent gaps.
- v2-only additions (active-button hover 0.22, clock `cursor:pointer`, tray-icon hover background, the QL-strip hover, EQ transition) violate the "match v1 exactly — never improve" rule and per CLAUDE.md must be logged to `docs/superpowers/v2-accidental-improvements.md` and removed, not silently kept.
