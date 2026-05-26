// Text — a minimal plaintext file editor. One window per open file,
// keyed by VFS inode id (survives renames via followById). Body is a
// single <textarea>; the cb-statusbar shows live line/col + word/char
// counts. Replaces the role Notes used to play for plain `.txt` files.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from '../../vfs/index.js';
import { followById } from '../../follow-by-id.js';
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from '../../window-actions.js';
import { on as busOn } from '../../bus.js';
import { mountWindow, getAllInstanceWindows } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { markDocumentEdited } from '../../document-window.js';
import { createHistory, historyKeydown } from '../../undo-history.js';
import * as share from './share.js';
import { makeShareInfo } from '../../collab/share-dialogs.js';
import { buildJoinUrl } from '../../collab/invite.js';

const SAVE_DEBOUNCE_MS = 400;

function pathLabel(path) {
  if (!path) return 'Text';
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base || 'Text';
}

function liveTexts() { return getAllInstanceWindows('text'); }
function isWinVisible(win) {
  return !win.classList.contains('minimized') && !win.dataset.closed;
}

// mkdir each segment of the parent chain so a lazy-created scratch
// file can land in a nested folder that doesn't exist yet. mkdir is
// idempotent in userFS but throws EEXIST on some backends — swallow.
async function ensureParentFolders(path) {
  const parts = path.split('/').slice(1, -1);
  let cur = '';
  for (const seg of parts) {
    cur += '/' + seg;
    if (cur === '/Home') continue;
    try { await vfsMkdir(cur); }
    catch (err) {
      if (err?.code !== 'EEXIST' && err?.code !== 'EISDIR') throw err;
    }
  }
}

