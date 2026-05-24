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
      {
        label: isSharing(win._instance) ? 'Stop Sharing' : 'Share…',
        action: () => onShareClick(win._instance),
      },
      {
        label: 'Join shared text…',
        action: () => onJoinClick(),
      },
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
    applyWritability(entry);
    await loadInto(entry);
    updateStatus(entry);
    entry.area.addEventListener('input', () => {
      markDocumentEdited(entry.win);
      scheduleSave(entry);
      updateStatus(entry);
    });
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
    if (entry.banner) entry.banner.hidden = writable;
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
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry?.area) return;
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    if (!isWritablePath(entry.path)) return;
    writeById(entry.id, { type: 'txt', creator: 'text', body: entry.area.value }).catch((e) => {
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

  // Stubs — replaced with real implementations in Task 8.
  function isSharing(_entry) { return false; }
  async function onShareClick(_entry) {
    console.log('[text] Share clicked (Task 8 will wire this up)');
  }
  async function onJoinClick() {
    console.log('[text] Join clicked (Task 8 will wire this up)');
  }

  return { show, hide, isVisible, openFile, onQuit };
}
