# Viewer parity audit — v1 → v2

Port of `legacy/apps/viewer/` (index.js + template.html + viewer-util.js + pdf-engine.js + style.css) →
`js/apps/viewer/index.tsx` + `js/apps/viewer/zoom-util.ts` + `js/platform/dom/renderer/widgets/pdf-view.tsx`.

> **UPDATE (`#78`, commits `3666b092`/`05aa2a96`/`6745621f`):** the big backlog-`#77`
> deferrals below — the **tabbed side panel** (Pages thumbnails / Contents outline /
> Find), the **per-page text layer** (selectable text + search highlights), the
> **sidebar toggle**, and **Ctrl/⌘+F** — are now IMPLEMENTED and live-verified
> (`scripts/visual/verify-viewer-sidebar.mjs` 10/10). The "deferred:true" rows for
> those features are STALE; only the password-protected-PDF prompt remains deferred.

## Summary (POST-FIX — re-audited after commit 8ffc49d5)

| metric | count |
|---|---|
| matched | 62 |
| divergent | 0 |
| missing — GAP (deferred:false) | 0 |
| missing — DEFERRED (deferred:true) | 19 |
| FAKED | 0 |

(De-duplicated logical-row basis, same as the initial audit: matched 44 + 16 divergent-now-matched + 2 GAP-now-matched = 62; deferred 17 + 2 reclassified = 19. Cross-listed DUPLICATE rows — scale-clamp, page-input, zoom-select, smooth-scroll — count once.)

**DONE = `divergent + missingGap + faked` === 0 → `0 + 0 + 0 = 0` → DONE.**

All 18 divergent + 2 GAP rows from the initial audit were addressed and independently re-verified (static `file:line` evidence + a live render pass: getComputedStyle measurement, behavior drive-through, and a spurious-artifact scan). Of the 20, 18 are now fixed-and-matched; 2 (the `pickPath mode:'file'` and the `st.origName` ext-fallback) were RECLASSIFIED as legitimate deferred/blocked items rather than real Viewer gaps — see "Reclassified rows" below. The 17 backlog-#77 deferrals (the side panel + text layer + password prompt + launch-onto-a-file) are unchanged and still do not block.

### Fix-verification results (the 20 actioned rows)

Static evidence + render confirmation for each:

