# Calendar — SPEC-FROM-V1 contract (Phase 1, task #79)

Source of truth: `legacy/apps/calendar/` (1636 LoC top-level + `views/` 472 + `util/date.js` 158).
Drives the v2 port at `js/apps/calendar/`. Every v1 command / view / default / edge-case
below is partitioned WILL-IMPLEMENT (with the slice that lands it) or DEFERRED (with a named
gate). The adversarial pass grades against this contract; no surface commits with an
unaddressed WILL-IMPLEMENT row.

## v1 architecture (read of index.js + store.js + views/month.js + categories.js + util/date.js)

- **Window** (`index.js show()`): singleton, title/label "Calendar", `minimized: true` (boots
  minimized to the taskbar — restored via the tray toggle), `minWidth 640 / minHeight 420`,
  desktop default resized to **820×540** in `wireUp` (mobile keeps the min), isolated shadow body.
- **Four views** keyed in `VIEWS`: `month` (default), `week`, `day`, `agenda`; switched by a
  `cb-tabs.cal-view-tabs` (`tab-change` → `switchView`). Each view module exports
  `render(host, { focusDate, events, onCreate, onEdit })` + `unmount()`.
- **Toolbar**: Today (`startOfMonth(now())`), Prev/Next (`navigate(dir)` — month→`addMonths`,
  week→`addWeeks`, day→`addDays`, agenda→`addMonths`), New (`openEditor({ defaultDate: focusDate })`),
  a title label (`headerFor`: month→`formatMonthYear`, week→`formatDateLong(start) – (end)`,
  day→`formatDateLong`, agenda→"Agenda").
- **Sidebar** (`sidebar.js`, 116): mini-month date picker (`onPick` → set focusDate) + fixed
  category filter (`onFilterChange` → `activeCategories` Set; `null` = all), `setBrowsing`,
  `refresh`, `getActiveCategories`.
- **Store** (`store.js`, 172): one JSON record per event under `/Home/Library/Calendar` (`type:"event"`,
  `body: JSON.stringify(event)`). `loadAll`/`getAllSync`/`getEvent`/`createEvent`/`updateEvent`/
  `deleteEvent`/`onChange`/`watchVfs`. id = `crypto.randomUUID` (uuid is the cross-process key for
  exdates/overrides/invites); inode is the operational handle. Emits `TOPIC_EVENTS_CHANGED` on the bus.
