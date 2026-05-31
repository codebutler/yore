// Calendar — month/week/day/agenda views, VFS-backed event store,
// fixed category palette, sidebar with mini-month and category filter.
// Recurring events, Mail-integrated invites, and the tray badge land in
// later phases (see docs/superpowers/specs/* or the elephant-lobster
// plan).
//
// Built on pc-ui (Solid + the universal widget library). The shell —
// toolbar, sidebar shell, view host — is declarative via the pc-ui widget catalog; the view
// bodies (month grid, week/day timeline, agenda list) and the sidebar's
// mini-month + category checkboxes stay imperative because they're
// complex per-render DOM rebuilds where the reactive overhead wouldn't
// pay for itself.

import { createMutable, createEffect, onMount, onCleanup } from "solid-js";
import {
  defineApp,
  styled,
  VStack,
  HStack,
  Box,
  Text,
  Icon,
  Tabs,
  Toolbar,
} from "pc-ui";

import { now } from "../../time.js";
import { toggleAppVisibility } from "../../app-registry.js";

import { loadAll, getAllSync, onChange, watchVfs } from "./store.js";
import { mount as mountSidebar } from "./sidebar.js";
import { open as openEditor } from "./editor.js";
import { installRsvpListener, INVITE_KIND } from "./invites.js";
import { renderInviteCard } from "./invite-card.js";
import { ensureTray } from "./tray.js";
import * as monthView from "./views/month.js";
import * as weekView from "./views/week.js";
import * as dayView from "./views/day.js";
import * as agendaView from "./views/agenda.js";
import {
  startOfMonth,
  addMonths,
  addWeeks,
  addDays,
  formatMonthYear,
  formatDateLong,
  startOfWeek,
} from "./util/date.js";

// Compact toolbar action button. Project default button look (border,
// background, hover) plus calendar-specific compact sizing. Built on
// Box (with role=button + onClick) rather than Button widget because
// Button's recipe-supplied padding/font isn't what we want at this
// density — the toolbar row needs 22px-tall buttons.
const CalBtn = styled(Box, {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  height: "22px",
  padding: "0 8px",
  fontSize: "14px",
  lineHeight: 1,
  borderRadius: "2px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.9)",
  cursor: "var(--cursor-pointer)",
  userSelect: "none",
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.2)" },
});

const VIEWS = {
  month: monthView,
  week: weekView,
  day: dayView,
  agenda: agendaView,
};

// Mail-renderer registration. Module-level so registration survives
// across Calendar launches — Calendar registering its invite-card
// renderer with Mail should be a once-per-page-load setup, not torn
// down when the Calendar window closes.
let mailIntegrationInstalled = false;
async function installMailIntegration() {
  if (mailIntegrationInstalled) return;
  mailIntegrationInstalled = true;
  try {
    const { registerPreviewRenderer } = await import("../../mail/preview-renderers.js");
    registerPreviewRenderer(INVITE_KIND, renderInviteCard);
  } catch (e) {
    console.warn("[calendar] could not register Mail preview renderer:", e);
  }
  try {
    installRsvpListener();
  } catch (e) {
    console.warn("[calendar] RSVP listener install failed:", e);
  }
}

function headerFor(view, d) {
  if (view === "month") return formatMonthYear(d);
  if (view === "week") {
    const start = startOfWeek(d);
    const end = addDays(start, 6);
    return formatDateLong(start) + " – " + formatDateLong(end);
  }
  if (view === "day") return formatDateLong(d);
  if (view === "agenda") return "Agenda";
  return formatMonthYear(d);
}

