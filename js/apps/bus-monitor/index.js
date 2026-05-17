// Bus Monitor — D-Bus's dbus-monitor for our in-process bus.
// Two panes:
//   • Left: live event log. Every emit + every property change scrolls in.
//   • Right: live property browser. Sorted list of property topics with
//            their current value, updating as set() fires.
//
// Implementation notes:
//   • Ring-buffer the log at LOG_CAP entries so a long-open monitor
//     doesn't grow unbounded.
//   • Render on requestAnimationFrame, not on every event. High-traffic
//     signals (vfs.changed during a big folder churn) would otherwise
//     drag the page to a halt.
//   • The monitor itself goes through the bus (onAny → property.set on
//     'cb.audio' fires onAny on the way out). Filter the monitor's own
//     no-op cycle by ignoring topics starting with 'cb.bus-monitor.'
//     if we ever introduce any. For now there are none.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { onAny, snapshotProperties, debug as busDebug } from '../../bus.js';

const TITLE = 'Bus Monitor';
const LOG_CAP = 500;

let win = null;
let mountPromise = null;
let els = null;

// Ring buffer of recent events. Newest at the tail.
const log = [];
let paused = false;
let filterText = '';
let frameScheduled = false;
let propsDirty = true;
let logDirty = true;
let unsubAny = null;

export function isVisible() {
  return !!(win && !win.classList.contains('minimized') && !win.dataset.closed);
}

export async function show() {
  if (!mountPromise) mountPromise = init();
  await mountPromise;
  showWindowGroup(win);
  if (!unsubAny) subscribe();
  scheduleRender();
}

export function hide() {
  if (win) hideWindowGroup(win);
}

export function quit() {
  if (unsubAny) { unsubAny(); unsubAny = null; }
}

async function init() {
  win = await mountApp({
    app: 'bus-monitor',
    title: TITLE,
    minimized: true,
    minWidth: 560,
    minHeight: 320,
    body: buildBody,
  });
  if (!win.style.width)  win.style.width  = '720px';
  if (!win.style.height) win.style.height = '440px';
}

function buildBody() {
  const root = document.createElement('div');
  root.className = 'bm-body';

  // ── Toolbar ────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.className = 'bm-toolbar';

  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'bm-btn';
  pauseBtn.textContent = 'Pause';
  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    pauseBtn.textContent = paused ? 'Resume' : 'Pause';
    pauseBtn.classList.toggle('is-active', paused);
  });
  toolbar.appendChild(pauseBtn);

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'bm-btn';
  clearBtn.textContent = 'Clear';
  clearBtn.addEventListener('click', () => {
    log.length = 0;
    logDirty = true;
    scheduleRender();
  });
  toolbar.appendChild(clearBtn);

  const filter = document.createElement('input');
  filter.type = 'text';
  filter.className = 'bm-filter';
  filter.placeholder = 'filter topic…';
  filter.spellcheck = false;
  filter.addEventListener('input', () => {
    filterText = filter.value.trim().toLowerCase();
    logDirty = true;
    scheduleRender();
  });
  toolbar.appendChild(filter);

  const counts = document.createElement('div');
  counts.className = 'bm-counts';
  toolbar.appendChild(counts);

  root.appendChild(toolbar);

  // ── Two-pane body ──────────────────────────────────────────────────
  const panes = document.createElement('div');
  panes.className = 'bm-panes';

  // Left: log
  const logPane = document.createElement('div');
  logPane.className = 'bm-pane bm-pane-log';
  const logHeader = document.createElement('div');
  logHeader.className = 'bm-pane-header';
  logHeader.textContent = 'Events';
  logPane.appendChild(logHeader);
  const logList = document.createElement('div');
  logList.className = 'bm-log';
  logPane.appendChild(logList);
  panes.appendChild(logPane);

  // Right: properties
  const propsPane = document.createElement('div');
  propsPane.className = 'bm-pane bm-pane-props';
  const propsHeader = document.createElement('div');
  propsHeader.className = 'bm-pane-header';
  propsHeader.textContent = 'Properties';
  propsPane.appendChild(propsHeader);
  const propsList = document.createElement('div');
  propsList.className = 'bm-props';
  propsPane.appendChild(propsList);
  panes.appendChild(propsPane);

  root.appendChild(panes);

  els = { logList, propsList, counts, pauseBtn };
  return root;
}

function subscribe() {
  unsubAny = onAny((topic, payload, kind) => {
    if (paused) return;
    log.push({ ts: performance.now(), topic, payload, kind });
    if (log.length > LOG_CAP) log.splice(0, log.length - LOG_CAP);
    logDirty = true;
    if (kind === 'property') propsDirty = true;
    scheduleRender();
  });
  // Initial snapshot.
  propsDirty = true;
  logDirty = true;
}

