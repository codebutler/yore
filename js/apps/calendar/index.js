// Calendar — month/week/day/agenda views, VFS-backed event store,
// fixed category palette, sidebar with mini-month and category filter.
// Recurring events, Mail-integrated invites, and the tray badge land in
// later phases (see docs/superpowers/specs/* or the elephant-lobster
// plan).

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { mountWindow, getSingletonWindow } from '../../app-mount.js';
import { isMobile } from '../../mobile.js';
import { loadTemplate } from '../../template-loader.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { now } from '../../time.js';

import { loadAll, getAllSync, onChange, watchVfs } from './store.js';
import { mount as mountSidebar } from './sidebar.js';
import { open as openEditor } from './editor.js';
import { installRsvpListener, INVITE_KIND } from './invites.js';
import { renderInviteCard } from './invite-card.js';
import { ensureTray } from './tray.js';
import { toggleAppVisibility } from '../../app-registry.js';
import * as monthView from './views/month.js';
import * as weekView from './views/week.js';
import * as dayView from './views/day.js';
import * as agendaView from './views/agenda.js';
import {
  startOfMonth, addMonths, addWeeks, addDays,
  formatMonthYear, formatDateLong, startOfWeek,
} from './util/date.js';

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
    const mail = await import('../mail/index.js');
    mail.registerPreviewRenderer(INVITE_KIND, renderInviteCard);
  } catch (e) {
    console.warn('[calendar] could not register Mail preview renderer:', e);
  }
  try { installRsvpListener(); }
  catch (e) { console.warn('[calendar] RSVP listener install failed:', e); }
}

export function create() {
  let mainWin = null;
  const els = {};

  let currentViewName = 'month';
  let currentView = null;
  let focusDate = startOfMonth(now());
  let sidebar = null;
  let activeCategories = null;     // null = "all"
  let storeUnsub = null;

  function isVisible() {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains('minimized') && !mainWin.dataset.closed;
  }

  async function show() {
    await mountWindow({
      app: 'calendar',
      singleton: true,
      title: 'Calendar',
      label: 'Calendar',
      minimized: true,
      minWidth: 640,
      minHeight: 420,
      body: () => loadTemplate('js/apps/calendar/template.html', 'tpl-calendar'),
      setup: wireUp,
    });
    ensureTray({ onClick: () => toggleAppVisibility('calendar') });
    showWindowGroup(mainWin);
    await loadAll();
    renderCurrentView();
  }

  function hide() {
    if (mainWin) hideWindowGroup(mainWin);
  }

  function quit() {
    try { storeUnsub?.(); } catch {}
    storeUnsub = null;
  }

  function wireUp(w) {
    mainWin = w;
    if (!isMobile()) {
      mainWin.style.width = '820px';
      mainWin.style.height = '540px';
    }

    els.tabs       = mainWin.querySelectorAll('.cal-tab');
    els.titleLabel = mainWin.querySelector('.cal-title-label');
    els.todayBtn   = mainWin.querySelector('.cal-nav-today');
    els.prevBtn    = mainWin.querySelector('.cal-nav-prev');
    els.nextBtn    = mainWin.querySelector('.cal-nav-next');
    els.newBtn     = mainWin.querySelector('.cal-new-btn');
    els.viewHost   = mainWin.querySelector('.cal-view-host');

    for (const tab of els.tabs) {
      tab.addEventListener('click', () => switchView(tab.dataset.view));
    }
    els.todayBtn.addEventListener('click', () => {
      focusDate = startOfMonth(now());
      sidebar?.setBrowsing(focusDate);
      renderCurrentView();
    });
    els.prevBtn?.addEventListener('click', () => navigate(-1));
    els.nextBtn?.addEventListener('click', () => navigate(+1));
    els.newBtn.addEventListener('click', () => {
      openEditor({ defaultDate: focusDate }).catch((e) => console.error('[calendar] open editor:', e));
    });

    sidebar = mountSidebar(mainWin, {
      onPick: (d) => { focusDate = d; renderCurrentView(); },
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
    if (currentView && typeof currentView.unmount === 'function') currentView.unmount();
    currentViewName = name;
    for (const t of els.tabs) {
      if (t.dataset.view === name) t.setAttribute('data-selected', '1');
      else t.removeAttribute('data-selected');
    }
    currentView = VIEWS[name];
    renderCurrentView();
  }

  function navigate(dir) {
    if (currentViewName === 'month') focusDate = addMonths(focusDate, dir);
    else if (currentViewName === 'week') focusDate = addWeeks(focusDate, dir);
    else if (currentViewName === 'day') focusDate = addDays(focusDate, dir);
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
      onCreate: (d) => openEditor({ defaultDate: d }).catch((e) => console.error('[calendar] open editor:', e)),
      onEdit:   (e) => openEditor({ event: e }).catch((err) => console.error('[calendar] open editor:', err)),
    });
  }

  function filteredEvents() {
    const all = getAllSync();
    if (!activeCategories) return all;
    return all.filter((e) => activeCategories.has(e.category || 'other'));
  }

  return { show, hide, isVisible, quit };
}

function headerFor(view, d) {
  if (view === 'month')  return formatMonthYear(d);
  if (view === 'week')   {
    const start = startOfWeek(d);
    const end = addDays(start, 6);
    return formatDateLong(start) + ' – ' + formatDateLong(end);
  }
  if (view === 'day')    return formatDateLong(d);
  if (view === 'agenda') return 'Agenda';
  return formatMonthYear(d);
}
