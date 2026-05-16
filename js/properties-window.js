// Properties window — small cb-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.
//
// Self-updating: the window subscribes to VFS changes and re-renders
// its body when its entry is moved or its underlying record changes.
// If the entry is deleted entirely, the window closes itself.

import { mountApp } from './app-mount.js';
import { stat as vfsStat, subscribe as vfsSubscribe } from './vfs/index.js';
import { closeWindow } from './window-actions.js';

function row(label, value) {
  const r = document.createElement('div');
  r.className = 'cb-props-row';
  const l = document.createElement('div');
  l.className = 'cb-props-label';
  l.textContent = label;
  const v = document.createElement('div');
  v.className = 'cb-props-value';
  v.textContent = value;
  r.appendChild(l);
  r.appendChild(v);
  return r;
}

function buildBody(entry) {
  const root = document.createElement('div');
  root.className = 'cb-props';
  // Icon strip at top (mini glyph).
  const head = document.createElement('div');
  head.className = 'cb-props-head';
  if (entry.iconImg) {
    const img = document.createElement('img');
    img.src = entry.iconImg;
    img.className = 'cb-props-icon-img';
    head.appendChild(img);
  } else if (entry.icon) {
    const span = document.createElement('span');
    span.className = 'cb-props-icon px-icon ' + entry.icon;
    head.appendChild(span);
  }
  const title = document.createElement('div');
  title.className = 'cb-props-title';
  title.textContent = entry.label || entry.name || '';
  head.appendChild(title);
  root.appendChild(head);

  const list = document.createElement('div');
  list.className = 'cb-props-list';
  list.appendChild(row('Path', entry.path || ''));
  list.appendChild(row('Type', entry.type || ''));
  if (entry.target) list.appendChild(row('Target', entry.target));
  if (entry.appId)  list.appendChild(row('App',    entry.appId));
  if (entry.year)   list.appendChild(row('Year',   entry.year));
  if (entry.modifiedAt) {
    list.appendChild(row('Modified', new Date(entry.modifiedAt).toLocaleString()));
  }
  root.appendChild(list);
  return root;
}

function repaint(win, entry) {
  const body = win.querySelector('cb-body');
  if (!body) return;
  while (body.firstChild) body.removeChild(body.firstChild);
  body.appendChild(buildBody(entry));
  // Title label reflects the entry's current name.
  const label = (entry.label || entry.name || 'Info').toUpperCase();
  win.setAttribute('label', label);
  const titleEl = win.querySelector('.cb-title');
  if (titleEl?.firstChild) titleEl.firstChild.nodeValue = label;
}

export async function showProperties(entry) {
  // Track the entry by its current path; renames remap this.
  let currentPath = entry.path;
  let currentEntry = entry;

  const win = await mountApp({
    app: 'info',
    title: 'Info',
    noMaximize: true,
    minWidth: 240,
    minHeight: 200,
    body: () => buildBody(currentEntry),
  });
  if (!win.style.width)  win.style.width  = '320px';
  if (!win.style.height) win.style.height = '240px';
  if (typeof win.applyHeight === 'function') win.applyHeight(240);

  // Re-fetch + repaint when the watched entry changes underneath us.
  async function refetchAndRepaint() {
    const fresh = await vfsStat(currentPath).catch(() => null);
    if (!fresh) {
      // Entry was deleted/trashed — close the window.
      closeWindow(win);
      return;
    }
    currentEntry = fresh;
    repaint(win, fresh);
  }

  const unsub = vfsSubscribe('/', (evt) => {
    // Follow renames: re-key against the new path and refresh.
    if (evt.kind === 'move' && evt.from && evt.to) {
      if (currentPath === evt.from || currentPath.startsWith(evt.from + '/')) {
        currentPath = evt.to + currentPath.slice(evt.from.length);
        refetchAndRepaint();
        return;
      }
    }
    if (!evt.path.startsWith(currentPath) && !currentPath.startsWith(evt.path)) return;
    refetchAndRepaint();
  });

  // Clean up the subscriber when the window leaves the DOM.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      unsub();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
}
