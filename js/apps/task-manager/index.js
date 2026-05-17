// Task Manager — lists every loaded app module with its live window count
// and tray status, plus a per-row Quit button. The list is rebuilt every
// second while the window is visible (not minimized, not closed); the
// interval is paused otherwise so we don't churn the DOM in the
// background.
//
// Self-listing is intentional: Task Manager is "running" too, so it shows
// up like everything else. Quitting it from its own row is fine — the
// registry tears the module down and the window goes with it.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';
import { listRunningProcesses, listActiveServices, quitApp, TOPIC_SERVICES_CHANGED } from '../../app-registry.js';
import { on as busOn } from '../../bus.js';

const TITLE = 'Task Manager';
const TICK_MS = 1000;

let win = null;
let bodyEl = null;
let rowsEl = null;
let countEl = null;
let mountPromise = null;
let tickInterval = null;
let visibilityObs = null;
let unsubServices = null;

function findWin() {
  return document.querySelector(`cb-window[title="${TITLE}"]`);
}

export function isVisible() {
  const w = win || findWin();
  return !!(w && !w.classList.contains('minimized') && !w.dataset.closed);
}

function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  render();
  startTicking();
}

export function hide() {
  if (win) hideWindowGroup(win);
  stopTicking();
}

// Full teardown — also reached from the in-app Quit button (which calls
// quitApp('task-manager') while the window is still visible). Hide the
// window and drop the cached mountPromise so the next launch rebuilds
// from scratch.
export function quit() {
  stopTicking();
  if (visibilityObs) { visibilityObs.disconnect(); visibilityObs = null; }
  if (unsubServices) { unsubServices(); unsubServices = null; }
  if (win) hideWindowGroup(win);
  win = null;
  bodyEl = rowsEl = countEl = null;
  mountPromise = null;
}

function startTicking() {
  if (tickInterval) return;
  tickInterval = setInterval(() => {
    // Belt-and-braces: even though the mutation observer toggles
    // ticking, the per-tick visibility check keeps us idle if the
    // window state changes between observer fires.
    if (!isVisible()) { stopTicking(); return; }
    render();
  }, TICK_MS);
}

function stopTicking() {
  if (tickInterval) { clearInterval(tickInterval); tickInterval = null; }
}

function render() {
  if (!rowsEl || !countEl || !bodyEl) return;
  const apps = listRunningProcesses();
  const services = listActiveServices();

  // Rebuild the rows. The list is short (a dozen apps at most) so a full
  // teardown is simpler and avoids stale event handlers on Quit buttons
  // when ids shift around.
  while (rowsEl.firstChild) rowsEl.removeChild(rowsEl.firstChild);

  for (const app of apps) {
    rowsEl.appendChild(buildAppRow(app));
  }
  for (const svc of services) {
    rowsEl.appendChild(buildServiceRow(svc));
  }

  const total = apps.length + services.length;
  bodyEl.dataset.empty = total === 0 ? '1' : '0';
  const appStr = `${apps.length} app${apps.length === 1 ? '' : 's'}`;
  const svcStr = services.length ? `, ${services.length} service${services.length === 1 ? '' : 's'}` : '';
  countEl.textContent = `${appStr}${svcStr} running.`;
}

function buildAppRow(app) {
  const tr = document.createElement('tr');
  tr.dataset.id = app.id;

  const labelTd = document.createElement('td');
  labelTd.className = 'tm-cell-app';
  if (app.icon) {
    const ico = document.createElement('span');
    ico.className = 'tm-icon px-icon ' + app.icon;
    labelTd.appendChild(ico);
  }
  labelTd.appendChild(document.createTextNode(app.label));
  tr.appendChild(labelTd);

  const winTd = document.createElement('td');
  winTd.className = 'tm-cell-num';
  winTd.textContent = String(app.windowCount);
  tr.appendChild(winTd);

  const trayTd = document.createElement('td');
  trayTd.className = 'tm-cell-num';
  trayTd.textContent = app.hasTray ? 'yes' : '—';
  tr.appendChild(trayTd);

  const actTd = document.createElement('td');
  actTd.className = 'tm-cell-action';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tm-quit';
  btn.textContent = 'Quit';
  btn.addEventListener('click', () => {
    // quitApp() calls the module's quit() and drops it from the
    // loaded map. Re-render immediately so the row disappears
    // without waiting for the next tick.
    quitApp(app.id);
    // Defer the rerender a microtask so any DOM teardown the
    // quit() did (e.g. removing its cb-window) has settled.
    Promise.resolve().then(render);
  });
  actTd.appendChild(btn);
  tr.appendChild(actTd);

  return tr;
}

// System services have no window/tray columns to populate; render them
// with the same row shape so columns line up. Label gets a "service"
// suffix so they read distinct from app rows.
function buildServiceRow(svc) {
  const tr = document.createElement('tr');
  tr.dataset.id = 'service:' + svc.id;
  tr.dataset.kind = 'service';

  const labelTd = document.createElement('td');
  labelTd.className = 'tm-cell-app';
  labelTd.textContent = svc.label + ' (service)';
  tr.appendChild(labelTd);

  const winTd = document.createElement('td');
  winTd.className = 'tm-cell-num';
  winTd.textContent = '—';
  tr.appendChild(winTd);

  const trayTd = document.createElement('td');
  trayTd.className = 'tm-cell-num';
  trayTd.textContent = '—';
  tr.appendChild(trayTd);

  const actTd = document.createElement('td');
  actTd.className = 'tm-cell-action';
  if (typeof svc.quit === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tm-quit';
    btn.textContent = 'Stop';
    btn.addEventListener('click', () => {
      try { svc.quit(); }
      catch (e) { console.error('[task-manager] service quit threw:', svc.id, e); }
      Promise.resolve().then(render);
    });
    actTd.appendChild(btn);
  }
  tr.appendChild(actTd);

  return tr;
}

async function init() {
  win = await mountApp({
    app: 'task-manager',
    title: TITLE,
    minimized: true,
    minWidth: 420,
    minHeight: 220,
    body: () => loadTemplate('js/apps/task-manager/template.html', 'tpl-task-manager'),
  });

  // Default size — comfortably wider than minWidth so the columns
  // breathe on first launch.
  if (!win.style.width)  win.style.width  = '520px';
  if (!win.style.height) win.style.height = '360px';

  bodyEl  = win.querySelector('.tm-body');
  rowsEl  = win.querySelector('.tm-rows');
  countEl = win.querySelector('.tm-count');

  // Pause ticking when the window is minimized/closed; resume on show.
  // Stored at module scope so quit() can disconnect it.
  visibilityObs = new MutationObserver(() => {
    if (isVisible()) startTicking();
    else stopTicking();
  });
  visibilityObs.observe(win, { attributes: true, attributeFilter: ['class', 'data-closed'] });

  // Services that flip active/inactive push an event so the row appears
  // or disappears immediately instead of waiting for the next 1s tick.
  unsubServices = busOn(TOPIC_SERVICES_CHANGED, () => {
    if (isVisible()) render();
  });

  render();
}
