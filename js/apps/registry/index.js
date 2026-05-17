// Registry Editor — two-pane localStorage browser.
//
// Left pane is a tree of keys, hived by splitting each key on '.', then
// ':', then '/'. Keys with no separator stay at the root. Branches show
// a parenthesised leaf-count next to their label.
//
// Right pane shows the selected leaf's value. JSON pretty-prints with a
// 2-space indent; non-JSON shows raw. Large values (>50 KB) skip
// pretty-printing and just summarize the size — the user opens Edit to
// see the raw contents in a textarea.
//
// The toolbar exposes New Key (prompt for full key path), Delete
// (confirms with the key in the prompt — guarded), and Refresh. All
// writes round-trip through refresh(), and a `storage` event listener
// keeps the view in sync with cross-tab edits.

import styles from './style.css' with { type: 'css' };
document.adoptedStyleSheets.push(styles);

import { mountApp } from '../../app-mount.js';
import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { loadTemplate } from '../../template-loader.js';

const TITLE = 'Registry Editor';
const LARGE_THRESHOLD = 50 * 1024; // 50 KB

// State (single-instance app — one open window, one selection).
const state = {
  win: null,
  // 'leaf' for an actual storage key, 'branch' for a tree node.
  selectionKind: null,
  selectionKey: null,    // leaf: full localStorage key
  selectionPath: null,   // branch: dotted/colon/slash branch path
  expanded: new Set(),   // branch paths currently expanded
  editing: false,
};

function regWin() {
  return document.querySelector(`cb-window[title="${TITLE}"]`);
}

export function isVisible() {
  const w = regWin();
  return !!(w && !w.classList.contains('minimized'));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = initRegistry();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(regWin());
}

export function hide() {
  const w = regWin();
  if (w) hideWindowGroup(w);
}

export function quit() {
  window.removeEventListener('storage', onStorageEvent);
  state.win = null;
  mountPromise = null;
}

// Build the hierarchical tree from localStorage keys.
// Splits each key on '.' first; for keys with no '.', they sit at root.
// Branches recurse, splitting their remainder on ':' then '/'.
function readKeys() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k != null) keys.push(k);
  }
  keys.sort();
  return keys;
}

// Pick a splitter for this segment level. Try '.' first; if absent, fall
// back to ':'; then '/'. Returns null when no separator applies (the
// remainder is a leaf at this point).
function pickSep(s) {
  if (s.includes('.')) return '.';
  if (s.includes(':')) return ':';
  if (s.includes('/')) return '/';
  return null;
}

// Build a tree node from a list of {fullKey, remainder} pairs.
// remainder is the still-unconsumed tail of the key. Items where
// remainder has no separator become leaves at this node.
function buildTree(items) {
  const node = { branches: new Map(), leaves: [] };
  // Group by next segment, using the FIRST separator we find in each
  // item's remainder. If all remainders at this level happen to share
  // the same separator that's fine; if they differ, we still cluster
  // sensibly because pickSep is stable per-string.
  const groups = new Map();
  for (const it of items) {
    const sep = pickSep(it.remainder);
    if (!sep) {
      node.leaves.push(it.fullKey);
      continue;
    }
    const idx = it.remainder.indexOf(sep);
    const head = it.remainder.slice(0, idx);
    const tail = it.remainder.slice(idx + 1);
    if (!groups.has(head)) groups.set(head, []);
    groups.get(head).push({ fullKey: it.fullKey, remainder: tail });
  }
  // Sort branch names for stable display.
  const branchNames = [...groups.keys()].sort();
  for (const name of branchNames) {
    node.branches.set(name, buildTree(groups.get(name)));
  }
  // Sort leaves too.
  node.leaves.sort();
  return node;
}

// Count leaves under a branch node, recursively.
function leafCount(node) {
  let n = node.leaves.length;
  for (const b of node.branches.values()) n += leafCount(b);
  return n;
}

// Walk the tree to find all leaf keys under a given branch path (used
// when the right pane shows a branch's contents).
function leavesUnder(root, branchPath) {
  if (!branchPath) {
    const out = [];
    collectLeaves(root, out);
    return out.sort();
  }
  // Walk into the tree along branchPath's segments. The path itself
  // was built by joining segment names with '|' so we can recover
  // them unambiguously even if a segment contains '.' or ':'.
  const segs = branchPath.split('|');
  let cur = root;
  for (const s of segs) {
    cur = cur?.branches.get(s);
    if (!cur) return [];
  }
  const out = [];
  collectLeaves(cur, out);
  return out.sort();
}