function Calendar() {
  // Reactive shell state. View bodies + sidebar stay imperative (they
  // re-render via render(host, opts) / refresh()) so we don't track
  // events here — the store owns that.
  const s = createMutable({
    view: "month",
    focusDate: startOfMonth(now()),
    /** @type {Set<string> | null} — null = "all" categories */
    activeCategories: null,
  });

  /** @type {HTMLElement | null} */
  let viewHostEl = null;
  // Direct refs to the mini-month + category-list slots so sidebar.js
  // doesn't have to walk back through classNames to find them.
  /** @type {HTMLElement | null} */
  let mmLabelEl = null;
  /** @type {HTMLElement | null} */
  let mmGridEl = null;
  /** @type {HTMLElement | null} */
  let mmPrevEl = null;
  /** @type {HTMLElement | null} */
  let mmNextEl = null;
  /** @type {HTMLElement | null} */
  let catListEl = null;
  /** @type {ReturnType<typeof mountSidebar> | null} */
  let sidebar = null;
  /** @type {(() => void) | null} */
  let storeUnsub = null;
  // Skip the first effect run — onMount handles the initial render
  // after loadAll resolves so the screen doesn't paint with stale
  // (pre-load) events first.
  let bootEffectFired = false;

  function filteredEvents() {
    const all = getAllSync();
    if (!s.activeCategories) return all;
    return all.filter((e) => s.activeCategories.has(e.category || "other"));
  }

  // Track the previously-rendered view module so we tear it down before
  // switching (view modules document `unmount()` as the index's
  // responsibility on switch — see views/month.js header). Today the
  // views' unmount is mostly empty, but week/day timeline cursors will
  // hold timers eventually and we shouldn't leak them on view switch.
  let prevView = /** @type {any} */ (null);
  function renderCurrentView() {
    if (!viewHostEl) return;
    const view = VIEWS[s.view] || monthView;
    if (prevView && prevView !== view && typeof prevView.unmount === "function") {
      prevView.unmount();
    }
    prevView = view;
    view.render(viewHostEl, {
      focusDate: s.focusDate,
      events: filteredEvents(),
      onCreate: (d) =>
        openEditor({ defaultDate: d }).catch((e) => console.error("[calendar] open editor:", e)),
      onEdit: (e) =>
        openEditor({ event: e }).catch((err) => console.error("[calendar] open editor:", err)),
    });
  }

  function switchView(name) {
    if (!VIEWS[name]) return;
    s.view = name;
  }

  function navigate(dir) {
    if (s.view === "month") s.focusDate = addMonths(s.focusDate, dir);
    else if (s.view === "week") s.focusDate = addWeeks(s.focusDate, dir);
    else if (s.view === "day") s.focusDate = addDays(s.focusDate, dir);
    else s.focusDate = addMonths(s.focusDate, dir);
  }

  function jumpToday() {
    s.focusDate = startOfMonth(now());
  }

  // Re-render the active view whenever its inputs change. The sidebar
  // takes care of its own mini-month re-render on focus changes via
  // setBrowsing.
  createEffect(() => {
    // Touch reactive deps so the effect re-runs.
    void s.view;
    void s.focusDate;
    void s.activeCategories;
    if (!bootEffectFired) {
      bootEffectFired = true;
      return;
    }
    if (sidebar) sidebar.setBrowsing(s.focusDate);
    renderCurrentView();
  });

  // Boot: load events, register the tray icon, watch the VFS, hook up
  // the Mail preview renderer. ensureTray is idempotent so re-runs are
  // cheap (Mail/Tasks follow the same on-show install pattern). The
  // sidebar's imperative mount also runs here — by onMount time the
  // ref callbacks have populated the mm + cat refs.
  onMount(async () => {
    ensureTray({ onClick: () => toggleAppVisibility("calendar") });
    watchVfs();
    installMailIntegration();
    if (mmLabelEl && mmGridEl && mmPrevEl && mmNextEl && catListEl) {
      sidebar = mountSidebar(
        { mmLabel: mmLabelEl, mmGrid: mmGridEl, mmPrev: mmPrevEl, mmNext: mmNextEl, catList: catListEl },
        {
          onPick: (d) => {
            s.focusDate = d;
          },
          onFilterChange: (set) => {
            s.activeCategories = set;
          },
          getFocus: () => s.focusDate,
        },
      );
      s.activeCategories = sidebar.getActiveCategories();
    }
    try {
      await loadAll();
    } catch (e) {
      console.error("[calendar] load:", e);
    }
    renderCurrentView();
    sidebar?.refresh();
  });

  // Store subscription: refresh both the active view and the sidebar's
  // mini-month / category counts whenever events change underneath us
  // (peer mail-invite arrival, manual VFS edit, etc.).
  storeUnsub = onChange(() => {
    renderCurrentView();
    sidebar?.refresh();
  });

  onCleanup(() => {
    try {
      storeUnsub?.();
    } catch {}
    storeUnsub = null;
    const view = VIEWS[s.view];
    if (view && typeof view.unmount === "function") view.unmount();
  });

  return VStack(
    {
      style: {
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-window)",
        color: "rgb(var(--c-fg))",
        fontFamily: "'VT323', monospace",
      },
    },
    // Toolbar: view tabs on the left, nav (prev/today/next) + title in
    // the middle, + new event on the right. Toolbar widget owns its
    // own flex/padding styling; we leave the legacy `font-size: 13px`
    // override off so the chrome stays consistent with other apps'
    // toolbars.
    Toolbar(
      null,
      Tabs({
        variant: "segmented",
        value: () => s.view,
        onChange: switchView,
        items: [
          { value: "month", label: Icon({ name: "grid-2x2-2" }), title: "Month", ariaLabel: "Month" },
          { value: "week", label: Icon({ name: "calendar-weeks" }), title: "Week", ariaLabel: "Week" },
          { value: "day", label: Icon({ name: "calendar" }), title: "Day", ariaLabel: "Day" },
          { value: "agenda", label: Icon({ name: "bulletlist" }), title: "Agenda", ariaLabel: "Agenda" },
        ],
      }),
      CalBtn(
        { title: "Previous", "aria-label": "Previous", onClick: () => navigate(-1) },
        Icon({ name: "chevron-left" }),
      ),
      CalBtn(
        { title: "Jump to today", "aria-label": "Jump to today", onClick: jumpToday },
        Icon({ name: "calendar-2" }),
      ),
      CalBtn(
        { title: "Next", "aria-label": "Next", onClick: () => navigate(+1) },
        Icon({ name: "chevron-right" }),
      ),
      Text(
        {
          minWidth: "12ch",
          textAlign: "center",
          fontSize: "16px",
          fontWeight: "bold",
          padding: "0 8px",
        },
        () => headerFor(s.view, s.focusDate),
      ),
      Box({ style: { flex: "1 1 auto" } }),
      CalBtn(
        {
          title: "New event",
          "aria-label": "New event",
          onClick: () =>
            openEditor({ defaultDate: s.focusDate }).catch((e) =>
              console.error("[calendar] open editor:", e),
            ),
        },
        Icon({ name: "plus" }),
      ),
    ),
    // Split: sidebar (imperative mini-month + categories) + view host.
    HStack(
      {
        style: {
          flex: "1 1 auto",
          display: "flex",
          minHeight: 0,
          minWidth: 0,
        },
      },
      Box(
        {
          style: {
            flex: "0 0 200px",
            borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
            padding: "8px",
            overflowY: "auto",
            background: "rgb(var(--c-accent) / 0.03)",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          },
        },
        // Mini-month picker. The sidebar.js imperative helper hangs its
        // generated DOM off the refs captured below.
        Box(
          { style: { fontSize: "12px" } },
          Box(
            {
              style: {
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: "4px",
              },
            },
            Box(
              {
                style: {
                  background: "transparent",
                  border: "1px solid rgb(var(--c-accent) / 0.4)",
                  color: "inherit",
                  font: "inherit",
                  fontSize: "12px",
                  padding: "0 4px",
                  cursor: "var(--cursor-pointer)",
                  lineHeight: "1.2",
                  "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
                },
                title: "Previous month",
                ref: (el) => {
                  mmPrevEl = el;
                },
              },
              Icon({ name: "chevron-left" }),
            ),
            Box({
              style: { fontWeight: "bold", fontSize: "13px" },
              ref: (el) => {
                mmLabelEl = el;
              },
            }),
            Box(
              {
                style: {
                  background: "transparent",
                  border: "1px solid rgb(var(--c-accent) / 0.4)",
                  color: "inherit",
                  font: "inherit",
                  fontSize: "12px",
                  padding: "0 4px",
                  cursor: "var(--cursor-pointer)",
                  lineHeight: "1.2",
                  "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
                },
                title: "Next month",
                ref: (el) => {
                  mmNextEl = el;
                },
              },
              Icon({ name: "chevron-right" }),
            ),
          ),
          Box({
            style: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px" },
            ref: (el) => {
              mmGridEl = el;
            },
          }),
        ),
        Box(
          { style: { fontSize: "13px" } },
          Box(
            {
              style: {
                fontSize: "12px",
                textTransform: "uppercase",
                color: "rgb(var(--c-fg) / 0.6)",
                marginBottom: "4px",
                letterSpacing: "0.05em",
              },
            },
            "Categories",
          ),
          // Wrapper for category checkboxes. The imperative sidebar
          // helper appends `<div><label>…</label></div>` rows here.
          Box({
            style: { listStyle: "none", padding: 0, margin: 0 },
            ref: (el) => {
              catListEl = el;
            },
          }),
        ),
      ),
      Box(
        {
          style: {
            flex: "1 1 auto",
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
            overflow: "hidden",
          },
        },
        Box({
          style: {
            flex: "1 1 auto",
            display: "flex",
            minHeight: 0,
            overflow: "auto",
          },
          ref: (el) => {
            viewHostEl = el;
          },
        }),
      ),
    ),
  );
}

export const { create } = defineApp({
  id: "calendar",
  title: "Calendar",
  size: [820, 540],
  minWidth: 640,
  minHeight: 420,
  noResize: false,
  noMaximize: false,
  component: Calendar,
});
