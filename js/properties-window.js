// Properties window — small cb-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.
//
// Self-updating via followById: the window remembers the entry's
// inode id (not its path). When the file is renamed/moved/modified
// the helper fires and we re-fetch + repaint. When the file is
// deleted the window closes itself.

import { mountApp } from './app-mount.js';
import { statById } from './vfs/index.js';
import { closeWindow } from './window-actions.js';
import { followById } from './follow-by-id.js';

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
  const label = (entry.label || entry.name || 'Info').toUpperCase();
  win.setAttribute('label', label);
  const titleEl = win.querySelector('.cb-title');
  if (titleEl?.firstChild) titleEl.firstChild.nodeValue = label;
}

export async function showProperties(entry) {
  let currentEntry = entry;
  const win = await mountApp({
    title: 'Info',
    // Utility window: no minimize, no maximize, no task button (it
    // lives only on the desktop). The `utility` flag also opts into
    // the compact titlebar styling in cb-window.css.
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    minWidth: 240,
    minHeight: 200,
    body: () => buildBody(currentEntry),
  });
  if (!win.style.width)  win.style.width  = '320px';
  if (!win.style.height) win.style.height = '240px';
  if (typeof win.applyHeight === 'function') win.applyHeight(240);

  // Listing-mount entries (synthesized 'listing:' ids) don't change
  // underneath us — no need to subscribe.
  if (!entry.id || (typeof entry.id === 'string' && entry.id.startsWith('listing:'))) {
    return;
  }

  const unfollow = followById(entry.id, {
    onChange: (fresh) => {
      if (!fresh) return;
      currentEntry = fresh;
      repaint(win, fresh);
    },
    onGone: () => closeWindow(win),
  });

  // Drop the subscription when the window leaves the DOM.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      unfollow();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
}