function collectLeaves(node, out) {
  for (const l of node.leaves) out.push(l);
  for (const b of node.branches.values()) collectLeaves(b, out);
}

// Render the tree into the left pane.
function renderTree() {
  if (!state.win) return;
  const root = state.win.querySelector('#reg-tree');
  if (!root) return;
  while (root.firstChild) root.removeChild(root.firstChild);

  const keys = readKeys();
  const items = keys.map(k => ({ fullKey: k, remainder: k }));
  const tree = buildTree(items);
  state._tree = tree;

  const countEl = state.win.querySelector('#reg-count');
  if (countEl) countEl.textContent = `${keys.length} key${keys.length === 1 ? '' : 's'}`;

  // Each branch's path-id is '|'-joined segment names — see leavesUnder.
  renderNode(root, tree, '', 0);

  updateToolbarState();
}

function renderNode(container, node, pathId, depth) {
  // Branches first, then leaves at this level.
  for (const [name, child] of node.branches) {
    const childPath = pathId ? `${pathId}|${name}` : name;
    const row = document.createElement('div');
    row.className = 'reg-row is-branch';
    row.style.paddingLeft = `${4 + depth * 12}px`;
    row.dataset.kind = 'branch';
    row.dataset.path = childPath;

    const twist = document.createElement('span');
    twist.className = 'reg-twist';
    const isOpen = state.expanded.has(childPath);
    twist.textContent = isOpen ? '▾' : '▸';
    row.appendChild(twist);

    const label = document.createElement('span');
    label.className = 'reg-label';
    label.textContent = name;
    row.appendChild(label);

    const cnt = document.createElement('span');
    cnt.className = 'reg-branch-count';
    cnt.textContent = `(${leafCount(child)})`;
    row.appendChild(cnt);

    if (state.selectionKind === 'branch' && state.selectionPath === childPath) {
      row.classList.add('selected');
    }

    row.addEventListener('click', (e) => {
      e.stopPropagation();
      // Click on twist toggles only; click elsewhere selects + toggles.
      if (e.target === twist) {
        toggleExpanded(childPath);
      } else {
        selectBranch(childPath);
        if (!state.expanded.has(childPath)) toggleExpanded(childPath);
      }
    });
    container.appendChild(row);

    if (isOpen) {
      const kids = document.createElement('div');
      kids.className = 'reg-children';
      container.appendChild(kids);
      renderNode(kids, child, childPath, depth + 1);
    }
  }

  for (const leafKey of node.leaves) {
    const row = document.createElement('div');
    row.className = 'reg-row is-leaf';
    row.style.paddingLeft = `${4 + depth * 12 + 14}px`;
    row.dataset.kind = 'leaf';
    row.dataset.key = leafKey;

    const label = document.createElement('span');
    label.className = 'reg-label';
    // Show the trailing segment(s) at this level — i.e. the part of
    // the key that wasn't already absorbed by parent branches. We
    // approximate this by displaying the full key for root-level
    // leaves, and the un-shared tail otherwise.
    label.textContent = displayLeafLabel(leafKey, pathId);
    label.title = leafKey;
    row.appendChild(label);

    if (state.selectionKind === 'leaf' && state.selectionKey === leafKey) {
      row.classList.add('selected');
    }

    row.addEventListener('click', (e) => {
      e.stopPropagation();
      selectLeaf(leafKey);
    });
    container.appendChild(row);
  }
}

// Display a leaf label trimmed by the branch path leading to it. We
// don't have the exact separator chain stored on the leaf, so we
// substring-strip each segment in turn.
function displayLeafLabel(fullKey, branchPathId) {
  if (!branchPathId) return fullKey;
  const segs = branchPathId.split('|');
  let s = fullKey;
  for (const seg of segs) {
    const idx = s.indexOf(seg);
    if (idx !== 0) break;
    s = s.slice(seg.length);
    // Consume the separator that joined them: try '.', then ':', then '/'.
    if (s[0] === '.' || s[0] === ':' || s[0] === '/') s = s.slice(1);
  }
  return s || fullKey;
}

function toggleExpanded(path) {
  if (state.expanded.has(path)) state.expanded.delete(path);
  else state.expanded.add(path);
  renderTree();
}

