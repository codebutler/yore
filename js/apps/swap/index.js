// Swap — P2P file sharing app. Search across peers, browse their shared
// folders, transfer files with resume + queue, public lobby chat.
//
// Standard windowed-app surface: show / hide / isVisible / quit / mount.
// The window mounts once (lazy) and toggles via showWindowGroup /
// hideWindowGroup. Network + library + transfers persist across hide()
// — only quit() tears them down.
//
// The full architecture is documented in
// /root/.claude/plans/let-s-create-a-napster-like-modular-origami.md.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { pickPath } from '../../file-picker.js';
import { alertDialog, confirmDialog } from '../../dialog.js';

import * as settings from './settings.js';
import * as library from './library.js';

// ── State ──────────────────────────────────────────────────────────

let win = null;
let mountPromise = null;
let activeTab = 'search';
let libraryReady = false;
let unsubLibrary = null;

function swapWin() {
  return document.querySelector('cb-window[app="swap"]');
}

// ── Standard surface ───────────────────────────────────────────────

export function isVisible() {
  const w = swapWin();
  return !!(w && !w.dataset.closed && !w.classList.contains('minimized'));
}

function ensureMounted() {
  if (!mountPromise) mountPromise = mount();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(swapWin());
  if (!libraryReady) bootstrapLibrary();
}

export function hide() {
  const w = swapWin();
  if (w) hideWindowGroup(w);
}

export function quit() {
  if (unsubLibrary) { unsubLibrary(); unsubLibrary = null; }
  library.reset();
  libraryReady = false;
  const w = swapWin();
  if (w) w.remove();
  win = null;
  mountPromise = null;
}

function bootstrapLibrary() {
  if (libraryReady) return;
  libraryReady = true;
  unsubLibrary = library.subscribe(() => {
    if (win) renderLibrary(win);
  });
  library.installWatchers();
  library.scan();
}

// ── Mount ──────────────────────────────────────────────────────────

export async function mount() {
  win = await mountApp({
    app: 'swap',
    title: 'Swap',
    minWidth: 580,
    minHeight: 380,
    body: () => loadTemplate('js/apps/swap/template.html', 'tpl-swap-main'),
  });
  initTabs(win);
  initSearch(win);
  initHotList(win);
  initLibrary(win);
  initTransfer(win);
  initLobby(win);
  initWishlist(win);
  return win;
}

// ── Tab switching ──────────────────────────────────────────────────

function initTabs(root) {
  const tabs = root.querySelectorAll('.swap-tab');
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(root, btn.dataset.tab));
  });
}

function switchTab(root, name) {
  activeTab = name;
  root.querySelectorAll('.swap-tab').forEach((b) => {
    b.classList.toggle('selected', b.dataset.tab === name);
  });
  root.querySelectorAll('.swap-pane').forEach((p) => {
    p.hidden = p.dataset.pane !== name;
  });
}

// ── Search tab (stub — wired up in a later commit) ─────────────────

function initSearch(root) {
  const input = root.querySelector('.swap-q');
  const go    = root.querySelector('.swap-go');
  const cancel= root.querySelector('.swap-cancel');
  const get   = root.querySelector('.swap-get');

  // Stub: actual search dispatch lands once net.js is wired.
  go.addEventListener('click', () => {
    if (!input.value.trim()) return;
    // TODO: net.search()
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') go.click();
  });
  cancel.addEventListener('click', () => { /* TODO */ });
  get.addEventListener('click', () => { /* TODO */ });
}

// ── Hot List tab ───────────────────────────────────────────────────

function initHotList(root) {
  renderHotList(root);
}