- **Categories** (`categories.js`, 25): fixed 6 — work `#3a7dff`, personal `#2ca85f`, birthday
  `#e26ab5`, holiday `#c93a3a`, travel `#9a5cd1`, other `#6a7a85`. Keys persisted (don't rename).
- **Recurrence** (`recurrence.js`, 196): `expandEvents` — DONE (ported `6e77f777`).
- **Date utils** (`util/date.js`, 158): DONE (ported `f3c2ec3e`).
- **Month view** (`views/month.js`, 163): 7×6 grid, DOW header row (`WEEKDAY_LABELS`), per-cell
  day number + up to `MAX_CHIPS = 3` event chips + "+ K more", `data-outside` (other-month) /
  `data-today` cells. Chip = category-colored button (`--cal-chip-color`), label = allDay→title
  else `formatTime + title`. Cell click (not on a chip) → `onCreate(day)`; chip click → `onEdit(ev)`;
  right-click → context menu (date header + "New Event"). `bucketEventsByDay` spreads multi-day
  events across every covered day (Phase-1 simplification; v1 itself defers real multi-day bars).
- **Editor** (`editor.js`, 495): create/edit/delete dialog (customDialog) — title, all-day toggle,
  date+time (start/end), category, location, notes, recurrence-rule builder; Save → `createEvent`/
  `updateEvent`; Delete → `deleteEvent`.
- **Week view** (`views/week.js`, 219): 7 day-columns × hour-rows, timed event blocks positioned by
  start/duration. **Day view** (`views/day.js`, 10): week view over a single day. **Agenda**
  (`views/agenda.js`, 80): chronological upcoming list.
- **Invites** (`invites.js` 148 + `invite-card.js` 186): Mail-integrated RSVP — registers a Mail
  preview renderer + an RSVP listener; mints/parses invite envelopes over `mail/api` + `mail/net`.
- **Tray** (`tray.js`, 70): a taskbar tray badge; click toggles window visibility
  (`toggleAppVisibility("calendar")`).

## Capability findings (what v2 needs)

- **pc-os/vfs is sufficient for the store EXCEPT a record-body reader.** It re-exports
  list/stat/readBlob/readBytes/write/mkdir/remove/moveToTrash/subscribe/rename/move/etc., but NOT
  `read(path)` (the full-record-with-`body` reader `documents.ts` uses via legacy `read`). ADD
  `read` to the `pc-os/vfs` re-export (host-side, returns the plain record — `body` is an inert
  string, SES-safe; the sibling of the readBytes seam). This is the one small enabler Slice B needs.
  → Go **path-keyed**, not inode-keyed (v1's readById/writeById/removeById are not exposed and the
  `watchVfs` reload-on-change makes path-keying observably equivalent — the event's own uuid stays
  the cross-process key).
- **Time + ids:** use `pc-os/time.now()` (the pinned-2003 clock) for `createdAt`, NOT `Date.now()`
  (keeps the retro illusion, matches clock/calc). Mint ids as `"evt-" + now().toString(36) + "-" +
  counter` (a module counter guarantees in-session uniqueness; `crypto.randomUUID` is not a
  guaranteed compartment global).
- **Bus → local listeners:** `TOPIC_EVENTS_CHANGED` is calendar-internal (views subscribe to the
  store). Replace the global bus with a module-local `Set<listener>` (`onChange`) — no pc-os/bus
  dependency.

## WILL-IMPLEMENT — slices (each gated + live-verified + committed)

- **Slice A — pure foundation: DONE.** `recurrence.ts` (`6e77f777`) + `date-util.ts` (`f3c2ec3e`),
  25 bun tests.
- **Slice B — event store + `read` enabler.** `pc-os/vfs.read`; `store.ts` (path-keyed CRUD over
  `/Home/Library/Calendar`, local `onChange` listeners, `watchVfs` via `subscribe`, `now()`+counter
  ids). VERIFY: launch the Slice-C shell (the store's first real consumer) — a probe-only commit is a
  thin slice, so B lands WITH C. escape-e2e: confirm `read` returns inert data (add a probe vector).
- **Slice C — shell + month view (the coherent build).** `index.tsx` (Window 820×540 + `cb-tabs`
  view switcher + Today/Prev/Next/New toolbar + reactive title) + the month-view widget (7×6 grid,
  DOW header, day-number cells with `data-today`/`data-outside`, category-colored event chips +
  "+ K more", cell-click→create stub, chip-click→edit stub) reading `expandEvents(store events,
  visible-range)` + `categories.ts` (the fixed palette) + `manifest.ts` + `app-registry.ts` entry +
  the sidebar (mini-month picker + category-filter). Match v1's `style.css` geometry in emotion.
  VERIFY: launch Calendar, seed events via the store, assert chips land in the right cells +
  prev/next/today move the month + the category filter hides/shows. (SPEC-FROM-V1 of `sidebar.js` +
  `style.css` before building the sidebar.)
- **Slice D — editor.** `editor.tsx` (customDialog or a child Window): title/all-day/date+time/
  category/location/notes + recurrence builder; Save→create/update, Delete→delete. SPEC-FROM-V1 of
  `editor.js` first. VERIFY: create→appears on the grid; edit→moves; delete→gone; a weekly rule
  expands across cells.
- **Slice E — week / day / agenda views.** SPEC-FROM-V1 of `views/week.js` + `agenda.js` (day =
  week-over-one-day). VERIFY each renders + nav + create/edit.

## DEFERRED (named gate — silent omission forbidden)

- **Mail-integrated invites** (`invites.js` + `invite-card.js`): blocked on the network/Mail
  subsystem — there is no `pc-os/mail` / `mail/api` / `mail/net` in v2, and P2P needs real relays
  (sandbox-blocked). GATE: task #35 (collab/mail transport). Backlog: calendar-invites.
- **Tray badge + toggle** (`tray.js`, `toggleAppVisibility`): needs a `pc-os/tray` capability (not
  in the v2 surface). GATE: task #33 (pc-os gaps). Until then the window is launched/closed normally
  (no boot-minimized-to-tray — see next row). Backlog: calendar-tray.
- **Boot-minimized window** (`minimized: true`): v1 boots Calendar minimized and relies on the tray
  toggle to show it. With no tray yet (above), booting minimized would launch Calendar into nothing
  (the same quirk noted for Clock). DEFER the `minimized` flag until the tray lands; launch visible
  meanwhile. Backlog: calendar-tray.
- **Mobile layout** (`isMobile()` branch): no `pc-os/mobile` capability; v2 mobile overrides are an
  unresolved cross-cutting decision (emotion media-query vs a mobile signal). GATE: cross-cutting
  mobile decision. Backlog: v2-mobile-strategy.
- **Real multi-day event bars**: v1 ITSELF defers these ("Phase 3" — per-day chips for now). v2
  matches v1's per-day-chip simplification; spanning bars stay deferred in lockstep. Backlog:
  calendar-multiday-bars.

## v2-only behavior contemplated

- None planned. The reactive shell (Solid signals for focusDate/view/events) is an implementation
  detail, not a user-visible v2-only feature; it must render byte-identically to v1's imperative
  re-render. Anything that creeps in goes to `docs/superpowers/v2-accidental-improvements.md` and is
  removed for parity.
