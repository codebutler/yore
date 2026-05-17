// Sharing settings. For now, just the hostname — the name other peers
// see for this machine in their /Network folder. Reads/writes through
// js/net-fs/identity.js and triggers a hello re-broadcast on save so
// connected peers pick up the new name immediately (instead of waiting
// for the next heartbeat).

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { getIdentity, setHostname } from '../../net-fs/identity.js';
import { broadcastHello, isStarted } from '../../net-fs/lobby.js';
import { invalidate as vfsInvalidate } from '../../vfs/index.js';

let win = null;
let mountPromise = null;
let els = null;

export function isVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

export async function show() {
  if (!mountPromise) mountPromise = init();
  await mountPromise;
  await refresh();
  showWindowGroup(win);
  els.input.focus();
  els.input.select();
}

export function hide() {
  if (win) hideWindowGroup(win);
}

async function init() {
  win = await mountApp({
    app: 'settings-sharing',
    title: 'Sharing',
    minimized: true,
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noResize: true,
    body: buildBody,
  });
  els.save.addEventListener('click', save);
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); hide(); }
  });
}

function buildBody() {
  const root = document.createElement('div');
  root.className = 'settings-sharing-body';

  const blurb = document.createElement('div');
  blurb.className = 'cb-sharing-blurb';
  blurb.append(
    'Your computer’s name appears in the ',
    Object.assign(document.createElement('b'), { textContent: '/Network' }),
    ' folder of other peers when you are online.',
  );
  root.appendChild(blurb);

  const row = document.createElement('label');
  row.className = 'cb-sharing-row';
  const labelSpan = document.createElement('span');
  labelSpan.className = 'cb-sharing-label';
  labelSpan.textContent = 'Computer Name';
  const input = document.createElement('input');
  input.className = 'cb-sharing-hostname';
  input.type = 'text';
  input.maxLength = 64;
  input.spellcheck = false;
  input.autocomplete = 'off';
  row.append(labelSpan, input);
  root.appendChild(row);

  const status = document.createElement('div');
  status.className = 'cb-sharing-status';
  status.hidden = true;
  root.appendChild(status);

  const actions = document.createElement('div');
  actions.className = 'cb-sharing-actions';
  const save = document.createElement('button');
  save.className = 'cb-sharing-save';
  save.textContent = 'Save';
  actions.appendChild(save);
  root.appendChild(actions);

  els = { input, status, save };
  return root;
}

async function refresh() {
  const id = await getIdentity();
  els.input.value = id.hostname;
  setStatus('');
}

function setStatus(text) {
  els.status.textContent = text || '';
  els.status.hidden = !text;
}

async function save() {
  const next = els.input.value.trim();
  if (!next) {
    setStatus('Name cannot be empty.');
    els.input.focus();
    return;
  }
  const id = await getIdentity();
  if (next === id.hostname) {
    hide();
    return;
  }
  await setHostname(next);
  // Tell peers right away if the lobby is up; otherwise the new name
  // will go out on the next hello when net-fs comes online.
  if (isStarted()) broadcastHello();
  vfsInvalidate('/Network');
  hide();
}
