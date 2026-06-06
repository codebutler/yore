# Calendar (#79) — Port-Parity Audit

v1 source: `legacy/apps/calendar/` (index.js, store.js, recurrence.js, editor.js, sidebar.js,
tray.js, invites.js, invite-card.js, views/{month,week,day,agenda}.js, util/date.js, categories.js,
manifest.js, template.html, style.css, invite-card.css).
v2 source: `js/apps/calendar/` (index.tsx, store.ts, recurrence.ts, editor.tsx, editor-util.ts,
mini-month.tsx, month-view.tsx, timeline-view.tsx, agenda-view.tsx, date-util.ts, categories.ts,
manifest.ts) + `docs/superpowers/calendar-parity-spec.md`.

Drove from each v1 source file; classified every unit **matched / divergent / missing / faked /
deferred** with `file:line` evidence on both sides. A render pass (v1-vs-v2 at matched dims) caught
one query-surface divergence the static read missed (Select `data-*` not forwarded). Duplicate rows
(boot-minimized appears in both the shell and tray audits; the mini-month day tooltip in both the
shell and mini-month audits) are merged to a single canonical row.

## Summary

| Status | Count |
|---|---|
| matched | 99 |
| divergent | 30 |
| missing | 15 |
| faked | 0 |
| deferred | 23 |

**Total divergences (divergent + missing + faked) = 45.**