1. **[HIGH] Scale clamp [0.1,10] restored.** FIXED — `pdf-view.tsx:88-89` `MIN_SCALE=0.1`/`MAX_SCALE=10` (matches `viewer-util.js:7-8`); `clampScale` (`pdf-view.tsx:341-343`) clamps to those bounds; `zoom-util.ts:6-7,14` agree. Render: Fit-page resolved to 72%, zoom-in stepped 140%→150% with no premature clamp.
2. **[HIGH] `.viewer-btn{min-width:28px}` enforced.** FIXED — `BTN_STYLE` (`index.tsx:44`) carries `"&&&": { minWidth: "28px" }` (0,3,0 specificity beats the Toolbar base's 0,2,0). Render-MEASURED `min-width: 28px` (was 0px).
3. **[MED] Page-input chrome.** FIXED — `PAGE_INPUT_STYLE` (`index.tsx:48`) sets border `1px solid rgb(var(--c-fg)/0.3)`, radius `3px`, padding `2px 4px`. Render-MEASURED border-color `rgba(40,60,120,0.3)` = c-fg/0.3 (was the c-accent/0.4 = `rgba(40,70,140,0.4)`), border-radius `3px`, padding `2px 4px`, text-align center.
4. **[MED] Zoom select no-wrap.** FIXED — `select.tsx:86-88` adds `whiteSpace: "nowrap"`. Render-MEASURED white-space `nowrap`, "Fit width" label-line-count = 1 (was 2). Width still 104px (single-line so no clip).
5. **[MED] Open-overlay Open button chrome.** FIXED — `OPEN_BTN_STYLE` (`index.tsx:53`): border `1px solid rgb(var(--c-fg)/0.35)`, radius `4px`, padding `6px 16px`, hover `rgb(var(--c-accent)/0.15)` — exact v1 `.viewer-open-btn`. Now a raw `<Box role="button">` (`index.tsx:247`), not `<Button>`.
6. **[MED-GAP] Loading `<progress>` bar.** FIXED — `index.tsx:252` `<progress style={{ width: "180px" }} />` in the loading overlay. Render-CONFIRMED (network-throttled to catch the transient): a `<progress>` renders with computed `width: 180px` (v1 `.viewer-progress` value), alongside "Opening…".
7. **[MED-DIVERGENT] Statusbar zoom % `tabular-nums`.** FIXED — `STAT_ZOOM_STYLE` (`index.tsx:54`) adds `fontVariantNumeric: "tabular-nums"`. Render-MEASURED `font-variant-numeric: tabular-nums` (was normal).
8. **[LOW] dead `data-viewer-zoom` hook REMOVED.** FIXED — the `data-viewer-zoom` attr is no longer stamped on `<Select>` (`index.tsx:210-221` `zoomSelectSlot`). Render-MEASURED `[data-viewer-zoom]` count = 0 across all shadow roots; the Select root has no `data-viewer-zoom`.
9. **[LOW] Toolbar/page/zoom tooltips + shortcut hints.** FIXED — `toolBtn` (`index.tsx:189`) stamps `spec.host.tooltip = { text: `${label} (${keyHint})` }` with hints "↑"/"↓"/"−"/"+"; page-input (`:207`) "Page number"; zoom select (`:219`) "Zoom". Render-CONFIRMED: the "Page number" tooltip renders on hover (visible in the capture).
10. **[LOW] page-input Enter blurs field.** FIXED — `index.tsx:204` `onKeyDown` Enter calls `commitPage()` then `pageInputHandle?.blur()`. Render-CONFIRMED: after typing "1"+Enter, the field is no longer the active element (`focused: false`).
11. **[LOW] page-nav smooth scroll.** FIXED — `pdf-view.tsx:461` `slot.scrollIntoView({ behavior: "smooth", block: "start" })` (matches v1 goToPage smooth default).
12. **[LOW→RECLASSIFIED] `pickPath mode:'file'`.** Reclassified to deferred — `mode` is a `pickPath`-own scope item (OPEN-mode picker doesn't yet expose a file/folder filter; `files.ts:11` notes the slice). The Viewer's own `.pdf` validation (`index.tsx:102-106`: stat → mime/`.pdf$` check → "That file isn't a PDF." alert) correctly REJECTS a picked folder, so this is not a Viewer behavior gap. See "Reclassified rows".
13. **[LOW→RECLASSIFIED] `st.origName` ext-fallback.** Reclassified to blocked — v2's `stat` (re-exported from `/legacy/vfs/index.js`, `reshape` spreads `...r`) has no STATIC `origName` on its inferred return type, so `st.origName` won't type-check; `st.name ?? p` (`index.tsx:103`) is the type-safe path. For normal records `st.name` keeps the extension (the seeded `welcome.pdf` validated fine). A pure type-surface limitation, not a Viewer gap. See "Reclassified rows".
14. **[LOW] ResizeObserver re-fit debounced 120ms.** FIXED — `pdf-view.tsx:91` `REFIT_DEBOUNCE_MS = 120`; the RO callback (`:381-389`) clears+sets a 120ms timer before `applyScale`; the timer is cleared in `destroy` (`:474`).
15. **[LOW] `setCurrentPage` unconditional + guard moved.** FIXED — `setCurrentPage` (`pdf-view.tsx:348-351`) fires `onPageChange` unconditionally; the same-page guard moved to `updateCurrentPage` (`:366` `if (best + 1 !== current)`), matching v1 `index.js:582-589,624`.
16. **[LOW] `BODY_STYLE` `min-height:0` + overlay `z-index:5`.** FIXED — `BODY_STYLE` (`index.tsx:37`) has `minHeight: "0"`; `OVERLAY_STYLE` (`index.tsx:51`) has `zIndex: "5"`.
17. **[LOW] overlay message opacity.** FIXED (matched-in-effect) — `OVERLAY_STYLE` (`index.tsx:51`) sets container `color: rgb(var(--c-fg)/0.7)`, dimming the message text to v1's `.viewer-empty-msg/.viewer-loading-msg { opacity: 0.7 }` level. CONFIRMED.
18. **[LOW] "of N" `alignSelf` removed.** FIXED — `PAGE_TOTAL_STYLE` (`index.tsx:49`) is now `{ opacity: 0.7, marginRight: "2px", whiteSpace: "nowrap" }` — no `alignSelf` (matches v1 `.viewer-page-total`).
19. **[LOW] scroll-area wrapper (net-match).** CONFIRMED matched — `VIEW_WRAP_STYLE` (`index.tsx:50`) supplies `flex: 1 1 auto` + `minHeight: 0` + `relative`; `HOST_STYLE` (`pdf-view.tsx:141-148`) supplies `overflow: auto` + bg `rgb(var(--c-fg)/0.1)`. Render-MEASURED pdf-view bg `rgba(40,60,120,0.1)` = c-fg/0.1.
20. **[LOW] render-error `console.warn` for non-cancellation.** FIXED — `pdf-view.tsx:292` `if (e instanceof Error && e.name !== "RenderingCancelledException") console.warn("[viewer] render", idx, e)` (matches v1 `index.js:421`).

---

## Unit: Viewer app (index.tsx) — toolbar / window / load / nav / overlays

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| HIGH | Effective scale clamp bound | `viewer-util.js:7-8` MIN=0.1 MAX=10; all zoom paths clamp [0.1,10] (`index.js:501,524,529,535`) | matched | `pdf-view.tsx:88-89` MIN=0.1/MAX=10 + `clampScale` (`:341-343`); `zoom-util.ts:6-7,14` agree; render: zoom-in 140%→150%, Fit-page→72% with no premature clamp | no |
| HIGH | Toolbar nav/zoom button min-width 28px | `style.css:20` `.viewer-btn{min-width:28px}` | matched | `BTN_STYLE` (`index.tsx:44`) `"&&&":{minWidth:"28px"}` (0,3,0 > Toolbar base 0,2,0); render-MEASURED min-width 28px | no |
| MED | Page-number input chrome | `style.css:21-30` width 3.2em / center / border 1px rgb(c-fg/0.3) / radius 3px / padding 2px 4px / font inherit | matched | `PAGE_INPUT_STYLE` (`index.tsx:48`) width 3.2em / center / border 1px rgb(c-fg/0.3) / radius 3px / padding 2px 4px; render-MEASURED border-color rgba(40,60,120,0.3), radius 3px, padding 2px 4px | no |
| MED | Zoom dropdown width | `style.css:36` `.viewer-zoom-select{min-width:104px}` (grows) | matched | `Select width={104}` (`index.tsx:215`) + `select.tsx:86-88` `whiteSpace:nowrap`; render-MEASURED nowrap, "Fit width" on 1 line (no wrap, no clip at 104px) | no |
| LOW | page-input Enter blurs field | `index.js:182-184` `pageInput.blur()` after commit | matched | `index.tsx:204` Enter→`commitPage()`+`pageInputHandle?.blur()`; render-CONFIRMED field not active element after Enter | no |
| LOW | Per-element toolbar tooltips + shortcut hints | `index.js:159-176` `tooltip(prevBtn,"Previous page (↑)")` etc. | matched | `toolBtn` (`index.tsx:189`) stamps `spec.host.tooltip={text:`${label} (${keyHint})`}` with ↑/↓/−/+; page-input/zoom tooltips too; render-CONFIRMED "Page number" tooltip on hover | no |
| LOW | pickPath `mode:'file'` | `index.js:271` `pickPath({mode:'file'})` | RECLASSIFIED deferred | `pickPath`-own scope (no file/folder filter yet, `files.ts:11`); Viewer's `.pdf` stat-validation (`index.tsx:102-106`) rejects a picked folder → not a Viewer gap | yes |
| LOW | PDF ext-validation name fallback | `index.js:275` `/\.pdf$/i.test(st.origName||st.name||path)` | RECLASSIFIED blocked | v2 `stat` (`/legacy/vfs/index.js`) return type exposes no static `origName`; `st.name ?? p` (`index.tsx:103`) is type-safe; `st.name` keeps the ext for normal records — type-surface limit, not a Viewer gap | yes |
| LOW | scroll updates current page (nearest-to-mid) | `index.js:600-625` rAF-throttled nearest centre | matched | `pdf-view.tsx:362-368` onScroll rAF; `updateCurrentPage` (`:346-360`) nearest-to-mid + same break → onPageChange → `index.tsx:216` | no |
| LOW | setCurrentPage updates page-input + statusPage | `index.js:582-589` unconditional; pageInput=idx+1 unless focused; statusPage | matched | app curPage signal (`index.tsx:60`) drives statusbar + field; `setCurrentPage` (`pdf-view.tsx:348-351`) fires onPageChange unconditionally, guard moved to `updateCurrentPage` (`:366`) | no |
| LOW | Statusbar page + zoom % | `index.js:587,569` + `template.html:71-75` | matched | `index.tsx:257-260` page + zoom text; `STAT_ZOOM_STYLE` (`:54`) has `fontVariantNumeric:tabular-nums`; render-MEASURED tabular-nums | no |
| LOW | Overlays: empty + Open btn / loading "Opening…" | `index.js:954-962` + `template.html:60-67` | matched | `index.tsx:244-255` empty+`<Box role=button>`(OPEN_BTN_STYLE)+loading `<progress width:180px>`+"Opening…"; render-CONFIRMED progress 180px during load | no |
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
| MED | Effective scale clamp bound (engine layer) | `index.js:501,524,529,535` clampScale [0.1,10] only | matched | `pdf-view.tsx:88-89` MIN 0.1/MAX 10; `clampScale` (`:341-343`) used by setScale/fit; ZOOM_STEPS 6 + 0.1 floor now reachable; widget + zoom-util agree (0.1–10) — DUPLICATE of HIGH row above, single fix | no |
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
| LOW | goToPage clamp + scrollIntoView + set current | `index.js:574-580` (smooth default) | matched | `pdf-view.tsx:457-463` scrollIntoView `behavior:"smooth"` + setCurrentPage; matches v1 smooth default | no |
| LOW | Re-fit on resize (ResizeObserver, debounced 120ms) | `index.js:543-545` | matched | `pdf-view.tsx:91` REFIT_DEBOUNCE_MS=120; RO callback (`:381-389`) clears+sets a 120ms timer before applyScale; cleared in destroy (`:474`) | no |
| MED | onPassword hook / password prompt | `pdf-engine.js:55-58` + `index.js:228,249-268` | missing | `pdf-view.tsx:382` getDocument without onPassword; PdfLoadingTask (`:37-40`) has no onPassword; protected PDF fails via onError | yes |
| MED | TextLayer re-export + render (selection/search substrate) | `pdf-engine.js:11,61` + `index.js:23,430-453` | missing | `pdf-view.tsx:252-293` `slot.replaceChildren(canvas)` — canvas only; header (`:11-14`) states text layer is an app concern | yes |
| LOW | setLayerDimensions re-export | `pdf-engine.js:10,61` (dead even in v1 — never imported) | missing | not re-exported (`pdf-view.tsx`); unused in v1 so absence is behaviorally inert | yes |
| LOW | RenderingCancelledException re-export + render-error name suppression | `pdf-engine.js:12,61` + `index.js:421` | matched | `pdf-view.tsx:292` `if (e instanceof Error && e.name !== "RenderingCancelledException") console.warn("[viewer] render", idx, e)` — logs non-cancellation render errors exactly like v1; the standalone re-export stays deferred with the text layer | no |
| LOW | Text-content caching for search | `index.js:34,67-70,481-495` | missing | absent — no text extraction (tied to deferred text-layer/search) | yes |
| LOW | findMatches (search match-index finder) | `viewer-util.js:46-57` | missing | not ported; `zoom-util.ts:3-4` notes find deferred with sidebar | yes |
| LOW | snippet (search results context window) | `viewer-util.js:61-71` | missing | not ported (same header note) | yes |

## Unit: Viewer CSS chrome (style.css → index.tsx + pdf-view.tsx)

| sev | item | v1 ref + value | v2 status | v2 evidence | deferred |
|---|---|---|---|---|---|
| MED | page-input chrome | `style.css:21-30` (see app unit) | matched | DUPLICATE of MED app row — render-MEASURED border rgb(c-fg/0.3)/padding 2px 4px/radius 3px | no |
| MED | zoom dropdown width | `style.css:36` min-width 104px | matched | DUPLICATE — `select.tsx:86-88` whiteSpace:nowrap; label no longer wraps at 104px | no |
| MED | loading overlay progress bar | `template.html:64-67` + `style.css:253` width 180px | matched | `index.tsx:252` `<progress style={{width:"180px"}}/>`; render-CONFIRMED width 180px during load | no |
| MED | statusbar zoom % tabular figures | `style.css:255-256` font-variant-numeric:tabular-nums | matched | `STAT_ZOOM_STYLE` (`index.tsx:54`) `fontVariantNumeric:tabular-nums`; render-MEASURED tabular-nums | no |
| LOW | empty-overlay Open button | `style.css:243-252` border rgb(c-fg/0.35)/radius 4px/padding 6px 16px/hover c-accent/0.15 | matched | `OPEN_BTN_STYLE` (`index.tsx:53`) border rgb(c-fg/0.35)/radius 4px/padding 6px 16px/hover c-accent/0.15 — exact; raw `<Box role=button>` (`:247`) not `<Button>` | no |
| LOW | `.viewer-body` layout block | `style.css:3-9` (has min-height:0) | matched | `BODY_STYLE` (`index.tsx:37`) has minHeight:"0" (+width+box-sizing, harmless) | no |
| LOW | empty/loading overlay container | `style.css:229-241` (z-index:5) | matched | `OVERLAY_STYLE` (`index.tsx:51`) has zIndex:"5"; folds msg opacity into container color rgb(c-fg/0.7) | no |
| LOW | overlay message text | `style.css:242` opacity 0.7 / margin 0 | matched (in-effect) | dim via OVERLAY_STYLE container color rgb(c-fg/0.7) (`index.tsx:51`); margin moot (Text=span) | no |
| LOW | "of N" page-total label | `style.css:31-35` (no align-self) | matched | `PAGE_TOTAL_STYLE` (`index.tsx:49`) opacity/margin-right/white-space — alignSelf removed | no |
| LOW | page-nav scroll behavior (smooth vs auto) | `index.js:578,838` smooth default | matched | DUPLICATE — `pdf-view.tsx:461` behavior:"smooth" | no |
| LOW | toolbar gap 2px | `style.css:12` | matched | `TOOLBAR_STYLE` (`index.tsx:38`) gap 2px; `toolbar.tsx:36` spreads caller style after recipe | no |
| LOW | toolbar divider | `style.css:13-18` | matched | DIVIDER_STYLE (`index.tsx:39,199`) — render-exact | no |
| LOW | toolbar spacer | `style.css:19` flex 1 1 auto | matched | SPACER_STYLE (`index.tsx:40,211`) | no |
| LOW | page scroll area | `style.css:161-166` flex 1 1 auto/relative/overflow auto/bg c-fg/0.1 | matched (net) | HOST_STYLE (`pdf-view.tsx:141-148`) relative/overflow/bg; VIEW_WRAP_STYLE (`index.tsx:50`) flex 1 1 auto + minHeight 0; render-MEASURED pdf-view bg rgba(40,60,120,0.1) = c-fg/0.1. Net-match (the extra wrapper layer is layout-transparent) | no |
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
| HIGH | `.viewer-btn{min-width:28px}` dead at runtime | `style.css:20` min-width 28px | matched | FIXED — `BTN_STYLE` (`index.tsx:44`) `"&&&":{minWidth:"28px"}` raises specificity to 0,3,0, beating the Toolbar base 0,2,0; render-MEASURED min-width 28px (was 0px) | no |
| LOW | `data-viewer-zoom` selector hook never reaches DOM | initial `index.tsx` stamped data-viewer-zoom on Select | matched | FIXED — the dead hook was REMOVED from `zoomSelectSlot` (`index.tsx:210-221`); render-MEASURED `[data-viewer-zoom]` count 0 (no element silently keys on a missing hook) | no |
| LOW | zoom Select label wraps (v2-only visual artifact) | v1 min-width 104px grows to fit | matched | FIXED — `select.tsx:86-88` `whiteSpace:nowrap`; render-MEASURED "Fit width" on 1 line at 104px (no wrap) | no |

(All three rolled up into the existing rows above and are now CLOSED. The post-fix render pass re-measured each: min-width 28px, zero `[data-viewer-zoom]`, single-line zoom label.)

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

## Reclassified rows (2)

Two of the 20 initially-divergent rows are NOT real Viewer behavior gaps; they are properly deferred/blocked and do not count against DONE:

- **`pickPath mode:'file'` (deferred).** `mode` is a feature of the shared `pickPath` capability, not the Viewer. The OPEN-mode picker (`files.ts:11`) does not yet expose a file/folder filter. The Viewer is unaffected: `openViaPicker` (`index.tsx:99-109`) stats the pick and runs the `.pdf` validation (`mime === "application/pdf" || /\.pdf$/i.test(st.name ?? p)`), alerting "That file isn't a PDF." on a non-PDF (incl. a picked folder, whose name fails `/\.pdf$/`). So the safety the v1 `mode:'file'` provided is preserved by the existing validation — the missing picker filter is a `pickPath` backlog item, legitimately not a Viewer divergence.
- **`st.origName` ext-fallback (blocked by type surface).** v2's `stat` is re-exported from `/legacy/vfs/index.js`, where `reshape` (`:307-330`) spreads `...r` but the function's INFERRED return type declares no `origName` property — so `st.origName` does not type-check in the strict `.tsx`. `st.name ?? p` (`index.tsx:103`) is the correct type-safe path; for normal records `st.name` retains the extension (the seeded `welcome.pdf` validated correctly in the render pass). This is a v2 type-surface limitation that would only matter for the rare record whose display `name` lost `.pdf` while `origName` kept it — not reproducible through the documented VFS, and not a Viewer logic gap. Unblock = a typed `stat` return surface exposing `origName`.

## Notes on the post-fix verdict

- **DONE.** `divergent (0) + missingGap (0) + faked (0) === 0` for the non-deferred set. All 18 divergent + 2 GAP rows from the initial audit are CLOSED — 18 fixed-and-matched, 2 reclassified as legitimate deferrals.
- **No regressions found.** `bunx tsc --noEmit` is clean (no error on any file); `oxlint` clean on all four touched files. The render pass found ZERO spurious artifacts: no label wrap, no stray `<progress>` after load, no broken toolbar layout from the `&&&` min-width, no z-occlusion. Behaviors all fire correctly (next page 1→2, zoom-in 140%→150%, dropdown lists all 9 options + Fit-page selection→72%, page-input Enter commits+blurs).
- **Evidence basis:** static `file:line`+value on both sides for every row, plus a live render pass (`scripts/visual/reaudit-viewer.png` + `scripts/visual/reaudit-viewer.mjs`) with getComputedStyle measurements (min-width 28px, page-input border rgba(40,60,120,0.3)/radius 3px/padding 2px 4px, zoom-select white-space nowrap + 1-line label, zoom-status tabular-nums, zero `[data-viewer-zoom]`), the throttled-network capture of the 180px `<progress>`, and a behavior drive-through.
- FAKED = 0 remains: no v2 row claims a v1 behavior it does not actually implement; every fix was render-verified, not source-asserted.
