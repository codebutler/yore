// Properties window — small cb-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.

import { mountApp } from './app-mount.js';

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

export async function showProperties(entry) {
  const win = await mountApp({
    app: 'info',
    title: 'Info',
    noMaximize: true,
    minWidth: 240,
    minHeight: 200,
    body: () => buildBody(entry),
  });
  if (!win.style.width)  win.style.width  = '320px';
  if (!win.style.height) win.style.height = '240px';
  if (typeof win.applyHeight === 'function') win.applyHeight(240);
}