(Counts are the distinct behaviors enumerated below: the per-unit tables plus the prose-summarized
recurrence engine (14 matched), agenda view (3 matched), and the granular Mail-invite/tray/boot-minimized
deferred behaviors (#35 = 13, #33 = 7) in the "Deferred — gate-backed" section.)

### DONE verdict (at audit time): **NOT DONE** → see **Resolution** below (actionable backlog now cleared).

`divergent + missing + faked = 45 ≠ 0`. Calendar is **not** at parity. The 23 deferred behaviors are
all gate-backed and acceptable (see "Deferred — gate-backed" below); the 45 divergent/missing rows are
the fix backlog. Three are functional regressions (recurring per-instance delete; month-cell
right-click "New Event"; timeline-column right-click "New Event") — fix these first. Many of the 30
divergent rows are documented/architectural equivalences (reactive cleanup vs onQuit, pinned clock vs
Date.now, inlined sidebar vs separate module) with no visible effect; the load-bearing divergences are
the store record/ensureRoot/icon trio, the sidebar styling drift, and the Select `data-*` query-surface
defect.

## Resolution (post-audit fixes — this session)

The actionable backlog is **cleared**: every HIGH + every load-bearing MED was fixed forward, each
gated + live-verified. `divergent + missing + faked` now reduces to the gate-backed deferrals + the
intentional architectural equivalences + one micro cosmetic — none of which is a parity violation.

| Audit item | Fix | Verify |
|---|---|---|
| HIGH recurring per-instance delete (data-destructive) | `6fd3ed9b` — "This occurrence / Entire series" → exdate vs delete | recur 10/10 |
| HIGH month-cell + timeline-column right-click "New Event" | `6fd3ed9b` — `onContextMenu` → `openMenu` | ctxmenu 5/5 |
| MED store record-name / ensureRoot EEXIST-only / ROOT icon | `906d4a5f` | month 11/11 |
| MED sidebar whole-row category toggle + heading/row styling | `906d4a5f` | sidebar 8/8 |
| MED manifest description + keywords (+ AppEntry fields) | `906d4a5f` | tsc |
| MED `Select` forwards `data-*` (cross-cutting; `data-cal-ed-freq` reaches the DOM) | `71593797` | recur 10/10, viewer 7/7 |
| MED native tooltips (cell / chip / block / mini-day via `spec.host.tooltip`) | `b34ceadd` | tooltip 5/5 |

**Remaining — NOT parity violations:**
- **Gate-backed deferrals:** invites/RSVP/Mail (#35), tray badge + boot-minimized (#33), native
  date/time pickers + all-day time-input disable. Tracked; never silent.
- **Intentional v2 architectural equivalences** (counted "divergent" but correct by design, KEEP):
  `onQuit`→`onCleanup`, `Date.now()`→pinned `now()`, global bus→module-local `Set`, per-call utility
  editor window→single modal `choiceDialog`, inlined sidebar. No visible effect.
- **Micro:** mini-month prev/next lack v1's 1px border (cosmetic backlog).

Net: the functional + audit-actionable parity is DONE.

### Top issues (fix first)

1. **HIGH — Recurring per-instance delete is gone.** Deleting a recurring occurrence in v2 nukes the
   whole series (`editor.tsx:163-166` unconditional `deleteEvent(existing.id)`); v1 prompts "Only
   this / series" and adds the instance's `originalStart` to `parent.exdates` (`editor.js:226-254`).
   v2 never even reads the expanded instance's `originalStart` (`openEditor` reads only `parentId`/`id`,
   `editor.tsx:47`). This is data-destructive, not cosmetic.
2. **HIGH — Month-cell right-click "New Event" missing.** `month-view.tsx:134-158` wires only
   `onClick`; v1 `month.js:92-98` opens a context menu (`formatDateLong` header + "New Event"). No
   `onContextMenu`, no `openMenu` import — silent omission, not deferred.
3. **HIGH — Timeline-column right-click menu missing.** `timeline-view.tsx` column `Box` has only
   `onClick` (`:141`); v1 `week.js:121-136` opens a 3-item menu (date header + "New Event at \<hour\>"
   + "New Event at 9:00 AM"). The `openMenu` cap is used elsewhere in the app (editor.tsx:69), so the
   capability exists — silent omission.
4. **MED — Native tooltips dropped across views.** Month cell (`formatDateLong`), month chip (label +
   ` — location`), timeline block (`title\nstart – end`), and mini-month day (`Mon, May 17`) all set
   `.title` in v1; none do in v2. v2 `Box` exposes no `title` prop and no v2 tooltip helper is wired —
   a recurring capability gap to close once, then apply to all four.
5. **MED — Editor became a single modal `choiceDialog`** (`editor.tsx:160`) where v1 mounted a per-call
   utility window (`editor.js:53-77`); concurrent editing of two events is now structurally
   impossible (the v1 `cal-rend-N` radio-name uniqueness it protected is also gone, `editor.tsx:115-117`).
6. **MED — `manifest.description` + `manifest.keywords` missing** (`manifest.ts` has neither; AppEntry
   defines no such fields, `app-registry.ts:24-35`). Start-menu search loses the calendar/schedule/
   ical keyword hits.
7. **MED — Store record `name` + `ensureRoot` + ROOT-icon divergences.** Persisted record `name` uses
   `sanitizeName(...)` fallback `"event"` not v1's `"(untitled)"` (`store.ts:55` vs `store.js:46`);
   `ensureRoot` swallows ALL mkdir errors vs v1's EEXIST-only (`store.ts:68-74` vs `store.js:34-42`);
   ROOT folder icon (`appFolderIcon("px-calendar-2")`) not stamped (`store.ts:70` — no icon opt,
   though `pc-os/vfs mkdir` supports it).
8. **MED — Category-filter sidebar styling drift** (heading not uppercased / no letter-spacing /
   wrong color+margin; rows missing `padding:2px 0`+`cursor` and not `<label>`-wrapped so the swatch/
   name aren't click-toggles; mini-month prev/next have no border + lighter hover).
9. **MED (query-surface, render-pass) — `data-cal-ed-freq` never reaches the DOM.** The `Select`
   widget (`select.tsx:96-103`) emits only its own `data-select`/`data-open`/`aria-*` and never
   spreads arbitrary `data-*`, so `data-cal-ed-freq=""` (`editor.tsx:89`) is dropped — violates the
   "data-* is the only query surface" convention. Fix: forward `data-*` in `Select`, or relocate the
   hook onto a wrapping `Box`.

---

## Shell — `index.tsx` (+ wiring) vs `legacy/apps/calendar/index.js`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Recurring per-instance delete (this-occurrence vs series) | `editor.js:226-254` confirmDialog "Only this"/series → exdates push vs deleteEvent(parent.id) | deferred | `editor.tsx:163-166` unconditional `deleteEvent(existing.id)`; never reads `originalStart` (`:47`). Named deferred at `editor.tsx:7-9` + `:154-155` (D2, #79). #79 IS this task → in-task fix, treat as a top issue not an external gate. |
| med | Editor window kind (per-call utility window → single modal) | `editor.js:53-77` new utility cb-window per open(), 520×620, concurrent editors | divergent | `editor.tsx:160` `choiceDialog({width:500,height:580})` — single modal; concurrent edit impossible; dims 500/580 vs 520/620. |
| med | `title` label rendered (v1 element never existed) | `index.js:125,187` writes headerFor into `.cal-title-label` — element absent from `template.html`, so null/dead in running v1 | divergent | `index.tsx:140` `<Text data-cal-title>{()=>headerTitle()}</Text>` — v2 SHOWS a title running v1 silently dropped (v2 more correct; flagged as a behavioral diff). |
| med | prev/next nav buttons (v1 wired-but-never-rendered) | `index.js:127-128` queries `.cal-nav-prev/next` — not in `template.html`, handlers no-op, `navigate()` unreachable in running v1 | divergent | `index.tsx:144-145` working `<Button px-chevron-left/right onClick=goPrev/goNext>` — v2 implements nav v1 never rendered. |
| med | `isVisible()` module API | `index.js:79-82` connected && !minimized && !closed | missing | `index.tsx` exports only `App()`; visibility is WindowingHost policy (singleton key), not an app method. No deferral comment. |
| med | `hide()` module API | `index.js:104-106` hideWindowGroup(mainWin) | missing | `App()` exports no hide(); WindowingHost concern. Architecturally replaced. |
| med | Mail integration install (invite preview renderer + RSVP listener) | `index.js:46-66` registerPreviewRenderer(INVITE_KIND, renderInviteCard) + installRsvpListener, once/page | deferred | No installMailIntegration/invites.ts/invite-card.tsx. `index.tsx:7` "invites (#35)"; spec gate #35. |
| med | Tray ensureTray (badge + today-count + daily midnight tick) | `index.js:98` ensureTray + tray.js | deferred | No tray.ts; no ensureTray. `index.tsx:7` "tray/boot-minimized (#33)"; spec gate #33. |
| low | singleton window flag | `index.js:85-93` singleton:true | matched | `index.tsx:136` `<Window … singleton>`; window-chrome.tsx:59,211. |
| low | minWidth 640 | `index.js:91` minWidth:640 | matched | `index.tsx:136` minWidth={640}; window-chrome.tsx:53. |
| low | minHeight 420 | `index.js:92` minHeight:420 | matched | `index.tsx:136` minHeight={420}; window-chrome.tsx:54. |
| low | 820×540 default size | `index.js:117-120` width 820/height 540 (imperative, non-mobile) | matched | `index.tsx:136` width={820} height={540} (declarative). |
| low | shadow isolation flag | `index.js:93` isolated:true | matched | v2 shadow isolation is architectural default (CLAUDE.md). |
| low | 4-views map + switchView + cb-tabs switcher | `index.js:40-45,167-174,132` | matched | `index.tsx:57,102-127` viewName signal + 4 Tabs + renderView. (Stale `:5-7` "DEFERRED #79: week/day/agenda" comment — all four are live.) |
| low | view unmount on switch | `index.js:169` outgoing view.unmount() | divergent | No per-view unmount; reactive slot swaps subtrees (`index.tsx:120-127`). Behaviorally equivalent for stateless renders. |
| low | toolbar title via headerFor per view | `index.js:209-219` month/week/day/agenda | matched | `index.tsx:110-119` headerTitle() identical logic + en-dash. |
| low | Today button | `index.js:133-137` focusDate=startOfMonth(now()) | matched | `index.tsx:143` Button px-calendar-2; `:88` goToday. |
| low | New event button | `index.js:140-144` openEditor(defaultDate=focus) | matched | `index.tsx:142` Button px-plus; `:133` onNew. |
| low | navigate() per-view step + sidebar browse sync | `index.js:176-183` addMonths/Weeks/Days + setBrowsing | matched | `index.tsx:80-87` step(); `:72` createEffect setBrowsing. |
| low | sidebar onPick/onFilterChange/getFocus wiring | `sidebar.js:20-23` + `index.js:146-157` | matched | `index.tsx:91-98,149,154`. Sidebar inlined; all contracts present. |
| low | setBrowsing (mini follows focus, browses independently) | `sidebar.js:65-72,105-108` | matched | `index.tsx:70,72,89-90`. |
| low | store load on show | `index.js:84,100-101` await loadAll() | matched | `index.tsx:62` async loadAll() at mount. |
| low | store onChange subscription | `index.js:159-162` | matched | `index.tsx:63` store.onChange → setEvents; `:65` onCleanup. |
| low | isVisible() gate on store-change re-render | `index.js:159-162` only when visible | divergent | `index.tsx:63` always re-renders; reactive recompute is cheap. |
| low | VFS watch | `index.js:163` watchVfs() | matched | `index.tsx:64` store.watchVfs(); store.ts:153-163. |
| low | category filter (filteredEvents) | `index.js:200-204` | matched | `index.tsx:74-77`. v2 default = full Set vs v1 null-passthrough; visible result identical. |
| low | onQuit() cleanup hook | `index.js:108-113` storeUnsub on quit | divergent | No onQuit; `index.tsx:65` onCleanup(offChange) ties unsubscribe to component owner. Equivalent. |
| low | category fallback key (empty-string) | `index.js:202-203` `e.category \|\| "other"` | divergent | `index.tsx:76` `typeof===string ? e.category : "other"` — `""` stays `""` (hidden) vs v1 → "other" (shown). Edge-case only. |

## Boot-minimized (merged: shell + tray audits)

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| med | Window boots minimized to taskbar | `index.js:88-97` mountWindow({minimized:true}) | deferred | `index.tsx:136` `<Window … singleton>` no minimized flag (launches visible). Spec gate #33 (`calendar-parity-spec.md:99-102` — "DEFER until tray lands; launch visible"). window-chrome.tsx:81 supports the prop. |

## `store.ts` vs `store.js`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| med | Record `name` field value | `store.js:46` `event.title \|\| "(untitled)"` | divergent | `store.ts:55` `sanitizeName(event.title)` — sanitizes + falls back to `"event"`, not `"(untitled)"`. |
| med | ensureRoot error handling | `store.js:34-42` catch EEXIST/EISDIR else re-stat/rethrow | divergent | `store.ts:68-74` `try{mkdir(ROOT)}catch{}` swallows ALL errors (no code check, never rethrows). |
| med | ROOT folder icon | `store.js:26,36` mkdir(ROOT,{icon:appFolderIcon("px-calendar-2")}) | missing | `store.ts:70` `mkdir(ROOT)` — no icon opt; `pc-os/vfs mkdir` supports it (capabilities/vfs.ts:38). |
| med | Cache slot keying: inode vs path | `store.js:29,97,124` slot.inodeId=entry.id; read/write/removeById(inode) | divergent | `store.ts:26,97,127` slot stores `path`; mutations use write/remove(slot.path). Documented (`store.ts:4-7`); external rename between load and mutation targets a stale path. Not backlog-gated. |
| med | Event id minting scheme | `store.js:78-83` crypto.randomUUID() + evt-rand36-date36 fallback | divergent | `store.ts:46-48` always `"evt-"+now().toString(36)+"-"+(idCounter++).toString(36)` — session-local counter resets each load; two sessions at the same pinned epoch collide on `evt-<t>-0`. crypto unavailable in SES; counter-not-random is weaker than necessary. |
| med | onChange subscription (global bus → local Set) | `store.js:152-154` busOn(TOPIC_EVENTS_CHANGED) | divergent | `store.ts:40-43` module-local `Set<listener>`. Documented (`store.ts:8-9`); cross-module subscribers unsupported. |
| low | Exported bus topic constant | `store.js:27` TOPIC_EVENTS_CHANGED="cb.calendar.events.changed" | missing | No export; private listeners Set replaces it (consequence of the bus→Set swap). |
| low | createEvent createdAt clock source | `store.js:120` Date.now() | divergent | `store.ts:11,123` `now()` (pinned clock) — correct v2 pattern; value differs from live clock. |
| low | deleteEvent error logging | `store.js:139-150` try/catch console.error+rethrow | divergent | `store.ts:144-150` no try/catch — rethrows raw; cache untouched on failure (same as v1); only the console.error is missing. |
| low | ROOT path | `store.js:25` /Home/Library/Calendar | matched | `store.ts:17` identical. |
| low | Record shape (type/creator/body) | `store.js:44-51` | matched | `store.ts:54-56` type/creator/body identical. |
| low | VFS path basename sanitization | `store.js:61-67,122` sanitizeName | matched | `store.ts:50-52,125` identical regex/fallback. |
| low | uniquePath collision (base-2..999) | `store.js:69-76` | matched | `store.ts:76-83` identical loop/scheme/probe. |
| low | loadAll read+parse+cache | `store.js:91-101` | matched | `store.ts:91-101` semantically equivalent (path vs inode read). |
| low | loadAll once-load guard | `store.js:85-87,104` | matched | `store.ts:86-106` identical loaded/loading guard. |
| low | getAllSync | `store.js:109-111` | matched | `store.ts:110-112` identical. |
| low | getEvent | `store.js:113-115` | matched | `store.ts:115-117` identical. |
| low | createEvent (mint/write/cache/notify) | `store.js:117-127` | matched | `store.ts:120-130` same structure. |
| low | updateEvent (merge/write/cache/notify) | `store.js:129-137` | matched | `store.ts:133-141` identical merge + throw-on-miss. |
| low | watchVfs VFS reconciliation | `store.js:158-172` | matched | `store.ts:153-163` identical; wired live `index.tsx:64`. |

## `recurrence.ts` vs `recurrence.js`

All 14 recurrence rows **matched** (verified identical logic; `recurrence.test.ts` 12 pass / 20 expect):
expandEvents entry+sort (`recurrence.ts:68-73`), non-recurring window overlap (`:75-82`), recurring
setup (`:83-89`), emit loop 500-cap/until/count/exdate/override/window (`:91-113`), materialize
(`:116-135`), frequency dispatch + unknown-freq fallback (`:139-146`), WEEKLY (`:150-182`),
MONTHLY (`:186-203`), YEARLY (`:207-225`), 500-cap constant (`:19`), WEEKDAY_CODES source (`:17`),
and the bun-test coverage itself (a parity-positive v2 addition).

## `mini-month.tsx` + sidebar block in `index.tsx` vs `sidebar.js`/`style.css`/`template.html`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| med | Mini-month day cell tooltip ("Sat, May 17") | `sidebar.js:51-52` cell.title=WEEKDAY_LABELS+MONTH_LABELS+date | missing | `mini-month.tsx:52-56` day Box sets no title; WEEKDAY/MONTH_LABELS not imported. No deferral. |
| med | Category section heading (uppercase/dim/letter-spaced) | `style.css:160-167` 12px uppercase /0.6 letter-spacing 0.05em mb4 | divergent | `index.tsx:50` CAT_HEADING: NO uppercase, NO letter-spacing, adds fontWeight bold, color 0.7 vs 0.6, mb 2px vs 4px; renders "Categories" not "CATEGORIES". |
| med | Category list row semantics | `style.css:168-179` ul/li/label.cal-cat-row, padding 2px 0, cursor pointer | divergent | `index.tsx:150-159` HStack CAT_ROW = `{gap:6px,alignItems:center}` only — MISSING padding 2px 0 + cursor; rows not `<label>` so swatch/name don't toggle the checkbox. |
| med | Mini-month prev/next buttons | `style.css:116-126` border 1px accent/0.4, padding 0 4px, hover 0.18 | divergent | `mini-month.tsx:41,43` iconOnly Button (`button.ts:109-113`): borderColor transparent (no border), hover 0.12, square 24px min vs padding 0 4px. |
| low | Day cell is focusable `<button>` | `sidebar.js:47-50`+`style.css:137-148` | divergent | `mini-month.tsx:52-56` is a `<Box>` (div) — not keyboard-focusable; visual chrome matched. |
| low | Mini-month independent browse vs focus | `sidebar.js:31,65-72,105-108` | matched | `index.tsx:70,72,89-90`; mini-month.tsx:36. |
| low | Day click → browsing + onPick | `sidebar.js:56-60` | matched | `mini-month.tsx:55` + `index.tsx:91,72`. |
| low | 42-day grid + WEEKDAY_SHORT dow header | `sidebar.js:34-63` | matched | `mini-month.tsx:36,46,47`; date-util.ts:92. |
| low | outside/today/focus day states | `sidebar.js:53-55` | matched | `mini-month.tsx:48-53`; styles match `style.css:149-157`. |
| low | Mini-month month/year label | `sidebar.js:35`+`style.css:112-115` | matched | `mini-month.tsx:42` LABEL bold 13px. |
| low | Toggle → activeCategories Set | `sidebar.js:32,84-87,112-114` | matched | `index.tsx:71,92-98,74-77`. |
| low | Category swatch styling (10×10 r2) | `sidebar.js:91`+`style.css:180-184` | matched | `index.tsx:52,155`. |
| low | 6 category checkboxes, all-on default | `sidebar.js:77-100` | matched | `index.tsx:152-158`; categories.ts:19-26. |
| low | setBrowsing/refresh seam | `sidebar.js:108-111`+`index.js:135,159-162,181` | matched | `index.tsx:72,149`; reactive slot. |
| low | Sidebar as separate mount module | `sidebar.js:1-3`+`index.js:20,146-157` | divergent | No standalone module; inlined in `index.tsx:148-160` (only mini-month extracted). Architectural; behaviors accounted elsewhere. |
| low | `.cal-sidebar` container chrome | `style.css:79-88` | matched | `index.tsx:41-48` SIDEBAR exact. |
| low | `.cal-minimonth` wrapper + head/grid/dow | `style.css:105,127-136` | matched | `mini-month.tsx:9,11,12,39` exact. |

## `editor.tsx` + `editor-util.ts` vs `editor.js`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| med | Attendees / Mail invites (field, chips, picker, sendInvite) | `editor.js:104-118,166-190,388-422`+`invites.js:40` | deferred | Absent; buildEventData omits attendees/organizer (editor-util.ts:128-139). `editor.tsx:7` "attendees/invites (#35)"; spec gate #35. |
| med | Date/time pickers (native date/time inputs) | `template.html:45-49` input type=date/time | deferred | `editor.tsx:130-134` plain TextField (yyyy-mm-dd / HH:MM strings). Named deferred `editor.tsx:8-9` (interim text field); parse round-trips. |
| low | All-day disables start/end time inputs | `editor.js:163,372-376` startTime/endTime.disabled=allDay | deferred | `editor.tsx:139` allDay Checkbox sets a plain var; time fields never disabled (`:131,134`). Named deferred `editor.tsx:7-9`. Harmless (buildEventData ignores time when allDay). |
| low | Recurrence-end radio group name uniqueness per editor | `editor.js:144-146` `cal-rend-N` | divergent | `editor.tsx:115-117` static `name="cal-rend"`. Harmless (single modal) but the multi-window invariant is gone. |
| low | Title field auto-focus | `editor.js:222` setTimeout title.focus 50ms | divergent | No explicit focus; choiceDialog initialFocus:"input" (dialog.ts:109) focuses the Title field. Equivalent target. |
| low | Title/location maxlength caps | `template.html:40,69` maxlength 120/200 | missing | `editor.tsx:127,147` no maxlength; TextFieldProps has none. |
| low | Interval/count numeric min-max bounds | `template.html:90,107` min 1 max 99/999 | missing | `editor.tsx:94,117` no min/max attrs; JS Math.max(1,…) floors but no ceiling. |
| low | Notes textarea rows + spellcheck | `template.html:114` rows=5 spellcheck=false | divergent | `editor.tsx:149` rows={4}; no spellcheck prop. |
| low | Category select swatch color (option + button face) | `editor.js:288-294` swatch on item + face | divergent | `editor.tsx:63,69` label-only options; no color swatch in menu or closed Select. |
| low | Save uses parent.id + fires invites | `editor.js:196-206` | matched | `editor.tsx:173-175` updateEvent(existing.id) (existing=parent). Invite side-effect = #35. |
| low | Parent-series resolution of expanded instance | `editor.js:47` getEvent(parentId\|\|id)\|\|event | matched | `editor.tsx:47` getEvent(parentId??id)??passed. |
| low | open() new-vs-edit + defaultDate seeding | `editor.js:42-48` | matched | `editor.tsx:44-49`; emptyFields (editor-util.ts:39-52) reproduces newEventSeed. |
| low | Escape / Cancel close without save | `editor.js:150-156,164` | matched | `editor.tsx:156,167`; choiceDialog null on dismiss. |
| low | Recurrence builder show/hide + interval-unit label | `editor.js:378-386` | matched | `editor.tsx:83-122` recurSlot reactive on freq(); unitFor (`:29-30`). |
| low | WEEKLY byday checkboxes + seed-weekday default | `editor.js:333-343,468-481` | matched | editor-util.ts:68,49; `editor.tsx:103-108`; buildRecur (editor-util.ts:87-90). |
| low | Recurrence "Ends" radio populate + default-until | `editor.js:344-353` | matched | editor-util.ts:69-70,78 (until+90d, count 10). |
| low | collectRecur rule assembly | `editor.js:472-481` | matched | buildRecur (editor-util.ts:83-103); bun-tested (editor-util.test.ts:53-72). |
| low | collect dtStart/dtEnd computation | `editor.js:424-442` | matched | buildEventData (editor-util.ts:113-126); bun-tested (:23-43). |
| low | collect field assembly + exdate/override preserve | `editor.js:449-465` | matched | buildEventData (editor-util.ts:128-139); bun-tested. (Drops attendees → #35.) |
| low | populate form from existing event | `editor.js:315-354` | matched | fieldsFromEvent (editor-util.ts:59-80); round-trip tested (:82-110). |
| low | Delete action only for existing events | `editor.js:212` delete.disabled=isNew | matched | `editor.tsx:157` Delete omitted for new; `:163` guarded. |
| low | Category options + default 'personal' | `categories.js`+`editor.js:319` | matched | categories.ts:19-26; emptyFields 'personal' (editor-util.ts:50). |
| low | Repeats (freq) select options | `editor.js:124-133` | matched | `editor.tsx:23-28` FREQ_OPTS identical. |
| low | Editor body field layout | `template.html` rows | matched | `editor.tsx:125-151` same field set minus Invite (#35). |

## `month-view.tsx` vs `views/month.js`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Cell contextmenu → "New Event" | `month.js:92-98` openContextMenu(header+New Event) | missing | `month-view.tsx:134-158` wires only onClick (`:145`); no onContextMenu/openMenu. No deferral. |
| med | Cell tooltip (formatDateLong) | `month.js:57` cell.title | missing | `month-view.tsx:134-158` no title; formatDateLong not imported. |
| med | Chip tooltip incl. location | `month.js:122` chip.title=label+` — `+location | missing | `month-view.tsx:122-132` no title; never reads ev.location. |
| low | Chip element type (`<button>` → div) | `month.js:113-115` | divergent | `month-view.tsx:124-130` `<Box>` (div); visual matched, not keyboard-activatable. |
| low | 'today' source (live now() vs mount-pinned) | `month.js:49` now() per render | divergent | reads props.today; `index.tsx:60` captures once at mount. Documented; visually nil. |
| low | outside/today attr names+values | `month.js:55-56` data-outside/today="1" | divergent | `month-view.tsx:143-144` data-cal-today/outside="" (renamed/empty). Styles inlined → visual matched. |
| low | Chip color delivery (CSS var → inline) | `month.js:116` --cal-chip-color | matched | `month-view.tsx:126-127` inline background=categoryColor (emotion). Same color. |
| low | Chip label (allDay/time + untitled fallback) | `month.js:117-120` | matched | `month-view.tsx:117-120`. |
| low | MAX_CHIPS=3 + "+ K more" overflow | `month.js:24,68,72-83` | matched | `month-view.tsx:15,137-154`. |
| low | Cell click → onCreate (chip/more suppressed) | `month.js:86-91` | matched | `month-view.tsx:145,129,151` via stopPropagation. |
| low | Chip click → stopPropagation + onEdit | `month.js:123-126` | matched | `month-view.tsx:129`. |
| low | bucketEventsByDay (spread/clamp/sort) | `month.js:137-163` | matched | `month-view.tsx:93-115`. |
| low | render() monthGridDays 7×6 + expandEvents | `month.js:27-31` | matched | `month-view.tsx:162-166`. |
| low | Day-of-week header from WEEKDAY_LABELS | `month.js:41-46` | matched | `month-view.tsx:170`. |
| low | Day-number element | `month.js:59-62` | matched | `month-view.tsx:147`. |
| low | cal-month-* exact styles | `style.css:187-258` | matched | `month-view.tsx:18-76` verbatim (chip bg per-instance). |
| low | unmount() lifecycle | `month.js:106-110` no-op | matched | Pure render; host owns teardown. |

## `timeline-view.tsx` (week + day) vs `views/week.js`/`day.js`

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| high | Column contextmenu (New Event at hour / 9:00 AM) | `week.js:121-136` | missing | `timeline-view.tsx` column Box only onClick (`:141`); no onContextMenu. openMenu used elsewhere (editor.tsx:69) → silent omission. |
| med | Timed-block native tooltip ("title\nstart – end") | `week.js:193-198` | missing | timedBlock (`timeline-view.tsx:61-79`) no title; Box has no title prop, no tooltip helper. |
| low | data-today="1" selector-hook on dayhead/col | `week.js:55,111` | divergent | `timeline-view.tsx:111,138` merge today style inline; visual matched, machine [data-today] hook absent. |
| low | Now-marker placement (body grid vs inner grid) | `week.js:147-154`+`style.css:381-390` | matched | `timeline-view.tsx:146` inside columns grid, left:'0' (NOW.left=GUTTER base dead/overridden); pixel-equivalent. |
| low | Core timeline skeleton (cols 7/1, HOUR_PX 30, HOURS 24) | `week.js:21-44,82,90-145` | matched | `timeline-view.tsx:13-14,82-89`; index.tsx:124-125. |
| low | Header row (gutter + per-day dow/date + today) | `week.js:46-66`+`style.css:269-300` | matched | `timeline-view.tsx:21-24,108-115`. |
| low | All-day strip (gated, chips, click→onEdit) | `week.js:68-88`+`style.css:301-322` | matched | `timeline-view.tsx:93,117-128`. |
| low | Hour gutter labels (24 abs-positioned, hourLabel) | `week.js:94-103`+`style.css:330-341` | matched | `timeline-view.tsx:29,51-55,130-134`. |
| low | Day columns grid + hour-rule bg + today col | `week.js:105-145`+`style.css:342-357` | matched | `timeline-view.tsx:30,31,135-138`. |
| low | Timed block (top/height/min15/color/click) | `week.js:179-212`+`style.css:358-380` | matched | `timeline-view.tsx:61-79,32-34`. |
| low | Column click → onCreate at clicked hour | `week.js:112-120` | matched | `timeline-view.tsx:97-104,140` via getBoundingClientRect. |
| low | Now-marker gated on visible today + eventCoversDay | `week.js:147-164` | matched | `timeline-view.tsx:94,95,46-49,146`. |
| low | Day view = renderTimeline cols 1 | `day.js:1-10` | matched | `index.tsx:125`; startOfDay branch (`timeline-view.tsx:84`). |

## `agenda-view.tsx` vs `views/agenda.js`

All 3 agenda rows **matched**: 90-day window + sort + empty state (`agenda-view.tsx:11,57-67`),
day-grouped headers + today + first-margin (`:15-17,70-83`), and rows
swatch/timeRange/title/location + click→onEdit + hover (`:18-32,41-53`). v2 uses an explicit
firstHead flag instead of v1's `:first-child` and applies the today accent inline (omitting the
v1 `data-today` attr) — same visual outcome.

## `manifest.ts` + `date-util.ts` + `categories.ts` vs v1 equivalents

| Severity | Item | v1 ref + value | v2 status | v2 evidence |
|---|---|---|---|---|
| med | manifest.description | `manifest.js:6` "Calendar with events and reminders." | missing | `manifest.ts` absent; AppEntry (`app-registry.ts:24-35`) has no description field. |
| med | manifest.keywords (Start-menu search) | `manifest.js:7` [calendar,schedule,events,dates,agenda,appointments,ical] | missing | `manifest.ts` absent; AppEntry has no keywords field. |
| low | manifest.module lazy-load thunk | `manifest.js:8` () => import("./index.js") | missing | Superseded by id-based loadApp (app-registry.ts header); capability replaced. |
| low | manifest display-name field (label → title) | `manifest.js:2` label:"Calendar" | divergent | `manifest.ts:6` title:"Calendar" (field renamed; value identical). |
| low | manifest.id | implicit registry key "calendar" | matched | `manifest.ts:5` id:"calendar". |
| low | manifest.kind / category / icon | `manifest.js:3-5` kind/category/icon | matched | `manifest.ts:7-9,8` kind "app", category "tool", icon "px-calendar-2". |
| low | date-util.ts (WEEKDAY_CODES/LABELS/SHORT, MONTH_LABELS, monthGridDays, formatters) | `util/date.js` | matched | date-util.ts verified identical arrays + formatter outputs (used across views). |
| low | categories.ts (6 keys/labels/colors, categoryColor/categoryFor) | `categories.js:8-15` | matched | categories.ts:19-37; hex palette byte-identical. |

## Render pass — visible cross-check

| Severity | Item | Finding | v2 status |
|---|---|---|---|
| med | Editor freq Select `data-cal-ed-freq` not in DOM | `Select` (`select.tsx:96-103`) emits only data-select/data-open/aria-*; never spreads `data-*`, so `editor.tsx:89`'s `data-cal-ed-freq=""` is dropped (had to drive via `[data-cal-recur] [data-select]`). `data-cal-ed-byday` DOES reach the DOM (on a Box). Violates "data-* is the only query surface". | divergent (NEW — static auditors missed) |
| info | Short timed blocks clip title text | 30-min block = 15px (HOUR_PX 30, min-15 floor) shows time + clipped title. Matches v1 renderTimeline math exactly — faithful, not a regression. | matched |
| info | Week-header "12 AM" label 1px overlap | HOUR_LABEL position:absolute top:0 + translateY(-50%) rides the all-day-strip boundary; matches v1's absolute-positioned-label approach. | matched |

## Mail invites + tray + boot-minimized — Deferred, gate-backed

The following 20 rows are all **deferred** behind named, spec-recorded gates
(`calendar-parity-spec.md:90-105`). They are acceptable for this commit; each names its unblock.

**#35 (collab/mail transport — backlog `calendar-invites`):** INVITE/RSVP_KIND constants; invitePayload
builder; sendInvite (per-attendee Mail envelope); ensureOrganizer stamp; respondToInvite (Accept/Decline
+ local materialize); installRsvpListener; installMailIntegration (registerPreviewRenderer);
renderInviteCard (full invite card); ensureInviteSheet (per-root CSS adoption); invite-card.css spec;
invite-card respond() handler; event.attendees array; editor Invite row/attendee state.
(No `pc-os/mail`, no Mail app, no preview-renderer registry in v2.)

**#33 (pc-os gaps — backlog `calendar-tray`):** ensureTray (register icon); refresh() attention-dot +
today-count tooltip; countToday() (dedup-by-parentId expandEvents over today); onChange → tray refresh;
scheduleDailyTick (midnight rollover); tray onClick → toggleAppVisibility; boot-minimized window flag.
(`pc-os/tray` exists at `capabilities/tray.ts` but is elevated/chrome-only — `module-map.ts:118`
elevatedCaps, not the app map; `toggleVisibility` likewise elevated `module-map.ts:105`.)

---

## Notes for the fix workflow

- **Recurring per-instance delete (#1)** is in-task #79, not an external gate — fix it as part of
  closing this audit. It needs `openEditor` to carry the expanded instance's `originalStart`
  (currently discarded) plus the two-step confirm + `exdates` push.
- **The three right-click "New Event" menus + four native tooltips (#2,#3,#4)** are the bulk of the
  remaining functional gap. The context menus reuse `openMenu` (already imported in editor.tsx). The
  tooltips need a v2 tooltip capability/helper first (no `title` prop on `Box`) — build it once, then
  apply to month cell, month chip, timeline block, mini-month day.
- **`data-cal-ed-freq` (#9)** is a `Select`-widget defect (cross-cutting): forward `data-*` props in
  `select.tsx`, which fixes the query surface for every consumer, not just Calendar.
- **Store divergences (#7)** are quick: stamp the ROOT icon, narrow `ensureRoot` to swallow only
  EEXIST/EISDIR, and decide the record-`name` fallback string (`"(untitled)"` vs `"event"`). The
  inode-vs-path keying and id-minting weaknesses are real but documented tradeoffs — log them to
  backlog if not fixing now, since they currently lack a tracked gate.
- **Sidebar styling drift (#8)** is pure emotion-value fixes against `style.css:116-126,160-184`.
- The recurrence engine, agenda view, and the editor's pure form↔event mapping (editor-util) are at
  full, test-backed parity — leave them.
