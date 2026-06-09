// Calendar — month/week/day/agenda views, VFS-backed event store,
// fixed category palette, sidebar with mini-month and category filter.
// Recurring events, Mail-integrated invites, and the tray badge land in
// later phases.

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated. Shared with the editor
// window (same cached sheet). Tokens/cursor vars still inherit through the
// shadow boundary.
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { now } from "../../time.js";

import { loadAll, getAllSync, onChange, watchVfs } from "./store.js";
import { mount as mountSidebar } from "./sidebar.js";
import { open as openEditor } from "./editor.js";
import { installRsvpListener, INVITE_KIND } from "./invites.js";
import { renderInviteCard } from "./invite-card.js";
import { ensureTray } from "./tray.js";
import { toggleAppVisibility } from "../../app-registry.js";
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

const VIEWS = {
  month: monthView,
  week: weekView,
  day: dayView,
  agenda: agendaView,
};

// Mail-renderer registration. The renderer reference is module-level
// so it survives across Calendar launches — Calendar registering its
// invite-card renderer with Mail should be a once-per-page-load setup,
// not torn down when the Calendar window closes.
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

export function create() {
  let mainWin = null;
  const els = {};

  let currentViewName = "month";
  let currentView = null;
  let focusDate = startOfMonth(now());
  let sidebar = null;
  let activeCategories = null; // null = "all"
  let storeUnsub = null;

  function isVisible() {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains("minimized") && !mainWin.dataset.closed;
  }

  async function show() {
    await mountWindow({
      app: "calendar",
      singleton: true,
      title: "Calendar",
      label: "Calendar",
      minimized: true,
      minWidth: 640,
      minHeight: 420,
      isolated: true,
      // Tray-resident: × hides so reminders keep firing in the background
      // (issue #90).
      onClose: hide,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/calendar/template.html", "tpl-calendar"),
      setup: wireUp,
    });
    ensureTray({ onClick: () => toggleAppVisibility("calendar") });
    showWindowGroup(mainWin);
    await loadAll();
    renderCurrentView();
  }

  function hide() {
    if (mainWin) hideWindowGroup(mainWin);
  }

  function onQuit() {
    try {
      storeUnsub?.();
    } catch {}
    storeUnsub = null;
  }

  function wireUp(w, root) {
    mainWin = w;
    if (!isMobile()) {
      mainWin.style.width = "820px";
      mainWin.style.height = "540px";
    }

    // Body content lives in the window's content root (shadow root when
    // isolated); query it, not the window element.
    els.tabs = root.querySelector("cb-tabs.cal-view-tabs");
    els.titleLabel = root.querySelector(".cal-title-label");
    els.todayBtn = root.querySelector(".cal-nav-today");
    els.prevBtn = root.querySelector(".cal-nav-prev");
    els.nextBtn = root.querySelector(".cal-nav-next");
    els.newBtn = root.querySelector(".cal-new-btn");
    els.viewHost = root.querySelector(".cal-view-host");

    els.tabs?.addEventListener("tab-change", (/** @type {any} */ e) => switchView(e.detail.value));
    els.todayBtn.addEventListener("click", () => {
      focusDate = startOfMonth(now());
      sidebar?.setBrowsing(focusDate);
      renderCurrentView();
    });
    els.prevBtn?.addEventListener("click", () => navigate(-1));
    els.nextBtn?.addEventListener("click", () => navigate(+1));
    els.newBtn.addEventListener("click", () => {
      openEditor({ defaultDate: focusDate }).catch((e) =>
        console.error("[calendar] open editor:", e),
      );
    });

    sidebar = mountSidebar(root, {
      onPick: (d) => {
        focusDate = d;
        renderCurrentView();
      },
      onFilterChange: (set) => {
        activeCategories = set;
        renderCurrentView();
      },
      getFocus: () => focusDate,
    });
    activeCategories = sidebar.getActiveCategories();

    storeUnsub = onChange(() => {
      if (isVisible()) renderCurrentView();
      sidebar?.refresh();
    });
    watchVfs();
    installMailIntegration();
  }

  function switchView(name) {
    if (!VIEWS[name]) return;
    if (currentView && typeof currentView.unmount === "function") currentView.unmount();
    currentViewName = name;
    if (els.tabs) els.tabs.value = name;
    currentView = VIEWS[name];
    renderCurrentView();
  }

  function navigate(dir) {
    if (currentViewName === "month") focusDate = addMonths(focusDate, dir);
    else if (currentViewName === "week") focusDate = addWeeks(focusDate, dir);
    else if (currentViewName === "day") focusDate = addDays(focusDate, dir);
    else focusDate = addMonths(focusDate, dir);
    sidebar?.setBrowsing(focusDate);
    renderCurrentView();
  }

  function renderCurrentView() {
    if (!els.viewHost) return;
    if (els.titleLabel) els.titleLabel.textContent = headerFor(currentViewName, focusDate);
    const view = VIEWS[currentViewName] || monthView;
    const events = filteredEvents();
    view.render(els.viewHost, {
      focusDate,
      events,
      onCreate: (d) =>
        openEditor({ defaultDate: d }).catch((e) => console.error("[calendar] open editor:", e)),
      onEdit: (e) =>
        openEditor({ event: e }).catch((err) => console.error("[calendar] open editor:", err)),
    });
  }

  function filteredEvents() {
    const all = getAllSync();
    if (!activeCategories) return all;
    return all.filter((e) => activeCategories.has(e.category || "other"));
  }

  return { show, hide, isVisible, onQuit };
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
