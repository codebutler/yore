// "Browse remote library" — opens a separate cb-window with a tree view
// of a peer's shared folders. Click a folder to navigate; click a file
// to queue a download.

import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { showWindowGroup } from '../../window-actions.js';

import * as net from './net.js';
import * as peerState from './peer-state.js';
import * as transfer from './transfer.js';

// Track open browse windows by pubkey so a second "Browse" click on the
// same peer reuses the existing window.
const openWindows = new Map();    // pubkey → cb-window element

export async function openFor(pubkey) {
  if (!pubkey) return;
  const existing = openWindows.get(pubkey);
  if (existing && document.body.contains(existing)) {
    showWindowGroup(existing);
    return existing;
  }
  const peer = peerState.entryForPubkey(pubkey);
  if (!peer) return;
  const win = await mountWindow({
    app: 'swap',
    title: 'Files of ' + (peer.screenName || 'anon'),
    minWidth: 420,
    minHeight: 300,
    body: () => loadTemplate('js/apps/swap/template.html', 'tpl-swap-browse'),
  });
  openWindows.set(pubkey, win);
  // Cleanup map entry when the window is closed.
  const observer = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      openWindows.delete(pubkey);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const state = { pubkey, path: '/' };
  await navigate(win, state, '/');
  return win;
}

async function navigate(win, state, path) {
  state.path = path;
  renderPath(win, state);
  const tbody = win.querySelector('.swap-browse-rows');
  const empty = win.querySelector('.swap-browse-empty');
  tbody.innerHTML = '';
  empty.textContent = 'Loading…';

  const peerId = peerState.peerIdFor(state.pubkey);
  if (!peerId) { empty.textContent = 'Peer is offline.'; return; }

  const resp = await net.lsReq(peerId, path);
  if (!resp.ok) {
    empty.textContent = 'Error: ' + (resp.error || 'unknown');
    return;
  }
  empty.textContent = 'Empty folder.';
  const entries = resp.entries || [];
  for (const e of entries) {
    const tr = document.createElement('tr');
    if (e.kind === 'folder') tr.classList.add('folder');
    const tdName = document.createElement('td'); tdName.className = 'name';
    if (e.kind === 'folder') {
      const ico = document.createElement('span');
      ico.className = 'px-icon px-folder';
      tdName.appendChild(ico);
    }
    tdName.appendChild(document.createTextNode(e.name));
    const tdSize = document.createElement('td');
    tdSize.textContent = e.kind === 'folder' ? '' : fmtBytes(e.size || 0);
    const tdType = document.createElement('td');
    tdType.textContent = e.kind === 'folder' ? 'Folder' : (e.ext || 'file');
    tr.appendChild(tdName); tr.appendChild(tdSize); tr.appendChild(tdType);
    tr.addEventListener('click', () => {
      if (e.kind === 'folder') {
        // Path resolution: root entries (path === '/') return their
        // absolute root paths in `name`; deeper entries return basenames.
        const next = path === '/' ? e.name : (path.endsWith('/') ? path + e.name : path + '/' + e.name);
        navigate(win, state, next);
      } else {
        const peer = peerState.entryForPubkey(state.pubkey);
        const fullPath = path === '/' ? e.name : (path + '/' + e.name).replace(/\/+/g, '/');
        transfer.download({
          peerPubkey: state.pubkey,
          peerScreenName: peer?.screenName || 'anon',
          path: fullPath,
          name: e.name,
          size: e.size || 0,
          hash: e.hash || null,
        });
      }
    });
    tbody.appendChild(tr);
  }
}

function renderPath(win, state) {
  const wrap = win.querySelector('.swap-browse-crumb-list');
  wrap.innerHTML = '';
  const segs = state.path === '/' ? [] : state.path.split('/').filter(Boolean);
  const root = document.createElement('span');
  root.className = 'crumb'; root.textContent = '⌂';
  root.addEventListener('click', () => navigate(win, state, '/'));
  wrap.appendChild(root);
  let acc = '';
  for (const s of segs) {
    acc = acc.endsWith('/') ? acc + s : acc + '/' + s;
    const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '/';
    wrap.appendChild(sep);
    const c = document.createElement('span'); c.className = 'crumb'; c.textContent = s;
    const here = acc;
    c.addEventListener('click', () => navigate(win, state, here));
    wrap.appendChild(c);
  }
}

function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B','KB','MB','GB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 10 ? 0 : 1) + ' ' + u[i];
}