function selectLeaf(key) {
  state.selectionKind = 'leaf';
  state.selectionKey = key;
  state.selectionPath = null;
  state.editing = false;
  renderTree();
  renderDetail();
}

function selectBranch(path) {
  state.selectionKind = 'branch';
  state.selectionPath = path;
  state.selectionKey = null;
  state.editing = false;
  renderTree();
  renderDetail();
}

function updateToolbarState() {
  if (!state.win) return;
  const delBtn = state.win.querySelector('.reg-tool[data-action="delete"]');
  if (delBtn) delBtn.disabled = state.selectionKind !== 'leaf';
}

// Try to parse `s` as JSON. Returns the parsed value or undefined.
// Limited to obvious JSON shapes so quoted single words don't get
// reinterpreted as JSON strings (e.g. "foo" → 'foo') unnecessarily.
function tryParseJson(s) {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!t) return undefined;
  const first = t[0];
  if (first !== '{' && first !== '[' && first !== '"' &&
      !(t === 'true' || t === 'false' || t === 'null') &&
      !/^-?\d/.test(t)) {
    return undefined;
  }
  try { return JSON.parse(t); } catch { return undefined; }
}

function renderDetail() {
  if (!state.win) return;
  const pane = state.win.querySelector('#reg-detail');
  if (!pane) return;
  while (pane.firstChild) pane.removeChild(pane.firstChild);

  if (state.selectionKind === 'branch') {
    renderBranchDetail(pane);
    updateToolbarState();
    return;
  }
  if (state.selectionKind === 'leaf') {
    renderLeafDetail(pane);
    updateToolbarState();
    return;
  }

  const empty = document.createElement('div');
  empty.className = 'reg-empty';
  empty.textContent = 'Select a key to view its value.';
  pane.appendChild(empty);
  updateToolbarState();
}

function renderBranchDetail(pane) {
  const keypath = document.createElement('div');
  keypath.className = 'reg-keypath';
  keypath.textContent = state.selectionPath.split('|').join(' › ');
  pane.appendChild(keypath);

  const leaves = leavesUnder(state._tree, state.selectionPath);
  const meta = document.createElement('div');
  meta.className = 'reg-meta';
  meta.textContent = `${leaves.length} key${leaves.length === 1 ? '' : 's'} under this branch`;
  pane.appendChild(meta);

  const list = document.createElement('ul');
  list.className = 'reg-branch-list';
  for (const k of leaves) {
    const li = document.createElement('li');
    li.textContent = k;
    li.title = k;
    li.addEventListener('click', () => selectLeaf(k));
    list.appendChild(li);
  }
  pane.appendChild(list);
}

function renderLeafDetail(pane) {
  const key = state.selectionKey;
  const raw = localStorage.getItem(key);

  const keypath = document.createElement('div');
  keypath.className = 'reg-keypath';
  keypath.textContent = key;
  pane.appendChild(keypath);

  if (raw == null) {
    const meta = document.createElement('div');
    meta.className = 'reg-meta';
    meta.textContent = '(key no longer exists)';
    pane.appendChild(meta);
    return;
  }

  const bytes = raw.length;
  const meta = document.createElement('div');
  meta.className = 'reg-meta';
  // Note: this counts UTF-16 code units, which matches what
  // localStorage actually stores; close enough to "bytes" for UX.
  meta.textContent = `${bytes.toLocaleString()} chars`;
  pane.appendChild(meta);

  if (state.editing) {
    const ta = document.createElement('textarea');
    ta.className = 'reg-edit';
    ta.value = raw;
    ta.spellcheck = false;
    pane.appendChild(ta);

    const actions = document.createElement('div');
    actions.className = 'reg-actions';

    const save = document.createElement('button');
    save.className = 'reg-tool';
    save.textContent = 'Save';
    save.addEventListener('click', () => {
      try {
        localStorage.setItem(key, ta.value);
      } catch (err) {
        window.alert(`Failed to save: ${err.message}`);
        return;
      }
      state.editing = false;
      refresh();
    });
    actions.appendChild(save);

    const cancel = document.createElement('button');
    cancel.className = 'reg-tool';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      state.editing = false;
      renderDetail();
    });
    actions.appendChild(cancel);

    pane.appendChild(actions);
    // Focus the textarea so the user can start typing immediately.
    setTimeout(() => ta.focus(), 0);
    return;
  }

  // Read-only display.
  const pre = document.createElement('pre');
  pre.className = 'reg-value';

  if (bytes > LARGE_THRESHOLD) {
    pre.textContent = `(large value — ${bytes.toLocaleString()} chars; click Edit to inspect)`;
  } else {
    const parsed = tryParseJson(raw);
    if (parsed !== undefined) {
      try {
        pre.textContent = JSON.stringify(parsed, null, 2);
      } catch {
        pre.textContent = raw;
      }
    } else {
      pre.textContent = raw;
    }
  }
  pane.appendChild(pre);

  const actions = document.createElement('div');
  actions.className = 'reg-actions';
  const edit = document.createElement('button');
  edit.className = 'reg-tool';
  edit.textContent = 'Edit';
  edit.addEventListener('click', () => {
    state.editing = true;
    renderDetail();
  });
  actions.appendChild(edit);
  pane.appendChild(actions);
}

