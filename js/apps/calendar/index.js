// Calendar — month/week/day/agenda views, VFS-backed event store,
// fixed category palette, sidebar with mini-month and category filter.
// Recurring events, Mail-integrated invites, and the tray badge land in
// later phases (see docs/superpowers/specs/* or the elephant-lobster
// plan).
//
// Built on pc-ui (Solid + the universal widget library). The shell —
// toolbar, sidebar shell, view host — is declarative `h()`; the view
// bodies (month grid, week/day timeline, agenda list) and the sidebar's
// mini-month + category checkboxes stay imperative because they're
// complex per-render DOM rebuilds where the reactive overhead wouldn't
// pay for itself.

import { createMutable, createEffect, onMount, onCleanup } from "solid-js";
import { defineApp, importCss, h, VStack, HStack } from "pc-ui";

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

// Adopted into this window's shadow root by defineApp (manifest `styles`).
// Same cached sheet the editor sub-window uses (importCss is per-URL
// cached). Tokens/cursor vars still inherit through the shadow boundary.
const styleSheet = importCss(import.meta.url, "./style.css");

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
  /** @type {HTMLElement | null} */
  let sidebarEl = null;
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

  function renderCurrentView() {
    if (!viewHostEl) return;
    const view = VIEWS[s.view] || monthView;
    if (typeof view.unmount === "function") view.unmount();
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
  // ref callbacks have populated sidebarEl.
  onMount(async () => {
    ensureTray({ onClick: () => toggleAppVisibility("calendar") });
    watchVfs();
    installMailIntegration();
    if (sidebarEl) {
      sidebar = mountSidebar(sidebarEl, {
        onPick: (d) => {
          s.focusDate = d;
        },
        onFilterChange: (set) => {
          s.activeCategories = set;
        },
        getFocus: () => s.focusDate,
      });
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
    { className: "cal-body" },
    // Toolbar: view tabs on the left, nav (prev/today/next) + title in
    // the middle, + new event on the right.
    h(
      "cb-toolbar",
      { class: "cal-toolbar" },
      h(
        "cb-tabs",
        {
          class: "cal-view-tabs",
          ref: (el) => {
            el.addEventListener("tab-change", (e) => switchView(e.detail.value));
          },
        },
        // pc-ui's renderer maps the special prop name `value` to an IDL
        // property assignment (right for native <input>/<select>), but
        // cb-tab has no `value` setter and cb-tabs reads the value via
        // `tab.getAttribute("value")`. Set it explicitly via ref so the
        // attribute lands and cb-tabs's click handler can echo it back
        // through `tab-change` detail.
        h(
          "cb-tab",
          {
            ref: (el) => el.setAttribute("value", "month"),
            active: true,
            title: "Month",
            "aria-label": "Month",
          },
          h("span", { class: "px-icon px-grid-2x2" }),
        ),
        h(
          "cb-tab",
          {
            ref: (el) => el.setAttribute("value", "week"),
            title: "Week",
            "aria-label": "Week",
          },
          h("span", { class: "px-icon px-calendar-weeks" }),
        ),
        h(
          "cb-tab",
          {
            ref: (el) => el.setAttribute("value", "day"),
            title: "Day",
            "aria-label": "Day",
          },
          h("span", { class: "px-icon px-calendar" }),
        ),
        h(
          "cb-tab",
          {
            ref: (el) => el.setAttribute("value", "agenda"),
            title: "Agenda",
            "aria-label": "Agenda",
          },
          h("span", { class: "px-icon px-bulletlist" }),
        ),
      ),
      h(
        "button",
        {
          class: "cal-btn cal-nav-prev",
          title: "Previous",
          "aria-label": "Previous",
          onClick: () => navigate(-1),
        },
        h("span", { class: "px-icon px-chevron-left" }),
      ),
      h(
        "button",
        {
          class: "cal-btn cal-nav-today",
          title: "Jump to today",
          "aria-label": "Jump to today",
          onClick: jumpToday,
        },
        h("span", { class: "px-icon px-calendar-2" }),
      ),
      h(
        "button",
        {
          class: "cal-btn cal-nav-next",
          title: "Next",
          "aria-label": "Next",
          onClick: () => navigate(+1),
        },
        h("span", { class: "px-icon px-chevron-right" }),
      ),
      h("span", { class: "cal-title-label" }, () => headerFor(s.view, s.focusDate)),
      h("span", { class: "cal-spacer" }),
      h(
        "button",
        {
          class: "cal-btn cal-new-btn",
          title: "New event",
          "aria-label": "New event",
          onClick: () =>
            openEditor({ defaultDate: s.focusDate }).catch((e) =>
              console.error("[calendar] open editor:", e),
            ),
        },
        h("span", { class: "px-icon px-plus" }),
      ),
    ),
    // Split: sidebar (imperative mini-month + categories) + view host.
    HStack(
      { className: "cal-split", flex: "1 1 auto" },
      h(
        "aside",
        {
          class: "cal-sidebar",
          ref: (el) => {
            sidebarEl = el;
          },
        },
        // The sidebar shell the imperative `mount` helper expects: it
        // queries `.cal-minimonth`, `.cal-mm-*`, and `.cal-cat-list` to
        // hang its own DOM off.
        h(
          "div",
          { class: "cal-minimonth" },
          h(
            "div",
            { class: "cal-mm-head" },
            h(
              "button",
              { class: "cal-mm-prev", title: "Previous month" },
              h("span", { class: "px-icon px-chevron-left" }),
            ),
            h("span", { class: "cal-mm-label" }),
            h(
              "button",
              { class: "cal-mm-next", title: "Next month" },
              h("span", { class: "px-icon px-chevron-right" }),
            ),
          ),
          h("div", { class: "cal-mm-grid" }),
        ),
        h(
          "div",
          { class: "cal-sidebar-section" },
          h("div", { class: "cal-sidebar-heading" }, "Categories"),
          h("ul", { class: "cal-cat-list" }),
        ),
      ),
      h(
        "main",
        { class: "cal-main" },
        h("div", {
          class: "cal-view-host",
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
  styles: [styleSheet],
  component: Calendar,
});