function scheduleRender() {
  if (frameScheduled) return;
  frameScheduled = true;
  requestAnimationFrame(() => {
    frameScheduled = false;
    if (!isVisible()) return;
    if (logDirty)   { renderLog();   logDirty = false; }
    if (propsDirty) { renderProps(); propsDirty = false; }
    renderCounts();
  });
}

function renderLog() {
  if (!els) return;
  const filtered = filterText
    ? log.filter((e) => e.topic.toLowerCase().includes(filterText))
    : log;
  // Snapshot the auto-follow decision before rebuilding: if the user is
  // already pinned to the bottom, keep them there; otherwise leave the
  // scroll alone so they can read older rows.
  const list = els.logList;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
  while (list.firstChild) list.removeChild(list.firstChild);
  for (const evt of filtered) {
    list.appendChild(buildLogRow(evt));
  }
  if (atBottom) list.scrollTop = list.scrollHeight;
}

function buildLogRow(evt) {
  const row = document.createElement('div');
  row.className = 'bm-row bm-row-' + evt.kind;

  const ts = document.createElement('span');
  ts.className = 'bm-ts';
  ts.textContent = formatTs(evt.ts);
  row.appendChild(ts);

  const kind = document.createElement('span');
  kind.className = 'bm-kind';
  kind.textContent = evt.kind === 'property' ? 'prop' : 'sig ';
  row.appendChild(kind);

  const topic = document.createElement('span');
  topic.className = 'bm-topic';
  topic.textContent = evt.topic;
  row.appendChild(topic);

  const preview = document.createElement('span');
  preview.className = 'bm-preview';
  preview.textContent = previewPayload(evt.payload);
  row.appendChild(preview);

  // Click-to-expand the full payload.
  row.addEventListener('click', () => {
    const wasOpen = row.classList.toggle('is-open');
    let detail = row.querySelector('.bm-detail');
    if (wasOpen && !detail) {
      detail = document.createElement('pre');
      detail.className = 'bm-detail';
      detail.textContent = formatPayload(evt.payload);
      row.appendChild(detail);
    }
  });
  return row;
}

function renderProps() {
  if (!els) return;
  const snap = snapshotProperties();
  const topics = Object.keys(snap).sort();
  const list = els.propsList;
  while (list.firstChild) list.removeChild(list.firstChild);
  if (topics.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'bm-prop-empty';
    empty.textContent = '(no properties registered)';
    list.appendChild(empty);
    return;
  }
  for (const topic of topics) {
    list.appendChild(buildPropRow(topic, snap[topic]));
  }
}

function buildPropRow(topic, value) {
  const row = document.createElement('div');
  row.className = 'bm-prop-row';

  const topicEl = document.createElement('div');
  topicEl.className = 'bm-prop-topic';
  topicEl.textContent = topic;
  row.appendChild(topicEl);

  const valEl = document.createElement('div');
  valEl.className = 'bm-prop-value';
  valEl.textContent = previewPayload(value);
  row.appendChild(valEl);

  row.addEventListener('click', () => {
    const wasOpen = row.classList.toggle('is-open');
    let detail = row.querySelector('.bm-prop-detail');
    if (wasOpen && !detail) {
      detail = document.createElement('pre');
      detail.className = 'bm-prop-detail';
      detail.textContent = formatPayload(value);
      row.appendChild(detail);
    } else if (!wasOpen && detail) {
      detail.remove();
    }
  });
  return row;
}

function renderCounts() {
  if (!els) return;
  const d = busDebug();
  const sigN = d.signals.length;
  const propN = d.properties.length;
  const visible = filterText
    ? log.filter((e) => e.topic.toLowerCase().includes(filterText)).length
    : log.length;
  els.counts.textContent = `${visible}/${log.length} events · ${sigN} signals · ${propN} properties`;
}

function formatTs(ms) {
  const total = Math.floor(ms);
  const secs = (total / 1000).toFixed(2);
  return secs.padStart(8, ' ');
}

function previewPayload(payload) {
  if (payload === undefined) return '';
  if (payload === null) return 'null';
  if (typeof payload === 'string') return JSON.stringify(payload);
  if (typeof payload === 'number' || typeof payload === 'boolean') return String(payload);
  // HTMLElement payloads (cb-window): show tag + title or app attr.
  if (payload instanceof HTMLElement) {
    const tag = payload.tagName.toLowerCase();
    const id = payload.getAttribute('app') || payload.getAttribute('title') || '';
    return `<${tag}${id ? ' ' + id : ''}>`;
  }
  try {
    const s = JSON.stringify(payload);
    return s && s.length > 120 ? s.slice(0, 117) + '…' : s;
  } catch {
    return '[unserializable]';
  }
}

function formatPayload(payload) {
  if (payload === undefined) return '(no payload)';
  if (payload instanceof HTMLElement) {
    return payload.outerHTML.slice(0, 400);
  }
  try { return JSON.stringify(payload, null, 2); }
  catch { return String(payload); }
}