// Re-read localStorage + redraw. Also called after any of our own writes
// (the storage event doesn't fire for the current window).
function refresh() {
  // If the selected leaf vanished, drop the selection.
  if (state.selectionKind === 'leaf' && localStorage.getItem(state.selectionKey) == null) {
    state.selectionKind = null;
    state.selectionKey = null;
    state.editing = false;
  }
  renderTree();
  renderDetail();
}

function onStorageEvent() {
  // Don't clobber an in-flight edit from a cross-tab write — just refresh
  // the tree; the user's editor textarea keeps its current contents.
  if (!state.win) return;
  if (state.editing) {
    renderTree();
    return;
  }
  refresh();
}

function onNewKey() {
  const key = window.prompt('New key (full path):');
  if (key == null) return;
  const trimmed = key.trim();
  if (!trimmed) return;
  if (localStorage.getItem(trimmed) != null) {
    if (!window.confirm(`Key "${trimmed}" already exists. Overwrite with empty value?`)) return;
  }
  try {
    localStorage.setItem(trimmed, '');
  } catch (err) {
    window.alert(`Failed to create key: ${err.message}`);
    return;
  }
  // Expand the ancestor branches so the new key is visible.
  expandAncestorsFor(trimmed);
  selectLeaf(trimmed);
  refresh();
}

// Walk the same segmentation algorithm buildTree uses and pre-expand
// every ancestor branch on the way to `key`.
function expandAncestorsFor(key) {
  let remainder = key;
  let pathId = '';
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const sep = pickSep(remainder);
    if (!sep) break;
    const idx = remainder.indexOf(sep);
    const head = remainder.slice(0, idx);
    pathId = pathId ? `${pathId}|${head}` : head;
    state.expanded.add(pathId);
    remainder = remainder.slice(idx + 1);
  }
}

function onDelete() {
  if (state.selectionKind !== 'leaf') return;
  const key = state.selectionKey;
  // The CLAUDE.md safety: confirm with the actual key in the prompt.
  if (!window.confirm(`Delete key "${key}"?\n\nThis cannot be undone.`)) return;
  try {
    localStorage.removeItem(key);
  } catch (err) {
    window.alert(`Failed to delete: ${err.message}`);
    return;
  }
  state.selectionKind = null;
  state.selectionKey = null;
  state.editing = false;
  refresh();
}

function onRefresh() {
  refresh();
}

export async function initRegistry() {
  const win = await mountApp({
    app: 'registry',
    title: TITLE,
    minimized: true,
    minWidth: 520,
    minHeight: 320,
    body: () => loadTemplate('js/apps/registry/template.html', 'tpl-registry'),
  });
  state.win = win;

  // Initial default size — apps can land anywhere via mountApp's cascade,
  // so just pin a sensible width/height the first time.
  if (!win.style.width)  win.style.width  = '640px';
  if (!win.style.height) win.style.height = '420px';
  if (typeof win.applyHeight === 'function') win.applyHeight(420);

  const toolbar = win.querySelector('.reg-toolbar');
  toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('.reg-tool');
    if (!b) return;
    switch (b.dataset.action) {
      case 'new':     onNewKey(); break;
      case 'delete':  onDelete(); break;
      case 'refresh': onRefresh(); break;
    }
  });

  window.addEventListener('storage', onStorageEvent);

  refresh();
  return win;
}
