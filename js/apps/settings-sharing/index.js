// Sharing settings. Master enable/disable, computer name (visible to
// peers under /Network), and the list of folders peers can browse +
// drop files into. Writes through js/net-fs/identity.js and triggers a
// hello re-broadcast on hostname save so connected peers pick up the new
// name immediately.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import {
  getIdentity, setHostname,
  getSharedPaths, setSharedPaths,
  getSharingEnabled, setSharingEnabled,
} from '../../net-fs/identity.js';
import { broadcastHello, isStarted } from '../../net-fs/lobby.js';
import { list as vfsList, invalidate as vfsInvalidate } from '../../vfs/index.js';

// Top-level /Home folders that should NOT appear in the "add shared
// folder" picker — system or owner-private slots.
const RESERVED_FOLDERS = new Set(['Trash', 'Quick Launch', 'Desktop']);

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
  els.hostnameInput.focus();
  els.hostnameInput.select();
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
  els.enabledToggle.addEventListener('change', onToggleEnabled);
  els.saveHostBtn.addEventListener('click', saveHostname);
  els.hostnameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveHostname(); }
    else if (e.key === 'Escape') { e.preventDefault(); hide(); }
  });
  els.addBtn.addEventListener('click', onAddFolder);
}

function buildBody() {
  const root = document.createElement('div');
  root.className = 'settings-sharing-body';

  // ── Master switch ──────────────────────────────────────────────────
  const enabledRow = document.createElement('label');
  enabledRow.className = 'cb-sharing-enabled-row';
  const enabledToggle = document.createElement('input');
  enabledToggle.type = 'checkbox';
  enabledToggle.className = 'cb-sharing-enabled';
  const enabledLabel = document.createElement('span');
  enabledLabel.textContent = 'Enable file sharing';
  enabledRow.append(enabledToggle, enabledLabel);
  root.appendChild(enabledRow);

  const blurb = document.createElement('div');
  blurb.className = 'cb-sharing-blurb';
  blurb.append(
    'When on, peers see your computer in their ',
    Object.assign(document.createElement('b'), { textContent: '/Network' }),
    ' folder and can browse / drop into the folders below.',
  );
  root.appendChild(blurb);

  // Wraps everything that depends on the master switch — dimmed via CSS
  // when disabled so the relationship reads at a glance.
  const gated = document.createElement('div');
  gated.className = 'cb-sharing-gated';

  // ── Computer name ──────────────────────────────────────────────────
  const hostRow = document.createElement('label');
  hostRow.className = 'cb-sharing-row';
  const hostLabel = document.createElement('span');
  hostLabel.className = 'cb-sharing-label';
  hostLabel.textContent = 'Computer Name';
  const hostnameInput = document.createElement('input');
  hostnameInput.className = 'cb-sharing-hostname';
  hostnameInput.type = 'text';
  hostnameInput.maxLength = 64;
  hostnameInput.spellcheck = false;
  hostnameInput.autocomplete = 'off';
  const saveHostBtn = document.createElement('button');
  saveHostBtn.className = 'cb-sharing-save';
  saveHostBtn.textContent = 'Save';
  const hostInputRow = document.createElement('div');
  hostInputRow.className = 'cb-sharing-host-input-row';
  hostInputRow.append(hostnameInput, saveHostBtn);
  hostRow.append(hostLabel, hostInputRow);
  gated.appendChild(hostRow);

  // ── Shared folders list ────────────────────────────────────────────
  const sharedSection = document.createElement('div');
  sharedSection.className = 'cb-sharing-row';
  const sharedLabel = document.createElement('span');
  sharedLabel.className = 'cb-sharing-label';
  sharedLabel.textContent = 'Shared Folders';
  const sharedList = document.createElement('ul');
  sharedList.className = 'cb-sharing-folders cb-selectable';
  const addRow = document.createElement('div');
  addRow.className = 'cb-sharing-add-row';
  const addSelect = document.createElement('select');
  addSelect.className = 'cb-sharing-add-select';
  const addBtn = document.createElement('button');
  addBtn.className = 'cb-sharing-add-btn';
  addBtn.textContent = 'Add';
  addRow.append(addSelect, addBtn);
  sharedSection.append(sharedLabel, sharedList, addRow);
  gated.appendChild(sharedSection);

  const status = document.createElement('div');
  status.className = 'cb-sharing-status';
  status.hidden = true;
  gated.appendChild(status);

  root.appendChild(gated);

  els = {
    enabledToggle, gated,
    hostnameInput, saveHostBtn,
    sharedList, addSelect, addBtn,
    status,
  };
  return root;
}