function renderHotList(root) {
  const list = root.querySelector('.swap-hotlist-rows');
  const empty = root.querySelector('.swap-hotlist-empty');
  const countEl = root.querySelector('.swap-hotlist-count');
  const buddies = settings.getHotList();

  list.innerHTML = '';
  for (const b of buddies) {
    const li = document.createElement('li');
    const dot = document.createElement('span'); dot.className = 'dot';
    const name = document.createElement('span'); name.className = 'name'; name.textContent = b.screenName || 'anon';
    const lib = document.createElement('span'); lib.className = 'libcount'; lib.textContent = '';
    const rm = document.createElement('button'); rm.className = 'remove'; rm.textContent = '×';
    rm.title = 'Remove from Hot List';
    rm.addEventListener('click', () => {
      const next = settings.getHotList().filter((x) => x.pubkey !== b.pubkey);
      settings.setHotList(next);
      renderHotList(root);
    });
    li.appendChild(dot); li.appendChild(name); li.appendChild(lib); li.appendChild(rm);
    list.appendChild(li);
  }
  countEl.textContent = `${buddies.length} ${buddies.length === 1 ? 'buddy' : 'buddies'}`;
  empty.hidden = buddies.length > 0;
}

// ── Library tab ────────────────────────────────────────────────────

function initLibrary(root) {
  const addBtn = root.querySelector('.swap-add-root');
  const rescanBtn = root.querySelector('.swap-lib-rescan');

  addBtn.addEventListener('click', async () => {
    const path = await pickPath({
      title: 'Add Folder to Share',
      mode: 'directory',
      startPath: '/Home',
      okLabel: 'Share',
    });
    if (!path) return;
    if (!path.startsWith('/Home/')) {
      await alertDialog('Shared folders must live under /Home.', { title: 'Swap' });
      return;
    }
    const roots = settings.getShareRoots();
    if (roots.includes(path)) return;
    settings.setShareRoots([...roots, path]);
    library.installWatchers();
    library.scan({ roots: [path] });
    renderLibrary(root);
  });

  rescanBtn.addEventListener('click', () => { library.scan(); });

  renderLibrary(root);
}

function fmtBytes(n) {
  if (!n) return '0 B';
  const u = ['B','KB','MB','GB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 10 ? 0 : 1) + ' ' + u[i];
}

function renderLibrary(root) {
  // Stats row.
  root.querySelector('.swap-lib-count').textContent = String(library.size());
  root.querySelector('.swap-lib-bytes').textContent = fmtBytes(library.totalBytes());
  const cat = library.getCatalog();
  const tagged = cat.filter((r) => r.indexState === 'done').length;
  root.querySelector('.swap-lib-tagged').textContent = String(tagged);
  root.querySelector('.swap-lib-tagged-total').textContent = String(cat.length);
  const prog = root.querySelector('.swap-lib-progress');
  prog.max = Math.max(1, cat.length);
  prog.value = tagged;

  const kinds = library.kindBreakdown();
  const parts = [];
  for (const [k, n] of Object.entries(kinds)) {
    if (n > 0) parts.push(`${k}: ${n}`);
  }
  root.querySelector('.swap-lib-kinds').textContent = parts.length ? parts.join(' · ') : '';

  const ts = library.lastScan();
  root.querySelector('.swap-lib-when').textContent =
    ts ? new Date(ts).toLocaleTimeString() : 'never';
  root.querySelector('.swap-lib-scanning').hidden = !library.isScanning();

  // Per-root rows.
  const tbody = root.querySelector('.swap-roots-rows');
  const roots = settings.getShareRoots();
  const counts = library.rootCounts();
  tbody.innerHTML = '';
  for (const r of roots) {
    const tr = document.createElement('tr');
    const tdPath = document.createElement('td'); tdPath.textContent = r;
    const tdCount = document.createElement('td'); tdCount.className = 'count';
    tdCount.textContent = String(counts.get(r) || 0);
    const tdAct = document.createElement('td'); tdAct.className = 'act';
    const rm = document.createElement('button'); rm.className = 'remove-root'; rm.textContent = 'Remove';
    rm.addEventListener('click', async () => {
      if (settings.getShareRoots().length <= 1) {
        await alertDialog('You must share at least one folder.', { title: 'Swap' });
        return;
      }
      const ok = await confirmDialog(`Remove ${r} from your shared folders?`, { title: 'Stop sharing?' });
      if (!ok) return;
      settings.setShareRoots(settings.getShareRoots().filter((x) => x !== r));
      library.dropRoot(r);
      library.installWatchers();
      renderLibrary(root);
    });
    tdAct.appendChild(rm);
    tr.appendChild(tdPath); tr.appendChild(tdCount); tr.appendChild(tdAct);
    tbody.appendChild(tr);
  }
}

// ── Transfer tab ───────────────────────────────────────────────────

function initTransfer(root) {
  const clear = root.querySelector('.swap-xf-clear');
  clear.addEventListener('click', () => { /* TODO: transfer.clearCompleted() */ });
  renderTransfers(root);
}

function renderTransfers(root) {
  // Empty state shows by default via the CSS `:has` rule.
  const downloads = root.querySelector('.swap-downloads');
  const uploads   = root.querySelector('.swap-uploads');
  if (!downloads.childElementCount) {
    // intentionally empty — TODO: render from transfer.subscribe()
  }
  if (!uploads.childElementCount) {
    // intentionally empty
  }
}

// ── Lobby tab ──────────────────────────────────────────────────────

function initLobby(root) {
  const ta = root.querySelector('.swap-lobby-text');
  const send = root.querySelector('.swap-lobby-send');

  function doSend() {
    const text = ta.value.trim();
    if (!text) return;
    ta.value = '';
    // TODO: lobby.send(text)
  }

  send.addEventListener('click', doSend);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      doSend();
    }
  });
}

