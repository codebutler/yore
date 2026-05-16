// Clock — analog face + digital readout + month calendar. The year is
// pinned to 2003 via js/time.js (same source the taskbar clock uses),
// so "today" in the calendar reflects whatever real-world month/day the
// browser reports, with the year forced.

import { showWindowGroup, closeWindow } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { now } from '../../time.js';

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DOW = ['S','M','T','W','T','F','S'];

let win = null;
let canvas = null;
let timeEl = null;
let dateEl = null;
let calTitleEl = null;
let calGridEl = null;
let mountPromise = null;
let tickInterval = null;
let viewYear = 0;
let viewMonth = 0;          // 0-11

export function isVisible() {
  return !!(win && !win.classList.contains('minimized') && !win.dataset.closed);
}

export function ensureMounted() {
  if (!mountPromise) mountPromise = init();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(win);
  const d = now();
  viewYear  = d.getFullYear();
  viewMonth = d.getMonth();
  renderAll();
  startTicking();
}

export function hide() {
  // Clock is a stateless utility — toggling off from the launcher (or
  // taskbar clock) should actually CLOSE the window so the task button
  // goes away, not leave a stale minimized task button hanging around.
  // showWindowGroup clears data-closed when the user re-launches.
  if (win) closeWindow(win);
  stopTicking();
}

async function init() {
  win = await mountApp({
    app: 'clock',
    title: 'Clock',
    minimized: true,
    noMaximize: true,
    minWidth: 240,
    minHeight: 340,
    body: () => loadTemplate('templates/clock.html', 'tpl-clock'),
  });
  if (!win.style.width)  win.style.width  = '240px';
  if (!win.style.height) win.style.height = '420px';
  if (typeof win.applyHeight === 'function') win.applyHeight(420);

  canvas      = win.querySelector('.clock-face');
  timeEl      = win.querySelector('.clock-time');
  dateEl      = win.querySelector('.clock-date');
  calTitleEl  = win.querySelector('.clock-cal-title');
  calGridEl   = win.querySelector('.clock-cal-grid');

  win.querySelectorAll('.clock-cal-nav').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = parseInt(btn.dataset.dir, 10) || 0;
      viewMonth += dir;
      while (viewMonth < 0)  { viewMonth += 12; viewYear -= 1; }
      while (viewMonth > 11) { viewMonth -= 12; viewYear += 1; }
      renderCalendar();
    });
  });

  // Pause ticking when minimized/hidden; resume on visible.
  const obs = new MutationObserver(() => {
    if (isVisible()) startTicking();
    else stopTicking();
  });
  obs.observe(win, { attributes: true, attributeFilter: ['class', 'data-closed'] });
}

function startTicking() {
  if (tickInterval) return;
  tick();
  tickInterval = setInterval(tick, 1000);
}

function stopTicking() {
  if (tickInterval) { clearInterval(tickInterval); tickInterval = null; }
}

function tick() {
  if (!isVisible()) return;
  renderClock();
  // Calendar only needs redraw if the calendar day changed.
  const d = now();
  if (d.getDate() !== _lastDay || d.getMonth() !== _lastMonth || d.getFullYear() !== _lastYear) {
    _lastDay = d.getDate(); _lastMonth = d.getMonth(); _lastYear = d.getFullYear();
    renderCalendar();
  }
}

let _lastDay = -1, _lastMonth = -1, _lastYear = -1;

function renderAll() {
  renderClock();
  renderCalendar();
}

function renderClock() {
  const d = now();
  // Digital readout.
  let h = d.getHours();
  const m = d.getMinutes();
  const s = d.getSeconds();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  const mm = m < 10 ? '0' + m : m;
  const ss = s < 10 ? '0' + s : s;
  if (timeEl) timeEl.textContent = `${h}:${mm}:${ss} ${ampm}`;
  if (dateEl) dateEl.textContent = `${MONTHS[d.getMonth()].slice(0,3)} ${d.getDate()}, ${d.getFullYear()}`;
  // Analog face.
  drawFace(d);
}

function drawFace(d) {
  if (!canvas) return;
  const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const W = canvas.width;
  const H = canvas.height;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(cx, cy) - 4;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const accent = isDark ? 'rgba(220,240,255,0.9)' : 'rgba(20,50,120,0.9)';
  const dim    = isDark ? 'rgba(220,240,255,0.5)' : 'rgba(20,50,120,0.5)';

  // Outer circle.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  // Hour ticks.
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const r1 = r - (i % 3 === 0 ? 10 : 6);
    const r2 = r - 2;
    ctx.strokeStyle = i % 3 === 0 ? accent : dim;
    ctx.lineWidth = i % 3 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    ctx.stroke();
  }

  const h = d.getHours() % 12;
  const m = d.getMinutes();
  const s = d.getSeconds();
  const hourA   = ((h + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
  const minA    = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
  const secA    = (s / 60) * Math.PI * 2 - Math.PI / 2;

  // Hour hand.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(hourA) * (r * 0.5), cy + Math.sin(hourA) * (r * 0.5));
  ctx.stroke();

  // Minute hand.
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(minA) * (r * 0.75), cy + Math.sin(minA) * (r * 0.75));
  ctx.stroke();

  // Second hand.
  ctx.strokeStyle = isDark ? 'rgba(255,140,140,0.9)' : 'rgba(180,40,40,0.9)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(secA) * 8, cy - Math.sin(secA) * 8);
  ctx.lineTo(cx + Math.cos(secA) * (r * 0.85), cy + Math.sin(secA) * (r * 0.85));
  ctx.stroke();

  // Center hub.
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fill();
}

function renderCalendar() {
  if (!calGridEl || !calTitleEl) return;
  calTitleEl.textContent = `${MONTHS[viewMonth]} ${viewYear}`;

  while (calGridEl.firstChild) calGridEl.removeChild(calGridEl.firstChild);
  // Day-of-week header row.
  for (const d of DOW) {
    const el = document.createElement('div');
    el.className = 'clock-cal-dow';
    el.textContent = d;
    calGridEl.appendChild(el);
  }

  const firstDow = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const daysInPrev  = new Date(viewYear, viewMonth, 0).getDate();
  const today = now();
  const isCurrentMonth = today.getFullYear() === viewYear && today.getMonth() === viewMonth;
  const todayDate = today.getDate();

  // Leading days from previous month.
  for (let i = firstDow - 1; i >= 0; i--) {
    const el = document.createElement('div');
    el.className = 'clock-cal-cell is-other';
    el.textContent = daysInPrev - i;
    calGridEl.appendChild(el);
  }
  // Current month.
  for (let d = 1; d <= daysInMonth; d++) {
    const el = document.createElement('div');
    el.className = 'clock-cal-cell';
    if (isCurrentMonth && d === todayDate) el.classList.add('is-today');
    el.textContent = d;
    calGridEl.appendChild(el);
  }
  // Trailing days from next month to round out the last week.
  const totalCells = firstDow + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let d = 1; d <= trailing; d++) {
    const el = document.createElement('div');
    el.className = 'clock-cal-cell is-other';
    el.textContent = d;
    calGridEl.appendChild(el);
  }
}
