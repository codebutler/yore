# Viewer parity audit — v1 → v2

Port of `legacy/apps/viewer/` (index.js + template.html + viewer-util.js + pdf-engine.js + style.css) →
`js/apps/viewer/index.tsx` + `js/apps/viewer/zoom-util.ts` + `js/platform/dom/renderer/widgets/pdf-view.tsx`.

## Summary

| metric | count |
|---|---|
| matched | 44 |
| divergent | 18 |
| missing — GAP (deferred:false) | 2 |
| missing — DEFERRED (deferred:true) | 17 |
| FAKED | 0 |

**DONE = `divergent + missingGap + faked` === 0 → `18 + 2 + 0 = 20` → NOT DONE.**

The two non-deferred GAP rows are the missing `<progress>` bar in the loading overlay and the missing `font-variant-numeric:tabular-nums` on the statusbar zoom % (both pure-missing v1 elements, not deferrable to #77). The 18 divergent rows span the scale-clamp range reduction, the dead `.viewer-btn` min-width, the page-input/zoom-select/Open-button chrome drift, the dead `data-viewer-zoom` hook, and several lower-severity style/behavior approximations (overlay z-index, body min-height, scroll behavior, etc.).

Deferrals (17 rows) are backlog-gated under #77 (the side panel + text layer + password prompt + launch-onto-a-file) and do not block; they are listed explicitly at the bottom.

### Top issues to fix (GAP + divergent, ranked)

1. **[HIGH] Scale-clamp range reduced 10%–1000% → 25%–400%.** `pdf-view.tsx:86-87` declares its own `MIN_SCALE=0.25`/`MAX_SCALE=4` and re-clamps every `setScale`/fit/goToPage (`pdf-view.tsx:335-337`), so v1's `[0.1,10]` (`viewer-util.js:7-8`) is silently narrowed. `ZOOM_STEPS` value `6` and the `0.1` floor are unreachable; the app's `zoom-util.clampScale` (`zoom-util.ts:14`, range 0.1–10) is dead. Fix: align the widget's MIN/MAX to 0.1/10 (or make them controller props the app sets from zoom-util).
2. **[HIGH] `.viewer-btn{min-width:28px}` is DEAD in v2 (render-confirmed).** `BTN_STYLE` (`index.tsx:42`, single-class specificity 0,1,0) is overridden by the Toolbar base rule `& > [role="button"] { padding:3px 10px; min-width:0px }` (child-combinator specificity 0,2,0). Measured `min-width:0px`, padding `3px 10px`. The 28px floor is not enforced (these glyphs render 36px so it *looks* fine, but the intended floor is gone). The static CSS audit wrongly marked this "matched". Fix: raise BTN_STYLE specificity or set min-width where the Toolbar base can't override it.
3. **[MED] Page-input chrome diverges (border token + alpha + padding + radius).** v1 `.viewer-page-input` (`style.css:21-30`): border `1px rgb(var(--c-fg)/0.3)`, padding `2px 4px`, border-radius `3px`. v2 `PAGE_INPUT_STYLE` (`index.tsx:45`) sets only width+text-align; the Input base supplies border `1px rgb(var(--c-accent)/0.4)` (wrong token AND alpha — render-measured `rgba(40,70,140,0.4)`), padding `4px 6px`, no border-radius. Width 3.2em + center match.
4. **[MED] Zoom select fixed width clips/wraps the "Fit width" label.** v1 `.viewer-zoom-select{min-width:104px}` (`style.css:36`) grows to fit; v2 `Select width={104}` (`index.tsx:205`, `select.tsx:86`) pins a FIXED 104px, so "Fit width" WRAPS to two lines (render-confirmed v2-only artifact). Fix: use min-width semantics.
5. **[MED] Open-overlay Open button chrome diverges.** v1 `.viewer-open-btn` (`style.css:243-252`): border `1px rgb(var(--c-fg)/0.35)`, radius `4px`, padding `6px 16px`, hover `rgb(var(--c-accent)/0.15)`. v2 `Button variant="default" size="sm"` (`index.tsx:223`) supplies border `rgb(var(--c-accent)/0.4)`, no radius, sm-axis padding, hover `rgb(var(--c-accent)/0.1)`.
6. **[MED-GAP] No `<progress>` in the loading overlay.** v1 `.viewer-progress` (`template.html:64-67`, `style.css:253` width 180px). v2 loading overlay is `<Text>Opening…</Text>` only (`index.tsx:226-228`) — no progress indicator.
7. **[MED-DIVERGENT] Statusbar zoom % missing `tabular-nums`.** v1 `.viewer-status-zoom{font-variant-numeric:tabular-nums}` (`style.css:255-256`); v2 `STAT_ZOOM_STYLE` (`index.tsx:49`) sets only marginLeft:auto — render-measured `font-variant-numeric:normal`. The % digits jiggle as the value changes.
8. **[LOW-DIVERGENT, render-found] `data-viewer-zoom` hook is dead.** App stamps it on `<Select>` (`index.tsx:206`) but the Select widget drops it; the element renders as `div[data-select]` with no `data-viewer-zoom`. Latent e2e/tooling hook divergence (keys on a machine-readable id that never reaches the DOM).
9. **[LOW] Toolbar buttons lack tooltips + keyboard-hint suffixes.** v1 calls `tooltip(el, "Previous page (↑)")` etc. (`index.js:159-176`); v2 sets only `aria-label` (`index.tsx:176`), no hover tooltip, drops the `(↑)/(−)/(Ctrl/⌘+F)` hints.
10. **[LOW] page-input Enter does not blur the field.** v1 `index.js:182-184` calls `pageInput.blur()` after commit; v2 `index.tsx:194` commits but keeps focus.
11. **[LOW] page-nav scroll is `behavior:'auto'` (no smooth).** v1 button/keyboard nav uses the `scrollIntoView` smooth default (`index.js:574`); v2 always `behavior:"auto"` (`pdf-view.tsx:445`) — jumps instead of animating.
12. **[LOW] `pickPath` has no `mode:'file'`.** v1 `index.js:271` restricts to files; v2 `PickPathOpts` (`files.ts:25-30`) has no `mode` field — a folder could be selected+Open'd then fail .pdf validation.
13. **[LOW] PDF ext-validation drops the `st.origName` fallback.** v1 `/\.pdf$/i.test(st.origName || st.name || path)` (`index.js:275`); v2 `st.name ?? p` (`index.tsx:98`) — a record whose display name lost `.pdf` but whose `origName` kept it wrongly fails.
14. **[LOW] ResizeObserver re-fit is not debounced.** v1 debounces 120ms (`index.js:543-545`); v2 re-fits on every resize tick (`pdf-view.tsx:371-374`).
15. **[LOW] `setCurrentPage` early-returns on same-page.** v2 `pdf-view.tsx:339-344` returns before firing `onPageChange` when the page is unchanged; v1 `setCurrentPage` (`index.js:582-589`) runs unconditionally, so re-navigating to the current page won't refresh the page-field the way v1 does.
16. **[LOW] `.viewer-body` omits `min-height:0`.** v1 `style.css:3-9` has it; v2 `BODY_STYLE` (`index.tsx:37`) lacks it (inner overflow-shrink can break). Also `.viewer-overlay` omits `z-index:5` (`style.css:229-241`; v2 relies on DOM order).

---

## Unit: Viewer app (index.tsx) — toolbar / window / load / nav / overlays

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| HIGH | Effective scale clamp bound | `viewer-util.js:7-8` MIN=0.1 MAX=10; all zoom paths clamp [0.1,10] (`index.js:501,524,529,535`) | divergent | `pdf-view.tsx:86-87` MIN=0.25/MAX=4 + `clampScale` (`:335-337`) re-clamps every setScale/fit; range becomes 25%–400%; `zoom-util.ts:14` clampScale unused | no |
| HIGH | Toolbar nav/zoom button min-width 28px | `style.css:20` `.viewer-btn{min-width:28px}` | divergent | `BTN_STYLE` (`index.tsx:42`, 0,1,0) overridden by Toolbar base `& > [role="button"]{padding:3px 10px;min-width:0px}` (0,2,0) — render-measured min-width 0px, padding 3px 10px; static audit wrongly said matched | no |
| MED | Page-number input chrome | `style.css:21-30` width 3.2em / center / border 1px rgb(c-fg/0.3) / radius 3px / padding 2px 4px / font inherit | divergent | `PAGE_INPUT_STYLE` (`index.tsx:45`) = width+center only; Input base gives border rgb(c-accent/0.4) (render `rgba(40,70,140,0.4)`), padding 4px 6px, no radius | no |
| MED | Zoom dropdown width | `style.css:36` `.viewer-zoom-select{min-width:104px}` (grows) | divergent | `Select width={104}` (`index.tsx:205`) → `select.tsx:86` FIXED 104px; "Fit width" wraps to 2 lines (render-confirmed) | no |
| LOW | page-input Enter blurs field | `index.js:182-184` `pageInput.blur()` after commit | divergent | `index.tsx:194` commits but does not blur; field stays focused | no |
| LOW | Per-element toolbar tooltips + shortcut hints | `index.js:159-176` `tooltip(prevBtn,"Previous page (↑)")` etc. | divergent | `index.tsx:176` aria-label only, no tooltip() call, no (↑)/(−)/(Ctrl/⌘+F) hints | no |
| LOW | pickPath `mode:'file'` | `index.js:271` `pickPath({mode:'file'})` | divergent | `index.tsx:95` no mode arg; `PickPathOpts` (`files.ts:25-30`) has no mode field | no |
| LOW | PDF ext-validation name fallback | `index.js:275` `/\.pdf$/i.test(st.origName||st.name||path)` | divergent | `index.tsx:98` `st.name ?? p` — drops st.origName | no |
| LOW | scroll updates current page (nearest-to-mid) | `index.js:600-625` rAF-throttled nearest centre | matched | `pdf-view.tsx:362-368` onScroll rAF; `updateCurrentPage` (`:346-360`) nearest-to-mid + same break → onPageChange → `index.tsx:216` | no |
| LOW | setCurrentPage updates page-input + statusPage | `index.js:582-589` unconditional; pageInput=idx+1 unless focused; statusPage | divergent | split: app curPage signal (`index.tsx:55`) drives statusbar (`:231`) + field (`:110,216`); but `pdf-view.tsx:339-344` early-returns on same-page before onPageChange | no |
| LOW | Statusbar page + zoom % | `index.js:587,569` + `template.html:71-75` | divergent (see CSS unit) | `index.tsx:230-233` page text + zoom text; MISSING tabular-nums on zoom (`style.css:256`) | no |
| LOW | Overlays: empty + Open btn / loading "Opening…" | `index.js:954-962` + `template.html:60-67` | divergent (see CSS unit) | `index.tsx:220-228` empty+Button+loading text; MISSING `<progress>` bar (`template.html:65`) | no |
| LOW | Window: singleton | `index.js:84,86-89` `singleton:true` | matched | `index.tsx:182` singleton; WIN_KEY `singleton:${TITLE}` (`:29`) | no |
| LOW | Window dims 880×680, minW 480, minH 360 | `index.js:96-99` | matched | `index.tsx:182` width 880 height 680 minWidth 480 minHeight 360 | no |
| LOW | Window title = basename or "Viewer", retitled on open | `index.js:93,293,970-975` | matched | `index.tsx:182` title=TITLE label={()=>basename(path())}; basename (`:31-35`) mirrors `index.js:41-45` | no |
| LOW | Toolbar: Previous-page button | `template.html:8-10` + `index.js:160` px-chevron-up | matched | `index.tsx:185` toolBtn("chevron-up",…,()=>goToPage(curPage()-1)) | no |
| LOW | Toolbar: page-number input (Enter commits, blur resets, focus guard) | `template.html:11-12` + `index.js:178-187,591-598` | matched | `index.tsx:186-196` Input + onKeyDown Enter→commitPage (`:194`), onBlur reset (`:193`), fieldFocused guard (`:66,110,192-193`) | no |
| LOW | Toolbar: "of N" page total | `template.html:13` + `index.js:325,144` | matched | `index.tsx:197` `<Text>{()=>`of ${numPages()}`}</Text>` | no |
| LOW | Toolbar: Next-page button | `template.html:14-16` + `index.js:161` px-chevron-down | matched | `index.tsx:198` toolBtn("chevron-down",…,()=>goToPage(curPage()+1)) | no |
| LOW | Toolbar divider #2 (page-nav ↔ zoom) | `template.html:17` + `style.css:13-18` | matched | `index.tsx:199` `<Box style={DIVIDER_STYLE}/>`; DIVIDER_STYLE (`:39`) exact — render-measured 1px/24px/margin 4px 3px/rgb(c-fg/0.2)/stretch | no |
| LOW | Toolbar: Zoom-out button | `template.html:18-20` + `index.js:162,527-531` px-minus | matched | `index.tsx:200` toolBtn("minus",…,()=>zoomStep(-1)); zoomStep (`:119-123`) | no |
| LOW | Toolbar: zoom dropdown (presets + fit tokens, syncZoomSelect) | `template.html:21` + `index.js:189-194,547-566` | matched | `index.tsx:201-209` Select; zoomOptions (`:140-151`) + pickZoom (`:124-130`) + zoomValue (`:133-139`) mirror syncZoomSelect; behavior PASS (menu lists Fit width/Fit page + ZOOM_PRESETS) | no |
| LOW | Toolbar: Zoom-in button | `template.html:22-24` + `index.js:163,522-526` px-plus | matched | `index.tsx:210` toolBtn("plus",…,()=>zoomStep(1)) | no |
| LOW | Toolbar: flex spacer | `template.html:25` + `style.css:19` | matched | `index.tsx:211` `<Box style={SPACER_STYLE}/>` flex 1 1 auto | no |
| LOW | Open via picker: file mode + .pdf validation + alert | `index.js:270-281` | matched | `index.tsx:94-104` pickPath + stat + isPdf + alertDialog("That file isn't a PDF.") | no |
| LOW | Load flow: read bytes then load document | `index.js:218-247` | matched | `index.tsx:71-92` readBytes→pdf.load; `pdf-view.tsx:376-428` getDocument | no |
| LOW | Error display reuses empty overlay message | `index.js:964-968` | matched | `index.tsx:222` empty Text=errorMsg()??"No document open"; set in load catch (`:87`) + onError (`:218`) | no |
| LOW | Keyboard handler is window-scoped | `index.js:212` `w.setKeyHandler(onKey)` | matched | `index.tsx:172` onCleanup(pushWindowHandler(WIN_KEY,onKey)) + captureKeyboard (`:182`) | no |
| LOW | Cleanup on quit/unmount | `index.js:118-122` onQuit teardownDoc + RO disconnect | matched | `pdf-view.tsx:453-461` destroy() + onCleanup (`:148-154,161`); app onCleanup (`index.tsx:172`) | no |
| MED | Toolbar: sidebar-toggle button (px-list-box) | `template.html:4-6` + `index.js:153,159,169,939-941` | missing | `index.tsx:184-212` no sidebar-toggle (find/side panel deferred) | yes |
| LOW | Toolbar divider #1 (after sidebar-toggle) | `template.html:7` | missing | only one divider present (`index.tsx:199`); leading one borders the deferred toggle | yes |
| MED | Toolbar: Find button (px-search) | `template.html:26-28` + `index.js:158,164,176,948-952` | missing | `index.tsx:184-212` no find button (find deferred) | yes |
| MED | Launch ONTO a file (openFile/show(path)) | `index.js:91-107,114-116` | missing | `index.tsx:51` App() takes no args; launchApp zero-arg — Viewer always opens empty (needs cross-app launch-arg seam) | yes |
| MED | Keyboard: Ctrl/Cmd+F | `index.js:977-1019,979-982` openFind | missing | `index.tsx:154-172` handles zoom/nav keys; no Ctrl/Cmd+F (find deferred). All other keys matched (zoom +/-/=, arrows, PageUp/Dn, Home, End) | yes |

## Unit: Viewer engine + util (pdf-view.tsx controller + zoom-util.ts)

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| MED | Effective scale clamp bound (engine layer) | `index.js:501,524,529,535` clampScale [0.1,10] only | divergent | `pdf-view.tsx:86-87,335-337` MIN 0.25/MAX 4; setScale (`:432-435`)/fit (`:319`)/goToPage clamp; 6 + 0.1 floor unreachable; layers disagree (zoom-util 0.1–10 vs widget 0.25–4) — DUPLICATE of HIGH row above, single fix | no |
| LOW | getDocument asset wiring (wasm/icc/standardFont) | `pdf-engine.js:41-45,56` ASSET_URLS off vendor/pdfjs/ | matched | `pdf-view.tsx:92-97,382` same 3 keys/subdirs off import.meta.url → identical vendor/pdfjs/ | no |
| LOW | GlobalWorkerOptions.workerSrc | `pdf-engine.js:39` `new URL('pdf.worker.mjs',VENDOR).href` | matched | `pdf-view.tsx:130` same value, set lazily on first load (before any getDocument) | no |
| LOW | Map.prototype.getOrInsertComputed shim | `pdf-engine.js:21-32` unconditional defineProperty | matched | `pdf-view.tsx:104-121` identical guard+body, wrapped in try/catch for frozen SES primordials | no |
| LOW | MAX_DPR cap + render transform | `index.js:36,83,405-413` MAX_DPR 2, floor, transform [ratio,0,0,ratio,0,0] | matched | `pdf-view.tsx:84,177,270-279` identical cap/floor/max(1,…)/transform | no |
| LOW | MIN/MAX_SCALE constants (util layer) | `viewer-util.js:7-8` 0.1 / 10 | matched | `zoom-util.ts:6-7` 0.1 / 10 identical | no |
| LOW | ZOOM_STEPS array | `viewer-util.js:12` [0.5,0.67,0.75,0.9,1,1.1,1.25,1.5,2,3,4,6] | matched | `zoom-util.ts:10` byte-identical | no |
| LOW | clampScale (NaN→1, clamp) | `viewer-util.js:14-17` | matched | `zoom-util.ts:14-17` identical; tested `zoom-util.test.ts:4-9` | no |
| LOW | nextZoom stepping (EPS + snap + *1.25 fallback) | `viewer-util.js:23-33` | matched | `zoom-util.ts:25-35` byte-identical; tested `:11-28`; consumed `index.tsx:122` | no |
| LOW | parsePageInput (parseInt + clamp, junk→null) | `viewer-util.js:37-41` | matched | `zoom-util.ts:41-45` byte-identical; tested `:30-36`; consumed `index.tsx:113` | no |
| LOW | formatZoom (round*100 + "%") | `viewer-util.js:74-76` | matched | `zoom-util.ts:48-50` identical; tested `:38-42`; consumed `index.tsx:147,149,232` | no |
| LOW | ZOOM_PRESETS | `index.js:39` [0.5,0.75,1,1.25,1.5,2,4] | matched | `zoom-util.ts:12` byte-identical (promoted into util); consumed `index.tsx:137,147,149` | no |
| LOW | Continuous-scroll setup (slots upfront, IO, applyScale, scrollTop 0) | `index.js:283-327` | matched | `pdf-view.tsx:225-233,395-420` computeBaseDims, slot/page, IO RENDER_MARGIN, applyScale, scrollTop 0, observe | no |
| LOW | IntersectionObserver rootMargin | `index.js:35` "150% 0px" | matched | `pdf-view.tsx:85,403` "150% 0px" | no |
| LOW | Slot sizing baseDims*scale | `index.js:366-371` round(w*scale)/round(h*scale) | matched | `pdf-view.tsx:235-240` sizeSlot identical | no |
| LOW | applyScale (recompute fit, re-size, re-render) | `index.js:499-508` | matched | `pdf-view.tsx:317-333` fit recompute, renderToken++, clear, sizeSlot, renderVisible, onScaleChange | no |
| LOW | Fit-scale math (pad 24, width or page) | `index.js:510-520` | matched | `pdf-view.tsx:88,306-315` FIT_PAD 24; base=baseDims[current-1]||baseDims[0]||{612,792} | no |
| LOW | Load-sequence stale-guard | `index.js:226,231,238` | matched | `pdf-view.tsx:377,380,384,392`; superseded `loaded.destroy()` (`:385`) | no |
| LOW | renderVisible (visible-range render on scale change) | `index.js:455-465` | matched | `pdf-view.tsx:295-304` margin=root.height | no |
| LOW | ensureRendered render-promise dedup | `index.js:373-381` | matched | `pdf-view.tsx:242-250` identical | no |
| LOW | goToPage clamp + scrollIntoView + set current | `index.js:574-580` (smooth default) | divergent | `pdf-view.tsx:441-447` scrollIntoView behavior:"auto" (no smooth) + setCurPage; button/keyboard nav jumps, v1 animates | no |
| LOW | Re-fit on resize (ResizeObserver, debounced 120ms) | `index.js:543-545` | divergent | `pdf-view.tsx:371-374` RO→applyScale, NOT debounced | no |
| MED | onPassword hook / password prompt | `pdf-engine.js:55-58` + `index.js:228,249-268` | missing | `pdf-view.tsx:382` getDocument without onPassword; PdfLoadingTask (`:37-40`) has no onPassword; protected PDF fails via onError | yes |
| MED | TextLayer re-export + render (selection/search substrate) | `pdf-engine.js:11,61` + `index.js:23,430-453` | missing | `pdf-view.tsx:252-293` `slot.replaceChildren(canvas)` — canvas only; header (`:11-14`) states text layer is an app concern | yes |
| LOW | setLayerDimensions re-export | `pdf-engine.js:10,61` (dead even in v1 — never imported) | missing | not re-exported (`pdf-view.tsx`); unused in v1 so absence is behaviorally inert | yes |
| LOW | RenderingCancelledException re-export + render-error name suppression | `pdf-engine.js:12,61` + `index.js:421` | divergent | `pdf-view.tsx:282-288` swallows ALL render errors silently (no console.warn); v1 logs non-cancellation errors. Tied to deferred text-layer path | yes |
| LOW | Text-content caching for search | `index.js:34,67-70,481-495` | missing | absent — no text extraction (tied to deferred text-layer/search) | yes |
| LOW | findMatches (search match-index finder) | `viewer-util.js:46-57` | missing | not ported; `zoom-util.ts:3-4` notes find deferred with sidebar | yes |
| LOW | snippet (search results context window) | `viewer-util.js:61-71` | missing | not ported (same header note) | yes |

## Unit: Viewer CSS chrome (style.css → index.tsx + pdf-view.tsx)

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| MED | page-input chrome | `style.css:21-30` (see app unit) | divergent | DUPLICATE of MED app row — render-measured border rgb(c-accent/0.4)/padding 4px 6px/no radius | no |
| MED | zoom dropdown width | `style.css:36` min-width 104px | divergent | DUPLICATE — `select.tsx:86` fixed 104px; label wraps | no |
| MED | loading overlay progress bar | `template.html:64-67` + `style.css:253` width 180px | missing | `index.tsx:226-228` `<Text>Opening…</Text>` only — no `<progress>` | no |
| MED | statusbar zoom % tabular figures | `style.css:255-256` font-variant-numeric:tabular-nums | missing | `STAT_ZOOM_STYLE` (`index.tsx:49`) marginLeft only; render-measured `font-variant-numeric:normal` | no |
| LOW | empty-overlay Open button | `style.css:243-252` border rgb(c-fg/0.35)/radius 4px/padding 6px 16px/hover c-accent/0.15 | divergent | `index.tsx:223` Button default/sm → border c-accent/0.4, no radius, sm padding, hover c-accent/0.1 | no |
| LOW | `.viewer-body` layout block | `style.css:3-9` (has min-height:0) | divergent | `BODY_STYLE` (`index.tsx:37`) matches display/dir/height/bg, adds width+box-sizing, OMITS min-height:0 | no |
| LOW | empty/loading overlay container | `style.css:229-241` (z-index:5) | divergent | `OVERLAY_STYLE` (`index.tsx:48`) matches layout/bg; OMITS z-index:5 (relies on DOM order); folds msg opacity into container color rgb(c-fg/0.7) | no |
| LOW | overlay message text | `style.css:242` opacity 0.7 / margin 0 | divergent | no dedicated msg style; unstyled Text (`index.tsx:222,227`); dim approximated by container color; margin moot (Text=span) | no |
| LOW | "of N" page-total label | `style.css:31-35` (no align-self) | divergent | `PAGE_TOTAL_STYLE` (`index.tsx:46`) matches opacity/margin/white-space, ADDS alignSelf:center (negligible) | no |
| LOW | page-nav scroll behavior (smooth vs auto) | `index.js:578,838` smooth default | divergent | DUPLICATE — `pdf-view.tsx:445` always behavior:"auto" | no |
| LOW | toolbar gap 2px | `style.css:12` | matched | `TOOLBAR_STYLE` (`index.tsx:38`) gap 2px; `toolbar.tsx:36` spreads caller style after recipe | no |
| LOW | toolbar divider | `style.css:13-18` | matched | DIVIDER_STYLE (`index.tsx:39,199`) — render-exact | no |
| LOW | toolbar spacer | `style.css:19` flex 1 1 auto | matched | SPACER_STYLE (`index.tsx:40,211`) | no |
| LOW | page scroll area | `style.css:161-166` flex 1 1 auto/relative/overflow auto/bg c-fg/0.1 | divergent | split: HOST_STYLE (`pdf-view.tsx:138-145`) relative/overflow/bg match (render bg rgba(40,60,120,0.1)); flex on wrapper VIEW_WRAP_STYLE (`index.tsx:47`) — net matches, extra wrapper layer | no |
| LOW | pages flex column | `style.css:167-175` | matched | `pdf-view.tsx:180-188` all 7 props identical — render-confirmed (column/center/gap14/pad16) | no |
| LOW | per-page slot | `style.css:176-181` | matched | `pdf-view.tsx:407-412` all 4 identical — render-confirmed (#fff/shadow/relative) | no |
| LOW | page canvas display:block | `style.css:182` | matched | `pdf-view.tsx:269` canvas.style.display="block" — render-confirmed | no |
| LOW | statusbar layout (page left / zoom right) | `template.html:71-74` + cb-window.css | matched | `index.tsx:230-233` Statusbar selectable; zoom right-pushed via marginLeft:auto (render margin-left 761.69px) | no |
| LOW | Ctrl/Cmd+F find shortcut | `index.js:947-952` | missing | `index.tsx:154-171` no Ctrl/Cmd+F (find deferred) | yes |
| LOW | sidebar show/hide toggle button | `index.js:153,159,938-941` + `template.html:4-7` | missing | toolbar has no sidebar-toggle; whole side structure absent (deferred) | yes |
| LOW | launch directly onto a file | `index.js:91-107,114-116` | missing | App() takes no path arg; load reachable only via picker (deferred) | yes |
| LOW | password-protected PDF prompt | `index.js:249-268` | missing | getDocument without onPassword (`pdf-view.tsx:382`); no password path (deferred) | yes |
| LOW | per-page text layer & highlight marks | `style.css:184-227` + `index.js:430-453` | missing | renderPage canvas-only (`pdf-view.tsx:252-293`); header states deferred | yes |
| LOW | page thumbnail panel | `style.css:67-102` + `index.js:629-702` | missing | no thumbnails in index.tsx/pdf-view.tsx (deferred) | yes |
| LOW | document outline panel | `style.css:104-107` + `index.js:706-749` | missing | no outline/cb-tree; PdfDoc has no getOutline (deferred) | yes |
| LOW | find-in-document panel + results | `style.css:109-158` + `index.js:753-820` | missing | no search UI; findMatches/snippet not ported (deferred) | yes |
| LOW | sidebar chrome (split + tabs + panels) | `style.css:41-65` (+ `:host{--viewer-sidebar-w:224px}` `:1`) | missing | body is single column (Toolbar/VIEW_WRAP/Statusbar); no aside/tabs/panels (deferred) | yes |

## Unit: Render-pass additions (visible findings the static auditors missed)

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| HIGH | `.viewer-btn{min-width:28px}` dead at runtime | `style.css:20` min-width 28px | divergent | render-measured min-width COMPUTED 0px — Toolbar base `.pcui-… > [role="button"]{padding:3px 10px;min-width:0px}` (0,2,0) beats BTN_STYLE `.pcui-…` (0,1,0). Static CSS audit said "matched"; render proves divergent | no |
| LOW | `data-viewer-zoom` selector hook never reaches DOM | `index.tsx:206` stamps data-viewer-zoom on Select | divergent | render: element is `div[data-select]` with NO data-viewer-zoom (Select drops the prop). e2e/tooling keyed on `[data-viewer-zoom]` silently matches nothing | no |
| LOW | zoom Select label wraps (v2-only visual artifact) | v1 min-width 104px grows to fit | divergent | render: at fixed 104px "Fit width" wraps to two lines ('Fit'/'width'); traceable to fixed-vs-min-width. Borderline spurious/divergence | no |

(All three roll up into existing divergent rows above — listed here so the source of the count is traceable. The min-width row and the data-viewer-zoom row are the two findings the static auditors got wrong/missed; the wrap is a consequence of the fixed-width Select divergence.)

---

## Deferred list (17 rows — backlog #77, do not block DONE)

The side panel + everything that depends on it, plus two seams v2 lacks:

- **Side panel chrome** — sidebar split/tabs/panels (`style.css:41-65`), sidebar-toggle button + leading divider (`template.html:4-7`), Find button (`template.html:26-28`).
- **Page thumbnails** — `index.js:629-702`, `style.css:67-102`.
- **Document outline** — `index.js:706-749`, `style.css:104-107`.
- **Find-in-document** — search panel/results (`index.js:753-820`, `style.css:109-158`), `findMatches`/`snippet` (`viewer-util.js:46-57,61-71`), Ctrl/Cmd+F (`index.js:947-952`), text-content caching (`index.js:34,67-70,481-495`).
- **Text layer + search highlights** — `index.js:430-453`, `style.css:184-227`, TextLayer/setLayerDimensions/RenderingCancelledException re-exports (`pdf-engine.js:10-12,61`).
- **Password-protected-document prompt** — `pdf-engine.js:55-58`, `index.js:249-268`.
- **Launch straight onto a file** — `openFile(entry)`/`show(path)` (`index.js:91-107,114-116`); needs the cross-app launch-argument seam.

These are named deferrals in the index.tsx header (`:11-17`) and zoom-util.ts header (`:3-4`); each is backlog-gated and does not count against the DONE verdict.

## Notes on rejected / corrected rows

- No rows rejected for missing evidence — every v1Ref and v2Evidence resolves to a real `file:line` and was spot-verified (`index.tsx`, `zoom-util.ts`, `pdf-view.tsx:84-145,306-451`, `viewer-util.js:1-35`, `style.css:1-40`).
- The static CSS-audit row for `.viewer-btn{min-width:28px}` claimed "matched"; the render measurement (min-width COMPUTED 0px) **overrides it to divergent** — counted as divergent, not matched.
- The scale-clamp divergence appears in both the app audit and the engine audit; counted ONCE (single root fix, one divergent row in the count).
- `data-viewer-zoom` dead-hook is a render-pass-only finding — added as a new divergent row.
- FAKED = 0: no v2 row claims a v1 behavior it does not actually implement.