// ── Wishlist drawer ────────────────────────────────────────────────

function initWishlist(root) {
  const addBtn = root.querySelector('.swap-wish-add');
  const qInput = root.querySelector('.swap-wish-q');
  const kSel   = root.querySelector('.swap-wish-kind');

  addBtn.addEventListener('click', () => {
    const q = qInput.value.trim();
    if (!q) return;
    const list = settings.getWishlist();
    const id = Math.random().toString(36).slice(2, 10);
    list.push({ id, query: q, kind: kSel.value || null, hits: 0 });
    settings.setWishlist(list);
    qInput.value = '';
    renderWishlist(root);
  });
  qInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });

  renderWishlist(root);
}

function renderWishlist(root) {
  const list = root.querySelector('.swap-wishlist');
  const countEl = root.querySelector('.swap-wish-count');
  const items = settings.getWishlist();
  list.innerHTML = '';
  let totalHits = 0;
  for (const w of items) {
    const li = document.createElement('li');
    if (w.hits > 0) li.classList.add('has-hits');
    totalHits += w.hits || 0;

    const text = document.createElement('span');
    text.className = 'wish-text';
    text.textContent = w.kind ? `${w.query} · ${w.kind}` : w.query;
    text.title = 'Click to run this search';
    text.addEventListener('click', () => {
      const q = root.querySelector('.swap-q');
      const k = root.querySelector('.swap-kind');
      q.value = w.query;
      k.value = w.kind || '';
      // Reset hit counter on view.
      const cur = settings.getWishlist().map((x) => x.id === w.id ? { ...x, hits: 0 } : x);
      settings.setWishlist(cur);
      renderWishlist(root);
      root.querySelector('.swap-go').click();
    });
    li.appendChild(text);

    if (w.hits > 0) {
      const badge = document.createElement('span');
      badge.className = 'wish-badge';
      badge.textContent = String(w.hits);
      li.appendChild(badge);
    }

    const rm = document.createElement('button');
    rm.className = 'wish-remove';
    rm.textContent = '×';
    rm.title = 'Remove';
    rm.addEventListener('click', () => {
      settings.setWishlist(settings.getWishlist().filter((x) => x.id !== w.id));
      renderWishlist(root);
    });
    li.appendChild(rm);
    list.appendChild(li);
  }
  countEl.textContent = items.length ? ` (${items.length})` : '';
}
