// Tasks tray icon — shows an attention dot when active tasks are due today
// or overdue, and reports counts via the tooltip. Installed on first
// `show()` (like Calendar/Mail) so booting doesn't scan the store until the
// user has opened Tasks at least once.
//
// Counts refresh on store changes (onChange) and on a daily tick so the
// midnight day-rollover flips due-today → overdue.

import { add as addTray, update as updateTray } from '../../taskbar/tray.js';
import { onChange, getAllSync, loadAll } from './store.js';
import { isDue, toDateStr, addDays } from './dates.js';
import { now } from '../../time.js';

let registered = false;
let dailyTimer = null;

/** @param {{ onClick?: () => void }} [opts] */
export function ensureTray({ onClick } = {}) {
  if (registered) return;
  registered = true;
  addTray({
    id: 'tasks',
    label: 'Tasks',
    icon: 'px-clipboard-note',
    onClick: onClick || (() => {}),
  });
  refresh();
  onChange(() => refresh());
  scheduleDailyTick();
}

function refresh() {
  loadAll().then(() => {
    const today = toDateStr(now());
    const active = getAllSync().filter((t) => !t.done);
    const due = active.filter((t) => isDue(t.due, today)).length;
    const remaining = active.length;
    updateTray('tasks', {
      attention: due > 0,
      label: due > 0
        ? `Tasks — ${due} due`
        : remaining > 0
          ? `Tasks — ${remaining} to do`
          : 'Tasks',
    });
  }).catch((e) => console.error('[tasks] tray refresh:', e));
}

// One-shot timer for the next local midnight so the badge flips at the
// day rollover. Recursive so a single ~24h timer stays alive over time.
function scheduleDailyTick() {
  if (dailyTimer) clearTimeout(dailyTimer);
  const next = addDays(new Date(), 1);
  next.setHours(0, 0, 0, 0);
  const wait = Math.max(60_000, next.getTime() - Date.now());
  dailyTimer = setTimeout(() => {
    dailyTimer = null;
    refresh();
    scheduleDailyTick();
  }, wait);
}