export function create() {
  const textDocumentCfg = {
    type: 'txt',
    appLabel: 'Text',
    fileIcon: 'px-file-text',
    folderIcon: 'px-file-text',
    draftBody: { type: 'txt', creator: 'text', body: '' },
    open: (p) => show(p),
    extraMenuItems: (win) => [
      { type: 'separator' },
      { label: isSharing(win._instance) ? 'Stop Collab' : 'Collab…',
        action: () => onShareClick(win._instance) },
    ],
  };

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveTexts()) flushSave(win._instance);
  };

  function isVisible() {
    return liveTexts().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute('app') !== 'text') return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
      // Stop any active share so peers get notified when the owner closes
      // the window (instead of leaving the Trystero room dangling until
      // page unload).
      if (share.isSharing(entry)) share.stopSharing(entry);
    });
    window.addEventListener('pagehide', onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      // Cold launch: restore every persisted draft as its own window.
      // mountWindow's instanceKey cache dedups concurrent show() calls,
      // so rapid double-clicks of Start menu can't double-mount a draft.
      const { restoreDrafts, createDraft } = await import('../../document-window.js');
      if (getAllInstanceWindows('text').length === 0) {
        const opened = await restoreDrafts(textDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(textDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn('[text] cannot open missing read-only file:', target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, { type: 'txt', creator: 'text', body: '' });
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: 'text',
      instanceKey: id,
      title: 'text:' + id,
      label: pathLabel(entryStat.path),
      document: textDocumentCfg,
      minimized: true,
      width: 480,
      height: 360,
      body: () => loadTemplate('js/apps/text/template.html', 'tpl-text'),
      setup: (mountedWin) => {
        const entry = {
          win: mountedWin, area: null, banner: null,
          lineCol: null, words: null, chars: null,
          saveTimer: null, id, path: entryStat.path,
        };
        mountedWin._instance = entry;
        entry.ready = wireTextWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    setTimeout(() => {
      const area = win._instance.area;
      if (!area) return;
      area.focus();
      area.setSelectionRange(0, 0);
      area.scrollTop = 0;
    }, 80);
  }

  function hide() {
    for (const win of liveTexts()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try { share.stopActiveSession(); } catch {}
    try { beforeCloseUnsub?.(); } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener('pagehide', onPageHide);
  }

  async function wireTextWindow(entry) {
    entry.area    = entry.win.querySelector('.text-area');
    entry.banner  = entry.win.querySelector('.text-banner');
    entry.lineCol = entry.win.querySelector('.text-linecol');
    entry.words   = entry.win.querySelector('.text-words');
    entry.chars   = entry.win.querySelector('.text-chars');
    // Session status indicator — hidden until a session starts. Clicking
    // it toggles the share-info dialog (created when sharing starts).
    entry.shareStatus = entry.win.querySelector('cb-share-status');
    entry.shareStatus?.addEventListener('click', () => entry.shareInfo?.toggle());
    applyWritability(entry);
    await loadInto(entry);
    updateStatus(entry);
    // Undo history over the textarea value (+ selection for caret
    // restore). Edits funnel through scheduleSave → commit(); rapid
    // typing within ~500ms coalesces into one step. Disabled while a
    // Share session owns the textarea (the Yjs binding rewrites it, and a
    // whole-value restore would clobber peers) — historyKeydown then
    // falls through to the textarea's native undo. sync() adopts the
    // loaded body as the baseline.
    entry.history = createHistory({
      snapshot: () => ({ v: entry.area.value, s: entry.area.selectionStart, e: entry.area.selectionEnd }),
      restore: (snap) => {
        entry.area.value = snap.v;
        try { entry.area.setSelectionRange(snap.s ?? snap.v.length, snap.e ?? snap.v.length); } catch {}
        scheduleSave(entry);
        updateStatus(entry);
      },
      equals: (a, b) => a.v === b.v,
      coalesceMs: 500,
      max: 100,
      enabled: () => !isSharing(entry),
    });
    entry.win._history = entry.history;
    entry.history.sync();
    entry.area.addEventListener('input', () => {
      markDocumentEdited(entry.win);
      scheduleSave(entry);
      updateStatus(entry);
    });
    entry.area.addEventListener('keydown', (e) => historyKeydown(entry.history, e));
    entry.area.addEventListener('blur', () => flushSave(entry));
    // selectionchange fires document-wide; only react when the active
    // selection is in our textarea.
    const onSelChange = () => {
      if (document.activeElement === entry.area) updateStatus(entry);
    };
    document.addEventListener('selectionchange', onSelChange);
    entry.removeSelListener = () => document.removeEventListener('selectionchange', onSelChange);

    entry.unfollow = followById(entry.id, /** @type {any} */ ({
      onPath: (newPath) => {
        entry.path = newPath;
        updateTitle(entry);
        applyWritability(entry);
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
        entry.removeSelListener?.();
      },
    }));
  }

  function applyWritability(entry) {
    const writable = isWritablePath(entry.path);
    if (entry.area) entry.area.readOnly = !writable;
    setBanner(entry, writable ? null : 'Read only — this file lives on another machine.');
  }

  // Single owner of the banner: null hides it, a string shows it with
  // that message. Used for both file-readonly and shared-session states.
  function setBanner(entry, text) {
    if (!entry.banner) return;
    if (text) { entry.banner.textContent = text; entry.banner.hidden = false; }
    else { entry.banner.hidden = true; }
  }

  // Drive chrome from a session status update. Host stays editable; a
  // peer is editable only while connected, and the banner narrates the
  // connecting / disconnected states.
  function onShareStatus(entry, s) {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.shareStatus?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== 'peer') return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
    const editable = state === 'connected';
    if (entry.area) entry.area.readOnly = !editable;
    setBanner(entry,
      state === 'connected'  ? null :
      state === 'connecting' ? 'Connecting to host…' :
                               'Host disconnected — this session is read only.');
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatus?.clear();
    applyWritability(entry); // restore editable state + correct banner
  }

  // Peer windows have no file; once the host's document name arrives over
  // the session, show it as the window title. cb-window reads `label`
  // only at build time, so update the rendered title element directly too.
  function setPeerTitle(entry, name) {
    if (!entry.win || !name) return;
    entry.win.setAttribute('label', name);
    const titleEl = entry.win.querySelector('.cb-title-label');
    if (titleEl?.firstChild) titleEl.firstChild.nodeValue = name;
  }

  function updateTitle(entry) {
    const label = pathLabel(entry.path);
    entry.win.setAttribute('label', label);
    const titleEl = entry.win.querySelector('.cb-title-label');
    if (titleEl?.firstChild) titleEl.firstChild.nodeValue = label;
  }

  async function loadInto(entry) {
    try {
      const rec = await readById(entry.id);
      entry.area.value = rec?.body || '';
    } catch (e) {
      console.error('[text] load failed:', e);
      entry.area.value = '';
    }
  }

  function scheduleSave(entry) {
    entry.history?.commit();
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (entry.isPeer) return; // peer windows don't own the file
    if (!isWritablePath(entry.path)) return;
    const body = share.currentText(entry) ?? entry.area.value;
    writeById(entry.id, { type: 'txt', creator: 'text', body }).catch((e) => {
      console.error('[text] save failed:', e);
    });
  }

  function updateStatus(entry) {
    const area = entry.area;
    if (!area) return;
    const value = area.value;
    const caret = area.selectionStart ?? 0;
    let line = 1, col = 1;
    for (let i = 0; i < caret; i++) {
      if (value.charCodeAt(i) === 10) { line++; col = 1; }
      else col++;
    }
    const trimmed = value.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    if (entry.lineCol) entry.lineCol.textContent = `Line ${line}, Col ${col}`;
    if (entry.words)   entry.words.textContent   = `${words} ${words === 1 ? 'word'  : 'words'}`;
    if (entry.chars)   entry.chars.textContent   = `${value.length} ${value.length === 1 ? 'char' : 'chars'}`;
  }

  function isSharing(entry) { return share.isSharing(entry); }

  async function onShareClick(entry) {
    if (!entry) return;
    if (share.isSharing(entry)) { await share.stopSharing(entry); return; }
    const link = await share.startSharing(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({ app: 'text', role: 'host', link, parentWin: entry.win, onStop: () => share.stopSharing(entry) });
      entry.shareInfo.open();
    }
  }

  // Mount a transient session window for a joining peer. No
  // instanceKey → fresh window each call. No document config → no
  // draft, no rename, no recents. The peer window stays hidden behind a
  // “Connecting…” utility window until the host is reached — only then is
  // the (now-populated) document window revealed.
  // `descriptor` is { roomId, secret, hostPubkey }.
  async function mountPeerWindow(descriptor) {
    const win = await mountWindow({
      app: 'text',
      title: 'text-peer:' + (descriptor.hostPubkey?.slice(0, 8) || 'session'),
      label: 'Connecting…',
      minimized: true,
      width: 480,
      height: 360,
      body: () => loadTemplate('js/apps/text/template.html', 'tpl-text'),
      setup: (mountedWin) => {
        const entry = {
          win: mountedWin,
          area: null, banner: null,
          lineCol: null, words: null, chars: null,
          saveTimer: null, id: null, path: null,
          isPeer: true,
        };
        mountedWin._instance = entry;
        entry.ready = wirePeerWindow(entry, descriptor)
          .catch((e) => console.error('[text] peer join failed:', e));
      },
    });
    // Show right away — the connecting state lives in the window chrome
    // (share-status chip + read-only banner), not a separate dialog.
    showWindowGroup(win);
  }

  async function wirePeerWindow(entry, descriptor) {
    entry.area    = entry.win.querySelector('.text-area');
    entry.banner  = entry.win.querySelector('.text-banner');
    entry.lineCol = entry.win.querySelector('.text-linecol');
    entry.words   = entry.win.querySelector('.text-words');
    entry.chars   = entry.win.querySelector('.text-chars');
    entry.shareStatus = entry.win.querySelector('cb-share-status');
    entry.shareStatus?.addEventListener('click', () => entry.shareInfo?.toggle());
    entry.shareInfo = makeShareInfo({
      app: 'text', role: 'peer', parentWin: entry.win,
      link: buildJoinUrl({ scheme: 'text', secret: descriptor.secret, hostPubkey: descriptor.hostPubkey }),
      onStop: () => share.stopSharing(entry),
    });
    // Peer window starts read-only until the host is found; sync brings
    // down the host's content and onShareStatus flips editability.
    entry.area.readOnly = true;
    entry.area.addEventListener('input', () => updateStatus(entry));
    const onSelChange = () => {
      if (document.activeElement === entry.area) updateStatus(entry);
    };
    document.addEventListener('selectionchange', onSelChange);
    entry.removeSelListener = () => document.removeEventListener('selectionchange', onSelChange);
    updateStatus(entry);

    await share.startPeerSession(entry, descriptor, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => {
        // Session ended — close the info dialog + remove the
        // selectionchange listener before closing the transient window.
        try { entry.shareInfo?.close(); } catch {}
        entry.shareInfo = null;
        entry.removeSelListener?.();
        try { entry.win.dataset.closed = '1'; } catch {}
        hideWindowGroup(entry.win);
      },
    });
  }

  async function openUrl(url) {
    const u = url instanceof URL ? url : null;
    if (!u) return;
    const { parseJoinParams, roomIdForSecret } = await import('../../collab/invite.js');
    const params = parseJoinParams(u);
    if (!params) return;
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  return { show, hide, isVisible, openFile, openUrl, onQuit };
}