async function refresh() {
  const id = await getIdentity();
  const enabled = await getSharingEnabled();
  els.enabledToggle.checked = enabled;
  applyEnabledState(enabled);
  els.hostnameInput.value = id.hostname;
  await renderFolders();
  setStatus('');
}

function clearChildren(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

async function renderFolders() {
  const paths = await getSharedPaths();
  clearChildren(els.sharedList);
  if (paths.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-state cb-sharing-folder-empty';
    empty.textContent = 'No folders shared.';
    els.sharedList.appendChild(empty);
  } else {
    for (const p of paths) {
      const li = document.createElement('li');
      li.className = 'cb-sharing-folder-row';
      const name = document.createElement('span');
      name.className = 'cb-sharing-folder-name';
      name.textContent = p;
      const rm = document.createElement('button');
      rm.className = 'cb-sharing-folder-rm';
      rm.type = 'button';
      const rmIcon = document.createElement('span');
      rmIcon.className = 'px-icon px-cancel';
      rm.appendChild(rmIcon);
      rm.title = 'Stop sharing';
      rm.addEventListener('click', () => removeFolder(p));
      li.append(name, rm);
      els.sharedList.appendChild(li);
    }
  }

  // Picker: top-level /Home folders not already shared, not reserved.
  const home = await vfsList('/Home').catch(() => []);
  const shared = new Set(paths);
  const candidates = home
    .filter((e) => e.type === 'folder' && !RESERVED_FOLDERS.has(e.name))
    .filter((e) => !shared.has('/' + e.name))
    .map((e) => '/' + e.name)
    .sort();
  clearChildren(els.addSelect);
  if (candidates.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(no folders to add)';
    els.addSelect.appendChild(opt);
    els.addSelect.disabled = true;
    els.addBtn.disabled = true;
  } else {
    els.addSelect.disabled = false;
    els.addBtn.disabled = false;
    for (const c of candidates) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      els.addSelect.appendChild(opt);
    }
  }
}

function applyEnabledState(enabled) {
  els.gated.classList.toggle('is-disabled', !enabled);
}

async function onToggleEnabled() {
  const next = els.enabledToggle.checked;
  await setSharingEnabled(next);
  applyEnabledState(next);
  setStatus(next ? 'Sharing on.' : 'Sharing off.');
}

async function saveHostname() {
  const next = els.hostnameInput.value.trim();
  if (!next) {
    setStatus('Name cannot be empty.');
    els.hostnameInput.focus();
    return;
  }
  const id = await getIdentity();
  if (next !== id.hostname) {
    await setHostname(next);
    // Tell peers right away if the lobby is up; otherwise the new name
    // goes out on the next hello when net-fs comes online.
    if (isStarted()) broadcastHello();
    vfsInvalidate('/Network');
  }
  setStatus('Saved.');
}

async function onAddFolder() {
  const next = els.addSelect.value;
  if (!next) return;
  const current = await getSharedPaths();
  if (current.includes(next)) return;
  await setSharedPaths([...current, next]);
  if (isStarted()) broadcastHello();
  // Desktop subscribers listen on /Home/Desktop; bump both so the
  // shared-folder overlay glyph re-renders alongside Filer.
  vfsInvalidate('/Home');
  vfsInvalidate('/Home/Desktop');
  vfsInvalidate('/Network');
  await renderFolders();
  setStatus('Added ' + next + '.');
}

async function removeFolder(path) {
  const current = await getSharedPaths();
  await setSharedPaths(current.filter((p) => p !== path));
  if (isStarted()) broadcastHello();
  // Desktop subscribers listen on /Home/Desktop; bump both so the
  // shared-folder overlay glyph re-renders alongside Filer.
  vfsInvalidate('/Home');
  vfsInvalidate('/Home/Desktop');
  vfsInvalidate('/Network');
  await renderFolders();
  setStatus('Removed ' + path + '.');
}

function setStatus(text) {
  els.status.textContent = text || '';
  els.status.hidden = !text;
}
